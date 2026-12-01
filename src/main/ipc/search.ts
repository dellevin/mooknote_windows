import { BrowserWindow, ipcMain, session } from 'electron'
import {
  tmdbTest,
  tmdbSearch,
  tmdbDetail,
  bgmTest,
  bgmSearch,
  bgmDetail,
  doubanTest,
  doubanSearch,
  doubanDetail,
  downloadRemoteImage,
  vipTokenCheck,
  vipSearch,
  fetchTokenDoc,
  SearchAuthError,
  SearchNetworkError
} from '../services/onlineSearch'
import { writeImageBuffer } from '../services/imageService'
import path from 'node:path'
import type { DoubanMediaType } from '../../shared/types'

const MAX_DOUBAN_IMAGE_JOBS = 3
let activeDoubanImageJobs = 0
const doubanImageQueue: Array<() => void> = []

function enqueueDoubanImage(task: () => Promise<string | null>): Promise<string | null> {
  return new Promise((resolve) => {
    const run = (): void => {
      activeDoubanImageJobs++
      task()
        .then(resolve, () => resolve(null))
        .finally(() => {
          activeDoubanImageJobs--
          doubanImageQueue.shift()?.()
        })
    }
    if (activeDoubanImageJobs < MAX_DOUBAN_IMAGE_JOBS) run()
    else doubanImageQueue.push(run)
  })
}

const DOUBAN_ORIGINS = [
  'https://accounts.douban.com',
  'https://www.douban.com',
  'https://m.douban.com',
  'https://movie.douban.com',
  'https://book.douban.com'
]

async function clearDoubanSession(): Promise<void> {
  const currentSession = session.defaultSession
  const allCookies = await currentSession.cookies.get({})
  const doubanCookies = allCookies.filter((cookie) =>
    (cookie.domain ?? '').replace(/^\./, '').toLowerCase().endsWith('douban.com')
  )

  await Promise.allSettled(
    doubanCookies.map((cookie) => {
      const domain = (cookie.domain ?? 'www.douban.com').replace(/^\./, '')
      const protocol = cookie.secure ? 'https' : 'http'
      return currentSession.cookies.remove(
        `${protocol}://${domain}${cookie.path || '/'}`,
        cookie.name
      )
    })
  )
  await Promise.allSettled(
    DOUBAN_ORIGINS.map((origin) =>
      currentSession.clearStorageData({
        origin,
        storages: ['cookies', 'localstorage', 'indexdb', 'serviceworkers', 'cachestorage']
      })
    )
  )
}

function openDoubanLogin(parent: BrowserWindow | null): Promise<string | null> {
  return new Promise((resolve) => {
    const loginWin = new BrowserWindow({
      width: 520,
      height: 720,
      title: '登录豆瓣',
      ...(parent ? { parent } : {}),
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true
      }
    })
    loginWin.webContents.setUserAgent(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
        '(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
    )

    let settled = false
    let checking = false
    const finish = (value: string | null): void => {
      if (settled) return
      settled = true
      clearInterval(timer)
      resolve(value)
      if (!loginWin.isDestroyed()) loginWin.close()
    }
    const harvest = async (): Promise<void> => {
      if (checking || settled || loginWin.isDestroyed()) return
      checking = true
      try {
        const all = await loginWin.webContents.session.cookies.get({})
        const picked: Record<string, string> = {}
        for (const cookie of all) {
          const domain = (cookie.domain ?? '').replace(/^\./, '').toLowerCase()
          if (
            domain.endsWith('douban.com') &&
            ['dbcl2', 'bid', 'ck'].includes(cookie.name)
          ) {
            picked[cookie.name] = cookie.value
          }
        }
        if (picked.dbcl2) finish(JSON.stringify(picked))
      } finally {
        checking = false
      }
    }

    const timer = setInterval(() => void harvest(), 1000)
    loginWin.webContents.on('did-finish-load', () => void harvest())
    loginWin.on('closed', () => finish(null))
    void loginWin
      .loadURL('https://accounts.douban.com/passport/login')
      .catch(() => finish(null))
  })
}

export function registerSearchIpc(): void {
  // 凭证测试
  ipcMain.handle('search:tmdb-test', (_e, token: string, authType: string, proxy: string) =>
    tmdbTest(token, authType, proxy)
  )
  ipcMain.handle('search:bgm-test', (_e, token: string, proxy: string) =>
    bgmTest(token, proxy)
  )
  ipcMain.handle('search:douban-login', (event) =>
    openDoubanLogin(BrowserWindow.fromWebContents(event.sender))
  )
  ipcMain.handle('search:douban-clear-session', () => clearDoubanSession())
  ipcMain.handle('search:douban-test', (_e, cookies: string, proxy: string) =>
    doubanTest(cookies, proxy)
  )
  ipcMain.handle(
    'search:douban-search',
    (_e, segment: 'mix' | 'book' | 'movie', keyword: string, start: number) =>
      doubanSearch(segment, keyword, start ?? 0)
  )
  ipcMain.handle('search:douban-detail', (_e, type: DoubanMediaType, id: string) =>
    doubanDetail(type, id)
  )
  ipcMain.handle('search:douban-image', (_e, url: string): Promise<string | null> => {
    if (!/^https?:\/\//i.test(url)) return Promise.resolve(null)
    return enqueueDoubanImage(async () => {
      const buf = await downloadRemoteImage(url, 'douban')
      const mime =
        buf[0] === 0x89 && buf[1] === 0x50
          ? 'image/png'
          : buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
              buf.subarray(8, 12).toString('ascii') === 'WEBP'
            ? 'image/webp'
            : buf.subarray(0, 3).toString('ascii') === 'GIF'
              ? 'image/gif'
              : 'image/jpeg'
      return `data:${mime};base64,${buf.toString('base64')}`
    })
  })
  // 增强搜索 Token 校验（VIP 服务）
  ipcMain.handle(
    'search:vip-token-check',
    (_e, token: string, type: 'movie' | 'book') => vipTokenCheck(token, type)
  )
  ipcMain.handle('search:token-doc', () => fetchTokenDoc())

  // 增强搜索（VIP）：kind=movie 影视 / book 书籍
  ipcMain.handle(
    'search:vip-search',
    (_e, kind: 'movie' | 'book', query: string, page: number) =>
      vipSearch(kind, query, page ?? 1)
  )

  // TMDB
  ipcMain.handle('search:tmdb-search', (_e, query: string, page: number) =>
    tmdbSearch(query, page ?? 1)
  )
  ipcMain.handle('search:tmdb-detail', (_e, id: number, mediaType: 'movie' | 'tv') =>
    tmdbDetail(id, mediaType)
  )

  // Bangumi
  ipcMain.handle('search:bgm-search', (_e, query: string, offset: number) =>
    bgmSearch(query, offset ?? 0)
  )
  ipcMain.handle('search:bgm-detail', (_e, id: number) => bgmDetail(id))

  // 远程封面下载到本地沙箱：images/<category>/<entityId>/
  ipcMain.handle(
    'search:download-image',
    async (
      _e,
      url: string,
      source: 'tmdb' | 'bgm' | 'vip' | 'douban',
      category: 'movies' | 'books' | 'games',
      entityId: string
    ): Promise<string | null> => {
      if (!url) return null
      try {
        const buf = await downloadRemoteImage(url, source)
        const ext = path.extname(new URL(url).pathname).toLowerCase() || '.jpg'
        return writeImageBuffer(category, entityId, buf, ext)
      } catch (e) {
        if (e instanceof SearchAuthError || e instanceof SearchNetworkError) return null
        return null
      }
    }
  )
}
