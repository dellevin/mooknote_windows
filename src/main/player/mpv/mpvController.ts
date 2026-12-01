import { ChildProcess, spawn } from 'node:child_process'
import fs from 'node:fs'
import { MpvIpcClient } from './mpvIpcClient'
import { mpvConfigFile, resolveMpvPath } from './mpvBinary'
import { EventEmitter } from 'node:events'

export interface MpvStartOptions {
  // 嵌入目标窗口句柄（Windows HWND，字符串形式）；不传则独立窗口
  wid?: string
  hwdec?: string // 硬解策略，默认 auto-safe
}

export interface MpvStatus {
  position: number
  duration: number
  paused: boolean
  volume: number
  fileName: string
}

// 观察属性的固定 id
const OBS = {
  timePos: 1,
  duration: 2,
  pause: 3,
  volume: 4,
  path: 5
}

// 单例控制器：一个播放器窗口对应一个 mpv 进程
class MpvController extends EventEmitter {
  private proc: ChildProcess | null = null
  private ipc: MpvIpcClient | null = null
  private pipePath = ''
  private stderrBuffer = ''
  private status: MpvStatus = {
    position: 0,
    duration: 0,
    paused: false,
    volume: 1,
    fileName: ''
  }

  get running(): boolean {
    return !!this.proc && this.proc.exitCode === null
  }

  // 最近的 mpv 诊断输出（供界面排查无画面等问题）
  get recentLog(): string {
    return this.stderrBuffer.slice(-2000)
  }

  async start(opts: MpvStartOptions = {}): Promise<void> {
    if (this.running) return
    const exe = resolveMpvPath()
    if (!exe) throw new Error('mpv 运行时不可用')

    this.pipePath = MpvIpcClient.makePipePath()
    this.stderrBuffer = ''
    const args = [
      `--input-ipc-server=${this.pipePath}`,
      '--idle=yes',
      '--no-terminal',
      '--keep-open=yes',
      // 屏蔽用户目录/系统目录下的全局配置，再用 --include 显式加载 portable 配置
      '--no-config',
      '--input-default-bindings=no',
      '--cursor-autohide=no',
      `--hwdec=${opts.hwdec ?? 'auto-safe'}`,
      '--volume-max=100',
      '--network-timeout=30',
      // 不写死 vo/gpu-api/gpu-context：让 mpv 按机器驱动自动选择并回退，
      // 强制 d3d11 在部分驱动/虚拟机/远程桌面下会初始化失败导致有声音无画面
      // mpv 自身的 OSC/键位全部关闭，UI 由 Electron 提供
      '--osc=no',
      '--input-builtin-bindings=no',
      // warn 级别：vo/gpu 初始化告警会进 stderr，供界面排查无画面问题
      '--msg-level=all=warn'
    ]
    // --no-config 下 --include 仍生效；只加载"mpv 高级配置"菜单编辑的 portable 文件
    const confFile = mpvConfigFile()
    if (confFile && fs.existsSync(confFile)) {
      args.push(`--include=${confFile}`)
    }
    if (opts.wid) {
      // --wid 已隐含窗口附着，不再 force-window 避免冲突
      args.push(`--wid=${opts.wid}`)
    } else {
      args.push('--force-window=yes')
    }

    this.proc = spawn(exe, args, { windowsHide: false })
    this.proc.on('error', (err) => this.emit('process-error', err))
    // 捕获 mpv 诊断输出：vo/gpu 初始化失败会在这里暴露
    this.proc.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8')
      this.stderrBuffer += text
      if (this.stderrBuffer.length > 8000) {
        this.stderrBuffer = this.stderrBuffer.slice(-8000)
      }
      const line = text.trim()
      if (line) this.emit('mpv-log', line)
    })
    this.proc.on('exit', (code) => {
      this.emit('exited', code)
      this.cleanup()
    })

    // mpv 启动后才创建 named pipe，轮询等待就绪
    this.ipc = new MpvIpcClient(this.pipePath)
    await this.waitForIpc()
    this.bindEvents()
    await this.subscribe()
  }

  private waitForIpc(retries = 40, intervalMs = 100): Promise<void> {
    return new Promise((resolve, reject) => {
      let attempt = 0
      const tryConnect = (): void => {
        this.ipc!
          .connect(2000)
          .then(resolve)
          .catch(() => {
            attempt += 1
            if (attempt >= retries) reject(new Error('无法连接 mpv IPC'))
            else setTimeout(tryConnect, intervalMs)
          })
      }
      tryConnect()
    })
  }

  private bindEvents(): void {
    if (!this.ipc) return
    this.ipc.on('event', (msg: Record<string, unknown>) => {
      const event = msg['event']
      if (event === 'end-file' && msg['reason'] === 'eof') this.emit('ended')
      if (event === 'file-loaded') this.emit('file-loaded')
    })
    // 属性变化 → 同步 status
    this.ipc.on('event', (msg: Record<string, unknown>) => {
      if (msg['event'] !== 'property-change') return
      const id = msg['id'] as number
      const value = msg['data']
      if (id === OBS.timePos) {
        this.status.position = Number(value) || 0
      } else if (id === OBS.duration) this.status.duration = Number(value) || 0
      else if (id === OBS.pause) this.status.paused = Boolean(value)
      else if (id === OBS.volume) this.status.volume = Number(value) || 0
      else if (id === OBS.path) this.status.fileName = String(value ?? '')
      this.emit('status', { ...this.status })
    })
  }

  private async subscribe(): Promise<void> {
    if (!this.ipc) return
    await this.ipc.observeProperty(OBS.timePos, 'time-pos')
    await this.ipc.observeProperty(OBS.duration, 'duration')
    await this.ipc.observeProperty(OBS.pause, 'pause')
    await this.ipc.observeProperty(OBS.volume, 'volume')
    await this.ipc.observeProperty(OBS.path, 'path')
  }

  // ---- 统一播放接口（与 web 内核能力对齐） ----
  async load(file: string): Promise<void> {
    await this.ipc?.loadFile(file, 'replace')
  }

  async play(): Promise<void> {
    await this.ipc?.setProperty('pause', false)
  }

  async pause(): Promise<void> {
    await this.ipc?.setProperty('pause', true)
  }

  async togglePlay(): Promise<void> {
    await this.ipc?.command(['cycle', 'pause'])
  }

  async seek(seconds: number, mode: 'absolute' | 'relative' = 'absolute'): Promise<void> {
    if (!this.ipc || !this.running) return
    // duration 未回流时进度条会算出 NaN；无文件加载时 mpv seek 必报错，直接忽略
    if (!Number.isFinite(seconds) || !this.status.fileName) return
    try {
      await this.ipc.command(['seek', seconds, mode === 'absolute' ? 'absolute' : 'relative+exact'])
    } catch (err) {
      // 文件切换/加载未完成期间的 seek 失败不打断界面，转入诊断日志（F12 可见）
      this.emit('mpv-log', `seek 被忽略：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  async setVolume(v01: number): Promise<void> {
    await this.ipc?.setProperty('volume', Math.round(v01 * 100))
  }

  async setSpeed(rate: number): Promise<void> {
    await this.ipc?.setProperty('speed', rate)
  }

  async setMute(mute: boolean): Promise<void> {
    await this.ipc?.setProperty('mute', mute)
  }

  // mpv 原生 OSD：直接渲染在视频画面内，不受“原生窗口盖住 DOM”的层级限制。
  // 用 osd-ass-cc 注入 ASS 样式：正中对齐、白字黑描边，保证在任意画面上可读。
  // 注意：JSON IPC 默认不做 ${...} 属性展开，必须用 expand-properties 命令包装，
  // 否则 ${osd-ass-cc/0} 及 ASS 代码会被原样当文字显示在画面上。
  async showOsd(text: string, durationMs = 1200): Promise<void> {
    if (!this.ipc || !text) return
    const styled =
      '${osd-ass-cc/0}{\\an5}{\\fs60}{\\1c&HFFFFFF&}{\\bord3}{\\3c&H000000&}{\\1a&H12}' + text
    await this.ipc.command(['expand-properties', 'show-text', styled, Math.round(durationMs)])
  }

  // 截图保存到指定文件（video 标签参数，含字幕；PNG）
  async screenshotToFile(filePath: string): Promise<void> {
    await this.ipc?.command(['screenshot-to-file', filePath, 'video'])
  }

  async stop(): Promise<void> {
    await this.ipc?.command(['stop']).catch(() => undefined)
  }

  getStatus(): MpvStatus {
    return { ...this.status }
  }

  // 通用属性查询（vid 探测、诊断用）
  async getProperty(name: string): Promise<unknown> {
    return this.ipc?.getProperty(name)
  }

  quit(): void {
    try {
      this.proc?.kill()
    } catch {
      /* noop */
    }
    this.cleanup()
  }

  private cleanup(): void {
    this.ipc?.disconnect()
    this.ipc = null
    this.proc = null
    this.status = { position: 0, duration: 0, paused: false, volume: 1, fileName: '' }
  }
}

export const mpvController = new MpvController()
