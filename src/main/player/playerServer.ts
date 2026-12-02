import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

const files = new Map<string, string>()
const hlsSessions = new Map<string, string>()
let server: http.Server | null = null
let port = 0

const MIME: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.ogv': 'video/ogg',
  '.ogg': 'video/ogg',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.flv': 'video/x-flv',
  '.m2ts': 'video/mp2t',
  '.m3u8': 'application/vnd.apple.mpegurl',
  '.ts': 'video/mp2t'
}

function cors(res: http.ServerResponse): void {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Headers', 'Range, Content-Type')
  res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges')
}

function serveLocal(req: http.IncomingMessage, res: http.ServerResponse, token: string): void {
  const filePath = files.get(token)
  if (!filePath || !fs.existsSync(filePath)) {
    res.writeHead(404).end()
    return
  }
  const stat = fs.statSync(filePath)
  const range = req.headers.range
  cors(res)
  res.setHeader('Content-Type', MIME[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream')
  res.setHeader('Accept-Ranges', 'bytes')
  if (!range) {
    res.writeHead(200, { 'Content-Length': stat.size })
    fs.createReadStream(filePath).pipe(res)
    return
  }
  const match = /^bytes=(\d*)-(\d*)$/.exec(range)
  if (!match) {
    res.writeHead(416).end()
    return
  }
  const start = match[1] ? Number(match[1]) : 0
  const end = match[2] ? Math.min(Number(match[2]), stat.size - 1) : stat.size - 1
  if (start > end || start >= stat.size) {
    res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` }).end()
    return
  }
  res.writeHead(206, {
    'Content-Length': end - start + 1,
    'Content-Range': `bytes ${start}-${end}/${stat.size}`
  })
  fs.createReadStream(filePath, { start, end }).pipe(res)
}

function serveHls(res: http.ServerResponse, sessionId: string, fileName: string): void {
  const dir = hlsSessions.get(sessionId)
  if (!dir || !/^[a-zA-Z0-9._-]+$/.test(fileName)) {
    res.writeHead(404).end()
    return
  }
  const filePath = path.join(dir, fileName)
  if (!fs.existsSync(filePath)) {
    res.writeHead(404, { 'Cache-Control': 'no-store' }).end()
    return
  }
  cors(res)
  res.writeHead(200, {
    'Content-Type': MIME[path.extname(fileName).toLowerCase()] ?? 'application/octet-stream',
    'Content-Length': fs.statSync(filePath).size,
    'Cache-Control': fileName.endsWith('.m3u8') ? 'no-store' : 'public, max-age=31536000, immutable'
  })
  fs.createReadStream(filePath).pipe(res)
}

function rewriteManifest(text: string, sourceUrl: string, baseUrl: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim()
      if (!trimmed) return line
      if (!trimmed.startsWith('#')) {
        const absolute = new URL(trimmed, sourceUrl).toString()
        return `${baseUrl}/remote?url=${encodeURIComponent(absolute)}`
      }
      return line.replace(/URI="([^"]+)"/g, (_all, uri: string) => {
        const absolute = new URL(uri, sourceUrl).toString()
        return `URI="${baseUrl}/remote?url=${encodeURIComponent(absolute)}"`
      })
    })
    .join('\n')
}

async function proxyRemote(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
  const target = url.searchParams.get('url') ?? ''
  if (!/^https?:\/\//i.test(target)) {
    res.writeHead(400).end('Bad Request')
    return
  }
  const headers: Record<string, string> = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36',
    Referer: new URL(target).origin + '/'
  }
  if (req.headers.range) headers.Range = req.headers.range
  const upstream = await fetch(target, { headers, redirect: 'follow' })
  cors(res)
  const contentType = upstream.headers.get('content-type') ?? ''
  const isManifest = /mpegurl/i.test(contentType) || new URL(target).pathname.toLowerCase().includes('.m3u8')
  if (isManifest) {
    const text = await upstream.text()
    const host = `http://127.0.0.1:${port}`
    res.writeHead(upstream.ok ? 200 : upstream.status, {
      'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8'
    })
    res.end(rewriteManifest(text, upstream.url || target, host))
    return
  }
  const passHeaders: Record<string, string> = {}
  for (const key of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
    const value = upstream.headers.get(key)
    if (value) passHeaders[key] = value
  }
  res.writeHead(upstream.status, passHeaders)
  if (!upstream.body) {
    res.end()
    return
  }
  const reader = upstream.body.getReader()
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (!res.write(Buffer.from(value))) await new Promise((resolve) => res.once('drain', resolve))
  }
  res.end()
}

export async function startPlayerServer(): Promise<number> {
  if (server) return port
  server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    if (req.method === 'OPTIONS') {
      cors(res)
      res.writeHead(204).end()
      return
    }
    if (url.pathname.startsWith('/local/')) {
      serveLocal(req, res, url.pathname.slice('/local/'.length))
      return
    }
    const hlsMatch = /^\/hls\/([^/]+)\/([^/]+)$/.exec(url.pathname)
    if (hlsMatch) {
      serveHls(res, hlsMatch[1], hlsMatch[2])
      return
    }
    if (url.pathname === '/remote') {
      void proxyRemote(req, res, url).catch((error) => {
        if (!res.headersSent) res.writeHead(502)
        res.end(String(error))
      })
      return
    }
    res.writeHead(404).end()
  })
  await new Promise<void>((resolve, reject) => {
    server!.once('error', reject)
    server!.listen(0, '127.0.0.1', () => {
      const address = server!.address()
      port = typeof address === 'object' && address ? address.port : 0
      resolve()
    })
  })
  return port
}

export async function registerLocalVideo(filePath: string): Promise<string> {
  const playerPort = await startPlayerServer()
  const token = randomUUID()
  files.set(token, filePath)
  return `http://127.0.0.1:${playerPort}/local/${token}`
}

export async function proxyHlsUrl(remoteUrl: string): Promise<string> {
  const playerPort = await startPlayerServer()
  return `http://127.0.0.1:${playerPort}/remote?url=${encodeURIComponent(remoteUrl)}`
}

export async function registerHlsSession(sessionId: string, dir: string): Promise<string> {
  const playerPort = await startPlayerServer()
  hlsSessions.set(sessionId, dir)
  return `http://127.0.0.1:${playerPort}/hls/${sessionId}/index.m3u8`
}

export function unregisterHlsSession(sessionId: string): void {
  hlsSessions.delete(sessionId)
}
