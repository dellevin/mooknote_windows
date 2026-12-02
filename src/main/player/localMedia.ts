import { app } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { registerHlsSession, registerLocalVideo, unregisterHlsSession } from './playerServer'
import { resolveFfmpegTool } from './ffmpegBinary'
import type { PlayerLocalSource } from '../../shared/types'

type LocalPlaybackMode = 'direct' | 'remux' | 'transcode'

interface ProbeStream {
  codec_type?: string
  codec_name?: string
}

interface ProbeResult {
  format?: { format_name?: string }
  streams?: ProbeStream[]
}

interface ActiveSession {
  id: string
  dir: string
  process: ChildProcess
}

let activeSession: ActiveSession | null = null
let preferredEncoder: string | null = null

function probe(filePath: string): Promise<ProbeResult> {
  const ffprobe = resolveFfmpegTool('ffprobe')
  if (!ffprobe) return Promise.reject(new Error('缺少 ffprobe 运行时'))
  return new Promise((resolve, reject) => {
    execFile(
      ffprobe,
      [
        '-v',
        'error',
        '-show_entries',
        'format=format_name:stream=codec_type,codec_name',
        '-of',
        'json',
        filePath
      ],
      { windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout) => {
        if (error) {
          reject(new Error(`无法识别媒体文件：${error.message}`))
          return
        }
        try {
          resolve(JSON.parse(stdout) as ProbeResult)
        } catch {
          reject(new Error('ffprobe 返回了无效的媒体信息'))
        }
      }
    )
  })
}

function chooseMode(info: ProbeResult): LocalPlaybackMode {
  const formats = new Set((info.format?.format_name ?? '').split(','))
  const video = info.streams?.find((stream) => stream.codec_type === 'video')?.codec_name ?? ''
  const audio = info.streams?.find((stream) => stream.codec_type === 'audio')?.codec_name ?? ''
  const mp4 = formats.has('mov') || formats.has('mp4') || formats.has('m4a') || formats.has('3gp')
  const webm = formats.has('webm')
  if (mp4 && video === 'h264' && (!audio || audio === 'aac' || audio === 'mp3')) return 'direct'
  if (webm && ['vp8', 'vp9', 'av1'].includes(video) && (!audio || ['opus', 'vorbis'].includes(audio))) {
    return 'direct'
  }
  if (video === 'h264') return 'remux'
  return 'transcode'
}

function waitForPlaylist(session: ActiveSession, playlist: string, timeoutMs = 20_000): Promise<void> {
  const started = Date.now()
  return new Promise((resolve, reject) => {
    const check = (): void => {
      try {
        const text = fs.readFileSync(playlist, 'utf8')
        const segment = /^(?!#)(.+\.ts)$/m.exec(text)?.[1]?.trim()
        if (segment && fs.existsSync(path.join(session.dir, segment))) {
          resolve()
          return
        }
      } catch {
        // FFmpeg 尚未写出首个分片。
      }
      if (session.process.exitCode !== null) {
        reject(new Error(`FFmpeg 启动失败（退出码 ${session.process.exitCode}）`))
        return
      }
      if (Date.now() - started >= timeoutMs) {
        reject(new Error('FFmpeg 生成首个视频分片超时'))
        return
      }
      setTimeout(check, 100)
    }
    check()
  })
}

async function removeDir(dir: string): Promise<void> {
  try {
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 })
  } catch {
    // Windows 可能短暂持有刚结束的 FFmpeg 分片；下次系统临时目录清理会回收。
  }
}

async function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null) return
  await new Promise<void>((resolve) => {
    let settled = false
    const finish = (): void => {
      if (settled) return
      settled = true
      resolve()
    }
    child.once('exit', finish)
    child.kill()
    setTimeout(finish, 2000).unref()
  })
}

function encoderCandidates(): string[] {
  const all = ['h264_nvenc', 'h264_qsv', 'h264_amf', 'libx264']
  return preferredEncoder ? [preferredEncoder, ...all.filter((item) => item !== preferredEncoder)] : all
}

function ffmpegArgs(
  filePath: string,
  dir: string,
  mode: Exclude<LocalPlaybackMode, 'direct'>,
  audioCodec: string,
  encoder?: string
): string[] {
  const args = ['-y', '-hide_banner', '-loglevel', 'warning']
  if (mode === 'transcode') args.push('-hwaccel', 'auto')
  args.push('-i', filePath, '-map', '0:v:0', '-map', '0:a:0?')
  if (mode === 'remux') args.push('-c:v', 'copy')
  else args.push('-c:v', encoder!, '-pix_fmt', 'yuv420p')
  if (audioCodec === 'aac') args.push('-c:a', 'copy')
  else args.push('-c:a', 'aac', '-b:a', '192k')
  args.push(
    '-f',
    'hls',
    '-hls_time',
    '2',
    '-hls_list_size',
    '0',
    '-hls_playlist_type',
    'event',
    '-hls_flags',
    'independent_segments+temp_file',
    '-hls_segment_filename',
    path.join(dir, 'segment-%06d.ts'),
    path.join(dir, 'index.m3u8')
  )
  return args
}

async function startHls(
  filePath: string,
  mode: Exclude<LocalPlaybackMode, 'direct'>,
  audioCodec: string
): Promise<PlayerLocalSource> {
  const ffmpeg = resolveFfmpegTool('ffmpeg')
  if (!ffmpeg) throw new Error('缺少 FFmpeg 运行时')
  await releaseLocalPlayback()
  const id = randomUUID()
  const dir = path.join(app.getPath('temp'), 'mooknote-player', id)
  await fs.promises.mkdir(dir, { recursive: true })
  const playlist = path.join(dir, 'index.m3u8')
  const candidates = mode === 'remux' ? [undefined] : encoderCandidates()
  let lastError = 'FFmpeg 转码启动失败'

  for (const encoder of candidates) {
    const child = spawn(ffmpeg, ffmpegArgs(filePath, dir, mode, audioCodec, encoder), {
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe']
    })
    let stderr = ''
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-3000)
    })
    const session: ActiveSession = { id, dir, process: child }
    try {
      await waitForPlaylist(session, playlist)
      activeSession = session
      const url = await registerHlsSession(id, dir)
      if (encoder) preferredEncoder = encoder
      return { url, mode, accelerator: encoder ?? 'stream-copy' }
    } catch (error) {
      lastError = stderr.trim() || String(error)
      await stopChild(child)
      await removeDir(dir)
      await fs.promises.mkdir(dir, { recursive: true })
    }
  }

  await removeDir(dir)
  throw new Error(lastError)
}

export async function prepareLocalPlayback(filePath: string): Promise<PlayerLocalSource> {
  if (!fs.existsSync(filePath)) throw new Error('本地视频文件不存在')
  const info = await probe(filePath)
  const mode = chooseMode(info)
  if (mode === 'direct') {
    await releaseLocalPlayback()
    return { url: await registerLocalVideo(filePath), mode, accelerator: 'chromium' }
  }
  const audio = info.streams?.find((stream) => stream.codec_type === 'audio')?.codec_name ?? ''
  return startHls(filePath, mode, audio)
}

export async function releaseLocalPlayback(): Promise<void> {
  const session = activeSession
  activeSession = null
  if (!session) return
  unregisterHlsSession(session.id)
  await stopChild(session.process)
  await removeDir(session.dir)
}
