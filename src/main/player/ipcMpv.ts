import { ipcMain, BrowserWindow } from 'electron'
import { mpvController } from './mpv/mpvController'
import { isMpvAvailable, mpvDownloadHint } from './mpv/mpvBinary'
import { MpvHostWindow, type HostBounds } from './mpv/mpvHostWindow'
import { MpvControlWindow, MPV_CONTROL_HEIGHT_CSS } from './mpv/mpvControlWindow'
import { getPlayerWindow, setPlayerWindowClosedHook } from './playerWindow'

// mpv 内核 IPC：双内核并存方案中的原生播放通道。
// 宿主子窗口提供 HWND，mpv 经 --wid 嵌入，渲染层用占位 div 驱动坐标。
let host: MpvHostWindow | null = null
// 承载控制条的不透明置顶原生窗口（全屏 + 窗口模式共用）
let control: MpvControlWindow | null = null
let currentFile: string | null = null
// 全屏占位区域（视口坐标），控制条显隐时据此让视频宿主让出/恢复底部高度
let fullRect: HostBounds | null = null
// 窗口模式（非全屏本地播放）控制窗是否挂载；挂载时控制窗常驻贴占位区域底部
let windowedActive = false
// 窗口模式最近一次占位区域（视口坐标）
let slotRect: HostBounds | null = null

function ensureHost(): MpvHostWindow {
  const parent = getPlayerWindow()
  if (!parent) throw new Error('播放器窗口未打开')
  // 播放器窗口关闭重开后旧实例的 parent 已销毁，整体重建
  if (!host || host.window === null || host.isStale) host = new MpvHostWindow(parent)
  if (!host.isOpen()) host.open()
  return host
}

function ensureControl(): MpvControlWindow {
  const parent = getPlayerWindow()
  if (!parent) throw new Error('播放器窗口未打开')
  if (!control || control.isStale) {
    control?.close()
    control = new MpvControlWindow(parent)
  }
  if (!control.isOpen) control.open()
  return control
}

// 视频宿主底部为控制条让出高度（视口坐标，align 内部转屏幕坐标）
function alignHostForControls(showing: boolean): void {
  if (!host?.isOpen || !fullRect) return
  if (!showing) {
    host.align(fullRect)
    return
  }
  host.align({ ...fullRect, height: Math.max(1, fullRect.height - MPV_CONTROL_HEIGHT_CSS) })
}

// 窗口模式：宿主按占位区域让出控制条高度
function alignWindowedHost(showing: boolean): void {
  if (!host?.isOpen || !slotRect) return
  if (!showing) {
    host.align(slotRect)
    return
  }
  host.align({ ...slotRect, height: Math.max(1, slotRect.height - MPV_CONTROL_HEIGHT_CSS) })
}

// 转发控制窗内的操作给播放器主窗口（播放列表/全屏状态都在那边）
function sendToPlayer(channel: string): void {
  const win = getPlayerWindow()
  win?.webContents.send(channel)
}

export function registerMpvIpc(): void {
  // 播放器窗口关闭即释放 mpv 进程与原生宿主/控制窗，防止重开后持有销毁对象
  setPlayerWindowClosedHook(() => disposeMpvHost())

  ipcMain.handle('mpv:available', () => ({
    available: isMpvAvailable(),
    hint: isMpvAvailable() ? '' : mpvDownloadHint()
  }))

  ipcMain.handle('mpv:host-exit-fullscreen', (_e, rect: HostBounds) => {
    host?.exitFullscreen(rect)
  })

  // ---- 原生控制窗 ----
  // 窗口模式挂载：控制窗常驻贴播放占位区域底部，视频宿主让出控制条高度
  ipcMain.handle('mpv:control-attach', (_e, rect: HostBounds) => {
    windowedActive = true
    slotRect = rect
    const c = ensureControl()
    c.setMode('windowed')
    c.locateAt(rect)
    c.show(true)
    alignWindowedHost(true)
  })

  // 窗口模式卸载：隐藏控制窗，视频宿主恢复占位全高
  ipcMain.handle('mpv:control-detach', () => {
    windowedActive = false
    control?.hide()
    alignWindowedHost(false)
    slotRect = null
  })

  // 窗口模式占位区域变化（布局/滚动/缩放）：重新定位控制窗并联动宿主高度
  ipcMain.handle('mpv:control-relocate', (_e, rect: HostBounds) => {
    if (!windowedActive) return
    slotRect = rect
    control?.locateAt(rect)
    alignWindowedHost(true)
  })

  // 进入全屏：记录占位区域，显示控制窗并让视频宿主底部让出控制条高度
  ipcMain.handle('mpv:control-enter', (_e, rect: HostBounds) => {
    fullRect = rect
    const c = ensureControl()
    c.setMode('fullscreen')
    c.show(true)
    alignHostForControls(true)
  })

  // 退出全屏：窗口模式仍挂载则回归占位底部定位，否则隐藏控制窗并恢复宿主
  ipcMain.handle('mpv:control-exit', (_e, rect: HostBounds) => {
    fullRect = null
    if (windowedActive) {
      slotRect = rect
      const c = ensureControl()
      c.setMode('windowed')
      c.locateAt(rect)
      c.show(true)
      alignWindowedHost(true)
      return
    }
    control?.hide()
    host?.align(rect)
  })

  // 控制条自动隐藏/唤回：同步控制窗显隐与视频宿主高度
  ipcMain.handle('mpv:control-visibility', (_e, hidden: boolean) => {
    control?.setSuppressed(hidden)
    if (hidden) {
      alignHostForControls(false)
    } else {
      alignHostForControls(true)
    }
  })

  // 控制窗内的鼠标活动与操作转发回播放器主窗口
  ipcMain.handle('mpv:control-mousemove', () => sendToPlayer('mpv:control-mousemove'))
  ipcMain.handle('mpv:control-prev', () => sendToPlayer('mpv:control-prev'))
  ipcMain.handle('mpv:control-next', () => sendToPlayer('mpv:control-next'))
  ipcMain.handle('mpv:control-exit-fullscreen', () => sendToPlayer('mpv:control-exit-fullscreen'))

  // ---- DOM 弹窗避让：确认对话框等会被置顶原生窗盖住，弹窗期间隐藏视频宿主与控制窗 ----
  ipcMain.handle('mpv:overlay-begin', () => {
    host?.hide()
    control?.hide()
  })
  ipcMain.handle('mpv:overlay-end', () => {
    host?.show()
    if (windowedActive) control?.show(true)
    else if (fullRect) control?.restoreAfterOverlay()
  })

  // 启动嵌入播放：建宿主 → 等就绪 → 对齐显示 → 取 HWND → mpv 启动并加载
  ipcMain.handle('mpv:start', async (_e, file: string, rect: HostBounds) => {
    if (!isMpvAvailable()) throw new Error(mpvDownloadHint())
    const h = ensureHost()
    h.align(rect)
    h.show()
    await h.whenReady()
    const wid = h.getHwnd()
    if (!wid) throw new Error('mpv 宿主窗口句柄获取失败')
    await mpvController.start({ wid })
    currentFile = file
    await mpvController.load(file)
    return true
  })

  ipcMain.handle('mpv:quit', async () => {
    try {
      await mpvController.stop()
    } catch {
      /* 进程可能已退出 */
    }
    mpvController.quit()
    host?.close()
    host = null
    control?.close()
    control = null
    fullRect = null
    windowedActive = false
    slotRect = null
    currentFile = null
  })

  ipcMain.handle('mpv:load', (_e, file: string) => {
    currentFile = file
    return mpvController.load(file)
  })
  ipcMain.handle('mpv:play', () => mpvController.play())
  ipcMain.handle('mpv:pause', () => mpvController.pause())
  ipcMain.handle('mpv:toggle', () => mpvController.togglePlay())
  ipcMain.handle('mpv:stop', () => mpvController.stop())
  ipcMain.handle('mpv:seek', (_e, seconds: number, mode?: 'absolute' | 'relative') =>
    mpvController.seek(seconds, mode)
  )
  ipcMain.handle('mpv:volume', (_e, v01: number) => mpvController.setVolume(v01))
  ipcMain.handle('mpv:speed', (_e, rate: number) => mpvController.setSpeed(rate))
  ipcMain.handle('mpv:mute', (_e, mute: boolean) => mpvController.setMute(mute))
  ipcMain.handle('mpv:osd', (_e, text: string, durationMs?: number) =>
    mpvController.showOsd(text, durationMs)
  )
  ipcMain.handle('mpv:screenshot', (_e, filePath: string) =>
    mpvController.screenshotToFile(filePath)
  )
  ipcMain.handle('mpv:status', () => mpvController.getStatus())
  ipcMain.handle('mpv:recent-log', () => mpvController.recentLog)
  ipcMain.handle('mpv:prop', (_e, name: string) => mpvController.getProperty(name))

  // 状态与播放事件转发给所有窗口（播放器窗口消费）
  mpvController.on('status', (status) => {
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send('mpv:status', status)
    }
  })
  mpvController.on('ended', () => {
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send('mpv:ended')
    }
  })
  mpvController.on('process-error', (err: Error) => {
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send('mpv:error', err.message)
    }
  })
  // mpv 诊断日志（vo/gpu 初始化失败等），转发给渲染层排查无画面问题
  mpvController.on('mpv-log', (line: string) => {
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send('mpv:log', line)
    }
  })
}

// 播放器窗口关闭时清理（供 index.ts 调用）
export function disposeMpvHost(): void {
  mpvController.quit()
  host?.close()
  host = null
  control?.close()
  control = null
  fullRect = null
  windowedActive = false
  slotRect = null
  currentFile = null
}
