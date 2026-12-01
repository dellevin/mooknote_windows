import { BrowserWindow } from 'electron'
import path from 'node:path'
import type { HostBounds } from './mpvHostWindow'

// mpv 控制条的固定高度（CSS 像素），需与 mpv-control 页面 body 高度一致。
// 视频宿主底部让出的就是这个高度，保证控制窗不与画面重叠。
export const MPV_CONTROL_HEIGHT_CSS = 88

type ControlMode = 'fullscreen' | 'windowed'

// mpv 控制窗：不透明、无边框、置顶的独立原生窗口。
// 必须不透明——实测透明分层窗口盖在 mpv 的 DXGI 交换链上会整窗黑屏。
// 全屏时贴父窗口内容区整宽；窗口模式（本地播放嵌入态）贴播放占位区域底部。
// 置顶仅在父窗口聚焦期间成立：失焦即隐藏，避免悬浮到其他软件之上。
export class MpvControlWindow {
  private win: BrowserWindow | null = null
  private parent: BrowserWindow
  private mode: ControlMode | null = null
  // 窗口模式最近一次占位区域（视口坐标），父窗口移动时据此重新定位
  private lastRect: HostBounds | null = null
  // 全屏自动隐藏状态（控制条自动淡出）；与父窗口失焦隐藏是两套独立条件
  private suppressed = false
  private parentFocused = true
  private readonly onParentChange = (): void => {
    if (!this.isOpen || this.isStale) return
    if (this.mode === 'windowed' && this.lastRect) this.locateAt(this.lastRect)
    else this.locate()
  }
  private readonly onParentBlur = (): void => {
    if (this.isStale) return
    this.parentFocused = false
    // 延迟一帧判断：点击播放/拖动进度时焦点会短暂切到控制窗自身，这种情况不能隐藏
    setTimeout(() => {
      if (this.isOpen && this.win!.isFocused()) return
      this.hide()
    }, 0)
  }
  private readonly onParentFocus = (): void => {
    if (this.isStale) return
    this.parentFocused = true
    if (!this.suppressed) this.show()
  }

  constructor(parent: BrowserWindow) {
    this.parent = parent
  }

  get isOpen(): boolean {
    return !!this.win && !this.win.isDestroyed()
  }

  // 父播放器窗口已销毁（窗口关闭后重开）：本实例持有的 parent 引用失效，必须整体重建，
  // 否则 new BrowserWindow({parent})/setBounds 会抛 Object has been destroyed
  get isStale(): boolean {
    return this.parent.isDestroyed()
  }

  get visible(): boolean {
    return this.isOpen && this.win!.isVisible()
  }

  get webContents(): BrowserWindow['webContents'] | null {
    return this.isOpen ? this.win!.webContents : null
  }

  open(): BrowserWindow {
    if (this.isOpen) return this.win!
    this.win = new BrowserWindow({
      parent: this.parent,
      show: false,
      frame: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      hasShadow: false,
      // 不透明深色底：透明窗口无法盖在 mpv 上，这里走普通不透明合成
      backgroundColor: '#101013',
      webPreferences: {
        preload: path.join(__dirname, '../preload/index.js'),
        sandbox: false,
        contextIsolation: true,
        nodeIntegration: false
      }
    })
    // 置顶层级压过 mpv 宿主窗口
    this.win.setAlwaysOnTop(true, 'screen-saver')

    const devUrl = process.env['ELECTRON_RENDERER_URL']
    if (devUrl) void this.win.loadURL(`${devUrl}/mpv-control.html`)
    else void this.win.loadFile(path.join(__dirname, '../renderer/mpv-control.html'))

    // 页面加载完成后补发当前模式，避免 setMode 早于页面监听而丢失
    this.win.webContents.once('did-finish-load', () => {
      if (this.mode) this.win?.webContents.send('mpv:control-mode', this.mode)
    })

    // 父窗口移动/缩放时主动跟随（与 mpv 宿主窗口同一处理方式）
    this.parent.on('move', this.onParentChange)
    this.parent.on('resize', this.onParentChange)
    // 失焦隐藏/聚焦恢复，防止置顶窗悬浮在其他软件之上
    this.parent.on('blur', this.onParentBlur)
    this.parent.on('focus', this.onParentFocus)
    // 控制窗自身失焦：焦点回到父窗口时交给 onParentFocus 处理，去了别的软件则隐藏
    this.win.on('blur', () => {
      if (!this.isStale && !this.parent.isFocused()) this.hide()
    })
    this.parent.once('closed', () => this.close())
    return this.win
  }

  // 通知控制窗页面当前模式（窗口模式隐藏“退出全屏”按钮）；
  // 每次重新进入一种模式都重置自动隐藏状态
  setMode(mode: ControlMode): void {
    this.mode = mode
    this.suppressed = false
    if (this.isOpen && !this.win!.webContents.isLoading()) {
      this.win!.webContents.send('mpv:control-mode', mode)
    }
  }

  // 全屏控制条自动隐藏/唤回；唤回时若父窗口处于失焦态则不显示
  setSuppressed(value: boolean): void {
    this.suppressed = value
    if (value) {
      this.hide()
    } else if (this.parentFocused) {
      this.show()
    }
  }

  // DOM 弹窗（确认对话框等）关闭后恢复：全屏自动隐藏中或父窗口失焦时不弹出
  restoreAfterOverlay(): void {
    if (!this.suppressed && this.parentFocused) this.show(true)
  }

  // 全屏定位：父窗口内容区底部，宽度与内容区对齐；坐标按 DPI 缩放
  locate(): void {
    if (!this.isOpen || this.isStale) return
    const content = this.parent.getContentBounds()
    const scaleFactor = this.parent.webContents.getZoomFactor()
    const height = Math.round(MPV_CONTROL_HEIGHT_CSS * scaleFactor)
    this.win!.setBounds({
      x: content.x,
      y: content.y + content.height - height,
      width: content.width,
      height
    })
  }

  // 窗口模式定位：贴播放占位区域底部，宽度与占位区域对齐
  locateAt(rect: HostBounds): void {
    if (!this.isOpen || this.isStale) return
    this.lastRect = rect
    const content = this.parent.getContentBounds()
    const scaleFactor = this.parent.webContents.getZoomFactor()
    const height = Math.round(MPV_CONTROL_HEIGHT_CSS * scaleFactor)
    this.win!.setBounds({
      x: Math.round(content.x + rect.x * scaleFactor),
      y: Math.round(
        content.y + (rect.y + rect.height) * scaleFactor - height
      ),
      width: Math.max(1, Math.round(rect.width * scaleFactor)),
      height
    })
  }

  // force 用于挂载/模式切换等显式流程：此刻焦点可能在控制窗自身，不能走焦点守卫
  show(force = false): void {
    if (!this.isOpen) return
    // 自动隐藏中或父窗口失焦时不主动弹出（聚焦恢复由 onParentFocus 处理）
    if (!force && (this.suppressed || !this.parentFocused)) return
    if (this.mode === 'windowed' && this.lastRect) this.locateAt(this.lastRect)
    else this.locate()
    if (!this.win!.isVisible()) this.win!.showInactive()
  }

  hide(): void {
    if (this.isOpen && this.win!.isVisible()) this.win!.hide()
  }

  close(): void {
    this.parent.removeListener('move', this.onParentChange)
    this.parent.removeListener('resize', this.onParentChange)
    this.parent.removeListener('blur', this.onParentBlur)
    this.parent.removeListener('focus', this.onParentFocus)
    if (this.win && !this.win.isDestroyed()) {
      try {
        this.win.close()
      } catch {
        /* noop */
      }
    }
    this.win = null
    this.mode = null
    this.lastRect = null
    this.suppressed = false
    this.parentFocused = true
  }
}
