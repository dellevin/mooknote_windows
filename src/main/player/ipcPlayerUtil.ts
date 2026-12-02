import { app, BrowserWindow, ipcMain, clipboard, shell, dialog } from 'electron'
import fs from 'node:fs'
import path from 'node:path'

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


}
