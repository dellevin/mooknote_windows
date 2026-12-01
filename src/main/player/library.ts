import { randomUUID } from 'node:crypto'
import { getDb } from '../db'
import { getPlayerDb } from './db'
import { movieDao } from '../db/dao/movieDao'
import { progressDao } from '../db/dao/supportingDao'
import { saveLink } from './links'
import { downloadRemoteImage } from '../services/onlineSearch'
import { writeImageBuffer } from '../services/imageService'
import type {
  Movie,
  MovieInput,
  PlayerBatchLinkResult,
  PlayerLibraryInput,
  ProgressEntry
} from '../../shared/types'

// 播放器（在线影视）→ 主库 movies/movie_episodes 的桥接。
// 与主窗口共用同一个 mooknote.db 连接（应用启动时已 openDatabase）。

function splitList(value: string): string[] {
  return value
    .split(/[,，/、]/)
    .map((s) => s.trim())
    .filter(Boolean)
}

// 与 Flutter 端在线详情入库的日期解析对齐：yyyy-MM-dd 或纯年份
function parseReleaseDate(pubdate: string, year: string): string | null {
  const source = pubdate || year
  if (!source) return null
  const day = source.match(/(\d{4}-\d{2}-\d{2})/)
  if (day) {
    const d = new Date(`${day[1]}T00:00:00.000Z`)
    return Number.isNaN(d.getTime()) ? null : d.toISOString()
  }
  const y = source.match(/^(\d{4})/)
  if (y) return new Date(`${y[1]}-01-01T00:00:00.000Z`).toISOString()
  return null
}

function parseDurationMinutes(text: string): number {
  const m = text.match(/(\d+)/)
  return m ? Number(m[1]) : 0
}

// 在线封面下载到主库图片目录，失败返回 null（不阻断入库）
async function downloadCover(vodId: string, cover: string): Promise<string | null> {
  if (!cover) return null
  try {
    const buf = await downloadRemoteImage(cover, 'vip')
    const ext = cover.split('?')[0].match(/\.(png|webp|jpe?g|gif)$/i)?.[0] ?? '.jpg'
    return writeImageBuffer('movies', vodId, buf, ext)
  } catch {
    return null
  }
}

function toMovieInput(input: PlayerLibraryInput, id: string, existing?: Movie): MovieInput {
  return {
    id,
    title: input.title,
    posterPath: existing?.posterPath ?? null,
    releaseDate: parseReleaseDate(input.pubdate, input.year),
    directors: splitList(input.directors),
    writers: existing?.writers ?? [],
    actors: splitList(input.actors),
    genres: splitList(input.genres),
    alternateTitles: existing?.alternateTitles ?? [],
    summary: input.summary || existing?.summary || null,
    rating: Number.parseFloat(input.rating) || existing?.rating || null,
    status: existing?.status ?? 'want_to_watch',
    category: existing?.category ?? 'movie',
    watchDate: existing?.watchDate ?? null,
    watchCount: existing?.watchCount ?? 0,
    duration: parseDurationMinutes(input.durationText) || existing?.duration || 0,
    coverOffset: existing?.coverOffset ?? 0
  }
}

export interface AddMovieResult {
  movieId: string
  mode: 'create' | 'overwrite'
  duplicates: Movie[]
}

// 一键入库：mode=create 时先查重，重名通过 duplicates 返回由渲染层询问用户；
// mode=overwrite 时 targetId 指定被覆盖的影片（保留状态/观看次数/创建时间）。
export async function addOnlineMovie(
  input: PlayerLibraryInput,
  mode: 'create' | 'overwrite',
  targetId?: string
): Promise<AddMovieResult> {
  if (mode === 'overwrite') {
    const existing = targetId ? movieDao.getById(targetId) : null
    if (!existing) throw new Error('要覆盖的影片不存在')
    const cover = await downloadCover(input.vodId, input.cover)
    const next = toMovieInput(input, existing.id, existing)
    if (cover) next.posterPath = cover
    movieDao.update(next)
    return { movieId: existing.id, mode, duplicates: [] }
  }

  const duplicates = movieDao.list({ keyword: input.title, includeDeleted: false })
  if (duplicates.length && !targetId) {
    return { movieId: '', mode: 'create', duplicates }
  }
  const id = randomUUID()
  const cover = await downloadCover(id, input.cover)
  const next = toMovieInput(input, id)
  if (cover) next.posterPath = cover
  movieDao.insert(next)
  return { movieId: id, mode: 'create', duplicates: [] }
}

export function searchLibraryMovies(keyword: string, limit = 20): Movie[] {
  return movieDao.list({ keyword, limit, includeDeleted: false })
}

export function listMovieEpisodes(movieId: string): ProgressEntry[] {
  return progressDao.list('episode', movieId)
}

// 在主库某影片下新建一集，集号取现有最大值 +1
export function createEpisode(movieId: string, title: string): ProgressEntry {
  const episodes = progressDao.list('episode', movieId)
  const no = episodes.reduce((max, e) => Math.max(max, e.no), 0) + 1
  const entry: ProgressEntry = {
    id: randomUUID(),
    parentId: movieId,
    no,
    title,
    done: false,
    date: null,
    rating: null,
    review: '',
    images: [],
    duration: 0,
    createdAt: '',
    updatedAt: ''
  }
  progressDao.insert('episode', entry)
  return progressDao.list('episode', movieId).find((e) => e.id === entry.id)!
}

// 播放进度达阈值后标记主库剧集已看（幂等）
export function markEpisodeWatched(episodeId: string): void {
  const parentId = progressDao.toggleDone('episode', episodeId, true)
  if (!parentId) throw new Error('剧集不存在')
}

// 从「第12集」「EP12」「12」等标题提取集号，提取不到返回 null
function extractEpisodeNo(title: string): number | null {
  const m = title.match(/(\d+)/)
  return m ? Number(m[1]) : null
}

// 一键关联整条线路：主库已有同集（集号相同或标题全等）直接关联，缺失的自动新建。
// 注意跨两个独立数据库：movie_episodes 在主库（事务 A），player_episode_links
// 在 player.db（事务 B）。主库事务先提交，再写关联；整体幂等，失败重跑安全。
export function batchLinkEpisodes(
  vodId: string,
  sourceName: string,
  movieId: string,
  episodeNames: string[]
): PlayerBatchLinkResult {
  if (!movieDao.getById(movieId)) throw new Error('影片不存在')
  const result: PlayerBatchLinkResult = { linked: 0, created: 0, skipped: 0 }

  // player.db：已有关联（独立库，不能走主库连接）
  const linkedRows = getPlayerDb()
    .prepare(
      `SELECT episode_name FROM player_episode_links
       WHERE vod_id=? AND source_name=?`
    )
    .all(vodId, sourceName) as { episode_name: string }[]
  const linkedNames = new Set(linkedRows.map((r) => r.episode_name))

  // 主库事务：匹配已有剧集 / 新建缺失剧集，收集待写关联
  const pending: Array<{ name: string; episodeId: string }> = []
  const mainTx = getDb().transaction(() => {
    const existing = progressDao.list('episode', movieId)
    const byNo = new Map<number, ProgressEntry>()
    const byTitle = new Map<string, ProgressEntry>()
    for (const ep of existing) {
      byTitle.set(ep.title.trim(), ep)
      const no = extractEpisodeNo(ep.title)
      if (no != null && !byNo.has(no)) byNo.set(no, ep)
    }
    let nextNo = existing.reduce((max, e) => Math.max(max, e.no), 0)

    for (const name of episodeNames) {
      if (linkedNames.has(name)) {
        result.skipped++
        continue
      }
      const onlineNo = extractEpisodeNo(name)
      const matched =
        (onlineNo != null ? byNo.get(onlineNo) : undefined) ?? byTitle.get(name.trim())
      if (matched) {
        pending.push({ name, episodeId: matched.id })
        result.linked++
      } else {
        nextNo += 1
        const entry: ProgressEntry = {
          id: randomUUID(),
          parentId: movieId,
          no: nextNo,
          title: name,
          done: false,
          date: null,
          rating: null,
          review: '',
          images: [],
          duration: 0,
          createdAt: '',
          updatedAt: ''
        }
        progressDao.insert('episode', entry)
        const created = progressDao
          .list('episode', movieId)
          .find((e) => e.id === entry.id)!
        pending.push({ name, episodeId: created.id })
        byTitle.set(name.trim(), created)
        if (onlineNo != null && !byNo.has(onlineNo)) byNo.set(onlineNo, created)
        result.created++
      }
    }
  })
  mainTx()

  // player.db 事务：批量 upsert 关联
  const playerTx = getPlayerDb().transaction(() => {
    for (const item of pending) {
      saveLink(vodId, sourceName, item.name, movieId, item.episodeId)
    }
  })
  playerTx()

  return result
}
