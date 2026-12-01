import { app, BrowserWindow } from 'electron'
import path from 'node:path'

let playerWin: BrowserWindow | null = null
// 窗口关闭清理钩子（由 ipcMpv 注册，避免 playerWindow → ipcMpv 循环依赖）
let closedHook: (() => void) | null = null

export function setPlayerWindowClosedHook(fn: (() => void) | null): void {
  closedHook = fn
}

function notifyPlayerState(open: boolean): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed() && win !== playerWin) win.webContents.send('player:state-changed', open)
  }
}

export function isPlayerOpen(): boolean {
  return !!playerWin && !playerWin.isDestroyed()
}

export function getPlayerWindow(): BrowserWindow | null {
  return playerWin && !playerWin.isDestroyed() ? playerWin : null
}

export function openPlayerWindow(): BrowserWindow {
  if (playerWin && !playerWin.isDestroyed()) {
    if (playerWin.isMinimized()) playerWin.restore()
    playerWin.show()
    playerWin.focus()
    return playerWin
  }
  playerWin = new BrowserWindow({
    width: 1240,
    height: 800,
    minWidth: 820,
    minHeight: 560,
    titleBarStyle: 'hidden',
    autoHideMenuBar: true,
    title: 'MookNote 播放器',
    backgroundColor: '#f3f3f5',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) void playerWin.loadURL(`${devUrl}#/player`)
  else void playerWin.loadFile(path.join(__dirname, '../renderer/index.html'), { hash: '/player' })
  notifyPlayerState(true)
  const pushMax = (): void => playerWin?.webContents.send('win:max-changed', playerWin.isMaximized())
  playerWin.on('maximize', pushMax)
  playerWin.on('unmaximize', pushMax)
  // 开发态 F12 / Ctrl+Shift+I 打开 DevTools，便于排查 mpv 嵌入等原生问题
  playerWin.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return
    const isDevtoolsKey =
      input.key === 'F12' ||
      (input.control && input.shift && (input.key === 'I' || input.key === 'i'))
    if (isDevtoolsKey && !app.isPackaged) {
      const wc = playerWin?.webContents
      if (!wc) return
      event.preventDefault()
      if (wc.isDevToolsOpened()) wc.closeDevTools()
      else wc.openDevTools({ mode: 'detach' })
    }
  })
  playerWin.on('closed', () => {
    playerWin = null
    closedHook?.()
    notifyPlayerState(false)
  })
  return playerWin
}

export function focusPlayerWindow(): boolean {
  if (!playerWin || playerWin.isDestroyed()) return false
  if (playerWin.isMinimized()) playerWin.restore()
  playerWin.show()
  playerWin.focus()
  return true
}

export function closePlayerWindow(): boolean {
  if (!playerWin || playerWin.isDestroyed()) return false
  playerWin.close()
  return true
}
