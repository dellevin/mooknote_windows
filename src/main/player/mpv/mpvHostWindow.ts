import { BaseWindow, BrowserWindow } from 'electron'

export interface HostBounds {
  x: number
  y: number
  width: number
  height: number
}

// mpv 宿主窗口：一个无边框的纯原生子窗口，仅用于提供干净的 HWND。
// 关键：必须用 BaseWindow 而非 BrowserWindow——后者自带 WebContents，其 Chromium 渲染
// 表面（即使不 loadURL）会持续合成并盖住 mpv 经 --wid 挂载的子窗口，导致有声音无画面。
// BaseWindow 没有 WebContents；再配合主进程的 --disable-gpu-compositing 开关，mpv 画面才可见。
export class MpvHostWindow {
  private win: BaseWindow | null = null
  private parent: BrowserWindow
  private readyPromise: Promise<void> | null = null
  // 最近一次视口相对区域：父窗口移动时视口坐标不变（ResizeObserver 不触发），
  // 需主进程监听 move/resize 后用它重新对齐，否则拖动播放器时 mpv 画面停在原地“分家”
  private lastRect: HostBounds | null = null
  private readonly onParentChange = (): void => {
    if (this.lastRect) this.align(this.lastRect)
  }

  constructor(parent: BrowserWindow) {
    this.parent = parent
  }

  get window(): BaseWindow | null {
    return this.win
  }

  // Windows 下 getNativeWindowHandle 返回的 HWND（十进制字符串），传给 mpv --wid
  getHwnd(): string | null {
    if (!this.win || this.win.isDestroyed()) return null
    return this.win.getNativeWindowHandle().readBigUInt64LE(0).toString()
  }

  isOpen(): boolean {
    return !!this.win && !this.win.isDestroyed()
  }

  // 父播放器窗口已销毁（关闭后重开）：旧实例的 parent 引用失效，需整体重建
  get isStale(): boolean {
    return this.parent.isDestroyed()
  }

  open(): BaseWindow {
    if (this.isOpen()) return this.win!
    this.win = new BaseWindow({
      // BaseWindowConstructorOptions.parent 类型是 BaseWindow，运行时接受任意原生窗口
      parent: this.parent as unknown as BaseWindow,
      show: false,
      frame: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      hasShadow: false,
      backgroundColor: '#000000'
    })
    // 鼠标穿透：点击/双击落到渲染层占位 div，由 Electron UI 统一处理
    this.win.setIgnoreMouseEvents(true)
    // BaseWindow 构造时 HWND 已同步创建，无需 ready-to-show（该事件仅 WebContents 窗口才有）
    this.readyPromise = Promise.resolve()
    // 父窗口移动/缩放时主动跟随（渲染层 ResizeObserver 感知不到纯窗口移动）
    this.parent.on('move', this.onParentChange)
    this.parent.on('resize', this.onParentChange)
    // 父窗口生命周期联动
    this.parent.once('closed', () => this.close())
    return this.win
  }

  // 等待窗口完成创建（HWND 稳定可附着）；BaseWindow 下立即就绪
  async whenReady(): Promise<void> {
    if (this.readyPromise) await this.readyPromise
  }

  // 渲染层占位 div 的视口坐标 → 屏幕坐标，对齐宿主窗口
  align(rect: HostBounds): void {
    if (!this.isOpen() || this.isStale) return
    this.lastRect = rect
    const content = this.parent.getContentBounds()
    const scaleFactor = this.parent.webContents.getZoomFactor()
    const bounds: HostBounds = {
      x: Math.round(content.x + rect.x * scaleFactor),
      y: Math.round(content.y + rect.y * scaleFactor),
      width: Math.max(1, Math.round(rect.width * scaleFactor)),
      height: Math.max(1, Math.round(rect.height * scaleFactor))
    }
    this.win!.setBounds(bounds)
    if (!this.win!.isVisible()) this.win!.showInactive()
  }

  show(): void {
    if (this.isOpen() && !this.win!.isVisible()) this.win!.showInactive()
  }

  hide(): void {
    if (this.isOpen() && this.win!.isVisible()) this.win!.hide()
  }

  exitFullscreen(rect: HostBounds): void {
    this.align(rect)
  }

  close(): void {
    this.parent.removeListener('move', this.onParentChange)
    this.parent.removeListener('resize', this.onParentChange)
    if (this.win && !this.win.isDestroyed()) {
      try {
        this.win.close()
      } catch {
        /* noop */
      }
    }
    this.win = null
    this.readyPromise = null
    this.lastRect = null
  }
}
