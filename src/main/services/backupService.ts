import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import AdmZip from 'adm-zip'
import { getDb } from '../db'
import { imagesRoot } from '../paths'
import { prefs } from '../prefs'
import { specOf, groupSpecOf } from './sync/incEntities'
import { recordRemote as recordRemoteTomb } from './sync/syncTombstones'

// 与 Flutter BackupService v2 备份完全一致的表集合（顺序即恢复插入顺序）
const BACKUP_TABLES = [
  'movies',
  'books',
  'notes',
  'movie_reviews',
  'movie_posters',
  'book_reviews',
  'book_excerpts',
  'tags',
  'games',
  'game_reviews',
  'game_screenshots',
  'game_completions',
  'movie_episodes',
  'book_chapters',
  'game_levels',
  'people',
  'movie_people',
  'book_people',
  'game_people',
  'playlists',
  'playlist_items',
  'movie_characters',
  'book_characters',
  'game_characters',
  'custom_modules',
  'custom_module_designs',
  'custom_module_items',
  'image_assets',
] as const

// v53 新增表：Flutter 旧端恢复时会忽略未知键，Windows 端互导不丢数据
const EXTRA_TABLES = ['reader_books', 'book_annotations'] as const

// 含图片路径字段的结构：[表名, 列名][]
const SINGLE_IMAGE_COLS: Array<[string, string]> = [
  ['movies', 'poster_path'],
  ['books', 'cover_path'],
  ['movie_posters', 'poster_path'],
  ['games', 'cover_path'],
  ['game_screenshots', 'screenshot_path'],
  ['people', 'photo_path'],
  ['movie_characters', 'image_path'],
  ['book_characters', 'image_path'],
  ['game_characters', 'image_path'],
  ['custom_module_items', 'cover_path'],
]
const JSON_IMAGE_COLS: Array<[string, string]> = [
  ['notes', 'images'],
  ['movie_reviews', 'images'],
  ['book_reviews', 'images'],
  ['game_reviews', 'images'],
  ['movie_episodes', 'images'],
  ['book_chapters', 'images'],
  ['game_levels', 'images'],
  ['people', 'photo_paths'],
]

export interface BackupStats {
  [label: string]: number
}

export interface RestoreResult {
  success: boolean
  error?: string
  stats?: BackupStats
  imageCount: number
  imageFailures: number
}

/** 绝对路径 → images/ 下相对路径（统一正斜杠，兼容旧路径） */
export function toRelativeImagePath(abs: string): string {
  const normalized = abs.replaceAll('\\', '/')
  const idx = normalized.indexOf('/images/')
  if (idx >= 0) return normalized.slice(idx + '/images/'.length)
  return path.basename(abs)
}

function collectImagePaths(rowsByTable: Record<string, any[]>): Set<string> {
  const out = new Set<string>()
  for (const [table, col] of SINGLE_IMAGE_COLS) {
    for (const row of rowsByTable[table] ?? []) {
      const p = row[col]
      if (typeof p === 'string' && p) out.add(p)
    }
  }
  for (const [table, col] of JSON_IMAGE_COLS) {
    for (const row of rowsByTable[table] ?? []) {
      for (const p of parseStringList(row[col])) out.add(p)
    }
  }
  // 自定义条目 data_json 中的图片值（海报字符串、多图列表）
  for (const row of rowsByTable['custom_module_items'] ?? []) {
    const dj = row['data_json']
    if (typeof dj !== 'string' || !dj) continue
    try {
      const obj = JSON.parse(dj) as Record<string, unknown>
      for (const v of Object.values(obj)) {
        if (typeof v === 'string' && v.replaceAll('\\', '/').includes('/images/')) {
          out.add(v)
        } else if (Array.isArray(v)) {
          for (const e of v) {
            if (typeof e === 'string' && e.replaceAll('\\', '/').includes('/images/')) out.add(e)
          }
        }
      }
    } catch {
      // 坏 JSON 跳过
    }
  }
  const avatar = prefs.get<string>('avatarPath', '')
  if (avatar) out.add(avatar)
  return out
}

function existingImagePaths(root: string): Map<string, string> {
  const result = new Map<string, string>()
  const visit = (dir: string): void => {
    if (!fs.existsSync(dir)) return
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) visit(full)
      else if (entry.isFile()) result.set(path.relative(root, full).replaceAll('\\', '/'), full)
    }
  }
  visit(root)
  return result
}

function parseStringList(raw: unknown): string[] {
  if (typeof raw !== 'string' || !raw) return []
  try {
    const v = JSON.parse(raw)
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x) : []
  } catch {
    return []
  }
}

/** 收集全部表数据 */
function collectRows(): Record<string, any[]> {
  const db = getDb()
  const rows: Record<string, any[]> = {}
  for (const t of BACKUP_TABLES) {
    if (t === 'movie_episodes' || t === 'book_chapters' || t === 'game_levels') {
      rows[t] = db.prepare(`SELECT * FROM ${t} WHERE is_deleted = 0`).all()
    } else {
      rows[t] = db.prepare(`SELECT * FROM ${t}`).all()
    }
  }
  for (const t of EXTRA_TABLES) {
    try {
      rows[t] = db.prepare(`SELECT * FROM ${t}`).all()
    } catch {
      // 旧库无此表
      rows[t] = []
    }
  }
  return rows
}

/**
 * 局域网图片清单：直接扫描 images 目录，返回 相对路径 → 文件大小。
 * 仅用于对端判断缺失/变化图片，避免为取图片路径而扫描全部业务表。
 */
export function imageInventory(): Record<string, number> {
  const result: Record<string, number> = {}
  for (const [rel, abs] of existingImagePaths(imagesRoot())) {
    try {
      result[rel] = fs.statSync(abs).size
    } catch {
      // 单个文件统计失败不阻断整体清单
    }
  }
  return result
}

interface BackupContent {
  dataBytes: Buffer
  imagePaths: string[]
}

function collectBackupContent(peerImages?: Record<string, number>): BackupContent {
  const rows = collectRows()
  const imagePaths = [...collectImagePaths(rows)].filter((imagePath) => {
    if (!peerImages) return true
    try {
      return peerImages[toRelativeImagePath(imagePath)] !== fs.statSync(imagePath).size
    } catch {
      return false
    }
  })
  const data = {
    version: 2,
    exportTime: new Date().toISOString(),
    appName: 'MookNote',
    hasImages: true,
    userInfo: {
      nickname: prefs.get('nickname', ''),
      motto: prefs.get('motto', ''),
      avatarPath: prefs.get('avatarPath', ''),
    },
    sharedPrefs: {},
    // LAN 全量快照顺带携带删除墓碑，使硬删除可跨设备传播
    tombstones: tableExists(getDb(), 'sync_tombstones')
      ? getDb()
          .prepare('SELECT entity_id, entity_type, deleted_at, client_id FROM sync_tombstones')
          .all()
      : [],
    data: rows,
  }
  return { dataBytes: Buffer.from(JSON.stringify(data), 'utf-8'), imagePaths }
}

/**
 * 构建单 zip 备份到临时文件，返回 { zipPath, imageCount }。
 * zip 结构：data.json（DEFLATE）+ images/<相对路径>（STORE），与 Flutter 完全一致。
 */
export function buildBackupZip(peerImages?: Record<string, number>): {
  zipPath: string
  imageCount: number
} {
  const { dataBytes, imagePaths } = collectBackupContent(peerImages)
  const zip = new AdmZip()
  zip.addFile('data.json', dataBytes)

  let imageCount = 0
  for (const abs of imagePaths) {
    try {
      if (!fs.existsSync(abs)) continue
      const rel = toRelativeImagePath(abs)
      const buf = fs.readFileSync(abs)
      const entry = zip.addFile(`images/${rel}`, buf)
      entry.header.method = 0 // STORE：图片已压缩，DEFLATE 无收益
      imageCount++
    } catch {
      // 单张失败不阻断备份
    }
  }

  const zipPath = path.join(
    os.tmpdir(),
    `mooknote_backup_temp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.zip`,
  )
  zip.writeZip(zipPath)
  return { zipPath, imageCount }
}

export const DEFAULT_BACKUP_SHARD_BYTES = 32 * 1024 * 1024

export interface BackupShardSet {
  dirPath: string
  imageCount: number
  shardNames: string[]
  totalBytes: number
}

/** 构建 WebDAV 分片备份：data.zip + images_NNN.zip，每个文件不超过 maxShardBytes。 */
export function buildBackupShards(
  maxShardBytes = DEFAULT_BACKUP_SHARD_BYTES,
): BackupShardSet {
  const { dataBytes, imagePaths } = collectBackupContent()
  const dirPath = path.join(
    os.tmpdir(),
    `mooknote_backup_shards_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
  )
  fs.mkdirSync(dirPath, { recursive: true })

  try {
    const shardNames = ['data.zip']
    const dataZip = new AdmZip()
    dataZip.addFile('data.json', dataBytes)
    dataZip.writeZip(path.join(dirPath, 'data.zip'))
    const dataZipBytes = fs.statSync(path.join(dirPath, 'data.zip')).size
    if (dataZipBytes > maxShardBytes) {
      throw new Error(`数据分片大小 ${dataZipBytes} 字节超过 ${maxShardBytes} 字节上限`)
    }

    let imageCount = 0
    let shardIndex = 1
    let shardZip = new AdmZip()
    let shardEntries = 0
    let estimatedBytes = 22 // ZIP end-of-central-directory

    const flushImageShard = (): void => {
      if (!shardEntries) return
      const name = `images_${String(shardIndex).padStart(3, '0')}.zip`
      const shardPath = path.join(dirPath, name)
      shardZip.writeZip(shardPath)
      const actualBytes = fs.statSync(shardPath).size
      if (actualBytes > maxShardBytes) {
        throw new Error(`图片分片 ${name} 超过 ${maxShardBytes} 字节上限`)
      }
      shardNames.push(name)
      shardIndex++
      shardZip = new AdmZip()
      shardEntries = 0
      estimatedBytes = 22
    }

    for (const abs of imagePaths) {
      if (!fs.existsSync(abs)) continue
      let rel: string
      let buf: Buffer
      try {
        rel = toRelativeImagePath(abs)
        buf = fs.readFileSync(abs)
      } catch {
        // 单张读取失败与单 zip 备份保持一致：跳过，不阻断其余图片。
        continue
      }

      const entryName = `images/${rel}`
      // STORE 条目的本地头、中央目录和 UTF-8 文件名开销；额外预留 512 字节。
      const entryBytes = buf.length + 76 + Buffer.byteLength(entryName, 'utf-8') * 2 + 512
      if (entryBytes + 22 > maxShardBytes) {
        throw new Error(`图片 ${rel} 大于单分片上限，无法上传`)
      }
      if (shardEntries && estimatedBytes + entryBytes > maxShardBytes) flushImageShard()
      const entry = shardZip.addFile(entryName, buf)
      entry.header.method = 0
      shardEntries++
      estimatedBytes += entryBytes
      imageCount++
    }
    flushImageShard()

    const totalBytes = shardNames.reduce(
      (sum, name) => sum + fs.statSync(path.join(dirPath, name)).size,
      0,
    )
    return { dirPath, imageCount, shardNames, totalBytes }
  } catch (e) {
    fs.rmSync(dirPath, { recursive: true, force: true })
    throw e
  }
}

function tableColumns(table: string): Set<string> {
  return new Set(
    getDb()
      .prepare(`PRAGMA table_info(${table})`)
      .all()
      .map((c: any) => c.name),
  )
}

function remapSingle(row: Record<string, any>, col: string, map: Map<string, string>): void {
  const old = row[col]
  if (typeof old === 'string' && old) {
    const rel = toRelativeImagePath(old)
    const next = map.get(rel)
    if (next) row[col] = next
  }
}

function remapJsonList(row: Record<string, any>, col: string, map: Map<string, string>): void {
  const raw = row[col]
  if (typeof raw !== 'string' || !raw) return
  try {
    const list = JSON.parse(raw)
    if (!Array.isArray(list)) return
    const next = list.map((p: unknown) =>
      typeof p === 'string' && p ? (map.get(toRelativeImagePath(p)) ?? p) : p,
    )
    row[col] = JSON.stringify(next)
  } catch {
    // 保留原值
  }
}

function remapDataJson(row: Record<string, any>, map: Map<string, string>): void {
  const dj = row['data_json']
  if (typeof dj !== 'string' || !dj) return
  try {
    const obj = JSON.parse(dj) as Record<string, unknown>
    let changed = false
    for (const [k, v] of Object.entries(obj)) {
      if (typeof v === 'string' && v.replaceAll('\\', '/').includes('/images/')) {
        obj[k] = map.get(toRelativeImagePath(v)) ?? v
        changed = true
      } else if (Array.isArray(v)) {
        obj[k] = v.map((e) =>
          typeof e === 'string' && e.replaceAll('\\', '/').includes('/images/')
            ? (map.get(toRelativeImagePath(e)) ?? e)
            : e,
        )
        changed = true
      }
    }
    if (changed) row['data_json'] = JSON.stringify(obj)
  } catch {
    // 保留原值
  }
}

/**
 * 从备份 zip 恢复。图片先解压到暂存目录，DB 事务成功后才搬入正式目录。
 */
export function restoreFromZip(zipPath: string): RestoreResult {
  let zip: AdmZip
  try {
    zip = new AdmZip(zipPath)
  } catch (e) {
    return {
      success: false,
      error: `无法打开备份文件：${String(e)}`,
      imageCount: 0,
      imageFailures: 0,
    }
  }

  const dataEntry = zip.getEntry('data.json')
  if (!dataEntry) {
    return {
      success: false,
      error: '备份文件中没有找到数据文件',
      imageCount: 0,
      imageFailures: 0,
    }
  }

  let backup: any
  try {
    backup = JSON.parse(dataEntry.getData().toString('utf-8'))
  } catch (e) {
    return {
      success: false,
      error: `数据文件解析失败：${String(e)}`,
      imageCount: 0,
      imageFailures: 0,
    }
  }
  const data: Record<string, any[]> = backup?.data
  if (!data || typeof data !== 'object') {
    return {
      success: false,
      error: '无效的备份文件格式',
      imageCount: 0,
      imageFailures: 0,
    }
  }

  // 图片解压到暂存目录，登记 相对路径 → 正式绝对路径
  const stagingDir = path.join(os.tmpdir(), `mooknote_restore_${Date.now()}`)
  const imgRoot = imagesRoot()
  const pathMap = existingImagePaths(imgRoot)
  let imageCount = 0
  try {
    for (const entry of zip.getEntries()) {
      if (entry.isDirectory || !entry.entryName.startsWith('images/')) continue
      let rel = entry.entryName.slice('images/'.length).replace(/^[/\\]+/, '')
      if (!rel) continue
      // zip slip 防护
      const segs = rel.split(/[/\\]/)
      if (segs.includes('..') || rel.includes(':')) continue
      rel = rel.split('\\').join('/')
      const staged = path.join(stagingDir, 'images', ...segs)
      fs.mkdirSync(path.dirname(staged), { recursive: true })
      fs.writeFileSync(staged, entry.getData())
      pathMap.set(rel, path.join(imgRoot, ...segs))
      imageCount++
    }
  } catch (e) {
    fs.rmSync(stagingDir, { recursive: true, force: true })
    return {
      success: false,
      error: `图片解压失败：${String(e)}`,
      imageCount,
      imageFailures: 0,
    }
  }

  const db = getDb()
  // 恢复前关闭 WAL 检查点无所谓；事务内关闭外键以保证任意删除顺序
  db.pragma('foreign_keys = OFF')
  try {
    const tx = db.transaction(() => {
      // 先清空全部已知备份表（含额外表），顺序无所谓（FK 已关）
      for (const t of [...BACKUP_TABLES, ...EXTRA_TABLES]) {
        if (tableExists(db, t)) db.prepare(`DELETE FROM ${t}`).run()
      }

      for (const [table, rows] of Object.entries(data)) {
        if (!tableExists(db, table) || !Array.isArray(rows)) continue
        const cols = tableColumns(table)
        const singleCol = SINGLE_IMAGE_COLS.find(([t]) => t === table)?.[1]
        const jsonCol =
          table === 'custom_module_items' ? null : JSON_IMAGE_COLS.find(([t]) => t === table)?.[1]
        const isCustomItems = table === 'custom_module_items'

        for (const raw of rows) {
          const row: Record<string, any> = {}
          for (const [k, v] of Object.entries(raw)) {
            if (cols.has(k)) row[k] = v === true ? 1 : v === false ? 0 : v
          }
          if (singleCol) remapSingle(row, singleCol, pathMap)
          if (jsonCol) remapJsonList(row, jsonCol, pathMap)
          if (isCustomItems) {
            remapSingle(row, 'cover_path', pathMap)
            remapDataJson(row, pathMap)
          }
          const keys = Object.keys(row)
          if (!keys.length) continue
          const placeholders = keys.map(() => '?').join(', ')
          // 标签表冲突忽略（与 Flutter 一致）
          const orIgnore = table === 'tags' ? ' OR IGNORE' : ''
          db.prepare(
            `INSERT${orIgnore} INTO ${table} (${keys.join(', ')}) VALUES (${placeholders})`,
          ).run(...keys.map((k) => row[k]))
        }
      }
    })
    tx()
  } catch (e) {
    db.pragma('foreign_keys = ON')
    fs.rmSync(stagingDir, { recursive: true, force: true })
    return {
      success: false,
      error: `数据库恢复失败：${String(e)}`,
      imageCount,
      imageFailures: 0,
    }
  }
  db.pragma('foreign_keys = ON')

  // DB 已成功：暂存图片搬入正式目录
  let imageFailures = 0
  for (const [rel, target] of pathMap) {
    const staged = path.join(stagingDir, 'images', ...rel.split('/'))
    if (!fs.existsSync(staged)) continue
    try {
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.copyFileSync(staged, target)
    } catch {
      imageFailures++
    }
  }
  fs.rmSync(stagingDir, { recursive: true, force: true })

  // 用户信息（仅 Windows 端使用的键；sharedPrefs 为平台专属，不整体恢复）
  const userInfo = backup.userInfo
  if (userInfo && typeof userInfo === 'object') {
    if (typeof userInfo.nickname === 'string') prefs.set('nickname', userInfo.nickname)
    if (typeof userInfo.motto === 'string') prefs.set('motto', userInfo.motto)
    if (typeof userInfo.avatarPath === 'string' && userInfo.avatarPath) {
      const rel = toRelativeImagePath(userInfo.avatarPath)
      const target = pathMap.get(rel)
      if (target) prefs.set('avatarPath', target)
    }
  }

  return {
    success: true,
    stats: buildStats(data),
    imageCount,
    imageFailures,
  }
}

function tableExists(db: ReturnType<typeof getDb>, table: string): boolean {
  const row = db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name=?`).get(table)
  return !!row
}

/** LWW：只有远端时间戳严格更新时才覆盖；相同时间戳是同一版本，跳过重复写入 */
export function remoteRowWins(
  localTs: string | null | undefined,
  remoteTs: string | null | undefined,
): boolean {
  if (!remoteTs) return false
  if (!localTs) return true
  const lt = Date.parse(localTs)
  const rt = Date.parse(remoteTs)
  if (Number.isNaN(lt)) return true
  if (Number.isNaN(rt)) return false
  return rt > lt
}

function tsColumnFor(table: string): string | null {
  return specOf(table)?.tsColumn ?? groupSpecOf(table)?.tsColumn ?? null
}

/**
 * 局域网 LWW 合并恢复：不清空本地表，按行级时间戳自动合并。
 * - 本地缺失的行直接插入（不同记录各自变化都会保留）
 * - 同 ID 行按 updated_at 比较，只有远端较新才覆盖；无时间戳的关联表只补不覆盖
 * - 软删除行（is_deleted=1）作为普通行参与比较，删除由此传播
 * - 不覆盖昵称/头像等本机用户偏好
 */
export function restoreMergeFromZip(zipPath: string): RestoreResult {
  let zip: AdmZip
  try {
    zip = new AdmZip(zipPath)
  } catch (e) {
    return {
      success: false,
      error: `无法打开备份文件：${String(e)}`,
      imageCount: 0,
      imageFailures: 0,
    }
  }

  const dataEntry = zip.getEntry('data.json')
  if (!dataEntry) {
    return {
      success: false,
      error: '备份文件中没有找到数据文件',
      imageCount: 0,
      imageFailures: 0,
    }
  }
  let backup: any
  try {
    backup = JSON.parse(dataEntry.getData().toString('utf-8'))
  } catch (e) {
    return {
      success: false,
      error: `数据文件解析失败：${String(e)}`,
      imageCount: 0,
      imageFailures: 0,
    }
  }
  const data: Record<string, any[]> = backup?.data
  if (!data || typeof data !== 'object') {
    return {
      success: false,
      error: '无效的备份文件格式',
      imageCount: 0,
      imageFailures: 0,
    }
  }

  const stagingDir = path.join(os.tmpdir(), `mooknote_merge_${Date.now()}`)
  const imgRoot = imagesRoot()
  const pathMap = existingImagePaths(imgRoot)
  let imageCount = 0
  try {
    for (const entry of zip.getEntries()) {
      if (entry.isDirectory || !entry.entryName.startsWith('images/')) continue
      let rel = entry.entryName.slice('images/'.length).replace(/^[/\\]+/, '')
      if (!rel) continue
      const segs = rel.split(/[/\\]/)
      if (segs.includes('..') || rel.includes(':')) continue
      rel = rel.split('\\').join('/')
      const staged = path.join(stagingDir, 'images', ...segs)
      fs.mkdirSync(path.dirname(staged), { recursive: true })
      fs.writeFileSync(staged, entry.getData())
      pathMap.set(rel, path.join(imgRoot, ...segs))
      imageCount++
    }
  } catch (e) {
    fs.rmSync(stagingDir, { recursive: true, force: true })
    return {
      success: false,
      error: `图片解压失败：${String(e)}`,
      imageCount,
      imageFailures: 0,
    }
  }

  const db = getDb()
  let merged = 0
  // 本地删除墓碑：type|id → deleted_at，阻止对端旧快照把已删行插回来
  const localTombs = new Map<string, string>()
  if (tableExists(db, 'sync_tombstones')) {
    for (const r of db
      .prepare('SELECT entity_id, entity_type, deleted_at FROM sync_tombstones')
      .all() as {
      entity_id: string
      entity_type: string
      deleted_at: string
    }[]) {
      localTombs.set(`${r.entity_type}|${r.entity_id}`, r.deleted_at)
    }
  }
  db.pragma('foreign_keys = OFF')
  try {
    const tx = db.transaction(() => {
      for (const [table, rows] of Object.entries(data)) {
        if (!tableExists(db, table) || !Array.isArray(rows) || !rows.length) continue
        const cols = tableColumns(table)
        if (!cols.has('id')) continue
        const tsColumn = tsColumnFor(table)
        const singleCol = SINGLE_IMAGE_COLS.find(([t]) => t === table)?.[1]
        const jsonCol =
          table === 'custom_module_items' ? null : JSON_IMAGE_COLS.find(([t]) => t === table)?.[1]
        const isCustomItems = table === 'custom_module_items'

        // 一次性读出本地 id → 时间戳，避免对每个远端行都执行一次 SELECT（大数据量下的主要耗时）
        const localTs = new Map<string, unknown>()
        if (tsColumn) {
          const localRows = db.prepare(`SELECT id, ${tsColumn} AS ts FROM ${table}`).all() as {
            id: string
            ts: unknown
          }[]
          for (const r of localRows) localTs.set(String(r.id), r.ts)
        } else {
          const localRows = db.prepare(`SELECT id FROM ${table}`).all() as {
            id: string
          }[]
          for (const r of localRows) localTs.set(String(r.id), true)
        }

        // 列集合（经表结构过滤后）在同表内通常一致，按列签名缓存预编译语句，避免每行重新 prepare
        const stmtCache = new Map<
          string,
          { stmt: import('better-sqlite3').Statement; columns: string[] }
        >()
        const stmtFor = (columns: string[]) => {
          const signature = columns.join('|')
          let cached = stmtCache.get(signature)
          if (!cached) {
            const quoted = columns.map((c) => `"${c}"`).join(', ')
            const placeholders = columns.map(() => '?').join(', ')
            // tags 与其他表一样走 OR REPLACE，能否覆盖由上面的 updated_at LWW 裁决
            const prepared = db.prepare(
              `INSERT OR REPLACE INTO ${table} (${quoted}) VALUES (${placeholders})`,
            )
            cached = { stmt: prepared, columns }
            stmtCache.set(signature, cached)
          }
          return cached
        }

        for (const raw of rows) {
          const row: Record<string, any> = {}
          for (const [k, v] of Object.entries(raw)) {
            if (cols.has(k)) row[k] = v === true ? 1 : v === false ? 0 : v
          }
          if (singleCol) remapSingle(row, singleCol, pathMap)
          if (jsonCol) remapJsonList(row, jsonCol, pathMap)
          if (isCustomItems) {
            remapSingle(row, 'cover_path', pathMap)
            remapDataJson(row, pathMap)
          }
          const id = row['id']
          if (!id) continue
          const keys = Object.keys(row)
          if (!keys.length) continue

          const existingTs = localTs.get(String(id))
          const isNew = existingTs === undefined
          if (!isNew && tsColumn && !remoteRowWins(existingTs as string, row[tsColumn] as string)) {
            continue // 本地更新或相同，保留本地
          }
          if (!isNew && !tsColumn) continue // 无时间戳关联表：只补不覆盖

          // 本地已硬删且有墓碑：远端行严格新于删除时间才视为「重建」接受，
          // 同时清除本地墓碑；否则保持删除，防止旧快照复活
          const tombTs = localTombs.get(`${table}|${String(id)}`)
          if (tombTs !== undefined) {
            const incomingTs = tsColumn ? Date.parse(String(row[tsColumn] ?? '')) : NaN
            if (Number.isNaN(incomingTs) || incomingTs <= Date.parse(tombTs)) continue
            db.prepare('DELETE FROM sync_tombstones WHERE entity_type = ? AND entity_id = ?').run(
              table,
              String(id),
            )
            localTombs.delete(`${table}|${String(id)}`)
          }

          const prepared = stmtFor(keys)
          prepared.stmt.run(...prepared.columns.map((k) => row[k]))
          merged++
        }
      }

      // 应用远端墓碑：本地行不比删除时间更新则删除，并在本地落墓碑，
      // 防止第三方对端的更旧快照再次复活该行
      const remoteTombs = Array.isArray(backup.tombstones)
        ? (backup.tombstones as Record<string, unknown>[])
        : []
      for (const t of remoteTombs) {
        const tId = String(t['entity_id'] ?? '')
        const tType = String(t['entity_type'] ?? '')
        const tTs = String(t['deleted_at'] ?? '')
        if (!tId || !tType || !tTs || !tableExists(db, tType) || !tableColumns(tType).has('id')) {
          continue
        }
        const existing = db.prepare(`SELECT id FROM ${tType} WHERE id = ?`).get(tId)
        if (existing) {
          const tCol = tsColumnFor(tType)
          if (!tCol) continue
          const localRow = db
            .prepare(`SELECT ${tCol} AS ts FROM ${tType} WHERE id = ?`)
            .get(tId) as { ts?: string } | undefined
          const localTsValue = localRow?.ts
          if (
            localTsValue &&
            !Number.isNaN(Date.parse(localTsValue)) &&
            Date.parse(localTsValue) > Date.parse(tTs)
          ) {
            continue // 本地行比远端删除更新，保留
          }
          db.prepare(`DELETE FROM ${tType} WHERE id = ?`).run(tId)
          merged++
        }
        recordRemoteTomb(tType, tId, tTs, String(t['client_id'] ?? 'lan-peer'))
      }
    })
    tx()
  } catch (e) {
    db.pragma('foreign_keys = ON')
    fs.rmSync(stagingDir, { recursive: true, force: true })
    return {
      success: false,
      error: `数据库合并失败：${String(e)}`,
      imageCount,
      imageFailures: 0,
    }
  }
  db.pragma('foreign_keys = ON')

  let imageFailures = 0
  for (const [rel, target] of pathMap) {
    const staged = path.join(stagingDir, 'images', ...rel.split('/'))
    if (!fs.existsSync(staged)) continue
    try {
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.copyFileSync(staged, target)
    } catch {
      imageFailures++
    }
  }
  fs.rmSync(stagingDir, { recursive: true, force: true })

  return {
    success: true,
    stats: { 合并记录: merged, 图片: imageCount },
    imageCount,
    imageFailures,
  }
}

function buildStats(data: Record<string, any[]>): BackupStats {
  const labels: Record<string, string> = {
    movies: '影视',
    books: '书籍',
    notes: '笔记',
    movie_reviews: '影评',
    movie_posters: '海报',
    book_reviews: '书评',
    book_excerpts: '书摘',
    tags: '标签',
    games: '游戏',
    game_reviews: '游戏评价',
    game_screenshots: '游戏截图',
    game_completions: '通关记录',
    movie_episodes: '分集',
    book_chapters: '章节',
    game_levels: '关卡',
    people: '人物',
    playlists: '片单',
    custom_modules: '自定义模块',
    custom_module_items: '自定义条目',
  }
  const stats: BackupStats = {}
  for (const [k, label] of Object.entries(labels)) {
    if (Array.isArray(data[k]) && data[k].length) stats[label] = data[k].length
  }
  const chars =
    (data['movie_characters']?.length ?? 0) +
    (data['book_characters']?.length ?? 0) +
    (data['game_characters']?.length ?? 0)
  if (chars) stats['角色'] = chars
  return stats
}

/** 从分片目录恢复（data.zip + images_NNN.zip，Flutter 增量上传的旧格式兼容） */
export function restoreFromShardDir(dirPath: string): RestoreResult {
  const dataZip = path.join(dirPath, 'data.zip')
  if (!fs.existsSync(dataZip)) {
    return {
      success: false,
      error: '备份目录中缺少 data.zip',
      imageCount: 0,
      imageFailures: 0,
    }
  }
  const tmpZip = path.join(os.tmpdir(), `mooknote_shard_${Date.now()}.zip`)
  try {
    const merged = new AdmZip()
    merged.addFile('data.json', new AdmZip(dataZip).getEntry('data.json')!.getData())
    for (const name of fs.readdirSync(dirPath)) {
      if (!name.startsWith('images_') || !name.endsWith('.zip')) continue
      const shard = new AdmZip(path.join(dirPath, name))
      for (const e of shard.getEntries()) {
        if (!e.isDirectory) merged.addFile(e.entryName, e.getData())
      }
    }
    merged.writeZip(tmpZip)
    return restoreFromZip(tmpZip)
  } catch (e) {
    return {
      success: false,
      error: `分片备份合并失败：${String(e)}`,
      imageCount: 0,
      imageFailures: 0,
    }
  } finally {
    try {
      fs.rmSync(tmpZip, { force: true })
    } catch {
      // ignore
    }
  }
}
