import { app } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

export type FfmpegTool = 'ffmpeg' | 'ffprobe'

const cache = new Map<FfmpegTool, string | null>()

function executableName(tool: FfmpegTool): string {
  return process.platform === 'win32' ? `${tool}.exe` : tool
}

function candidates(tool: FfmpegTool): string[] {
  const exe = executableName(tool)
  return [
    path.join(process.resourcesPath, 'ffmpeg', exe),
    path.join(app.getAppPath(), 'resources', 'ffmpeg', exe),
    path.resolve(process.cwd(), 'resources', 'ffmpeg', exe)
  ]
}

export function resolveFfmpegTool(tool: FfmpegTool): string | null {
  if (cache.has(tool)) return cache.get(tool) ?? null
  for (const candidate of candidates(tool)) {
    if (fs.existsSync(candidate)) {
      cache.set(tool, candidate)
      return candidate
    }
  }
  try {
    const lookup = process.platform === 'win32' ? 'where' : 'which'
    const found = execFileSync(lookup, [executableName(tool)], { encoding: 'utf8' })
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line && fs.existsSync(line))
    cache.set(tool, found ?? null)
    return found ?? null
  } catch {
    cache.set(tool, null)
    return null
  }
}

export function ffmpegAvailable(): boolean {
  return resolveFfmpegTool('ffmpeg') !== null && resolveFfmpegTool('ffprobe') !== null
}
