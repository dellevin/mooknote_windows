import fs from 'node:fs'
import path from 'node:path'
import QRCode from 'qrcode'
import sharp from 'sharp'
import { imagesRoot } from '../paths'
import type { Playlist, PlaylistItemView } from '../../shared/types'
import {
  BOOK_STATUS_LABELS,
  GAME_STATUS_LABELS,
  MOVIE_STATUS_LABELS,
  PLAYLIST_TYPE_LABELS
} from '../../shared/types'

const WEBSITE_URL = 'https://mooknote.iletter.top/'
const WIDTH = 1400
const PADDING = 72
const HERO_HEIGHT = 470
const COLUMNS = 4
const COLUMN_GAP = 18
const ROW_GAP = 28
const CARD_WIDTH = Math.floor((WIDTH - PADDING * 2 - COLUMN_GAP * (COLUMNS - 1)) / COLUMNS)
const COVER_HEIGHT = Math.round((CARD_WIDTH * 4) / 3)
const CARD_HEIGHT = COVER_HEIGHT + 16 + 26 + 8 + 24
const CONTENT_TOP = 560
const HERO_COVER_W = 210
const HERO_COVER_H = 280
const QR_BOX = 220

type MediaType = PlaylistItemView['type']

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function truncate(value: string, max: number): string {
  const chars = Array.from(value.trim())
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : chars.join('')
}

function wrap(value: string, max: number, lines: number): string[] {
  const chars = Array.from(value.trim())
  const result: string[] = []
  for (let offset = 0; offset < chars.length && result.length < lines; offset += max) {
    const chunk = chars.slice(offset, offset + max).join('')
    const hasMore = offset + max < chars.length
    result.push(result.length === lines - 1 && hasMore ? `${chunk.slice(0, -1)}…` : chunk)
  }
  return result
}

function statusLabel(status: string, type: MediaType): string {
  const maps: Record<MediaType, Record<string, string>> = {
    movie: MOVIE_STATUS_LABELS,
    book: BOOK_STATUS_LABELS,
    game: GAME_STATUS_LABELS
  }
  return maps[type][status] ?? status
}

function resolveCoverPath(raw: string | null): string | null {
  if (!raw) return null
  let value = raw.replace(/\\/g, '/')
  const legacyIndex = value.indexOf('/images/')
  if ((value.startsWith('/data/') || value.startsWith('data/')) && legacyIndex >= 0) {
    value = value.slice(legacyIndex + '/images/'.length)
  }
  const resolved = path.isAbsolute(value) || /^[A-Za-z]:\//.test(value)
    ? value
    : path.join(imagesRoot(), value)
  return fs.existsSync(resolved) ? resolved : null
}

async function coverBuffer(coverPath: string | null, w: number, h: number): Promise<Buffer | null> {
  const resolved = resolveCoverPath(coverPath)
  if (!resolved) return null
  try {
    return await sharp(resolved)
      .resize(w, h, { fit: 'cover', position: 'centre' })
      .png()
      .toBuffer()
  } catch {
    return null
  }
}

function roundedMask(w: number, h: number, radius: number): Buffer {
  return Buffer.from(
    `<svg width="${w}" height="${h}"><rect width="${w}" height="${h}" rx="${radius}" fill="#fff"/></svg>`
  )
}

async function rounded(input: Buffer, w: number, h: number, radius: number): Promise<Buffer> {
  return sharp(input)
    .composite([{ input: roundedMask(w, h, radius), blend: 'dest-in' }])
    .png()
    .toBuffer()
}

function placeholderBuffer(label: string, w: number, h: number, radius: number, fontSize: number): Buffer {
  const initial = escapeXml(Array.from(label.trim())[0] || 'M')
  const svg = Buffer.from(`
    <svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stop-color="#c8cedb"/>
          <stop offset="1" stop-color="#aab3c4"/>
        </linearGradient>
      </defs>
      <rect width="${w}" height="${h}" rx="${radius}" fill="url(#g)"/>
      <text x="${w / 2}" y="${h / 2 + fontSize * 0.35}" text-anchor="middle"
        font-family="'Microsoft YaHei UI','Microsoft YaHei',sans-serif"
        font-size="${fontSize}" font-weight="700" fill="rgba(255,255,255,.62)">${initial}</text>
    </svg>`)
  return svg
}

// 与 PlaylistCover.vue 相同的拼合规则：1 独占 / 2 左右 / 3 上二下一 / 4 四角
async function heroCoverBuffer(items: PlaylistItemView[]): Promise<Buffer> {
  const covers = (
    await Promise.all(
      items
        .map((item) => item.coverPath)
        .filter((p): p is string => !!p)
        .slice(0, 4)
        .map((p) => coverBuffer(p, HERO_COVER_W, HERO_COVER_H))
    )
  ).filter((b): b is Buffer => b !== null)

  if (!covers.length) {
    return placeholderBuffer('片单', HERO_COVER_W, HERO_COVER_H, 14, 34)
  }

  const tiles: sharp.OverlayOptions[] = []
  const gap = 2
  if (covers.length === 1) {
    tiles.push({ input: covers[0], left: 0, top: 0 })
  } else if (covers.length === 2) {
    const half = Math.floor(HERO_COVER_W / 2)
    tiles.push({ input: covers[0], left: 0, top: 0 })
    tiles.push({ input: covers[1], left: half + gap, top: 0 })
  } else {
    const half = Math.floor(HERO_COVER_W / 2)
    const halfH = Math.floor(HERO_COVER_H / 2)
    tiles.push({ input: covers[0], left: 0, top: 0 })
    tiles.push({ input: covers[1], left: half + gap, top: 0 })
    if (covers.length === 3) {
      tiles.push({ input: covers[2], left: 0, top: halfH + gap })
    } else {
      tiles.push({ input: covers[2], left: 0, top: halfH + gap })
      tiles.push({ input: covers[3], left: half + gap, top: halfH + gap })
    }
  }

  const canvas = await sharp({
    create: {
      width: HERO_COVER_W,
      height: HERO_COVER_H,
      channels: 4,
      background: { r: 226, g: 229, b: 238, alpha: 1 }
    }
  })
    .composite(tiles)
    .png()
    .toBuffer()
  return rounded(canvas, HERO_COVER_W, HERO_COVER_H, 14)
}

// 头图海报墙：6 列封面网格旋转 -30°，再叠渐变遮罩，对齐详情页 .wall
async function heroWallBuffer(items: PlaylistItemView[]): Promise<Buffer | null> {
  const paths = items.map((item) => item.coverPath).filter((p): p is string => !!p)
  if (!paths.length) return null

  const cellW = 210
  const cellH = 280
  const gap = 4
  const cols = 8
  const rows = 7
  const gridW = cols * cellW + (cols - 1) * gap
  const gridH = rows * cellH + (rows - 1) * gap
  const tiles: sharp.OverlayOptions[] = []
  for (let i = 0; i < cols * rows; i++) {
    const buf = await coverBuffer(paths[i % paths.length], cellW, cellH)
    if (!buf) continue
    tiles.push({
      input: buf,
      left: (i % cols) * (cellW + gap),
      top: Math.floor(i / cols) * (cellH + gap)
    })
  }
  if (!tiles.length) return null

  // 注意：本环境 sharp(0.35) 在 create+composite 的同一管线里接 rotate，
  // 只会扩画布不旋转像素（实测 minAreaRect 仍为 0°），必须先 toBuffer 断管再 rotate；
  // 而 rotate 后直接接 fit:'cover' 的 resize 同样会被优化掉，需第二次断管。
  const flatGrid = await sharp({
    create: { width: gridW, height: gridH, channels: 4, background: { r: 43, g: 43, b: 54, alpha: 1 } }
  })
    .composite(tiles)
    .png()
    .toBuffer()

  const rotated = await sharp(flatGrid)
    .rotate(-38, { background: { r: 43, g: 43, b: 54, alpha: 1 } })
    .png()
    .toBuffer()

  const grid = await sharp(rotated)
    .resize(WIDTH, HERO_HEIGHT, { fit: 'cover', position: 'centre' })
    .png()
    .toBuffer()

  const mask = Buffer.from(`
    <svg width="${WIDTH}" height="${HERO_HEIGHT}" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="m" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="#14141c" stop-opacity=".72"/>
          <stop offset=".45" stop-color="#14141c" stop-opacity=".62"/>
          <stop offset="1" stop-color="#121218" stop-opacity=".92"/>
        </linearGradient>
      </defs>
      <rect width="${WIDTH}" height="${HERO_HEIGHT}" fill="url(#m)"/>
    </svg>`)
  return sharp(grid).composite([{ input: mask }]).png().toBuffer()
}

function cardPosition(index: number): { x: number; y: number } {
  return {
    x: PADDING + (index % COLUMNS) * (CARD_WIDTH + COLUMN_GAP),
    y: CONTENT_TOP + Math.floor(index / COLUMNS) * (CARD_HEIGHT + ROW_GAP)
  }
}

// 单张条目海报：封面/占位 + 排名角标 + 状态 chip，视觉对齐详情页 .poster
async function cardPosterBuffer(item: PlaylistItemView, index: number): Promise<Buffer> {
  const base =
    (await coverBuffer(item.coverPath, CARD_WIDTH, COVER_HEIGHT)) ??
    placeholderBuffer(item.title, CARD_WIDTH, COVER_HEIGHT, 10, 56)
  const rank = String(index + 1).padStart(2, '0')
  const chipText = escapeXml(
    `${PLAYLIST_TYPE_LABELS[item.type]} · ${statusLabel(item.status, item.type)}`
  )
  const overlay = Buffer.from(`
    <svg width="${CARD_WIDTH}" height="${COVER_HEIGHT}" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="rk" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="#000" stop-opacity=".55"/>
          <stop offset="1" stop-color="#000" stop-opacity="0"/>
        </linearGradient>
      </defs>
      <path d="M0 0 H118 V46 Q60 62 0 74 Z" fill="url(#rk)"/>
      <text x="14" y="30" font-family="'Segoe UI',sans-serif" font-size="20" font-weight="700"
        font-style="italic" fill="#fff">${rank}</text>
      <rect x="10" y="${COVER_HEIGHT - 44}" width="${chipText.length * 18 + 26}" height="32" rx="6"
        fill="rgba(0,0,0,.5)"/>
      <text x="22" y="${COVER_HEIGHT - 22}" font-family="'Microsoft YaHei UI','Microsoft YaHei',sans-serif"
        font-size="17" fill="#fff">${chipText}</text>
    </svg>`)
  return sharp(base).composite([{ input: overlay }]).png().toBuffer()
}

function frameSvg(playlist: Playlist, items: PlaylistItemView[], height: number, footerTop: number): Buffer {
  const rows = items
    .map((item, index) => {
      const { x, y } = cardPosition(index)
      const title = escapeXml(truncate(item.title, 13))
      const rating =
        item.rating == null
          ? '<tspan class="rate-none">尚未评分</tspan>'
          : `<tspan class="star">★</tspan><tspan> ${item.rating.toFixed(1)}</tspan>`
      return `
        <text x="${x}" y="${y + COVER_HEIGHT + 34}" class="card-title">${title}</text>
        <text x="${x}" y="${y + COVER_HEIGHT + 64}" class="card-rate">${rating}</text>`
    })
    .join('')

  const empty = items.length
    ? ''
    : `
    <rect x="${PADDING}" y="${CONTENT_TOP}" width="${WIDTH - PADDING * 2}" height="160" rx="14" fill="#fff"/>
    <text x="${WIDTH / 2}" y="${CONTENT_TOP + 92}" text-anchor="middle" class="empty">片单还是空的，快去添加吧</text>`

  return Buffer.from(`
    <svg width="${WIDTH}" height="${height}" xmlns="http://www.w3.org/2000/svg">
      <style>
        text { font-family: "Microsoft YaHei UI", "Microsoft YaHei", "Segoe UI", sans-serif; }
        .section { fill: #1f2329; font-size: 27px; font-weight: 700; }
        .section-cnt { fill: #9aa0ac; font-size: 19px; font-weight: 500; }
        .card-title { fill: #1f2329; font-size: 21px; font-weight: 600; }
        .card-rate { fill: #e09015; font-size: 19px; font-weight: 600; }
        .card-rate .star { fill: #f5a623; }
        .card-rate .rate-none { fill: #b0b5bf; font-weight: 400; }
        .empty { fill: #9aa0ac; font-size: 20px; }
        .footer-title { fill: #fff; font-size: 32px; font-weight: 700; }
        .footer-copy { fill: rgba(255,255,255,.68); font-size: 19px; }
        .brand { fill: #fff; font-size: 21px; font-weight: 700; letter-spacing: 1px; }
      </style>
      <rect width="${WIDTH}" height="${height}" fill="#f6f7f9"/>
      <rect width="${WIDTH}" height="${HERO_HEIGHT}" fill="#2b2b36"/>
      <circle cx="1260" cy="-30" r="240" fill="#34343f"/>
      <circle cx="1320" cy="60" r="120" fill="#383844"/>

      <rect x="${PADDING}" y="${HERO_HEIGHT + 48}" width="6" height="30" rx="3" fill="#2d8cf0"/>
      <text x="${PADDING + 22}" y="${HERO_HEIGHT + 74}" class="section">片单内容</text>
      <text x="${PADDING + 126}" y="${HERO_HEIGHT + 74}" class="section-cnt">${items.length}</text>
      ${rows}
      ${empty}

      <rect x="0" y="${footerTop}" width="${WIDTH}" height="${height - footerTop}" fill="#2b2b36"/>
      <rect x="${PADDING}" y="${footerTop + 40}" width="${QR_BOX}" height="${QR_BOX}" rx="20" fill="#fff"/>
      <text x="${PADDING + QR_BOX + 36}" y="${footerTop + 108}" class="footer-title">扫码进入官网下载软件</text>
      <text x="${PADDING + QR_BOX + 36}" y="${footerTop + 156}" class="footer-copy">把喜欢的影视、书籍和游戏，整理成自己的生活记录。</text>
      <text x="${PADDING + QR_BOX + 36}" y="${footerTop + 204}" class="brand">MookNote</text>
      <text x="${WIDTH - PADDING}" y="${footerTop + 204}" text-anchor="end" class="footer-copy">${WEBSITE_URL}</text>
    </svg>
  `)
}

// 头图文字独立透明层：必须在海报墙、封面拼贴之后合成，避免被背景墙覆盖
function heroTextSvg(playlist: Playlist, items: PlaylistItemView[]): Buffer {
  const description = wrap(playlist.description || '这位用户很懒，还没有写简介', 40, 3)
  const metaX = PADDING + HERO_COVER_W + 28
  const typeLabel = PLAYLIST_TYPE_LABELS[playlist.type]
  const chipW = typeLabel.length * 22 + 34
  const created = playlist.createdAt.slice(0, 10)
  const updated = playlist.updatedAt.slice(0, 10)
  return Buffer.from(`
    <svg width="${WIDTH}" height="${HERO_HEIGHT}" xmlns="http://www.w3.org/2000/svg">
      <style>
        text { font-family: "Microsoft YaHei UI", "Microsoft YaHei", "Segoe UI", sans-serif; }
        .eyebrow { fill: rgba(255,255,255,.62); font-size: 18px; font-weight: 600; letter-spacing: 5px; }
        .hero-title { fill: #fff; font-size: 52px; font-weight: 700; }
        .hero-desc { fill: rgba(255,255,255,.82); font-size: 22px; }
        .hero-meta { fill: rgba(255,255,255,.78); font-size: 19px; font-weight: 600; }
        .hero-time { fill: rgba(255,255,255,.6); font-size: 17px; }
        .chip-text { fill: #fff; font-size: 18px; font-weight: 600; }
      </style>
      <text x="${metaX}" y="74" class="eyebrow">MOOKNOTE · 我的片单</text>
      <text x="${metaX}" y="148" class="hero-title">${escapeXml(truncate(playlist.name, 18))}</text>
      <rect x="${metaX}" y="176" width="${chipW}" height="38" rx="19" fill="#2d8cf0"/>
      <text x="${metaX + 17}" y="202" class="chip-text">${escapeXml(typeLabel)}</text>
      <text x="${metaX + chipW + 24}" y="202" class="hero-meta">共 ${items.length} 部</text>
      <text x="${metaX}" y="252" class="hero-time">创建于 ${escapeXml(created)} · 更新于 ${escapeXml(updated)}</text>
      ${description
        .map(
          (line, i) =>
            `<text x="${metaX}" y="${302 + i * 34}" class="hero-desc">${escapeXml(line)}</text>`
        )
        .join('')}
    </svg>
  `)
}

export async function renderPlaylistShareImage(
  playlist: Playlist,
  items: PlaylistItemView[]
): Promise<Buffer> {
  const rowCount = Math.max(1, Math.ceil(items.length / COLUMNS))
  const cardsHeight = rowCount * CARD_HEIGHT + Math.max(0, rowCount - 1) * ROW_GAP
  const footerTop = CONTENT_TOP + cardsHeight + 64
  const height = footerTop + 300

  const overlays: sharp.OverlayOptions[] = []

  const wall = await heroWallBuffer(items)
  if (wall) overlays.push({ input: wall, left: 0, top: 0 })

  const heroCover = await heroCoverBuffer(items)
  overlays.push({ input: heroCover, left: PADDING, top: 95 })

  const posters = await Promise.all(
    items.map(async (item, index) => {
      const { x, y } = cardPosition(index)
      return { input: await cardPosterBuffer(item, index), left: x, top: y }
    })
  )
  overlays.push(...posters)

  const qr = await QRCode.toBuffer(WEBSITE_URL, {
    type: 'png',
    width: 188,
    margin: 1,
    errorCorrectionLevel: 'H',
    color: { dark: '#18181B', light: '#FFFFFFFF' }
  })
  overlays.push({ input: qr, left: PADDING + 16, top: footerTop + 56 })
  overlays.push({ input: heroTextSvg(playlist, items), left: 0, top: 0 })

  return sharp(frameSvg(playlist, items, height, footerTop))
    .composite(overlays)
    .png({ compressionLevel: 9 })
    .toBuffer()
}
