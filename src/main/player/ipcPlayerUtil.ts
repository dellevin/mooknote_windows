import { app, BrowserWindow, ipcMain, clipboard, shell, dialog } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { mpvConfigDir, mpvConfigFile } from './mpv/mpvBinary'

// 首次创建 mpv.conf 时写入的中文注释模板，只在文件不存在时生成
const MPV_CONF_TEMPLATE = `# mpv 高级配置（MookNote 播放器）
# 完整选项见官方手册：https://mpv.io/manual/master/#options
# 修改后重新播放即可生效；图形界面里的倍速/音量等设置会在运行时覆盖这里的同名项。

# ---- 视频 ----
# hwdec=auto-safe          # 硬件解码（默认已开启，异常时可改为 no）
# video-sync=display-resample
# interpolation=yes        # 平滑补帧（需高刷屏）

# ---- 字幕 ----
# sub-font-size=22
# sub-color=#FFFFFF
# sub-border-color=#000000

# ---- 音频 ----
# volume-max=100
# audio-channels=auto

# ---- 缓存（在线流卡顿可加大） ----
# cache=yes
# demuxer-max-bytes=64MiB
`

// 播放器通用辅助能力：文件位置、剪贴板、截图保存（与具体内核无关）。
export function registerPlayerUtilIpc(): void {
  // 在资源管理器中定位文件
  ipcMain.handle('player-util:show-item', (_e, filePath: string) => {
    if (filePath && fs.existsSync(filePath)) shell.showItemInFolder(filePath)
  })

  // 复制文本到剪贴板
  ipcMain.handle('player-util:copy-text', (_e, text: string) => {
    clipboard.writeText(text ?? '')
  })

  // 保存渲染层 canvas 截出的帧（web 内核）；返回保存路径，取消则 null
  ipcMain.handle(
    'player-util:save-screenshot',
    async (_e, dataUrl: string, defaultName: string): Promise<string | null> => {
      const win = BrowserWindow.getFocusedWindow()
      const baseName = (defaultName || 'screenshot').replace(/[\\/:*?"<>|]/g, '_')
      const result = await dialog.showSaveDialog(win!, {
        title: '保存截图',
        defaultPath: path.join(app.getPath('pictures'), `${baseName}.png`),
        filters: [{ name: 'PNG 图片', extensions: ['png'] }]
      })
      if (result.canceled || !result.filePath) return null
      const base64 = dataUrl.replace(/^data:image\/png;base64,/, '')
      fs.writeFileSync(result.filePath, Buffer.from(base64, 'base64'))
      return result.filePath
    }
  )

  // mpv 截图保存对话框：返回目标路径，由渲染层调 mpv screenshot-to-file
  ipcMain.handle('player-util:pick-screenshot-path', async (_e, defaultName: string): Promise<string | null> => {
    const win = BrowserWindow.getFocusedWindow()
    const baseName = (defaultName || 'screenshot').replace(/[\\/:*?"<>|]/g, '_')
    const result = await dialog.showSaveDialog(win!, {
      title: '保存截图',
      defaultPath: path.join(app.getPath('pictures'), `${baseName}.png`),
      filters: [{ name: 'PNG 图片', extensions: ['png'] }]
    })
    return result.canceled ? null : result.filePath
  })

  // 打开 mpv 高级配置：不存在则初始化模板，并在资源管理器中定位
  ipcMain.handle('player-util:open-mpv-config', async (): Promise<boolean> => {
    const dir = mpvConfigDir()
    const file = mpvConfigFile()
    if (!dir || !file) return false
    fs.mkdirSync(dir, { recursive: true })
    if (!fs.existsSync(file)) fs.writeFileSync(file, MPV_CONF_TEMPLATE, 'utf8')
    shell.showItemInFolder(file)
    return true
  })
}
