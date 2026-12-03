import { ipcMain } from 'electron'
import { lanSyncService } from '../services/lanSyncService'

export function registerLanSyncIpc(): void {
  ipcMain.handle('lan-sync:status', () => lanSyncService.getStatus())
  ipcMain.handle('lan-sync:set-enabled', (_event, enabled: boolean) =>
    lanSyncService.setEnabled(enabled)
  )
  ipcMain.handle('lan-sync:refresh', () => lanSyncService.refresh())
  ipcMain.handle('lan-sync:add-manual', (_event, target: string) =>
    lanSyncService.addManualPeer(target)
  )
  ipcMain.handle('lan-sync:pair', (_event, peerId: string) =>
    lanSyncService.pair(peerId)
  )
  ipcMain.handle('lan-sync:forget', (_event, peerId: string) =>
    lanSyncService.forget(peerId)
  )
  ipcMain.handle('lan-sync:sync', (_event, peerId: string) =>
    lanSyncService.sync(peerId)
  )
  ipcMain.handle('lan-sync:use-local', (_event, peerId: string) =>
    lanSyncService.useLocal(peerId)
  )
  ipcMain.handle('lan-sync:use-peer', (_event, peerId: string) =>
    lanSyncService.usePeer(peerId)
  )
}
