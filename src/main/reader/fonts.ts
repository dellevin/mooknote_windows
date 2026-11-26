import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { readerFontsDir } from '../paths'
import type { ReaderFont } from '../../shared/types'

const FONT_EXTENSIONS = new Set(['.ttf', '.otf', '.woff', '.woff2'])

function isSupportedFont(fileName: string): boolean {
  return FONT_EXTENSIONS.has(path.extname(fileName).toLowerCase())
}

function safeFontId(id: string): string | null {
  const value = String(id ?? '')
  if (!value || path.basename(value) !== value || !isSupportedFont(value)) return null
  return value
}

function fontFamily(id: string): string {
  const hash = createHash('sha1').update(id).digest('hex').slice(0, 12)
  return `MookReaderFont_${hash}`
}

function fontUrl(port: number, id: string): string {
  const encodedId = encodeURIComponent(id).replace(/'/g, '%27')
  return `http://127.0.0.1:${port}/font/${encodedId}`
}

function toReaderFont(id: string, port: number): ReaderFont {
  return {
    id,
    name: path.basename(id, path.extname(id)),
    family: fontFamily(id),
    url: fontUrl(port, id)
  }
}

export function listReaderFonts(port: number): ReaderFont[] {
  const dir = readerFontsDir()
  fs.mkdirSync(dir, { recursive: true })
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && isSupportedFont(entry.name))
    .map((entry) => toReaderFont(entry.name, port))
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
}

export function importReaderFont(sourcePath: string, port: number): ReaderFont {
  const stat = fs.statSync(sourcePath)
  const ext = path.extname(sourcePath).toLowerCase()
  if (!stat.isFile() || !FONT_EXTENSIONS.has(ext)) throw new Error('不支持的字体文件')

  const dir = readerFontsDir()
  fs.mkdirSync(dir, { recursive: true })
  const rawName = path.basename(sourcePath, path.extname(sourcePath)).trim() || '自定义字体'
  const baseName = rawName.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 80)
  let id = `${baseName}${ext}`
  for (let index = 2; fs.existsSync(path.join(dir, id)); index++) {
    id = `${baseName} (${index})${ext}`
  }
  fs.copyFileSync(sourcePath, path.join(dir, id))
  return toReaderFont(id, port)
}

export function deleteReaderFont(id: string): boolean {
  const safeId = safeFontId(id)
  if (!safeId) return false
  const filePath = path.join(readerFontsDir(), safeId)
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) return false
  fs.unlinkSync(filePath)
  return true
}

export function resolveReaderFontFile(id: string): string | null {
  const safeId = safeFontId(id)
  if (!safeId) return null
  const filePath = path.join(readerFontsDir(), safeId)
  return fs.existsSync(filePath) && fs.statSync(filePath).isFile() ? filePath : null
}
