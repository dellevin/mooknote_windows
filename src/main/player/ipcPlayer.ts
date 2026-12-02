import fs from 'node:fs'
import path from 'node:path'
import { BrowserWindow, dialog, ipcMain } from 'electron'
import { prefs } from '../prefs'
import { vipMoviePlayInfo, vipSearch, vipTokenCheck } from '../services/onlineSearch'
import { proxyHlsUrl, registerLocalVideo } from './playerServer'
import { closePlayerWindow, focusPlayerWindow, isPlayerOpen, openPlayerWindow, setPlayerWindowClosedHook } from './playerWindow'
import { prepareLocalPlayback, releaseLocalPlayback } from './localMedia'
import {
  clearWatchHistory,
  deleteVodHistory,
  listVodHistory,
  listWatchByVod,
  upsertWatch
} from './history'
import { addFavorite, listFavorites, removeFavorite } from './favorites'
import { findLink, listLinksByVod, removeLink, saveLink } from './links'
import {
  addOnlineMovie,
  batchLinkEpisodes,
  createEpisode,
  listMovieEpisodes,
  markEpisodeWatched,
  searchLibraryMovies
} from './library'
import type {
  PlayerBatchLinkResult,
  PlayerEpisodeLink,
  PlayerFavorite,
  PlayerLibraryInput,
  PlayerMediaItem,
  PlayerOnlineDetail,
  PlayerVodHistory,
  PlayerWatchRecord,
  ProgressEntry
} from '../../shared/types'

const VIDEO_EXTENSIONS = ['mp4', 'm4v', 'mov', 'webm', 'ogv', 'ogg', 'mkv', 'avi', 'flv', 'ts', 'm2ts']
const VIDEO_EXTENSION_SET = new Set(VIDEO_EXTENSIONS.map((extension) => `.${extension}`))

async function collectVideoFiles(directory: string): Promise<string[]> {
  const files: string[] = []
  const entries = await fs.promises.readdir(directory, { withFileTypes: true })
  entries.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
  for (const entry of entries) {
    const entryPath = path.join(directory, entry.name)
    if (entry.isDirectory()) files.push(...await collectVideoFiles(entryPath))
    else if (entry.isFile() && VIDEO_EXTENSION_SET.has(path.extname(entry.name).toLowerCase())) {
      files.push(entryPath)
    }
  }
  return files
}

async function toMediaItem(filePath: string): Promise<PlayerMediaItem> {
  return {
    id: filePath,
    title: path.basename(filePath, path.extname(filePath)),
    subtitle: path.extname(filePath).slice(1).toUpperCase() || '视频',
    url: await registerLocalVideo(filePath),
    kind: 'local'
  }
}

export function registerPlayerIpc(): void {
  setPlayerWindowClosedHook(() => void releaseLocalPlayback())
  ipcMain.handle('player:open', () => {
    openPlayerWindow()
    return true
  })
  ipcMain.handle('player:focus', () => focusPlayerWindow())
  ipcMain.handle('player:is-open', () => isPlayerOpen())
  ipcMain.handle('player:close-window', () => closePlayerWindow())
  ipcMain.handle('player:prepare-local', (_event, filePath: string) => prepareLocalPlayback(filePath))
  ipcMain.handle('player:release-local', () => releaseLocalPlayback())
  ipcMain.handle('player:pick-local', async (event): Promise<PlayerMediaItem[]> => {
    const parent = BrowserWindow.fromWebContents(event.sender)
    const result = await dialog.showOpenDialog(parent!, {
      title: '选择本地视频',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: '视频文件', extensions: VIDEO_EXTENSIONS },
        { name: '所有文件', extensions: ['*'] }
      ]
    })
    return Promise.all((result.canceled ? [] : result.filePaths).map(toMediaItem))
  })
  ipcMain.handle('player:pick-folder', async (event): Promise<PlayerMediaItem[]> => {
    const parent = BrowserWindow.fromWebContents(event.sender)
    const result = await dialog.showOpenDialog(parent!, {
      title: '选择视频文件夹',
      properties: ['openDirectory']
    })
    if (result.canceled || !result.filePaths[0]) return []
    return Promise.all((await collectVideoFiles(result.filePaths[0])).map(toMediaItem))
  })
  ipcMain.handle('player:online-ready', async (): Promise<boolean> => {
    if (prefs.get<boolean>('enhancedSearchEnabled', true) === false) return false
    const token = prefs.get('movieSearchToken', '')
    if (!token) return false
    return (await vipTokenCheck(token, 'movie')).valid
  })
  ipcMain.handle('player:online-search', async (_event, keyword: string, page: number) =>
    vipSearch('movie', keyword, page)
  )
  ipcMain.handle('player:watch-list', (_event, vodId: string): PlayerWatchRecord[] =>
    listWatchByVod(vodId)
  )
  ipcMain.handle(
    'player:watch-save',
    (
      _event,
      vodId: string,
      title: string,
      cover: string,
      sourceName: string,
      episodeName: string,
      position: number,
      duration: number,
      finished: boolean
    ): void => {
      if (!vodId || !sourceName || !episodeName) return
      upsertWatch(vodId, title, cover, sourceName, episodeName, position, duration, finished)
    }
  )
  ipcMain.handle('player:watch-history', (): PlayerVodHistory[] => listVodHistory())
  ipcMain.handle('player:watch-delete-vod', (_event, vodId: string): void => {
    deleteVodHistory(vodId)
  })
  ipcMain.handle('player:watch-clear', (): void => {
    clearWatchHistory()
  })
  ipcMain.handle('player:favorite-list', (): PlayerFavorite[] => listFavorites())
  ipcMain.handle(
    'player:favorite-add',
    (_event, vodId: string, title: string, cover: string): void => {
      if (!vodId) return
      addFavorite(vodId, title, cover)
    }
  )
  ipcMain.handle('player:favorite-remove', (_event, vodId: string): void => {
    removeFavorite(vodId)
  })

  // ---- 主库桥接：一键入库 / 单集关联 ----
  ipcMain.handle(
    'player:lib-add-movie',
    (_event, input: PlayerLibraryInput, mode: 'create' | 'overwrite', targetId?: string) =>
      addOnlineMovie(input, mode, targetId)
  )
  ipcMain.handle('player:lib-search-movies', (_event, keyword: string) =>
    searchLibraryMovies(keyword)
  )
  ipcMain.handle('player:lib-episodes', (_event, movieId: string): ProgressEntry[] =>
    listMovieEpisodes(movieId)
  )
  ipcMain.handle('player:lib-create-episode', (_event, movieId: string, title: string) =>
    createEpisode(movieId, title)
  )
  ipcMain.handle(
    'player:link-batch',
    (
      _event,
      vodId: string,
      sourceName: string,
      movieId: string,
      episodeNames: string[]
    ): PlayerBatchLinkResult => {
      if (!Array.isArray(episodeNames) || !episodeNames.length) {
        return { linked: 0, created: 0, skipped: 0 }
      }
      return batchLinkEpisodes(vodId, sourceName, movieId, episodeNames)
    }
  )
  ipcMain.handle('player:link-list', (_event, vodId: string): PlayerEpisodeLink[] =>
    listLinksByVod(vodId)
  )
  ipcMain.handle(
    'player:link-save',
    (
      _event,
      vodId: string,
      sourceName: string,
      episodeName: string,
      movieId: string,
      episodeId: string
    ): void => {
      if (!vodId || !sourceName || !episodeName || !movieId || !episodeId) return
      saveLink(vodId, sourceName, episodeName, movieId, episodeId)
    }
  )
  ipcMain.handle(
    'player:link-remove',
    (_event, vodId: string, sourceName: string, episodeName: string): void => {
      removeLink(vodId, sourceName, episodeName)
    }
  )
  // 播放达阈值：查关联并把主库对应剧集标记已看
  ipcMain.handle(
    'player:link-mark-watched',
    (_event, vodId: string, sourceName: string, episodeName: string): boolean => {
      const link = findLink(vodId, sourceName, episodeName)
      if (!link) return false
      markEpisodeWatched(link.episodeId)
      return true
    }
  )
  ipcMain.handle('player:online-detail', async (_event, vodId: string): Promise<PlayerOnlineDetail> => {
    const detail = await vipMoviePlayInfo(vodId)
    return {
      title: detail.title,
      info: detail.info,
      sources: await Promise.all(
        detail.sources.map(async (source) => ({
          name: source.name,
          episodes: await Promise.all(
            source.episodes.map(async (episode) => ({
              name: episode.name,
              url: await proxyHlsUrl(episode.url)
            }))
          )
        }))
      )
    }
  })
}
