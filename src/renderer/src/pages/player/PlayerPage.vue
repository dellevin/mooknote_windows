<script setup lang="ts">
import { computed, h, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { NButton, NModal, useDialog, useMessage } from 'naive-ui'
import Hls from 'hls.js'
import type {
  Movie,
  PlayerEpisodeLink,
  PlayerFavorite,
  PlayerLibraryInput,
  PlayerMediaItem,
  PlayerOnlineDetail,
  PlayerVodHistory,
  PlayerWatchRecord,
  ProgressEntry
} from '@shared/types'
import { MOVIE_CATEGORY_LABELS, MOVIE_STATUS_LABELS } from '@shared/types'
import { remoteImg } from '@/utils/image'
import { useInfiniteScroll } from '@/utils/infiniteScroll'

const route = useRoute()
const dialog = useDialog()
const message = useMessage()
const standalone = computed(() => route.meta.bare === true)
const video = ref<HTMLVideoElement | null>(null)
const mpvSlot = ref<HTMLElement | null>(null)
// 本地视频一律走 mpv 内核（全格式/硬解）；mpvAvailable 仅用于缺失时给出明确报错
const mpvAvailable = ref(false)
const mpvBusy = ref(false)
const mpvPaused = ref(false)
const mpvVolume01 = ref(1)
let slotResizeObserver: ResizeObserver | null = null
let mpvStatusOff: (() => void) | null = null
let mpvEndedOff: (() => void) | null = null
let mpvErrorOff: (() => void) | null = null
// 本地视频一律由 mpv 接管；在线流仍走 web 内核（HLS）
const mpvActive = computed(() => activeItem.value?.kind === 'local')
// 居中 OSD 提示（音量/seek/倍速等操作反馈）
const osdText = ref('')
const osdVisible = ref(false)
let osdTimer: ReturnType<typeof setTimeout> | null = null
function showOsd(text: string, duration = 1200): void {
  // mpv 模式下 DOM toast 会被原生视频窗口盖住，改由 mpv 在画面内渲染 OSD
  if (mpvActive.value) {
    void window.mook.mpv.osd(text, duration)
    return
  }
  osdText.value = text
  osdVisible.value = true
  if (osdTimer) clearTimeout(osdTimer)
  osdTimer = setTimeout(() => {
    osdVisible.value = false
  }, duration)
}
// 播放增强：倍速 / 循环 / 静音
const SPEED_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 2]
const playbackRate = ref(1)
const loopMode = ref<'none' | 'one' | 'list'>('none')
const muted = ref(false)
const LOOP_LABELS = { none: '不循环', one: '单曲循环', list: '列表循环' } as const

// 右键菜单
const contextMenu = ref<{ show: boolean; x: number; y: number }>({
  show: false,
  x: 0,
  y: 0
})
function openContextMenu(event: MouseEvent): void {
  if (!activeItem.value) return
  event.preventDefault()
  // 防止菜单超出视口（宽度固定，高度由内容决定，留 12px 边距）
  const menuW = 232
  contextMenu.value = {
    show: true,
    x: Math.min(event.clientX, window.innerWidth - menuW - 12),
    y: Math.min(event.clientY, window.innerHeight - 12)
  }
}
function closeContextMenu(): void {
  contextMenu.value.show = false
}
const localItems = ref<PlayerMediaItem[]>([])
const localThumbnails = ref<Record<string, string>>({})
// 远程在线封面加载失败的条目 id：失败后回退到“影视”占位，避免破图。
const onlineCoverFailed = ref<Set<string>>(new Set())
function onLocalThumbError(id: string): void {
  const next = { ...localThumbnails.value }
  delete next[id]
  localThumbnails.value = next
}
function onOnlineCoverError(id: string): void {
  onlineCoverFailed.value = new Set(onlineCoverFailed.value).add(id)
}
const activeItem = ref<PlayerMediaItem | null>(null)
const onlineReady = ref(false)
const searchText = ref('')
const searching = ref(false)
const importing = ref(false)
const searchResults = ref<Array<{ id: string; title: string; cover: string; subtitle: string; extra: string; remark?: string; blurb?: string }>>([])
const detail = ref<PlayerOnlineDetail | null>(null)
const currentVodId = ref('')
const watchRecords = ref<PlayerWatchRecord[]>([])
const episodeLinks = ref<PlayerEpisodeLink[]>([])
const linkMap = computed(() => {
  const map = new Map<string, PlayerEpisodeLink>()
  for (const link of episodeLinks.value) {
    map.set(`${link.sourceName}||${link.episodeName}`, link)
  }
  return map
})
const watchMap = computed(() => {
  const map = new Map<string, PlayerWatchRecord>()
  for (const record of watchRecords.value) {
    map.set(`${record.sourceName}||${record.episodeName}`, record)
  }
  return map
})
// 当前线路下最近一次未看完的剧集，用于“续播”
const resumeEpisode = computed(() => {
  const source = detail.value?.sources[sourceIndex.value]
  if (!source) return null
  let latest: { name: string; record: PlayerWatchRecord } | null = null
  for (const episode of source.episodes) {
    const record = watchMap.value.get(`${source.name}||${episode.name}`)
    if (!record || record.finished || record.position < 5) continue
    if (!latest || record.updatedAt > latest.record.updatedAt) latest = { name: episode.name, record }
  }
  return latest
})
const sourceIndex = ref(0)
const activeEpisode = ref('')
const panel = ref<'library' | 'online'>('library')
const error = ref('')
const playing = ref(false)
const buffering = ref(false)
const bufferedPercent = ref(0)
const duration = ref(0)
const currentTime = ref(0)
const volume = ref(1)
const showQueue = ref(true)
const hasSearched = ref(false)
const viewMode = ref<'list' | 'card'>('list')
const currentPage = ref(1)
const totalPages = ref(1)
const loadingMore = ref(false)
const sentinel = ref<HTMLElement | null>(null)
const hasMore = computed(() => currentPage.value < totalPages.value)
const showBackTop = ref(false)
const showHistory = ref(false)
const showFavorites = ref(false)
const vodHistory = ref<PlayerVodHistory[]>([])
const favorites = ref<PlayerFavorite[]>([])
const favoriteCoverFailed = ref<Set<string>>(new Set())
function onFavoriteCoverError(id: string): void {
  favoriteCoverFailed.value = new Set(favoriteCoverFailed.value).add(id)
}
const isFavorite = computed(() =>
  favorites.value.some((item) => item.vodId === currentVodId.value)
)
// 已入库到主库的影片 id（同名命中或本次会话刚添加）
const libraryMovieId = ref('')
const addingToLibrary = ref(false)
const inLibrary = computed(() => !!libraryMovieId.value)
const historyCoverFailed = ref<Set<string>>(new Set())
function onHistoryCoverError(id: string): void {
  historyCoverFailed.value = new Set(historyCoverFailed.value).add(id)
}
const introExpanded = ref(false)
const detailCoverFailed = ref(false)
const bodyEl = ref<HTMLElement | null>(null)
let hls: Hls | null = null

const title = computed(() => activeItem.value?.title || detail.value?.title || '播放器')
const episodes = computed(() => detail.value?.sources[sourceIndex.value]?.episodes ?? [])
const progress = computed(() => duration.value > 0 ? currentTime.value / duration.value * 100 : 0)
const showOnlineBuffering = computed(
  () => buffering.value && activeItem.value?.kind === 'online' && !error.value
)
const bodyClass = computed(() => {
  if (panel.value === 'online') return detail.value ? 'mode-online-detail' : 'mode-online-search'
  return showQueue.value ? '' : 'compact'
})
const detailMeta = computed(() => {
  const info = detail.value?.info
  if (!info) return []
  return [
    { label: '年份', value: info.year },
    { label: '地区', value: info.area },
    { label: '类型', value: info.className },
    { label: '导演', value: info.director },
    { label: '主演', value: info.actor },
    { label: '上映', value: info.pubdate }
  ].filter((row) => row.value)
})
const introLong = computed(() => (detail.value?.info.intro.length ?? 0) > 120)

function formatTime(value: number): string {
  if (!Number.isFinite(value)) return '00:00'
  const h = Math.floor(value / 3600)
  const m = Math.floor((value % 3600) / 60)
  const s = Math.floor(value % 60)
  return h > 0
    ? `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    : `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

async function loadUrl(url: string, item?: PlayerMediaItem): Promise<void> {
  await nextTick()
  // 本地文件强制 mpv 内核；在线流走下方 web 内核（HLS）
  if (item?.kind === 'local') {
    if (!mpvAvailable.value) {
      error.value = '本地视频需要 mpv 内核：请将 mpv.exe 放入 resources/mpv/ 后重试'
      return
    }
    await startMpv(item)
    return
  }
  const el = video.value
  if (!el) return
  error.value = ''
  hls?.destroy()
  hls = null
  el.pause()
  el.removeAttribute('src')
  el.load()
  if (item) activeItem.value = item
  buffering.value = activeItem.value?.kind === 'online'
  bufferedPercent.value = 0
  if (/\.m3u8(?:$|\?)/i.test(url) || url.includes('/remote?url=')) {
    if (Hls.isSupported()) {
      hls = new Hls({ enableWorker: true, lowLatencyMode: false })
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (data.fatal) {
          buffering.value = false
          error.value = '视频流加载失败，请尝试其他线路或剧集'
        }
      })
      hls.loadSource(url)
      hls.attachMedia(el)
    } else if (el.canPlayType('application/vnd.apple.mpegurl')) {
      el.src = url
    } else {
      error.value = '当前环境无法播放此 M3U8 视频流'
      return
    }
  } else {
    el.src = url
  }
  try {
    await el.play()
  } catch {
    // 浏览器可能要求用户再次点击播放，不作为加载失败
  }
  el.playbackRate = playbackRate.value
  el.muted = muted.value
}

// ============ mpv 原生内核（本地文件） ============
function slotRect(): { x: number; y: number; width: number; height: number } | null {
  const slot = mpvSlot.value
  if (!slot) return null
  const r = slot.getBoundingClientRect()
  return { x: r.left, y: r.top, width: r.width, height: r.height }
}

function reportSlot(): void {
  if (!mpvActive.value) return
  // 浏览器全屏时宿主已铺满显示器，避免 align 把它拉回占位尺寸
  if (isFullscreen.value) return
  const rect = slotRect()
  if (rect && rect.width > 0 && rect.height > 0) {
    // 窗口模式原生控制窗挂载期间，relocate 同时联动控制窗定位与宿主让高；
    // 未挂载时主进程侧 no-op
    void window.mook.mpv.controlRelocate(rect)
  }
}

async function startMpv(item: PlayerMediaItem): Promise<void> {
  if (mpvBusy.value) return
  mpvBusy.value = true
  error.value = ''
  try {
    activeItem.value = item
    buffering.value = false
    bufferedPercent.value = 0
    await nextTick()
    const rect = slotRect()
    if (!rect) throw new Error('播放区域未就绪')
    // item.id 即本地文件绝对路径（见主进程 toMediaItem）
    await window.mook.mpv.start(item.id, rect)
    // 窗口模式挂载原生控制窗：贴播放区底部，宿主让出控制条高度
    await window.mook.mpv.controlAttach(rect)
    // 同步当前播放偏好
    await Promise.all([
      window.mook.mpv.setSpeed(playbackRate.value),
      window.mook.mpv.setMute(muted.value)
    ])
    playing.value = true
    mpvPaused.value = false
    bindMpvEvents()
    observeSlot()
    // 延迟探测视频流：vid 为 0/null 说明解码/加载失败，能区分无画面的根因
    setTimeout(() => {
      void window.mook.mpv.getProp('vid').then((vid) => {
        if (!vid) {
          error.value = 'mpv 未识别到视频流（可能是编码不支持或文件损坏），请查看控制台 [mpv] 日志'
        }
      })
    }, 1500)
    // 文件加载后重新对齐一次宿主，避免首帧尺寸未就绪导致的偏移
    setTimeout(reportSlot, 300)
  } catch (e) {
    // 带上 mpv 自身诊断，便于定位无画面/解码失败
    let log = ''
    try {
      log = await window.mook.mpv.recentLog()
    } catch {
      /* 进程已退出时忽略 */
    }
    // 本地视频强制 mpv，不回退内置内核（Chromium 不支持 HEVC/rmvb 等，回退只会再报 NotSupportedError）
    error.value = `mpv 播放失败：${String(e)}${log ? `\n${log}` : ''}`
    console.error('[mpv] start failed', e, log)
    await window.mook.mpv.quit().catch(() => undefined)
  } finally {
    mpvBusy.value = false
  }
}

async function stopMpv(): Promise<void> {
  unobserveSlot()
  try {
    await window.mook.mpv.quit()
  } catch {
    /* 进程可能已退出 */
  }
  mpvPaused.value = false
  currentTime.value = 0
  duration.value = 0
}

function bindMpvEvents(): void {
  if (!mpvStatusOff) {
    mpvStatusOff = window.mook.mpv.onStatus((status) => {
      const s = status as {
        position: number
        duration: number
        paused: boolean
        volume: number
      }
      currentTime.value = s.position || 0
      if (s.duration) duration.value = s.duration
      mpvPaused.value = s.paused
      playing.value = !s.paused
      mpvVolume01.value = s.volume / 100
    })
  }
  if (!mpvEndedOff) {
    mpvEndedOff = window.mook.mpv.onEnded(() => {
      playNext()
    })
  }
  if (!mpvErrorOff) {
    mpvErrorOff = window.mook.mpv.onError((msg) => {
      error.value = `mpv：${msg}`
    })
  }
}

function unbindMpvEvents(): void {
  mpvStatusOff?.()
  mpvEndedOff?.()
  mpvErrorOff?.()
  mpvStatusOff = null
  mpvEndedOff = null
  mpvErrorOff = null
}

function observeSlot(): void {
  unobserveSlot()
  if (!mpvSlot.value) return
  slotResizeObserver = new ResizeObserver(() => reportSlot())
  slotResizeObserver.observe(mpvSlot.value)
  window.addEventListener('resize', reportSlot)
}

function unobserveSlot(): void {
  slotResizeObserver?.disconnect()
  slotResizeObserver = null
  window.removeEventListener('resize', reportSlot)
}

// ---- 倍速 ----
function setPlaybackRate(rate: number): void {
  playbackRate.value = rate
  if (mpvActive.value) {
    void window.mook.mpv.setSpeed(rate)
  } else if (video.value) {
    video.value.playbackRate = rate
  }
  showOsd(`${rate}x`, 900)
  closeContextMenu()
}

// ---- 静音 ----
function toggleMute(): void {
  muted.value = !muted.value
  if (mpvActive.value) {
    void window.mook.mpv.setMute(muted.value)
  } else if (video.value) {
    video.value.muted = muted.value
  }
  showOsd(muted.value ? '静音' : '取消静音')
  closeContextMenu()
}

// ---- 循环模式 ----
function cycleLoopMode(): void {
  const order = ['none', 'list', 'one'] as const
  const idx = order.indexOf(loopMode.value)
  loopMode.value = order[(idx + 1) % order.length]
  showOsd(LOOP_LABELS[loopMode.value])
  closeContextMenu()
}

// ---- 截图（双内核） ----
async function captureScreenshot(): Promise<void> {
  if (!activeItem.value) return
  closeContextMenu()
  const stamp = new Date()
    .toISOString()
    .replace(/[:T]/g, '-')
    .slice(0, 19)
  const baseName = `${activeItem.value.title || 'video'}-${stamp}`
  try {
    if (mpvActive.value) {
      const filePath = await window.mook.playerUtil.pickScreenshotPath(baseName)
      if (!filePath) return
      await window.mook.mpv.screenshot(filePath)
      message.success('截图已保存')
    } else if (video.value && video.value.videoWidth > 0) {
      const canvas = document.createElement('canvas')
      canvas.width = video.value.videoWidth
      canvas.height = video.value.videoHeight
      canvas.getContext('2d')?.drawImage(video.value, 0, 0)
      const dataUrl = canvas.toDataURL('image/png')
      const saved = await window.mook.playerUtil.saveScreenshot(dataUrl, baseName)
      if (saved) message.success('截图已保存')
    }
  } catch (e) {
    message.error(`截图失败：${String(e)}`)
  }
}

// 本地文件在资源管理器中定位 / 复制路径（仅本地）
async function showCurrentInFolder(): Promise<void> {
  closeContextMenu()
  if (activeItem.value?.kind === 'local') {
    await window.mook.playerUtil.showItem(activeItem.value.id)
  }
}
async function copyCurrentPath(): Promise<void> {
  closeContextMenu()
  if (activeItem.value?.kind === 'local') {
    await window.mook.playerUtil.copyText(activeItem.value.id)
    message.success('已复制文件路径')
  }
}

async function openMpvConfig(): Promise<void> {
  closeContextMenu()
  const ok = await window.mook.playerUtil.openMpvConfig()
  if (!ok) message.warning('未检测到 mpv 运行时')
}

async function createThumbnail(item: PlayerMediaItem): Promise<void> {
  const probe = document.createElement('video')
  probe.crossOrigin = 'anonymous'
  probe.muted = true
  probe.preload = 'metadata'
  await new Promise<void>((resolve) => {
    let settled = false
    const finish = (): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      probe.removeAttribute('src')
      probe.load()
      resolve()
    }
    const timer = window.setTimeout(finish, 8000)
    probe.onerror = finish
    probe.onloadedmetadata = () => {
      const target = Number.isFinite(probe.duration)
        ? Math.min(3, Math.max(0.1, probe.duration * 0.08))
        : 0.5
      probe.currentTime = target
    }
    probe.onseeked = () => {
      try {
        const canvas = document.createElement('canvas')
        canvas.width = 160
        canvas.height = 90
        const context = canvas.getContext('2d')
        if (context && probe.videoWidth > 0 && probe.videoHeight > 0) {
          const targetRatio = canvas.width / canvas.height
          const sourceRatio = probe.videoWidth / probe.videoHeight
          let sx = 0
          let sy = 0
          let sw = probe.videoWidth
          let sh = probe.videoHeight
          if (sourceRatio > targetRatio) {
            sw = probe.videoHeight * targetRatio
            sx = (probe.videoWidth - sw) / 2
          } else if (sourceRatio < targetRatio) {
            sh = probe.videoWidth / targetRatio
            sy = (probe.videoHeight - sh) / 2
          }
          context.drawImage(probe, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height)
          localThumbnails.value = {
            ...localThumbnails.value,
            [item.id]: canvas.toDataURL('image/jpeg', 0.72)
          }
        }
      } catch {
        // 当前视频无法由 Chromium 解码或截图时保留默认图标
      }
      finish()
    }
    probe.src = item.url
  })
}

async function createThumbnails(items: PlayerMediaItem[]): Promise<void> {
  for (const item of items) await createThumbnail(item)
}

async function addLocalItems(
  picker: () => Promise<PlayerMediaItem[]>,
  replace = false
): Promise<void> {
  if (importing.value) return
  importing.value = true
  error.value = ''
  try {
    const picked = await picker()
    if (!picked.length) return
    if (replace) {
      hls?.destroy()
      hls = null
      const el = video.value
      if (el) {
        el.pause()
        el.removeAttribute('src')
        el.load()
      }
      activeItem.value = null
      activeEpisode.value = ''
      playing.value = false
      buffering.value = false
      bufferedPercent.value = 0
      duration.value = 0
      currentTime.value = 0
      localItems.value = picked
      localThumbnails.value = {}
      void createThumbnails(picked)
    } else {
      const fresh = picked.filter((item) => !localItems.value.some((old) => old.id === item.id))
      localItems.value.push(...fresh)
      void createThumbnails(fresh)
    }
    switchPanel('library')
  } catch (e) {
    error.value = `读取视频失败：${String(e)}`
  } finally {
    importing.value = false
  }
}

function pickLocal(): void {
  void addLocalItems(() => window.mook.player.pickLocal())
}
function pickFolder(): void {
  void addLocalItems(() => window.mook.player.pickFolder(), true)
}

// mpv 原生窗置顶且会盖住 DOM 弹窗：对话框进出期间隐藏视频宿主与原生控制窗，关闭后恢复
function withMpvOverlay<T extends Record<string, unknown>>(options: T): T {
  if (!mpvActive.value) return options
  const prevEnter = options['onAfterEnter'] as (() => void) | undefined
  const prevLeave = options['onAfterLeave'] as (() => void) | undefined
  return {
    ...options,
    onAfterEnter: (): void => {
      prevEnter?.()
      void window.mook.mpv.overlayBegin()
    },
    onAfterLeave: (): void => {
      prevLeave?.()
      void window.mook.mpv.overlayEnd()
    }
  }
}

// 清空本地播放列表并停止播放（仅移除列表，不删除磁盘文件）
function clearList(): void {
  if (!localItems.value.length) return
  dialog.warning(
    withMpvOverlay({
      title: '清空播放列表',
      content: `确定清空当前 ${localItems.value.length} 个视频并停止播放吗？不会删除本地文件。`,
      positiveText: '清空',
      negativeText: '取消',
      onPositiveClick: () => {
        resetVideoElement()
        localItems.value = []
        localThumbnails.value = {}
      }
    })
  )
}

// 从播放列表移除单个视频：仅移除列表项，不删除磁盘文件；
// 移除的是当前播放项时同步停止播放。
function removeFromList(item: PlayerMediaItem): void {
  const isCurrent = activeItem.value?.id === item.id
  localItems.value = localItems.value.filter((v) => v.id !== item.id)
  const thumbs = { ...localThumbnails.value }
  delete thumbs[item.id]
  localThumbnails.value = thumbs
  if (isCurrent) resetVideoElement()
}

async function searchOnline(): Promise<void> {
  const keyword = searchText.value.trim()
  if (!keyword || searching.value) return
  searching.value = true
  error.value = ''
  try {
    const result = await window.mook.player.onlineSearch(keyword, 1)
    // 请求在途时搜索框被清空：丢弃过期响应，避免结果重新冒出来
    if (!searchText.value.trim()) return
    searchResults.value = result.results
    currentPage.value = result.page
    totalPages.value = result.totalPages
    hasSearched.value = true
    // 新一轮搜索重置封面失败标记，让上一轮失败的 id 不影响新结果。
    onlineCoverFailed.value = new Set()
    await nextTick()
    bodyEl.value?.scrollTo({ top: 0 })
  } catch (e) {
    if (!searchText.value.trim()) return
    error.value = `搜索失败：${String(e)}`
    hasSearched.value = true
  } finally {
    searching.value = false
  }
}

async function loadMoreOnline(): Promise<void> {
  if (searching.value || loadingMore.value || !hasMore.value) return
  loadingMore.value = true
  try {
    const result = await window.mook.player.onlineSearch(searchText.value.trim(), currentPage.value + 1)
    if (!hasSearched.value) return
    const known = new Set(searchResults.value.map((item) => item.id))
    searchResults.value.push(...result.results.filter((item) => !known.has(item.id)))
    currentPage.value = result.page
    totalPages.value = result.totalPages
  } catch (e) {
    error.value = `加载更多失败：${String(e)}`
  } finally {
    loadingMore.value = false
  }
}

useInfiniteScroll(sentinel, loadMoreOnline, {
  root: () => bodyEl.value,
  canLoad: () => hasMore.value && !loadingMore.value && !searching.value && !error.value
})

// 清空搜索框：清空结果与分页，回到居中搜索态
function resetSearch(): void {
  searchResults.value = []
  hasSearched.value = false
  currentPage.value = 1
  totalPages.value = 1
  loadingMore.value = false
  error.value = ''
  showBackTop.value = false
  showHistory.value = false
  showFavorites.value = false
  bodyEl.value?.scrollTo({ top: 0 })
}
watch(searchText, (value) => {
  if (!value.trim() && hasSearched.value) resetSearch()
})

function onBodyScroll(): void {
  showBackTop.value = (bodyEl.value?.scrollTop ?? 0) > 400
}
function backToTop(): void {
  bodyEl.value?.scrollTo({ top: 0, behavior: 'smooth' })
}

// ---- 观看历史管理（独立 player.db） ----
async function openHistory(): Promise<void> {
  try {
    vodHistory.value = await window.mook.player.watchHistory()
    showHistory.value = true
    showFavorites.value = false
    await nextTick()
    bodyEl.value?.scrollTo({ top: 0 })
  } catch (e) {
    error.value = `观看历史加载失败：${String(e)}`
  }
}

function closeHistory(): void {
  showHistory.value = false
}

async function openHistoryVod(vodId: string): Promise<void> {
  showHistory.value = false
  await openOnline(vodId)
}

function removeHistoryVod(item: PlayerVodHistory): void {
  dialog.warning(
    withMpvOverlay({
      title: '删除观看记录',
      content: `确定删除《${item.title}》的全部观看记录吗？`,
      positiveText: '删除',
      negativeText: '取消',
      onPositiveClick: async () => {
        await window.mook.player.watchDeleteVod(item.vodId)
        vodHistory.value = vodHistory.value.filter((v) => v.vodId !== item.vodId)
        if (currentVodId.value === item.vodId) {
          watchRecords.value = []
          activeEpisode.value = ''
        }
      }
    })
  )
}

function clearAllHistory(): void {
  if (!vodHistory.value.length) return
  dialog.warning(
    withMpvOverlay({
      title: '清空观看历史',
      content: `确定清空全部 ${vodHistory.value.length} 部影视的观看记录吗？此操作不可恢复。`,
      positiveText: '清空',
      negativeText: '取消',
      onPositiveClick: async () => {
        await window.mook.player.watchClear()
        vodHistory.value = []
        watchRecords.value = []
      }
    })
  )
}

function historyPercent(item: PlayerVodHistory): number {
  if (item.lastFinished) return 100
  if (!item.lastDuration) return 0
  return Math.min(100, Math.round((item.lastPosition / item.lastDuration) * 100))
}

// ---- 收藏（独立 player.db） ----
async function openFavorites(): Promise<void> {
  try {
    favorites.value = await window.mook.player.favoriteList()
    showFavorites.value = true
    showHistory.value = false
    await nextTick()
    bodyEl.value?.scrollTo({ top: 0 })
  } catch (e) {
    error.value = `收藏加载失败：${String(e)}`
  }
}

async function openFavoriteVod(vodId: string): Promise<void> {
  showFavorites.value = false
  await openOnline(vodId)
}

async function toggleFavorite(): Promise<void> {
  if (!detail.value || !currentVodId.value) return
  const vodId = currentVodId.value
  if (isFavorite.value) {
    await window.mook.player.favoriteRemove(vodId)
    favorites.value = favorites.value.filter((item) => item.vodId !== vodId)
  } else {
    await window.mook.player.favoriteAdd(vodId, detail.value.title, detail.value.info.cover)
    favorites.value = [
      {
        vodId,
        title: detail.value.title,
        cover: detail.value.info.cover,
        createdAt: new Date().toISOString()
      },
      ...favorites.value
    ]
  }
}

async function removeFavoriteVod(item: PlayerFavorite): Promise<void> {
  await window.mook.player.favoriteRemove(item.vodId)
  favorites.value = favorites.value.filter((v) => v.vodId !== item.vodId)
}

// ---- 主库桥接：一键入库 / 单集关联 ----
function buildLibraryInput(): PlayerLibraryInput | null {
  if (!detail.value || !currentVodId.value) return null
  const info = detail.value.info
  return {
    vodId: currentVodId.value,
    title: detail.value.title,
    cover: info.cover,
    year: info.year,
    directors: info.director,
    actors: info.actor,
    genres: info.className,
    pubdate: info.pubdate,
    durationText: info.duration,
    rating: info.rating,
    summary: info.intro
  }
}

async function refreshLibraryState(): Promise<void> {
  if (!detail.value) return
  const matches = await window.mook.player.libSearchMovies(detail.value.title)
  const exact = matches.find((m) => m.title === detail.value?.title)
  libraryMovieId.value = exact?.id ?? ''
}

async function addToLibrary(): Promise<void> {
  const input = buildLibraryInput()
  if (!input || addingToLibrary.value) return
  addingToLibrary.value = true
  try {
    const result = await window.mook.player.libAddMovie(input, 'create')
    if (result.movieId) {
      libraryMovieId.value = result.movieId
      return
    }
    // 重名：让用户选择覆盖哪条，或仍然新增
    const d = dialog.create(
      withMpvOverlay({
        title: '发现同名影片',
        content: `片库中已有 ${result.duplicates.length} 部名为「${input.title}」的影片。覆盖会用在线资料更新所选影片并保留其观看状态，也可以新增为独立条目。`,
        showIcon: false,
        style: { maxWidth: '460px' },
        action: () =>
          h('div', { style: 'display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end' }, [
            h(
              NButton,
              { onClick: () => d.destroy() },
              { default: () => '取消' }
            ),
            h(
              NButton,
              {
                type: 'primary',
                onClick: () => {
                  void window.mook.player
                    .libAddMovie(input, 'create')
                    .then((r: { movieId: string }) => {
                      libraryMovieId.value = r.movieId
                      d.destroy()
                    })
                }
              },
              { default: () => '仍然新增' }
            ),
            ...result.duplicates.map((m) =>
              h(
                NButton,
                {
                  type: 'error',
                  ghost: true,
                  onClick: () => {
                    void window.mook.player
                      .libAddMovie(input, 'overwrite', m.id)
                      .then((r: { movieId: string }) => {
                        libraryMovieId.value = r.movieId
                        d.destroy()
                      })
                  }
                },
                { default: () => `覆盖：${m.title}（${MOVIE_STATUS_LABELS[m.status]}）` }
              )
            )
          ])
      })
    )
  } catch (e) {
    error.value = `添加到片库失败：${String(e)}`
  } finally {
    addingToLibrary.value = false
  }
}

// 关联弹窗状态：single=单集关联，batch=一键关联整条线路
const linkModalShow = ref(false)
const linkModalMode = ref<'single' | 'batch'>('single')
const linkEpisodeName = ref('')
const linkKeyword = ref('')
const linkSearchResults = ref<Movie[]>([])
const linkSelectedMovie = ref<Movie | null>(null)
const linkEpisodes = ref<ProgressEntry[]>([])
const linkSaving = ref(false)

function openLinkModal(episodeName: string): void {
  linkModalMode.value = 'single'
  linkEpisodeName.value = episodeName
  linkKeyword.value = detail.value?.title ?? ''
  linkSelectedMovie.value = null
  linkEpisodes.value = []
  linkModalShow.value = true
  void runLinkSearch()
}

function openBatchLinkModal(): void {
  linkModalMode.value = 'batch'
  linkEpisodeName.value = ''
  linkKeyword.value = detail.value?.title ?? ''
  linkSelectedMovie.value = null
  linkEpisodes.value = []
  linkModalShow.value = true
  void runLinkSearch()
}

function onLinkModalShowChange(show: boolean): void {
  linkModalShow.value = show
}

// 弹窗打开期间该集的当前关联
const currentLinkInModal = computed(() => {
  if (!linkModalShow.value) return undefined
  return linkMap.value.get(watchKeyOf(currentSourceName(), linkEpisodeName.value))
})

async function unlinkFromModal(): Promise<void> {
  await unlinkEpisode(linkEpisodeName.value)
}

async function runLinkSearch(): Promise<void> {
  const keyword = linkKeyword.value.trim()
  if (!keyword) {
    linkSearchResults.value = []
    return
  }
  linkSearchResults.value = await window.mook.player.libSearchMovies(keyword)
}

async function selectLinkMovie(movie: Movie): Promise<void> {
  linkSelectedMovie.value = movie
  linkEpisodes.value = await window.mook.player.libEpisodes(movie.id)
}

async function confirmLink(episodeId: string): Promise<void> {
  if (!linkSelectedMovie.value || linkSaving.value) return
  linkSaving.value = true
  try {
    await window.mook.player.linkSave(
      currentVodId.value,
      currentSourceName(),
      linkEpisodeName.value,
      linkSelectedMovie.value.id,
      episodeId
    )
    episodeLinks.value = await window.mook.player.linkList(currentVodId.value)
    // 若该在线集已达看完阈值，立即把主库剧集同步为已观看
    const record = episodeProgress(linkEpisodeName.value)
    if (record?.finished) {
      await window.mook.player.linkMarkWatched(
        currentVodId.value,
        currentSourceName(),
        linkEpisodeName.value
      )
    }
    linkModalShow.value = false
  } finally {
    linkSaving.value = false
  }
}

async function createAndLinkEpisode(): Promise<void> {
  if (!linkSelectedMovie.value || linkSaving.value) return
  linkSaving.value = true
  try {
    const entry = await window.mook.player.libCreateEpisode(
      linkSelectedMovie.value.id,
      linkEpisodeName.value
    )
    await confirmLink(entry.id)
  } finally {
    linkSaving.value = false
  }
}

// 一键关联当前线路的全部集数：已有关联跳过，主库缺集自动新建
async function batchLinkAll(): Promise<void> {
  const movie = linkSelectedMovie.value
  if (!movie || linkSaving.value) return
  const names = episodes.value.map((ep) => ep.name)
  if (!names.length) return
  linkSaving.value = true
  try {
    const result = await window.mook.player.linkBatch(
      currentVodId.value,
      currentSourceName(),
      movie.id,
      names
    )
    episodeLinks.value = await window.mook.player.linkList(currentVodId.value)
    // 已达看完阈值的集，批量关联后立即同步主库已观看状态
    await Promise.all(
      names.map((name) => {
        const record = episodeProgress(name)
        return record?.finished
          ? window.mook.player.linkMarkWatched(currentVodId.value, currentSourceName(), name)
          : Promise.resolve(false)
      })
    )
    message.success(
      `关联完成：${result.linked} 集匹配已有剧集，${result.created} 集自动新建` +
        (result.skipped ? `，${result.skipped} 集已有关联` : '')
    )
    linkEpisodes.value = await window.mook.player.libEpisodes(movie.id)
    if (linkModalMode.value === 'batch') linkModalShow.value = false
  } finally {
    linkSaving.value = false
  }
}

async function unlinkEpisode(name: string): Promise<void> {
  await window.mook.player.linkRemove(currentVodId.value, currentSourceName(), name)
  episodeLinks.value = await window.mook.player.linkList(currentVodId.value)
}

function formatHistoryTime(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const now = new Date()
  const p = (n: number): string => String(n).padStart(2, '0')
  const hm = `${p(d.getHours())}:${p(d.getMinutes())}`
  if (d.toDateString() === now.toDateString()) return `今天 ${hm}`
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  if (d.toDateString() === yesterday.toDateString()) return `昨天 ${hm}`
  if (d.getFullYear() === now.getFullYear()) return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${hm}`
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

async function openOnline(id: string): Promise<void> {
  stopOnlinePlayback()
  error.value = ''
  try {
    const [detailData, records, favs, links] = await Promise.all([
      window.mook.player.onlineDetail(id),
      window.mook.player.watchList(id),
      window.mook.player.favoriteList(),
      window.mook.player.linkList(id)
    ])
    detail.value = detailData
    currentVodId.value = id
    watchRecords.value = records
    favorites.value = favs
    episodeLinks.value = links
    markedWatchedKeys.clear()
    libraryMovieId.value = ''
    sourceIndex.value = 0
    activeEpisode.value = ''
    introExpanded.value = false
    detailCoverFailed.value = false
    if (!detail.value.sources.length) error.value = '该影视暂时没有可播放线路'
    await nextTick()
    bodyEl.value?.scrollTo({ top: 0 })
    // 后台判断是否已在主库（同名即视为已入库），用于按钮状态
    void refreshLibraryState()
  } catch (e) {
    error.value = `播放信息加载失败：${String(e)}`
  }
}

const WATCH_FINISH_RATIO = 0.9
// 已同步到主库剧集的关联，避免每次保存都重复打 IPC
const markedWatchedKeys = new Set<string>()
let lastWatchSaveAt = 0
function currentSourceName(): string {
  return detail.value?.sources[sourceIndex.value]?.name ?? ''
}

// 落盘当前在线剧集进度；throttle=false 时立即保存（切集/暂停/离开）
function saveProgress(throttle = true): void {
  const el = video.value
  if (!el || activeItem.value?.kind !== 'online' || !currentVodId.value || !activeEpisode.value) return
  const position = el.currentTime || 0
  const total = Number.isFinite(el.duration) ? el.duration : 0
  if (!Number.isFinite(position) || position <= 0) return
  const now = Date.now()
  if (throttle && now - lastWatchSaveAt < 5000) return
  lastWatchSaveAt = now
  const finished = total > 0 && position / total >= WATCH_FINISH_RATIO
  const vodId = currentVodId.value
  const sourceName = currentSourceName()
  const episodeName = activeEpisode.value
  void window.mook.player
    .watchSave(
      vodId,
      detail.value?.title ?? '',
      detail.value?.info.cover ?? '',
      sourceName,
      episodeName,
      position,
      total,
      finished
    )
    .then(() => {
      // 强制保存后刷新记录，让剧集按钮的进度/看完状态即时更新
      if (!throttle) void refreshWatchMap()
    })
  // 达 90%：若该集已关联主库剧集，自动标记主库那边为已观看（每集只同步一次）
  if (finished) {
    const key = `${vodId}||${sourceName}||${episodeName}`
    if (!markedWatchedKeys.has(key)) {
      markedWatchedKeys.add(key)
      void window.mook.player.linkMarkWatched(vodId, sourceName, episodeName)
    }
  }
}

async function refreshWatchMap(): Promise<void> {
  if (!currentVodId.value) return
  watchRecords.value = await window.mook.player.watchList(currentVodId.value)
}

function watchKeyOf(sourceName: string, episodeName: string): string {
  return `${sourceName}||${episodeName}`
}

function episodeLink(name: string): PlayerEpisodeLink | undefined {
  return linkMap.value.get(watchKeyOf(currentSourceName(), name))
}

function episodeProgress(name: string): PlayerWatchRecord | undefined {
  return watchMap.value.get(watchKeyOf(currentSourceName(), name))
}

function episodePercent(record: PlayerWatchRecord): number {
  if (!record.duration) return record.finished ? 100 : 0
  return Math.min(100, Math.round((record.position / record.duration) * 100))
}

function isEpisodeFinished(name: string): boolean {
  return episodeProgress(name)?.finished === true
}

function episodeProgressWidth(name: string): number {
  const record = episodeProgress(name)
  return record ? episodePercent(record) : 0
}

function episodeTitle(name: string): string {
  const record = episodeProgress(name)
  const link = episodeLink(name)
  const suffix = link ? ' · 已关联片库' : ''
  if (!record) return `${name}${suffix}`
  if (record.finished) return `${name} · 已看完${suffix}`
  return `${name} · 看到 ${formatTime(record.position)}（${episodePercent(record)}%）${suffix}`
}

function playResume(): void {
  if (!resumeEpisode.value) return
  const episode = episodes.value.find((item) => item.name === resumeEpisode.value?.name)
  if (episode) void playEpisode(episode.name, episode.url)
}

// 视频元素级复位：停流、卸载源、清播放状态（本地/在线共用的 <video>）
function resetVideoElement(): void {
  if (mpvActive.value) void stopMpv()
  hls?.destroy()
  hls = null
  const el = video.value
  if (el) {
    el.pause()
    el.removeAttribute('src')
    el.load()
  }
  activeItem.value = null
  activeEpisode.value = ''
  playing.value = false
  buffering.value = false
  bufferedPercent.value = 0
  duration.value = 0
  currentTime.value = 0
  error.value = ''
}

// 停止在线流并复位播放器（本地视频不受影响）；视频元素与本地模式共用，
// 离开在线详情时不停止的话，切回本地播放仍会听到在线影视的声音。
function stopOnlinePlayback(): void {
  if (activeItem.value?.kind !== 'online') return
  saveProgress(false)
  resetVideoElement()
  currentVodId.value = ''
  watchRecords.value = []
  episodeLinks.value = []
  libraryMovieId.value = ''
  linkModalShow.value = false
}

function switchPanel(next: 'library' | 'online'): void {
  if (next === panel.value) return
  if (next === 'library') {
    stopOnlinePlayback()
  } else if (activeItem.value?.kind === 'local') {
    // 切到在线影视前停掉本地 mpv：独立原生宿主窗口不会随 panel 切换自动消失，必须显式关闭
    resetVideoElement()
  }
  panel.value = next
}

function backToResults(): void {
  stopOnlinePlayback()
  detail.value = null
  showFavorites.value = false
  showHistory.value = false
  bodyEl.value?.scrollTo({ top: 0 })
}

function selectSource(index: number): void {
  if (index === sourceIndex.value) return
  saveProgress(false)
  sourceIndex.value = index
  activeEpisode.value = ''
}

async function playEpisode(name: string, url: string): Promise<void> {
  // 切集前先把上一集进度落盘
  saveProgress(false)
  const sourceName = currentSourceName()
  activeEpisode.value = name
  activeItem.value = { id: url, title: detail.value?.title || name, subtitle: name, url, kind: 'online' }
  await loadUrl(url)
  // 恢复上次进度：未看完且进度超过 5 秒时自动续播
  const record = watchMap.value.get(watchKeyOf(sourceName, name))
  if (record && !record.finished && record.position > 5) {
    const el = video.value
    if (!el) return
    const resume = (): void => {
      if (Number.isFinite(el.duration) && record.position < el.duration - 2) {
        el.currentTime = record.position
      }
    }
    if (el.readyState >= 1) resume()
    else el.addEventListener('loadedmetadata', resume, { once: true })
  }
}

function onTimeUpdate(): void {
  const el = video.value
  if (!el) return
  currentTime.value = el.currentTime || 0
  saveProgress()
}

function onPause(): void {
  playing.value = false
  controlsHidden.value = false
  if (hideControlsTimer) {
    clearTimeout(hideControlsTimer)
    hideControlsTimer = null
  }
  saveProgress(false)
}

// 跳到未缓冲区域时 timeupdate 会停顿到加载完成，seeking 在跳转发起时立即触发，
// 借此让进度条/时间立刻跳到点击位置，缓冲结束后自动续播。
function onSeeking(): void {
  const el = video.value
  if (!el) return
  currentTime.value = el.currentTime || 0
}

function updateBufferedProgress(): void {
  const el = video.value
  if (!el || !Number.isFinite(el.duration) || el.duration <= 0 || el.buffered.length === 0) {
    bufferedPercent.value = 0
    return
  }
  const end = el.buffered.end(el.buffered.length - 1)
  bufferedPercent.value = Math.min(100, Math.max(0, end / el.duration * 100))
}
function startBuffering(): void {
  if (activeItem.value?.kind === 'online') buffering.value = true
}
function finishBuffering(): void {
  buffering.value = false
  updateBufferedProgress()
}
function handleVideoError(): void {
  buffering.value = false
  error.value = '该视频的封装或编码暂不受当前播放器支持'
}

function togglePlay(): void {
  if (mpvActive.value) {
    void window.mook.mpv.toggle()
    return
  }
  const el = video.value
  if (!el) return
  if (el.paused) {
    // 无支持源（本地 mkv/hevc 等 Chromium 解不了的格式）时 play() 会 reject NotSupportedError，
    // 不能让它变成 uncaught；具体提示由 video 的 error 事件 → handleVideoError 负责
    el.play().catch(() => {
      /* 忽略：不支持的源已由 handleVideoError 提示 */
    })
  } else el.pause()
}
// play/pause 事件回调：同步状态并驱动全屏控件自动隐藏
function onVideoPlay(): void {
  playing.value = true
  scheduleHideControls()
}
function playPrevious(): void {
  if (!activeItem.value) return
  if (activeItem.value.kind === 'local') {
    const index = localItems.value.findIndex((item) => item.id === activeItem.value?.id)
    const previous = localItems.value[index - 1]
    if (previous) void loadUrl(previous.url, previous)
    return
  }
  const index = episodes.value.findIndex((episode) => episode.url === activeItem.value?.url)
  const previous = episodes.value[index - 1]
  if (previous) void playEpisode(previous.name, previous.url)
}
function replayCurrent(): void {
  const current = activeItem.value
  if (!current) return
  if (current.kind === 'local') void loadUrl(current.url, current)
  else void playEpisode(current.subtitle || current.title, current.url)
}
function playNext(): void {
  if (!activeItem.value) return
  // 单曲循环：直接重播当前
  if (loopMode.value === 'one') {
    replayCurrent()
    return
  }
  if (activeItem.value.kind === 'local') {
    const index = localItems.value.findIndex((item) => item.id === activeItem.value?.id)
    const next = localItems.value[index + 1]
    if (next) void loadUrl(next.url, next)
    else if (loopMode.value === 'list' && localItems.value[0]) {
      const first = localItems.value[0]
      void loadUrl(first.url, first)
    }
    // none 且到末尾：自然停止
    return
  }
  const index = episodes.value.findIndex((episode) => episode.url === activeItem.value?.url)
  const next = episodes.value[index + 1]
  if (next) void playEpisode(next.name, next.url)
  else if (loopMode.value === 'list' && episodes.value[0]) {
    const first = episodes.value[0]
    void playEpisode(first.name, first.url)
  }
}
function onPlayerKeydown(event: KeyboardEvent): void {
  if (event.code === 'Escape' && contextMenu.value.show) {
    closeContextMenu()
    return
  }
  const target = event.target as HTMLElement | null
  if (target?.matches('input, textarea, select, button, [contenteditable="true"], [contenteditable=""]')) return
  if (target?.isContentEditable) return
  if (!activeItem.value) return
  if (event.code === 'Space') {
    event.preventDefault()
    togglePlay()
  } else if (event.code === 'ArrowLeft') {
    event.preventDefault()
    if (mpvActive.value) {
      void window.mook.mpv.seek(-5, 'relative')
      currentTime.value = Math.max(0, currentTime.value - 5)
    } else if (video.value) {
      video.value.currentTime = Math.max(0, video.value.currentTime - 5)
      currentTime.value = video.value.currentTime
    }
    showOsd(formatTime(currentTime.value))
  } else if (event.code === 'ArrowRight') {
    event.preventDefault()
    if (mpvActive.value) {
      void window.mook.mpv.seek(5, 'relative')
      currentTime.value = Math.min(duration.value || 0, currentTime.value + 5)
    } else if (video.value) {
      video.value.currentTime = Math.min(video.value.duration || 0, video.value.currentTime + 5)
      currentTime.value = video.value.currentTime
    }
    showOsd(formatTime(currentTime.value))
  }
}
function seek(event: Event): void {
  if (!activeItem.value) return
  const ratio = Number((event.target as HTMLInputElement).value) / 100
  const target = duration.value * ratio
  if (mpvActive.value) {
    // mpv 侧 seek() 内部自动驱动缓冲动画与收敛，无需渲染层参与
    void window.mook.mpv.seek(target, 'absolute')
    currentTime.value = target
  } else {
    const el = video.value
    if (!el) return
    el.currentTime = target
  }
  showOsd(formatTime(target))
}
function setVolume(event: Event): void {
  const value = Number((event.target as HTMLInputElement).value)
  volume.value = value
  if (mpvActive.value) void window.mook.mpv.setVolume(value)
  else if (video.value) video.value.volume = value
  if (value === 0) showOsd('静音')
  else showOsd(`音量 ${Math.round(value * 100)}%`)
}

// ---- 全屏：对舞台容器请求，自定义控件才能一起进入全屏 ----
const stageWrap = ref<HTMLElement | null>(null)
const isFullscreen = ref(false)
const controlsHidden = ref(false)
let hideControlsTimer: ReturnType<typeof setTimeout> | null = null
// 全屏原生控制窗回传事件的解绑句柄
let controlMouseMoveOff: (() => void) | null = null
let controlExitFsOff: (() => void) | null = null
let controlPrevOff: (() => void) | null = null
let controlNextOff: (() => void) | null = null
// mpv（本地播放）的控制条由原生控制窗承载：窗口模式贴播放区底部，全屏时贴整窗底部，
// DOM 控制条会被原生视频窗口盖住，故 mpv 激活时始终隐藏
const showDomControls = computed(() => !mpvActive.value)

function fullscreen(): void {
  if (!stageWrap.value) return
  if (document.fullscreenElement) {
    void document.exitFullscreen()
  } else {
    void stageWrap.value.requestFullscreen()
  }
}

function onFullscreenChange(): void {
  isFullscreen.value = document.fullscreenElement === stageWrap.value
  controlsHidden.value = false
  if (!isFullscreen.value && hideControlsTimer) {
    clearTimeout(hideControlsTimer)
    hideControlsTimer = null
  } else {
    scheduleHideControls()
  }
  // 全屏 mpv：挂载/卸载原生控制窗；视频宿主让位由主进程按控制窗高度联动
  if (mpvActive.value) {
    void nextTick().then(() => {
      const rect = slotRect()
      if (!rect) return
      if (isFullscreen.value) void window.mook.mpv.controlEnter(rect)
      else void window.mook.mpv.controlExit(rect)
    })
  }
}

// 全屏 mpv：控制条自动隐藏/唤回同步给原生控制窗（非全屏或 web 内核时控制窗不存在，跳过）
watch(controlsHidden, (hidden) => {
  if (mpvActive.value && isFullscreen.value) void window.mook.mpv.controlVisibility(hidden)
})

// 全屏播放中鼠标静止 2.5s 自动隐藏控件，移动/点击唤回
function scheduleHideControls(): void {
  if (hideControlsTimer) clearTimeout(hideControlsTimer)
  if (!isFullscreen.value || !playing.value) {
    controlsHidden.value = false
    return
  }
  hideControlsTimer = setTimeout(() => {
    controlsHidden.value = true
  }, 2500)
}

function onStageMouseMove(): void {
  controlsHidden.value = false
  scheduleHideControls()
}

function onStageMouseLeave(): void {
  if (isFullscreen.value && playing.value) controlsHidden.value = true
}

function minimizeWindow(): void {
  window.mook.window.minimize()
}
function toggleMaximizeWindow(): void {
  window.mook.window.toggleMaximize()
}
function closeWindow(): void {
  window.mook.window.close()
}

onMounted(() => {
  // 先注册再 await：保证卸载路径一定能 removeEventListener，避免在线探测未返回时泄漏监听。
  window.addEventListener('keydown', onPlayerKeydown)
  document.addEventListener('fullscreenchange', onFullscreenChange)
  void window.mook.player
    .onlineReady()
    .catch(() => false)
    .then((ready) => {
      onlineReady.value = ready
    })
  void window.mook.mpv
    .available()
    .then((r) => {
      mpvAvailable.value = r.available
      if (!r.available && r.hint) console.warn('[mpv]', r.hint)
    })
    .catch(() => {
      mpvAvailable.value = false
    })
  // 订阅 mpv 诊断日志，无画面/解码失败时可在 DevTools 控制台排查
  window.mook.mpv.onLog((line) => console.warn('[mpv]', line))
  // 全屏原生控制窗回传：鼠标活动保持唤回、退出全屏、上一项/下一项
  controlMouseMoveOff = window.mook.mpv.onControlMouseMove(() => onStageMouseMove())
  controlExitFsOff = window.mook.mpv.onControlExitFullscreen(() => fullscreen())
  controlPrevOff = window.mook.mpv.onControlPrev(() => playPrevious())
  controlNextOff = window.mook.mpv.onControlNext(() => playNext())
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onPlayerKeydown)
  document.removeEventListener('fullscreenchange', onFullscreenChange)
  controlMouseMoveOff?.()
  controlExitFsOff?.()
  controlPrevOff?.()
  controlNextOff?.()
  if (hideControlsTimer) clearTimeout(hideControlsTimer)
  if (osdTimer) clearTimeout(osdTimer)
  closeContextMenu()
  unobserveSlot()
  unbindMpvEvents()
  void stopMpv()
  saveProgress(false)
  hls?.destroy()
  const el = video.value
  if (el) {
    el.pause()
    el.removeAttribute('src')
    el.load()
  }
})
</script>

<template>
  <div class="player-page" :class="{ standalone, compact: !showQueue }">
    <header v-if="standalone" class="player-titlebar">
      <div class="window-title">MookNote 播放器</div>
      <div class="title-drag"></div>
      <div class="window-actions">
        <button title="最小化" @click="minimizeWindow">—</button>
        <button title="最大化/还原" @click="toggleMaximizeWindow">□</button>
        <button class="close" title="关闭" @click="closeWindow">×</button>
      </div>
    </header>

    <div class="player-shell">
      <header class="player-toolbar">
        <div class="toolbar-title">
          <h1>播放器</h1>
          <span>{{ activeItem ? `${title} · ${activeEpisode || activeItem.subtitle}` : '播放本地视频或在线剧集' }}</span>
        </div>
        <div class="mode-tabs">
          <button :class="{ active: panel === 'library' }" @click="switchPanel('library')">本地播放</button>
          <button v-if="onlineReady" :class="{ active: panel === 'online' }" @click="switchPanel('online')">在线影视</button>
        </div>
        <div v-if="panel === 'library'" class="toolbar-actions">
          <button class="plain-btn" :disabled="importing" @click="pickFolder">
            <svg viewBox="0 0 24 24"><path d="M3 6h6l2 2h10v10H3z" /></svg>
            选择文件夹
          </button>
          <button class="primary-btn" :disabled="importing" @click="pickLocal">
            <svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14" /></svg>
            {{ importing ? '正在读取…' : '选择视频' }}
          </button>
        </div>
      </header>

      <div ref="bodyEl" class="player-body" :class="bodyClass" @scroll="onBodyScroll">
        <main
          ref="stageWrap"
          class="stage-wrap"
          :class="{ 'is-fullscreen': isFullscreen, 'controls-hidden': controlsHidden }"
          @mousemove="onStageMouseMove"
          @mouseleave="onStageMouseLeave"
          @contextmenu="openContextMenu"
        >
          <div class="stage">
            <video
              v-show="!mpvActive"
              ref="video"
              playsinline
              @click="togglePlay"
              @dblclick="fullscreen"
              @ended="playNext"
              @play="onVideoPlay"
              @playing="finishBuffering"
              @canplay="finishBuffering"
              @waiting="startBuffering"
              @stalled="startBuffering"
              @progress="updateBufferedProgress"
              @pause="onPause"
              @timeupdate="onTimeUpdate"
              @seeking="onSeeking"
              @durationchange="duration = video?.duration || 0; updateBufferedProgress()"
              @error="handleVideoError"
            ></video>
            <!-- mpv 宿主占位：原生子窗口按此区域对齐，本身不渲染内容；
                 宿主窗口鼠标穿透，点击/双击事件落到此 div -->
            <div
              v-if="mpvActive"
              ref="mpvSlot"
              class="mpv-slot"
              @click="togglePlay"
              @dblclick="fullscreen"
            ></div>
            <div v-if="mpvActive" class="mpv-badge">
              <span>mpv</span>
            </div>
            <div v-if="showOnlineBuffering" class="buffering-indicator" aria-live="polite">
              <span class="buffering-spinner"></span>
              <span>正在缓冲{{ bufferedPercent > 0 ? ` ${Math.round(bufferedPercent)}%` : '…' }}</span>
            </div>
            <div v-if="!activeItem && panel === 'library'" class="welcome">
              <h2>选择一个视频开始播放</h2>
              <p>可以选择单个视频，也可以载入整个文件夹</p>
              <div class="welcome-actions">
                <button @click="pickFolder">选择文件夹</button>
                <button class="primary-btn" @click="pickLocal">选择视频</button>
              </div>
            </div>
            <div v-else-if="!activeItem" class="welcome">
              <h2>选择下方剧集开始播放</h2>
            </div>
            <!-- 播放中暂停的中心图标：不拦截点击，点击穿透后由 video/slot 切换播放态 -->
            <Transition name="center-fade">
              <div v-if="activeItem && !playing && !showOnlineBuffering" class="center-play" aria-hidden="true">
                <svg viewBox="0 0 24 24"><path d="m9 7 8 5-8 5z" /></svg>
              </div>
            </Transition>
            <!-- 操作 OSD：音量/跳转/倍速等即时反馈，自动淡出 -->
            <Transition name="osd-fade">
              <div v-if="osdVisible" class="osd-toast" aria-live="polite">{{ osdText }}</div>
            </Transition>
            <div v-if="error" class="player-error">{{ error }}</div>
          </div>

          <div v-show="showDomControls" class="controls">
            <div
              class="timeline-wrap"
              :style="{ '--played': `${progress}%`, '--buffered': `${Math.max(progress, bufferedPercent)}%` }"
            >
              <div class="timeline-track" aria-hidden="true">
                <span class="timeline-buffered"></span>
                <span class="timeline-played"></span>
              </div>
              <input
                class="timeline"
                type="range"
                min="0"
                max="100"
                step="0.1"
                :value="progress"
                :disabled="!activeItem"
                aria-label="播放进度"
                @input="seek"
              />
            </div>
            <div class="control-row">
              <div class="control-left">
                <div class="control-meta">
                  <span class="control-title">{{ activeItem ? title : '准备播放' }}</span>
                  <span class="time"><b>{{ formatTime(currentTime) }}</b> / {{ formatTime(duration) }}</span>
                </div>
              </div>
              <div class="transport-controls">
                <button class="skip-btn" :disabled="!activeItem" title="上一项" @click="playPrevious">
                  <svg viewBox="0 0 24 24"><path d="M7 6v12M17 7l-7 5 7 5z" /></svg>
                </button>
                <button class="play-btn" :disabled="!activeItem" :title="playing ? '暂停' : '播放'" @click="togglePlay">
                  <svg v-if="playing" viewBox="0 0 24 24"><path d="M8 6v12M16 6v12" /></svg>
                  <svg v-else viewBox="0 0 24 24"><path d="m9 7 8 5-8 5z" /></svg>
                </button>
                <button class="skip-btn" :disabled="!activeItem" title="下一项" @click="playNext">
                  <svg viewBox="0 0 24 24"><path d="M17 6v12M7 7l7 5-7 5z" /></svg>
                </button>
              </div>
              <div class="control-right">
                <svg class="volume-icon" viewBox="0 0 24 24"><path d="M5 10v4h4l4 3V7l-4 3zM16 9a4 4 0 0 1 0 6" /></svg>
                <input class="volume" type="range" min="0" max="1" step="0.05" :value="volume" aria-label="音量" @input="setVolume" />
                <button
                  class="icon-btn"
                  :class="{ 'is-muted': muted }"
                  :title="muted ? '取消静音' : '静音'"
                  :disabled="!activeItem"
                  @click="toggleMute"
                >
                  <svg v-if="muted" viewBox="0 0 24 24"><path d="M5 10v4h4l4 3V7l-4 3zM17 9l4 6M21 9l-4 6" /></svg>
                  <svg v-else viewBox="0 0 24 24"><path d="M5 10v4h4l4 3V7l-4 3zM16 9a4 4 0 0 1 0 6" /></svg>
                </button>
                <button
                  class="icon-btn speed-btn"
                  :class="{ active: playbackRate !== 1 }"
                  :disabled="!activeItem"
                  title="播放速度（右键可快速选择）"
                  @click="setPlaybackRate(SPEED_OPTIONS[(SPEED_OPTIONS.indexOf(playbackRate) + 1) % SPEED_OPTIONS.length])"
                >
                  {{ playbackRate }}x
                </button>
                <button
                  class="icon-btn"
                  :class="{ active: loopMode !== 'none' }"
                  :disabled="!activeItem"
                  :title="LOOP_LABELS[loopMode]"
                  @click="cycleLoopMode"
                >
                  <svg v-if="loopMode === 'one'" viewBox="0 0 24 24"><path d="M7 7h10v3l4-4-4-4v3H5v6h2zM17 17H7v-3l-4 4 4 4v-3h12v-6h-2z" /><path d="M12 9.5v5M12 9.5l-1.5 1.5M12 14.5l1.5-1.5" /></svg>
                  <svg v-else viewBox="0 0 24 24"><path d="M7 7h10v3l4-4-4-4v3H5v6h2zM17 17H7v-3l-4 4 4 4v-3h12v-6h-2z" /></svg>
                </button>
                <button v-if="panel === 'library'" class="icon-btn" title="显示或隐藏列表" @click="showQueue = !showQueue">
                  <svg viewBox="0 0 24 24"><path d="M5 7h14M5 12h14M5 17h14" /></svg>
                </button>
                <button class="icon-btn" :title="isFullscreen ? '退出全屏' : '全屏'" @click="fullscreen">
                  <svg v-if="isFullscreen" viewBox="0 0 24 24"><path d="M9 3v4H5M15 3v4h4M9 21v-4H5m10 4v-4h4" /></svg>
                  <svg v-else viewBox="0 0 24 24"><path d="M8 3H3v5M16 3h5v5M8 21H3v-5M16 21h5v-5" /></svg>
                </button>
              </div>
            </div>
          </div>
        </main>

        <aside v-if="panel === 'library' && showQueue" class="content-panel">
          <div class="panel-head">
            <div><h2>播放列表</h2><span>{{ localItems.length }} 个视频</span></div>
            <div class="panel-head-actions">
              <button title="选择文件夹" @click="pickFolder">
                <svg viewBox="0 0 24 24"><path d="M3 6h6l2 2h10v10H3z" /></svg>
              </button>
              <button title="选择视频" @click="pickLocal">
                <svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14" /></svg>
              </button>
              <button title="清空播放列表" :disabled="!localItems.length" @click="clearList">
                <svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V5h6v2M6.5 7l1 13h9l1-13M10 11v6M14 11v6" /></svg>
              </button>
            </div>
          </div>
          <div v-if="!localItems.length" class="panel-empty">
            <svg viewBox="0 0 24 24"><path d="M4 5h16v14H4zM10 9l5 3-5 3z" /></svg>
            <p>播放列表为空</p>
            <span>选择视频或文件夹</span>
          </div>
          <div
            v-for="(item, index) in localItems"
            :key="item.id"
            class="media-row"
            :class="{ active: activeItem?.id === item.id }"
            @click="loadUrl(item.url, item)"
          >
            <span class="media-index">{{ String(index + 1).padStart(2, '0') }}</span>
            <span class="media-thumb">
              <img
                v-if="localThumbnails[item.id]"
                :src="localThumbnails[item.id]"
                alt=""
                @error="onLocalThumbError(item.id)"
              />
              <svg v-else viewBox="0 0 24 24"><path d="m9 7 8 5-8 5z" /></svg>
            </span>
            <span class="media-info"><strong>{{ item.title }}</strong><small>{{ item.subtitle }}</small></span>
            <span v-if="activeItem?.id === item.id" class="playing-mark">播放中</span>
            <button
              class="media-remove"
              title="从播放列表移除（不删除文件）"
              @click.stop="removeFromList(item)"
            >
              <svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18" /></svg>
            </button>
          </div>
        </aside>

        <section v-if="panel === 'online' && !detail" class="online-search-view" :class="{ initial: !hasSearched && !showHistory && !showFavorites }">
          <template v-if="showHistory">
            <div class="history-head">
              <button class="back-results" @click="closeHistory">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m14.5 6-6 6 6 6M9 12h10" /></svg>
                <span>返回</span>
              </button>
              <h3>观看历史</h3>
              <button v-if="vodHistory.length" class="history-clear" @click="clearAllHistory">清空全部</button>
            </div>
            <div v-if="!vodHistory.length" class="online-state">
              <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2" /></svg>
              <p>暂无观看记录</p>
              <span>播放在线影视后会在这里显示进度</span>
            </div>
            <div v-else class="history-list">
              <button v-for="item in vodHistory" :key="item.vodId" class="history-row" @click="openHistoryVod(item.vodId)">
                <div class="history-poster">
                  <img
                    v-if="item.cover && !historyCoverFailed.has(item.vodId)"
                    :src="remoteImg(item.cover, 'vip')"
                    alt=""
                    @error="onHistoryCoverError(item.vodId)"
                  />
                  <span v-else class="poster-fallback">影视</span>
                </div>
                <div class="history-body">
                  <strong>{{ item.title || '未命名影视' }}</strong>
                  <small class="card-meta">
                    已看 {{ item.finishedCount }}/{{ item.episodeCount }} 集 ·
                    最近《{{ item.lastEpisodeName }}》{{ item.lastFinished ? '已看完' : historyPercent(item) + '%' }}
                  </small>
                  <small class="history-time">{{ formatHistoryTime(item.lastAt) }}</small>
                </div>
                <span
                  class="history-delete"
                  title="删除该影视的观看记录"
                  @click.stop="removeHistoryVod(item)"
                >
                  <svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V5h6v2M6.5 7l1 13h9l1-13M10 11v6M14 11v6" /></svg>
                </span>
              </button>
            </div>
          </template>

          <template v-else-if="showFavorites">
            <div class="history-head">
              <button class="back-results" @click="showFavorites = false">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m14.5 6-6 6 6 6M9 12h10" /></svg>
                <span>返回</span>
              </button>
              <h3>我的收藏</h3>
            </div>
            <div v-if="!favorites.length" class="online-state">
              <svg viewBox="0 0 24 24"><path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8L3.5 9.7l5.9-.9z" /></svg>
              <p>暂无收藏</p>
              <span>在影视详情页点星标即可收藏</span>
            </div>
            <div v-else class="history-list">
              <button v-for="item in favorites" :key="item.vodId" class="history-row" @click="openFavoriteVod(item.vodId)">
                <div class="history-poster">
                  <img
                    v-if="item.cover && !favoriteCoverFailed.has(item.vodId)"
                    :src="remoteImg(item.cover, 'vip')"
                    alt=""
                    @error="onFavoriteCoverError(item.vodId)"
                  />
                  <span v-else class="poster-fallback">影视</span>
                </div>
                <div class="history-body">
                  <strong>{{ item.title || '未命名影视' }}</strong>
                  <small class="history-time">收藏于 {{ formatHistoryTime(item.createdAt) }}</small>
                </div>
                <span
                  class="history-delete"
                  title="取消收藏"
                  @click.stop="removeFavoriteVod(item)"
                >
                  <svg viewBox="0 0 24 24"><path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8L3.5 9.7l5.9-.9z" /></svg>
                </span>
              </button>
            </div>
          </template>

          <template v-else>
          <div class="hero-spacer" aria-hidden="true"></div>
          <div class="search-hero" :class="{ compact: hasSearched }">
            <div class="hero-text">
              <h2>在线影视</h2>
              <p>输入影视名称搜索，点击查看详情与剧集</p>
            </div>
            <form class="search-box" @submit.prevent="searchOnline">
              <input v-model="searchText" placeholder="输入影视名称" />
              <button :disabled="searching">{{ searching ? '搜索中…' : '搜索' }}</button>
            </form>
            <div v-if="!hasSearched" class="entry-row">
              <button class="history-entry" @click="openHistory">
                <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2" /></svg>
                观看历史
              </button>
              <button class="history-entry" @click="openFavorites">
                <svg viewBox="0 0 24 24"><path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8L3.5 9.7l5.9-.9z" /></svg>
                我的收藏
              </button>
            </div>
            <template v-else>
              <button class="history-icon-btn" title="观看历史" @click="openHistory">
                <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2" /></svg>
              </button>
              <button class="history-icon-btn fav-icon-btn" title="我的收藏" @click="openFavorites">
                <svg viewBox="0 0 24 24"><path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8L3.5 9.7l5.9-.9z" /></svg>
              </button>
            </template>
            <div v-if="hasSearched" class="view-toggle">
              <button :class="{ active: viewMode === 'list' }" title="列表视图" @click="viewMode = 'list'">
                <svg viewBox="0 0 24 24"><path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01" /></svg>
              </button>
              <button :class="{ active: viewMode === 'card' }" title="卡片视图" @click="viewMode = 'card'">
                <svg viewBox="0 0 24 24"><rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/></svg>
              </button>
            </div>
          </div>
          <div class="hero-spacer" aria-hidden="true"></div>

          <div v-if="searching" class="online-state">
            <span class="buffering-spinner"></span>
            <p>正在搜索…</p>
          </div>
          <div v-else-if="hasSearched && error && !searchResults.length" class="online-state">
            <p>{{ error }}</p>
            <button class="retry-btn" @click="searchOnline">重试</button>
          </div>
          <template v-else-if="hasSearched">
            <div v-if="!searchResults.length" class="online-state">
              <svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/></svg>
              <p>未找到相关影视</p>
              <span>换个关键词试试</span>
            </div>
            <template v-else>
              <div v-if="viewMode === 'card'" class="result-grid">
                <button v-for="item in searchResults" :key="item.id" class="result-card" @click="openOnline(item.id)">
                  <div class="card-poster">
                    <img
                      v-if="item.cover && !onlineCoverFailed.has(item.id)"
                      :src="remoteImg(item.cover, 'vip')"
                      alt=""
                      @error="onOnlineCoverError(item.id)"
                    />
                    <span v-else class="poster-fallback">影视</span>
                    <span v-if="item.remark" class="card-remark">{{ item.remark }}</span>
                  </div>
                  <div class="card-body">
                    <strong>{{ item.title }}</strong>
                    <small v-if="item.subtitle" class="card-meta">{{ item.subtitle }}</small>
                    <small class="card-blurb">{{ item.blurb || item.extra }}</small>
                  </div>
                </button>
              </div>
              <div v-else class="result-list">
                <button v-for="item in searchResults" :key="item.id" class="result-list-item" @click="openOnline(item.id)">
                  <div class="list-poster">
                    <img
                      v-if="item.cover && !onlineCoverFailed.has(item.id)"
                      :src="remoteImg(item.cover, 'vip')"
                      alt=""
                      @error="onOnlineCoverError(item.id)"
                    />
                    <span v-else class="poster-fallback">影视</span>
                  </div>
                  <div class="list-body">
                    <div class="list-title-row">
                      <strong>{{ item.title }}</strong>
                      <span v-if="item.remark" class="list-remark">{{ item.remark }}</span>
                    </div>
                    <small v-if="item.subtitle" class="card-meta">{{ item.subtitle }}</small>
                    <small class="list-blurb">{{ item.blurb || item.extra }}</small>
                  </div>
                </button>
              </div>

              <div v-if="hasMore && !error" ref="sentinel" class="page-sentinel" aria-hidden="true"></div>
              <div v-if="loadingMore" class="online-state compact">
                <span class="buffering-spinner"></span>
                <p>正在加载更多…</p>
              </div>
              <button v-else-if="error && hasMore" class="retry-btn page-retry" @click="error = ''; loadMoreOnline()">
                加载失败，点击重试
              </button>
              <div v-else-if="!hasMore" class="page-end">没有更多了</div>
            </template>
          </template>
          </template>
        </section>

        <template v-if="panel === 'online' && detail">
          <section class="online-info">
            <div class="detail-top-row">
              <button class="back-results" @click="backToResults">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m14.5 6-6 6 6 6M9 12h10" /></svg>
                <span>返回搜索结果</span>
              </button>
              <div class="detail-actions">
                <button class="fav-btn" :class="{ active: inLibrary }" :disabled="addingToLibrary" @click="addToLibrary">
                  <svg viewBox="0 0 24 24"><path d="M4 5.5A1.5 1.5 0 0 1 5.5 4h13A1.5 1.5 0 0 1 20 5.5v15l-8-4.5L4 20.5z" /></svg>
                  <span>{{ addingToLibrary ? '添加中…' : inLibrary ? '已在片库' : '添加到片库' }}</span>
                </button>
                <button class="fav-btn" @click="openBatchLinkModal">
                  <svg viewBox="0 0 24 24"><path d="M10 14a3.5 3.5 0 0 0 4.9 0l3-3a3.5 3.5 0 0 0-4.9-4.9L11.8 7.4M14 10a3.5 3.5 0 0 0-4.9 0l-3 3a3.5 3.5 0 0 0 4.9 4.9l1.2-1.2" /></svg>
                  <span>一键关联</span>
                </button>
                <button class="fav-btn" :class="{ active: isFavorite }" @click="toggleFavorite">
                  <svg viewBox="0 0 24 24"><path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8L3.5 9.7l5.9-.9z" /></svg>
                  <span>{{ isFavorite ? '已收藏' : '收藏' }}</span>
                </button>
              </div>
            </div>
            <div class="detail-hero">
              <div class="detail-poster">
                <img
                  v-if="detail.info.cover && !detailCoverFailed"
                  :src="remoteImg(detail.info.cover, 'vip')"
                  alt=""
                  @error="detailCoverFailed = true"
                />
                <span v-else class="poster-fallback">影视</span>
              </div>
              <div class="detail-meta">
                <h2>{{ detail.title }}</h2>
                <span v-if="detail.info.remark" class="detail-status">{{ detail.info.remark }}</span>
                <dl>
                  <div v-for="row in detailMeta" :key="row.label" class="detail-row">
                    <dt>{{ row.label }}</dt>
                    <dd>{{ row.value }}</dd>
                  </div>
                </dl>
              </div>
            </div>
            <div v-if="detail.info.intro" class="detail-intro" :class="{ collapsed: !introExpanded && introLong }">
              <h3>简介</h3>
              <p>{{ detail.info.intro }}</p>
              <button v-if="introLong" class="intro-toggle" @click="introExpanded = !introExpanded">
                {{ introExpanded ? '收起' : '展开全部' }}
              </button>
            </div>
          </section>

          <section class="online-episodes">
            <div class="episodes-head">
              <h3>剧集</h3>
              <span v-if="detail.sources.length">{{ episodes.length }} 集 · {{ detail.sources.length }} 条线路</span>
              <button
                v-if="resumeEpisode"
                class="resume-btn"
                :title="`上次看到 ${formatTime(resumeEpisode.record.position)}`"
                @click="playResume"
              >
                <svg viewBox="0 0 24 24"><path d="m9 7 8 5-8 5z" /></svg>
                续播 {{ resumeEpisode.name }}
              </button>
            </div>
            <div v-if="!detail.sources.length" class="online-state compact">
              <p>该影视暂时没有可播放线路</p>
            </div>
            <template v-else>
              <div class="source-tabs">
                <button v-for="(source, index) in detail.sources" :key="source.name" :class="{ active: sourceIndex === index }" @click="selectSource(index)">{{ source.name }}</button>
              </div>
              <div class="episode-grid">
                <div
                  v-for="episode in episodes"
                  :key="episode.name + episode.url"
                  class="episode-btn"
                  :class="{
                    active: activeEpisode === episode.name,
                    watched: !!episodeProgress(episode.name) && !isEpisodeFinished(episode.name),
                    finished: isEpisodeFinished(episode.name),
                    linked: !!episodeLink(episode.name)
                  }"
                  :title="episodeTitle(episode.name)"
                  @click="playEpisode(episode.name, episode.url)"
                >
                  <span class="ep-name">{{ episode.name }}</span>
                  <button
                    class="ep-link"
                    :class="{ on: !!episodeLink(episode.name) }"
                    :title="episodeLink(episode.name) ? '已关联片库剧集，点击管理' : '关联到片库剧集'"
                    @click.stop="openLinkModal(episode.name)"
                  >
                    <svg viewBox="0 0 24 24"><path d="M10 14a3.5 3.5 0 0 0 4.9 0l3-3a3.5 3.5 0 0 0-4.9-4.9L11.8 7.4M14 10a3.5 3.5 0 0 0-4.9 0l-3 3a3.5 3.5 0 0 0 4.9 4.9l1.2-1.2" /></svg>
                  </button>
                  <svg v-if="isEpisodeFinished(episode.name)" class="ep-check" viewBox="0 0 24 24"><path d="m5 12.5 4.5 4.5L19 7.5" /></svg>
                  <span
                    v-else-if="episodeProgress(episode.name)"
                    class="ep-progress"
                    :style="{ width: `${episodeProgressWidth(episode.name)}%` }"
                  ></span>
                </div>
              </div>
            </template>
          </section>
        </template>
      </div>

      <button
        v-if="panel === 'online' && !detail && showBackTop"
        class="back-to-top"
        title="回到顶部"
        @click="backToTop"
      >
        <svg viewBox="0 0 24 24"><path d="M12 19V5M5 12l7-7 7 7" /></svg>
      </button>
    </div>

    <NModal
      :show="linkModalShow"
      :auto-focus="false"
      :mask-closable="true"
      class="link-modal"
      @update:show="onLinkModalShowChange"
    >
      <div class="link-modal-card">
        <div class="lm-header">
          <div class="lm-heading">
            <h3>{{ linkModalMode === 'batch' ? `一键关联《${detail?.title ?? ''}》全部集数` : `关联《${linkEpisodeName}》到片库剧集` }}</h3>
            <p class="lm-tip">
              {{ linkModalMode === 'batch'
                ? `选择片库中的影视后，当前线路 ${episodes.length} 集将自动匹配，缺失的剧集自动新建；播放进度达 90% 时自动标记为已观看。`
                : '先搜索并选择片库中的影视，再选择对应剧集；播放进度达 90% 时会自动标记为已观看。' }}
            </p>
          </div>
          <button class="lm-close" title="关闭" @click="onLinkModalShowChange(false)">
            <svg viewBox="0 0 24 24"><path d="M18 6 6 18M6 6l12 12" /></svg>
          </button>
        </div>

        <div v-if="linkModalMode === 'single' && currentLinkInModal" class="lm-current">
          <svg class="lm-current-icon" viewBox="0 0 24 24">
            <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
            <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
          </svg>
          <span class="lm-current-text">当前已关联，达 90% 进度将自动标记该剧集已观看</span>
          <button class="lm-unlink" @click="unlinkFromModal">解除关联</button>
        </div>

        <form class="lm-search" @submit.prevent="runLinkSearch">
          <svg class="lm-search-icon" viewBox="0 0 24 24">
            <circle cx="11" cy="11" r="8" />
            <path d="m21 21-4.3-4.3" />
          </svg>
          <input v-model="linkKeyword" placeholder="搜索片库影视名称" />
          <button type="submit">搜索</button>
        </form>

        <div v-if="!linkSelectedMovie" class="lm-list">
          <div v-if="!linkSearchResults.length" class="lm-empty">
            <svg viewBox="0 0 24 24">
              <circle cx="11" cy="11" r="8" />
              <path d="m21 21-4.3-4.3" />
            </svg>
            <span>没有匹配的影片，可先在详情页点「添加到片库」</span>
          </div>
          <button
            v-for="m in linkSearchResults"
            :key="m.id"
            class="lm-movie-row"
            @click="selectLinkMovie(m)"
          >
            <div class="lm-movie-text">
              <strong>{{ m.title }}</strong>
              <span class="lm-movie-meta">{{ MOVIE_STATUS_LABELS[m.status] }} · {{ MOVIE_CATEGORY_LABELS[m.category] || m.category }}</span>
            </div>
            <svg class="lm-chevron" viewBox="0 0 24 24"><path d="m9 18 6-6-6-6" /></svg>
          </button>
        </div>

        <template v-else>
          <button class="lm-back" @click="linkSelectedMovie = null">
            <svg viewBox="0 0 24 24"><path d="m15 18-6-6 6-6" /></svg>
            重新选择影视
          </button>
          <div class="lm-movie-head">
            <div class="lm-movie-pick">
              <span class="lm-pick-label">已选影视</span>
              <strong>{{ linkSelectedMovie.title }}</strong>
            </div>
            <button v-if="linkModalMode === 'single'" class="lm-new-ep" :disabled="linkSaving" @click="createAndLinkEpisode">
              + 新建「{{ linkEpisodeName }}」并关联
            </button>
          </div>
          <button class="lm-batch-btn" :disabled="linkSaving" @click="batchLinkAll">
            <svg viewBox="0 0 24 24"><path d="M13 3 4 14h7l-1 7 9-11h-7l1-7z" /></svg>
            一键关联当前线路全部 {{ episodes.length }} 集（缺集自动新建）
          </button>
          <div v-if="linkModalMode === 'single'" class="lm-list">
            <div class="lm-section-label">选择对应剧集</div>
            <button
              v-for="ep in linkEpisodes"
              :key="ep.id"
              class="lm-ep-row"
              :class="{ done: ep.done }"
              :disabled="linkSaving"
              @click="confirmLink(ep.id)"
            >
              <span class="lm-ep-no">{{ ep.no }}</span>
              <span class="lm-ep-title">第{{ ep.no }}集 · {{ ep.title || '未命名' }}</span>
              <span v-if="ep.done" class="lm-done-tag">
                <svg viewBox="0 0 24 24"><path d="M20 6 9 17l-5-5" /></svg>已观看
              </span>
            </button>
            <div v-if="!linkEpisodes.length" class="lm-empty">该剧还没有剧集，可直接点上方按钮新建</div>
          </div>
        </template>
      </div>
    </NModal>

    <!-- 视频区右键菜单 -->
    <Teleport to="body">
      <div v-if="contextMenu.show" class="ctx-mask" @click="closeContextMenu" @contextmenu.prevent="closeContextMenu"></div>
      <div
        v-if="contextMenu.show"
        class="ctx-menu"
        :style="{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }"
      >
        <div class="ctx-group-label">播放速度</div>
        <div class="ctx-speed-row">
          <button
            v-for="rate in SPEED_OPTIONS"
            :key="rate"
            class="ctx-speed-item"
            :class="{ active: playbackRate === rate }"
            @click="setPlaybackRate(rate)"
          >
            {{ rate }}x
          </button>
        </div>
        <div class="ctx-divider"></div>
        <button class="ctx-item" @click="cycleLoopMode">
          <span>循环模式</span><span class="ctx-value">{{ LOOP_LABELS[loopMode] }}</span>
        </button>
        <button class="ctx-item" @click="toggleMute">
          <span>{{ muted ? '取消静音' : '静音' }}</span>
        </button>
        <button class="ctx-item" :disabled="!activeItem" @click="captureScreenshot">
          <span>截图</span>
        </button>
        <template v-if="activeItem?.kind === 'local'">
          <div class="ctx-divider"></div>
          <button class="ctx-item" @click="showCurrentInFolder">
            <span>在文件夹中显示</span>
          </button>
          <button class="ctx-item" @click="copyCurrentPath">
            <span>复制文件路径</span>
          </button>
        </template>
        <template v-if="mpvAvailable">
          <div class="ctx-divider"></div>
          <button class="ctx-item" @click="openMpvConfig">
            <span>mpv 高级配置</span>
          </button>
        </template>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.player-page {
  /* 与主应用 Fluent 浅色令牌对齐（styles.css :root） */
  --p-bg: #f3f3f5;
  --p-panel: #ffffff;
  --p-raised: #f5f6f8;
  --p-line: rgba(17, 17, 17, 0.08);
  --p-text: #1f2329;
  --p-text-2: #555555;
  --p-muted: #9aa0ac;
  --p-blue: #1f2329;
  --p-seek: #1f2329;
  height: 100%; min-height: 0; overflow: hidden;
  color: var(--p-text); background: var(--p-bg);
  font-family: 'Segoe UI Variable Text', 'Segoe UI', 'Microsoft YaHei UI', 'Microsoft YaHei', system-ui, sans-serif;
}
.player-titlebar { height: 38px; display: flex; align-items: center; border-bottom: 1px solid var(--p-line); background: #ffffff; }
.window-title { padding-left: 14px; color: var(--p-text-2); font-size: 12px; font-weight: 600; }
.title-drag { flex: 1; height: 100%; -webkit-app-region: drag; }
.window-actions { display: flex; align-self: stretch; }
.window-actions button { width: 46px; border: 0; color: var(--p-muted); background: transparent; transition: .12s ease; }
.window-actions button:hover { color: var(--p-text); background: rgba(0, 0, 0, 0.06); }
.window-actions .close:hover { color: #ffffff; background: #e81123; }
.player-shell { position: relative; height: 100%; display: flex; flex-direction: column; }
.standalone .player-shell { height: calc(100% - 38px); }
.player-toolbar {
  flex: 0 0 66px; display: grid; grid-template-columns: minmax(190px,1fr) auto minmax(270px,1fr);
  align-items: center; gap: 18px; padding: 0 16px; border-bottom: 1px solid var(--p-line);
  background: #ffffff;
}
.toolbar-title { min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.toolbar-title h1 { margin: 0; font-size: 16px; font-weight: 600; letter-spacing: -.2px; }
.toolbar-title span { overflow: hidden; color: var(--p-muted); font-size: 10px; text-overflow: ellipsis; white-space: nowrap; }
.mode-tabs { display: flex; gap: 2px; padding: 3px; border: 1px solid var(--p-line); border-radius: 10px; background: var(--p-bg); }
.mode-tabs button { min-width: 74px; padding: 6px 12px; border: 0; border-radius: 7px; color: var(--p-text-2); background: transparent; font-size: 11px; transition: .14s ease; }
.mode-tabs button:hover { color: var(--p-text); }
.mode-tabs button:active { transform: scale(.97); }
.mode-tabs button.active { color: #ffffff; background: var(--p-blue); box-shadow: 0 1px 3px rgba(0,0,0,.18); }
.toolbar-actions { display: flex; justify-content: flex-end; gap: 7px; }
.toolbar-actions button, .welcome-actions button {
  min-height: 32px; display: inline-flex; align-items: center; justify-content: center; gap: 6px; padding: 0 11px;
  border: 1px solid var(--p-line); border-radius: 9px; color: var(--p-text-2); background: #ffffff; font-size: 11px; transition: .12s ease;
}
.toolbar-actions svg { width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
.toolbar-actions button:hover, .welcome-actions button:hover { background: var(--p-raised); border-color: var(--stroke-strong, rgba(17,17,17,.14)); }
.toolbar-actions button:active, .welcome-actions button:active { transform: scale(.97); }
.toolbar-actions .primary-btn, .welcome-actions .primary-btn { border-color: var(--p-blue); color: #ffffff; background: var(--p-blue); }
.toolbar-actions .primary-btn:hover, .welcome-actions .primary-btn:hover { background: #000000; }
button:disabled { cursor: default; opacity: .4; }
.player-body { min-height: 0; flex: 1; display: grid; grid-template-columns: minmax(440px,1fr) 308px; grid-template-areas: "stage panel"; }
.compact .player-body { grid-template-columns: minmax(440px,1fr); }
.stage-wrap { grid-area: stage; min-width: 0; min-height: 0; display: flex; flex-direction: column; background: #050506; }
.content-panel { grid-area: panel; min-width: 0; overflow-y: auto; border-left: 1px solid var(--p-line); background: var(--p-panel); }
.stage { position: relative; min-height: 0; flex: 1; display: grid; place-items: center; overflow: hidden; background: #050506; }
video { width: 100%; height: 100%; object-fit: contain; background: #050506; }
/* mpv 宿主占位：决定原生子窗口的对齐区域，自身保持纯黑背景 */
.mpv-slot {
  position: absolute; inset: 0; z-index: 1;
  width: 100%; height: 100%;
  background: #000000;
}
/* 内核标识，左上角小徽标，不拦截鼠标 */
.mpv-badge {
  position: absolute; left: 12px; top: 12px; z-index: 3;
  pointer-events: none;
}
.mpv-badge span {
  display: inline-block; padding: 3px 9px;
  border: 1px solid rgba(255,255,255,.25); border-radius: 6px;
  color: rgba(255,255,255,.9); background: rgba(0,0,0,.45);
  backdrop-filter: blur(8px); font-size: 10px; font-weight: 600;
  letter-spacing: .5px;
}
/* 暂停中心图标：半透明黑圆 + 白色播放三角，鼠标穿透不挡点击 */
.center-play {
  position: absolute; inset: 0; z-index: 4;
  display: grid; place-items: center;
  pointer-events: none;
}
.center-play svg {
  width: 78px; height: 78px; padding: 24px 24px 24px 28px;
  fill: #ffffff;
  background: rgba(0,0,0,.5);
  border: 1px solid rgba(255,255,255,.18);
  border-radius: 50%;
  backdrop-filter: blur(10px) saturate(1.3);
  -webkit-backdrop-filter: blur(10px) saturate(1.3);
  box-shadow: 0 8px 30px rgba(0,0,0,.4);
}
.center-fade-enter-active, .center-fade-leave-active {
  transition: opacity .18s ease, transform .18s ease;
}
.center-fade-enter-from, .center-fade-leave-to {
  opacity: 0; transform: scale(.88);
}
/* 操作 OSD 提示：中上部，玻璃胶囊，不拦截鼠标 */
.osd-toast {
  position: absolute; top: 14%; left: 50%; z-index: 5;
  transform: translateX(-50%);
  padding: 8px 18px;
  border: 1px solid rgba(255,255,255,.18); border-radius: 999px;
  color: #ffffff; background: rgba(0,0,0,.62);
  backdrop-filter: blur(12px) saturate(1.3);
  -webkit-backdrop-filter: blur(12px) saturate(1.3);
  font-size: 13px; font-weight: 600; letter-spacing: .3px;
  pointer-events: none; white-space: nowrap;
  box-shadow: 0 6px 22px rgba(0,0,0,.35);
}
.osd-fade-enter-active, .osd-fade-leave-active {
  transition: opacity .2s ease, transform .2s ease;
}
.osd-fade-enter-from, .osd-fade-leave-to {
  opacity: 0; transform: translateX(-50%) translateY(-6px);
}
/* 文字型控制按钮（倍速） */
.speed-btn { width: auto; min-width: 42px; padding: 0 8px; font-size: 11px; font-weight: 600; }
.icon-btn.active, .speed-btn.active { color: var(--p-text); background: rgba(31,35,41,.1); }

/* ---- 视频区右键菜单（深色玻璃风，与全屏控件统一） ---- */
.ctx-mask {
  position: fixed; inset: 0; z-index: 998;
  background: transparent;
}
.ctx-menu {
  position: fixed; z-index: 999;
  width: 232px; max-width: calc(100vw - 24px);
  max-height: calc(100vh - 24px); overflow-y: auto;
  padding: 8px;
  border: 1px solid rgba(255,255,255,.14); border-radius: 12px;
  background: rgba(24,25,28,.92);
  backdrop-filter: blur(18px) saturate(1.4);
  -webkit-backdrop-filter: blur(18px) saturate(1.4);
  box-shadow: 0 12px 40px rgba(0,0,0,.5);
  color: rgba(255,255,255,.9);
  animation: ctx-in .14s ease;
}
@keyframes ctx-in {
  from { opacity: 0; transform: scale(.96) translateY(-4px); }
  to { opacity: 1; transform: scale(1) translateY(0); }
}
.ctx-group-label {
  padding: 4px 10px 6px;
  font-size: 10px; font-weight: 600; letter-spacing: .5px;
  color: rgba(255,255,255,.45);
}
.ctx-speed-row { display: flex; gap: 4px; padding: 0 4px 6px; flex-wrap: wrap; }
.ctx-speed-item {
  flex: 1 1 auto; min-width: 52px;
  padding: 6px 4px;
  border: 0; border-radius: 7px;
  color: rgba(255,255,255,.82); background: transparent;
  font-size: 11px; cursor: pointer;
  transition: background-color .12s ease, color .12s ease;
}
.ctx-speed-item:hover { background: rgba(255,255,255,.1); }
.ctx-speed-item.active {
  color: #1f2329; background: #ffffff; font-weight: 600;
}
.ctx-divider { height: 1px; margin: 6px 8px; background: rgba(255,255,255,.12); }
.ctx-item {
  display: flex; align-items: center; justify-content: space-between;
  width: 100%; padding: 8px 10px;
  border: 0; border-radius: 8px;
  color: rgba(255,255,255,.88); background: transparent;
  font-size: 12px; text-align: left; cursor: pointer;
  transition: background-color .12s ease;
}
.ctx-item:hover:not(:disabled) { background: rgba(255,255,255,.1); }
.ctx-item:disabled { opacity: .4; cursor: default; }
.ctx-value { color: rgba(255,255,255,.5); font-size: 11px; }
.buffering-indicator { position: absolute; z-index: 2; display: flex; flex-direction: column; align-items: center; gap: 10px; padding: 14px 18px; border: 1px solid rgba(255,255,255,.1); border-radius: 10px; color: #d7d7dc; background: rgba(20,21,24,.82); backdrop-filter: blur(12px); font-size: 11px; font-variant-numeric: tabular-nums; pointer-events: none; }
.buffering-spinner { width: 25px; height: 25px; border: 2px solid rgba(255,255,255,.16); border-top-color: #ffffff; border-radius: 50%; animation: buffering-spin .75s linear infinite; }
@keyframes buffering-spin { to { transform: rotate(360deg); } }
/* 舞台始终为深色（视频 letterbox 惯例），空状态与按钮保持浅色系 */
.welcome { position: absolute; display: flex; flex-direction: column; align-items: center; text-align: center; }
.welcome h2 { margin: 0 0 5px; font-size: 16px; font-weight: 600; color: #f5f5f7; }
.welcome p { margin: 0; color: #9a9aa2; font-size: 11px; }
.welcome-actions { display: flex; gap: 8px; margin-top: 18px; }
.welcome-actions button { color: #1f2329; background: #ffffff; border-color: #ffffff; }
.welcome-actions .primary-btn, .welcome-actions .primary-btn:hover { color: #1f2329 !important; background: #ffffff !important; border-color: #ffffff !important; }
.player-error { position: absolute; bottom: 14px; max-width: calc(100% - 28px); padding: 8px 12px; border: 1px solid rgba(255,69,58,.22); border-radius: 10px; color: #ff9f9a; background: rgba(74,23,23,.82); backdrop-filter: blur(14px); font-size: 11px; }
.controls { position: relative; flex: 0 0 72px; display: flex; flex-direction: column; padding: 0; border-top: 1px solid var(--p-line); background: #ffffff; }
.timeline-wrap {
  --played: 0%;
  --buffered: 0%;
  position: absolute; z-index: 2; top: -10px; left: 0; width: 100%; height: 18px;
  display: flex; align-items: center; cursor: pointer;
}
.timeline-track {
  position: absolute; left: 0; right: 0; height: 5px; overflow: hidden;
  border-radius: 999px; background: rgba(17,17,17,.2);
  box-shadow: inset 0 1px 2px rgba(0,0,0,.1);
  transition: height .2s cubic-bezier(.1,0.9,.2,1), box-shadow .2s ease;
  pointer-events: none;
}
.timeline-buffered, .timeline-played {
  position: absolute; inset: 0 auto 0 0; border-radius: inherit; transform-origin: left center;
}
.timeline-buffered { width: var(--buffered); background: rgba(17,17,17,.32); }
.timeline-played {
  width: var(--played); background: var(--p-seek);
}
.timeline {
  position: absolute; inset: 0; width: 100%; height: 18px !important; margin: 0;
  border: 0; outline: 0; appearance: none; -webkit-appearance: none;
  background: transparent; cursor: pointer;
}
.timeline:disabled { cursor: default; }
.timeline-wrap:has(.timeline:disabled):hover .timeline-track { height: 5px; }
.timeline:disabled::-webkit-slider-thumb {
  opacity: .45; transform: scale(.9);
  box-shadow: 0 1px 3px rgba(0,0,0,.2);
}
.timeline::-webkit-slider-runnable-track { height: 18px; background: transparent; }
.timeline::-webkit-slider-thumb {
  width: 15px; height: 15px; margin-top: 1.5px; border: 2px solid #ffffff; border-radius: 50%;
  appearance: none; -webkit-appearance: none; background: var(--p-seek);
  box-shadow: 0 1px 5px rgba(0,0,0,.35), 0 0 0 1px rgba(17,17,17,.12);
  opacity: 1; transform: scale(.9);
  transition: opacity .16s ease, transform .2s cubic-bezier(.1,0.9,.2,1), box-shadow .16s ease;
}
.timeline-wrap:hover .timeline-track { height: 7px; }
.timeline-wrap:hover .timeline::-webkit-slider-thumb,
.timeline:focus-visible::-webkit-slider-thumb {
  opacity: 1; transform: scale(1.08);
}
.timeline:active::-webkit-slider-thumb {
  transform: scale(.95); box-shadow: 0 1px 5px rgba(0,0,0,.35), 0 0 0 5px rgba(31,35,41,.14);
}
.timeline:focus-visible { outline: none; }
.timeline-wrap:has(.timeline:focus-visible) .timeline-track {
  height: 7px; box-shadow: inset 0 1px 2px rgba(0,0,0,.1), 0 0 0 2px rgba(31,35,41,.18);
}
.control-row { min-width: 0; flex: 1; display: grid; grid-template-columns: minmax(0,1fr) auto minmax(0,1fr); align-items: center; gap: 12px; padding: 6px 14px 0; }
.control-left, .control-right, .transport-controls { min-width: 0; display: flex; align-items: center; gap: 8px; }
.transport-controls { justify-content: center; }
.control-right { justify-content: flex-end; }
.control-meta { min-width: 0; display: flex; flex-direction: column; align-items: flex-start; gap: 3px; }
.control-title { max-width: 100%; overflow: hidden; color: var(--p-text-2); font-size: 10px; text-overflow: ellipsis; white-space: nowrap; }
.controls button { border: 0; color: var(--p-text-2); background: transparent; transition: .11s ease; }
.controls button:active { transform: scale(.91); }
.controls svg { width: 17px; height: 17px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
.skip-btn, .icon-btn { width: 29px; height: 29px; display: grid; place-items: center; border-radius: 6px !important; }
.skip-btn:hover, .icon-btn:hover { color: var(--p-text); background: rgba(0,0,0,.06); }
.play-btn { width: 34px; height: 34px; display: grid; place-items: center; border-radius: 50% !important; color: #ffffff !important; background: var(--p-blue) !important; }
.play-btn:hover { background: #000000 !important; }
.play-btn:disabled { border: 0; color: var(--p-muted) !important; background: var(--p-raised) !important; box-shadow: none; opacity: 1; }
.time { flex: 0 0 auto; color: var(--p-muted); font-size: 9px; font-variant-numeric: tabular-nums; white-space: nowrap; }
.time b { color: var(--p-text-2); font-weight: 600; }
input[type='range'] { height: 3px; accent-color: var(--p-blue); cursor: pointer; }
.volume-icon { flex: 0 0 auto; color: var(--p-muted); }
.volume { width: 70px; }
.panel-head { position: sticky; top: 0; z-index: 1; min-height: 61px; display: flex; align-items: center; justify-content: space-between; padding: 0 13px; border-bottom: 1px solid var(--p-line); background: rgba(255,255,255,.96); backdrop-filter: blur(16px); }
.panel-head > div:first-child { min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.panel-head h2 { margin: 0; font-size: 14px; font-weight: 600; }
.panel-head span { color: var(--p-muted); font-size: 9px; }
.panel-head-actions { display: flex !important; flex-direction: row !important; gap: 5px !important; }
.panel-head-actions button { width: 29px; height: 29px; display: grid; place-items: center; border: 0; border-radius: 8px; color: var(--p-text-2); background: transparent; transition: .11s ease; }
.panel-head-actions button:hover:not(:disabled) { color: var(--p-text); background: rgba(0,0,0,.06); }
.panel-head-actions svg { width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 1.8; }
.panel-empty { min-height: 230px; display: flex; flex-direction: column; align-items: center; justify-content: center; color: var(--p-muted); text-align: center; }
.panel-empty svg { width: 28px; height: 28px; fill: none; stroke: currentColor; stroke-width: 1.5; }
.panel-empty p { margin: 10px 0 3px; color: var(--p-text-2); font-size: 11px; }
.panel-empty span { font-size: 9px; }
.media-row { position: relative; width: 100%; min-height: 53px; display: flex; align-items: center; gap: 9px; padding: 6px 36px 6px 11px; border: 0; border-bottom: 1px solid var(--p-line); color: var(--p-text); background: transparent; text-align: left; cursor: pointer; transition: background-color .12s ease; }
.media-row:hover { background: rgba(0,0,0,.04); }
.media-row.active { background: rgba(31,35,41,.07); }
.media-index { flex: 0 0 19px; color: var(--p-muted); font-size: 9px; font-variant-numeric: tabular-nums; text-align: right; }
.media-row.active .media-index { color: var(--p-text); }
.media-row { min-height: 58px; }
.media-thumb { position: relative; flex: 0 0 68px; width: 68px; height: 38px; display: grid; place-items: center; overflow: hidden; border-radius: 4px; color: var(--p-muted); background: var(--p-raised); }
.media-thumb img { width: 100%; height: 100%; object-fit: cover; }
.media-thumb svg { width: 15px; height: 15px; fill: none; stroke: currentColor; stroke-width: 1.8; }
.media-info { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 4px; }
.media-info strong { overflow: hidden; font-size: 11px; font-weight: 600; text-overflow: ellipsis; white-space: nowrap; }
.media-info small { overflow: hidden; color: var(--p-muted); font-size: 9px; text-overflow: ellipsis; white-space: nowrap; }
.playing-mark { flex: 0 0 auto; color: var(--p-text) !important; font-size: 8px !important; }
.media-remove {
  position: absolute; right: 8px; top: 50%; transform: translateY(-50%);
  width: 24px; height: 24px; display: grid; place-items: center;
  padding: 0; border: 0; border-radius: 6px;
  color: var(--p-muted); background: transparent;
  opacity: 0; transition: opacity .14s ease, color .14s ease, background-color .14s ease;
}
.media-row:hover .media-remove,
.media-row.active .media-remove { opacity: 1; }
.media-remove:hover { color: #d32f2f; background: rgba(232,17,35,.08); }
.media-remove svg { width: 13px; height: 13px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; }

/* ── 在线影视：单栏搜索 / 卡片 / 详情 ───────────────── */
.player-body.mode-online-search,
.player-body.mode-online-detail {
  grid-template-columns: minmax(0, 1fr);
  overflow-y: auto;
}
.player-body.mode-online-search { grid-template-areas: "search"; }
.player-body.mode-online-detail {
  display: flex;
  flex-direction: column;
  overflow-y: auto;
}
/* flex 纵向流中禁止收缩，保证播放器按自然高度排布，避免盖住剧集区 */
.mode-online-detail .online-info,
.mode-online-detail .stage-wrap,
.mode-online-detail .online-episodes { flex: 0 0 auto; }
/* DOM 中舞台在最前（本地模式共用），详情态按 信息→播放器→剧集 重排 */
.mode-online-detail .online-info { order: 1; }
.mode-online-detail .stage-wrap { order: 2; }
.mode-online-detail .online-episodes { order: 3; }
.mode-online-search .stage-wrap,
.mode-online-search .content-panel,
.mode-online-detail .content-panel { display: none; }
.online-search-view {
  grid-area: search; display: flex; flex-direction: column;
  width: 100%; max-width: 1120px; margin: 0 auto; padding: 20px 24px 40px;
}
/* 初始态上下两个 spacer 均分空间把搜索框居中，有结果后收缩为 0，搜索框平滑移到顶部 */
.hero-spacer { flex: 0 0 0; transition: flex-grow .38s cubic-bezier(.16,1,.3,1); }
.online-search-view.initial .hero-spacer { flex-grow: 1; }
.search-hero {
  display: flex; flex-direction: column; align-items: center;
  transition: padding .35s cubic-bezier(.16,1,.3,1);
}
.search-hero.compact { flex-direction: row; align-items: center; padding-bottom: 16px; }
.hero-text {
  max-height: 120px; max-width: 100%; opacity: 1; overflow: hidden; text-align: center;
  transition: max-height .32s ease, max-width .32s ease, opacity .25s ease;
}
.search-hero.compact .hero-text { max-height: 0; max-width: 0; opacity: 0; }
.hero-text h2 { margin: 0 0 6px; font-size: 20px; font-weight: 650; }
.hero-text p { margin: 0 0 20px; color: var(--p-muted); font-size: 11px; }
.search-box {
  display: flex; gap: 8px; width: 560px; max-width: 100%;
  transition: width .38s cubic-bezier(.16,1,.3,1);
}
.search-hero.compact .search-box { width: 380px; }
.search-box input {
  min-width: 0; flex: 1; padding: 11px 14px; border: 1px solid rgba(17,17,17,.14); border-radius: 10px;
  outline: 0; color: var(--p-text); background: #ffffff; font-size: 12px;
  transition: border-color .14s ease, box-shadow .14s ease;
}
.search-box input:focus { border-color: var(--p-blue); box-shadow: 0 0 0 3px rgba(31,35,41,.08); }
.search-box input::placeholder { color: var(--p-muted); }
.search-box button {
  flex: 0 0 auto; padding: 0 22px; border: 1px solid var(--p-blue); border-radius: 10px;
  color: #ffffff; background: var(--p-blue); font-size: 12px; font-weight: 500;
  transition: background-color .14s ease;
}
.search-box button:hover { background: #000000; }
.search-box button:active { transform: scale(.97); }
.view-toggle {
  display: flex; gap: 4px; margin-left: auto; padding: 3px;
  border: 1px solid var(--p-line); border-radius: 9px; background: var(--p-bg);
  animation: toggle-in .3s .1s ease both;
}
.view-toggle button {
  width: 30px; height: 26px; display: grid; place-items: center;
  border: 0; border-radius: 6px; color: var(--p-muted); background: transparent; transition: .14s ease;
}
.view-toggle button:hover { color: var(--p-text); }
.view-toggle button.active { color: #ffffff; background: var(--p-blue); }
.view-toggle svg { width: 15px; height: 15px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
@keyframes toggle-in { from { opacity: 0; transform: translateX(-8px); } to { opacity: 1; transform: none; } }
.entry-row { display: flex; gap: 10px; margin-top: 18px; }
.history-entry {
  display: inline-flex; align-items: center; gap: 6px; margin-top: 0;
  padding: 8px 16px; border: 1px solid var(--p-line); border-radius: 9px;
  color: var(--p-text-2); background: #ffffff; font-size: 11px;
  transition: background-color .14s ease, transform .14s ease, border-color .14s ease;
}
.history-entry:hover { background: var(--p-raised); border-color: rgba(17,17,17,.14); }
.history-entry:active { transform: scale(.97); }
.history-entry svg { width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; }
.history-icon-btn {
  flex: 0 0 auto; width: 34px; height: 34px; display: grid; place-items: center;
  margin-left: 12px;
  border: 1px solid var(--p-line); border-radius: 9px;
  color: var(--p-text-2); background: #ffffff; transition: .14s ease;
  animation: toggle-in .3s .1s ease both;
}
.history-icon-btn:hover { color: var(--p-text); background: var(--p-raised); }
.history-icon-btn svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; }
.fav-icon-btn { margin-left: 8px; }
/* 详情页收藏按钮 */
.detail-top-row { display: flex; align-items: center; gap: 12px; margin-bottom: 14px; flex-wrap: wrap; }
.detail-top-row .back-results { margin-bottom: 0; }
.detail-actions { margin-left: auto; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.fav-btn {
  min-height: 30px; display: inline-flex; align-items: center; gap: 6px;
  padding: 0 14px; border: 1px solid var(--p-line); border-radius: 8px;
  color: var(--p-text-2); background: #ffffff; font-size: 10px; font-weight: 500;
  transition: background-color .14s ease, border-color .14s ease, color .14s ease, transform .14s ease;
}
.fav-btn:hover { background: var(--p-raised); border-color: rgba(17,17,17,.16); }
.fav-btn:active { transform: scale(.97); }
.fav-btn svg { width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linejoin: round; }
.fav-btn.active { color: #ffffff; border-color: var(--p-blue); background: var(--p-blue); }
.fav-btn.active svg { fill: currentColor; stroke: currentColor; }
.fav-btn.active:hover { background: #000000; }
/* 观看历史管理视图 */
.history-head { display: flex; align-items: center; gap: 14px; margin-bottom: 18px; }
.history-head h3 { margin: 0; font-size: 15px; font-weight: 600; }
.history-head .back-results { margin-bottom: 0; }
.history-clear {
  margin-left: auto; padding: 6px 13px; border: 1px solid rgba(232,17,35,.3); border-radius: 8px;
  color: #d32f2f; background: rgba(232,17,35,.06); font-size: 11px; transition: background-color .14s ease;
}
.history-clear:hover { background: rgba(232,17,35,.12); }
.history-list { display: flex; flex-direction: column; gap: 10px; animation: results-in .3s ease both; }
.history-row {
  position: relative; display: flex; gap: 14px; width: 100%; padding: 12px 44px 12px 12px;
  border: 1px solid var(--p-line); border-radius: 12px;
  color: var(--p-text); background: var(--p-panel); text-align: left;
  transition: border-color .16s ease, background-color .16s ease, transform .16s ease;
}
.history-row:hover { border-color: rgba(17,17,17,.2); background: var(--p-raised); transform: translateX(2px); }
.history-poster { position: relative; flex: 0 0 64px; width: 64px; aspect-ratio: 2 / 3; overflow: hidden; border-radius: 8px; background: var(--p-raised); }
.history-poster img { width: 100%; height: 100%; object-fit: cover; }
.history-body { min-width: 0; flex: 1; display: flex; flex-direction: column; justify-content: center; gap: 5px; }
.history-body strong { overflow: hidden; font-size: 13px; font-weight: 600; text-overflow: ellipsis; white-space: nowrap; }
.history-time { color: var(--p-muted); font-size: 10px; }
.history-delete {
  position: absolute; right: 12px; top: 50%; transform: translateY(-50%);
  width: 30px; height: 30px; display: grid; place-items: center;
  border: 0; border-radius: 8px; color: var(--p-muted); background: transparent; transition: .14s ease;
}
.history-delete:hover { color: #d32f2f; background: rgba(232,17,35,.08); }
.history-delete svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linecap: round; stroke-linejoin: round; }
.online-state {
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  gap: 8px; padding: 60px 0; color: var(--p-muted); text-align: center;
}
.online-state.compact { padding: 28px 0; }
.online-state svg { width: 30px; height: 30px; fill: none; stroke: currentColor; stroke-width: 1.5; }
.online-state p { margin: 0; color: var(--p-text-2); font-size: 12px; }
.online-state span { font-size: 10px; }
.result-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(156px, 1fr)); gap: 16px; }
.result-card {
  display: flex; flex-direction: column; padding: 0; overflow: hidden;
  border: 1px solid var(--p-line); border-radius: 12px;
  color: var(--p-text); background: var(--p-panel); text-align: left;
  transition: border-color .16s ease, background-color .16s ease, box-shadow .16s ease;
}
.result-card:hover { border-color: rgba(17,17,17,.2); background: var(--p-panel); box-shadow: 0 6px 18px rgba(0,0,0,.08); }
.result-card:active { transform: scale(.99); }
.card-poster { position: relative; aspect-ratio: 2 / 3; overflow: hidden; background: var(--p-raised); }
.card-poster img { width: 100%; height: 100%; object-fit: cover; }
.poster-fallback {
  position: absolute; inset: 0; display: grid; place-items: center;
  color: var(--p-muted); background: var(--p-raised); font-size: 11px;
}
.card-remark {
  position: absolute; left: 7px; bottom: 7px; max-width: calc(100% - 14px);
  padding: 2px 7px; border-radius: 5px; color: #ffffff; background: rgba(0,0,0,.62);
  font-size: 9px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.card-body { display: flex; flex-direction: column; gap: 4px; padding: 10px 11px 12px; }
.card-body strong {
  overflow: hidden; font-size: 12px; font-weight: 600;
  text-overflow: ellipsis; white-space: nowrap;
}
.card-meta { color: var(--p-muted); font-size: 10px; }
.card-blurb {
  display: -webkit-box; min-height: 2.7em; color: var(--p-text-2); font-size: 10px; line-height: 1.45;
  -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
}
.result-grid, .result-list { animation: results-in .3s ease both; }
@keyframes results-in { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: none; } }
/* 列表视图（默认） */
.result-list { display: flex; flex-direction: column; gap: 10px; }
.result-list-item {
  display: flex; gap: 14px; width: 100%; padding: 12px;
  border: 1px solid var(--p-line); border-radius: 12px;
  color: var(--p-text); background: var(--p-panel); text-align: left;
  transition: border-color .16s ease, background-color .16s ease, transform .16s ease;
}
.result-list-item:hover { border-color: rgba(17,17,17,.2); background: var(--p-raised); transform: translateX(2px); }
.result-list-item:active { transform: scale(.995); }
.list-poster { position: relative; flex: 0 0 64px; width: 64px; aspect-ratio: 2 / 3; overflow: hidden; border-radius: 8px; background: var(--p-raised); }
.list-poster img { width: 100%; height: 100%; object-fit: cover; }
.list-body { min-width: 0; flex: 1; display: flex; flex-direction: column; justify-content: center; gap: 5px; }
.list-title-row { display: flex; align-items: center; gap: 10px; min-width: 0; }
.list-body strong { overflow: hidden; font-size: 13px; font-weight: 600; text-overflow: ellipsis; white-space: nowrap; }
.list-remark {
  flex: 0 0 auto; padding: 2px 7px; border-radius: 5px;
  color: var(--p-text-2); background: rgba(17,17,17,.06); font-size: 9px; font-style: normal;
}
.list-blurb {
  overflow: hidden; color: var(--p-muted); font-size: 11px; line-height: 1.4;
  text-overflow: ellipsis; white-space: nowrap;
}
/* 分页 */
.page-sentinel { height: 1px; }
.page-end { padding: 22px 0 8px; color: var(--p-muted); font-size: 10px; text-align: center; }
.retry-btn {
  align-self: center; margin-top: 14px; padding: 7px 18px;
  border: 1px solid var(--p-line); border-radius: 9px;
  color: var(--p-text-2); background: #ffffff; font-size: 11px;
  transition: background-color .14s ease, border-color .14s ease;
}
.retry-btn:hover { background: var(--p-raised); border-color: rgba(17,17,17,.14); }
.page-retry { margin: 14px auto 4px; }
.back-to-top {
  position: absolute; right: 28px; bottom: 26px; z-index: 6;
  width: 40px; height: 40px; display: grid; place-items: center;
  border: 1px solid var(--p-line); border-radius: 50%;
  color: var(--p-text-2); background: rgba(255,255,255,.94);
  box-shadow: 0 4px 16px rgba(0,0,0,.14); backdrop-filter: blur(10px);
  animation: backtop-in .22s ease both; transition: background-color .14s ease, transform .14s ease;
}
.back-to-top:hover { background: var(--p-raised); transform: translateY(-2px); }
.back-to-top:active { transform: scale(.94); }
.back-to-top svg { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
@keyframes backtop-in { from { opacity: 0; } to { opacity: 1; } }
.online-info {
  grid-area: info; width: 100%; max-width: 1120px; margin: 0 auto; padding: 18px 24px 6px;
}
.back-results {
  min-height: 30px; display: inline-flex; align-items: center; gap: 6px; margin-bottom: 14px; padding: 0 10px 0 8px;
  border: 1px solid var(--p-line); border-radius: 8px; color: var(--p-text-2);
  background: #ffffff; font-size: 10px; font-weight: 500;
  transition: color .16s ease, background-color .16s ease, border-color .16s ease, transform .2s cubic-bezier(.1,0.9,.2,1);
}
.back-results svg {
  width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 1.8;
  stroke-linecap: round; stroke-linejoin: round;
}
.back-results:hover { border-color: rgba(17,17,17,.16); color: var(--p-text); background: var(--p-raised); transform: translateX(-1px); }
.back-results:active { transform: translateX(-1px) scale(.97); }
.back-results:focus-visible { outline: 2px solid var(--p-blue); outline-offset: 2px; }
.detail-hero { display: flex; gap: 22px; padding-bottom: 18px; }
.detail-poster {
  flex: 0 0 150px; position: relative; width: 150px; aspect-ratio: 2 / 3;
  overflow: hidden; border-radius: 10px; background: var(--p-raised);
  box-shadow: 0 6px 18px rgba(0,0,0,.1);
}
.detail-poster img { width: 100%; height: 100%; object-fit: cover; }
.detail-meta { min-width: 0; flex: 1; }
.detail-meta h2 { margin: 2px 0 8px; font-size: 20px; font-weight: 650; }
.detail-status {
  display: inline-block; margin-bottom: 10px; padding: 3px 9px; border-radius: 6px;
  color: var(--p-text-2); background: rgba(17,17,17,.06); font-size: 10px;
}
.detail-meta dl { display: flex; flex-direction: column; gap: 7px; margin: 4px 0 0; }
.detail-row { display: grid; grid-template-columns: 42px minmax(0,1fr); gap: 14px; font-size: 11px; }
.detail-row dt { color: var(--p-muted); }
.detail-row dd {
  margin: 0; color: var(--p-text-2); line-height: 1.5;
  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
}
.detail-intro { padding: 14px 0 6px; border-top: 1px solid var(--p-line); }
.detail-intro h3, .episodes-head h3 { margin: 0; font-size: 13px; font-weight: 600; }
.detail-intro p { margin: 9px 0 0; color: var(--p-text-2); font-size: 12px; line-height: 1.8; }
.detail-intro.collapsed p {
  display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden;
}
.intro-toggle {
  margin-top: 8px; padding: 0; border: 0; color: var(--p-text-2);
  background: transparent; font-size: 11px;
}
.intro-toggle:hover { color: var(--p-text); }
.mode-online-detail .stage-wrap {
  grid-area: stage; width: 100%; max-width: 1120px; margin: 0 auto; padding: 10px 24px 0;
  background: transparent;
}
.mode-online-detail .stage { flex: 0 0 auto; aspect-ratio: 16 / 9; height: auto; max-height: 62vh; border-radius: 12px; }
.mode-online-detail .controls {
  flex: 0 0 auto; border-top: 0; background: transparent;
}
.online-episodes {
  grid-area: ep; width: 100%; max-width: 1120px; margin: 0 auto; padding: 14px 24px 34px;
}
.episodes-head { display: flex; align-items: center; gap: 10px; margin-bottom: 12px; }
.episodes-head span { color: var(--p-muted); font-size: 10px; }
.resume-btn {
  display: inline-flex; align-items: center; gap: 5px; margin-left: auto;
  padding: 5px 11px; border: 1px solid var(--p-line); border-radius: 7px;
  color: var(--p-text-2); background: #ffffff; font-size: 10px; font-weight: 500;
  transition: background-color .14s ease, transform .14s ease, border-color .14s ease;
}
.resume-btn:hover { background: var(--p-raised); border-color: rgba(17,17,17,.16); }
.resume-btn:active { transform: scale(.96); }
.resume-btn svg { width: 12px; height: 12px; fill: currentColor; }
.source-tabs { display: flex; gap: 6px; overflow-x: auto; padding-bottom: 12px; }
.source-tabs button {
  flex: 0 0 auto; padding: 7px 12px; border: 1px solid var(--p-line); border-radius: 8px;
  color: var(--p-text-2); background: #ffffff; font-size: 11px;
  transition: background-color .14s ease, border-color .14s ease;
}
.source-tabs button:hover { background: var(--p-raised); }
.source-tabs button.active { color: #ffffff; border-color: var(--p-blue); background: var(--p-blue); }
.episode-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(112px, 1fr)); gap: 8px; }
.episode-btn {
  position: relative; overflow: hidden; padding: 9px 6px;
  border: 1px solid var(--p-line); border-radius: 8px;
  color: var(--p-text-2); background: #ffffff; font-size: 11px;
  text-overflow: ellipsis; white-space: nowrap; transition: .11s ease;
  cursor: pointer; text-align: center;
}
.episode-btn:hover { color: var(--p-text); background: var(--p-raised); }
.episode-btn:active { transform: scale(.96); }
.episode-btn.active { border-color: var(--p-blue); color: #ffffff; background: var(--p-blue); }
/* 看过但没看完：浅灰底 + 底部深色进度条 */
.episode-btn.watched { color: var(--p-text); border-color: rgba(17,17,17,.16); background: var(--p-raised); }
/* 已关联片库：蓝色细描边提示 */
.episode-btn.linked { border-color: rgba(0,82,217,.45); }
.ep-name { position: relative; z-index: 1; }
/* 关联入口：默认半透明隐藏，hover/已关联时显现 */
.ep-link {
  position: absolute; right: 3px; top: 3px; z-index: 2;
  width: 18px; height: 18px; display: grid; place-items: center;
  padding: 0; border: 0; border-radius: 5px;
  color: var(--p-muted); background: rgba(255,255,255,.9);
  opacity: 0; transition: opacity .14s ease, color .14s ease, background-color .14s ease;
}
.episode-btn:hover .ep-link { opacity: 1; }
.ep-link.on { opacity: 1; color: #0052d9; }
.ep-link:hover { color: var(--p-text); background: #ffffff; }
.ep-link svg { width: 11px; height: 11px; fill: none; stroke: currentColor; stroke-width: 1.9; stroke-linecap: round; stroke-linejoin: round; }
.episode-btn.active .ep-link { background: rgba(255,255,255,.18); color: #ffffff; }
.ep-progress {
  position: absolute; left: 0; bottom: 0; z-index: 0; height: 3px;
  background: rgba(31,35,41,.55); border-radius: 0 2px 2px 0;
  transition: width .25s ease;
}
.episode-btn.active .ep-progress { background: rgba(255,255,255,.85); }
/* 已看完：对勾标记 + 绿色调（与主应用 fab-book 绿同源） */
.episode-btn.finished { color: #15803d; border-color: rgba(22,163,74,.35); }
.ep-check {
  position: absolute; right: 4px; top: 50%; width: 12px; height: 12px;
  fill: none; stroke: #16a34a; stroke-width: 2.4; stroke-linecap: round; stroke-linejoin: round;
  transform: translateY(-50%);
}
.episode-btn.active .ep-check { stroke: #ffffff; }

/* ---- 关联片库剧集弹窗（对齐 Fluent 浅色令牌，强调色跟随皮肤） ---- */
.link-modal-card {
  width: 520px; max-width: calc(100vw - 48px); max-height: 82vh; overflow-y: auto;
  background: var(--surface, #ffffff);
  border: 1px solid var(--fluent-stroke, rgba(17,17,17,.06));
  border-radius: 16px;
  box-shadow: var(--fluent-shadow, 0 8px 28px rgba(0,0,0,.14));
  font-family: 'Segoe UI Variable Text', 'Segoe UI', 'Microsoft YaHei UI', sans-serif;
  color: var(--text, #555555);
  animation: lm-pop var(--d3, 250ms) var(--fluent-ease, cubic-bezier(.1,.9,.2,1));
}
@keyframes lm-pop {
  from { opacity: 0; transform: translateY(10px) scale(.97); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}
.link-modal-card::-webkit-scrollbar { width: 8px; }
.link-modal-card::-webkit-scrollbar-thumb {
  background: var(--scroll-thumb, rgba(0,0,0,.22));
  border-radius: 8px; border: 2px solid transparent; background-clip: content-box;
}
.link-modal-card::-webkit-scrollbar-track { background: transparent; }

.lm-header { display: flex; align-items: flex-start; gap: 12px; padding: 20px 22px 0; }
.lm-heading { flex: 1; min-width: 0; }
.lm-heading h3 { margin: 0 0 5px; font-size: 16px; font-weight: 600; color: var(--text-strong, #1f2329); }
.lm-tip { margin: 0; font-size: 12px; line-height: 1.65; color: var(--text-dim, #9aa0ac); }
.lm-close {
  flex: 0 0 auto; width: 30px; height: 30px; display: grid; place-items: center;
  border: 0; border-radius: 8px; background: transparent; color: var(--text-dim, #9aa0ac);
  cursor: pointer;
  transition: background-color var(--d1, 100ms) var(--fluent-ease, ease), color var(--d1, 100ms);
}
.lm-close:hover {
  background: color-mix(in srgb, var(--accent-ink, #1f2329) 6%, transparent);
  color: var(--text-strong, #1f2329);
}
.lm-close svg {
  width: 16px; height: 16px; fill: none; stroke: currentColor;
  stroke-width: 2; stroke-linecap: round;
}

/* 当前关联提示条：强调色浅底，不再使用独立蓝色 */
.lm-current {
  display: flex; align-items: center; gap: 9px;
  margin: 14px 22px 0; padding: 10px 12px; border-radius: 10px;
  background: color-mix(in srgb, var(--accent-ink, #1f2329) 6%, transparent);
  color: var(--accent-ink, #1f2329); font-size: 12px;
}
.lm-current-icon {
  flex: 0 0 auto; width: 15px; height: 15px; fill: none; stroke: currentColor;
  stroke-width: 2; stroke-linecap: round; stroke-linejoin: round;
}
.lm-current-text { flex: 1; min-width: 0; }
.lm-unlink {
  flex: 0 0 auto; padding: 5px 11px; border-radius: 8px;
  border: 1px solid rgba(211,47,47,.28); background: var(--surface, #ffffff);
  color: #d32f2f; font-size: 11px; cursor: pointer;
  transition: background-color var(--d1, 100ms) var(--fluent-ease, ease);
}
.lm-unlink:hover { background: rgba(211,47,47,.07); }

/* 搜索框：填充式容器 + 聚焦描边，与全局搜索同一语言 */
.lm-search {
  display: flex; align-items: center; gap: 8px;
  margin: 14px 22px 0; padding: 0 8px 0 12px; height: 42px;
  border-radius: 11px; border: 1px solid transparent;
  background: color-mix(in srgb, var(--accent-ink, #1f2329) 4%, #f4f5f8);
  transition:
    border-color var(--d2, 200ms) var(--fluent-ease, ease),
    box-shadow var(--d2, 200ms) var(--fluent-ease, ease),
    background-color var(--d2, 200ms) var(--fluent-ease, ease);
}
.lm-search:focus-within {
  background: var(--surface, #ffffff);
  border-color: color-mix(in srgb, var(--accent-ink, #1f2329) 40%, transparent);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent-ink, #1f2329) 8%, transparent);
}
.lm-search-icon {
  flex: 0 0 auto; width: 16px; height: 16px; color: var(--text-dim, #9aa0ac);
  fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round;
}
.lm-search input {
  flex: 1; min-width: 0; height: 100%; padding: 0;
  border: 0; outline: 0; background: transparent;
  font-size: 13px; font-family: inherit; color: var(--text-strong, #1f2329);
}
.lm-search input::placeholder { color: var(--text-dim, #9aa0ac); }
.lm-search button {
  flex: 0 0 auto; height: 30px; padding: 0 18px;
  border: 0; border-radius: 8px;
  background: var(--accent, #1f2329); color: var(--on-accent, #ffffff);
  font-size: 12px; font-weight: 500; cursor: pointer;
  transition: background-color var(--d1, 100ms) var(--fluent-ease, ease);
}
.lm-search button:hover { background: var(--accent-hover, #3a3f45); }
.lm-search button:active { background: var(--accent-pressed, #000000); }

.lm-list { display: flex; flex-direction: column; gap: 6px; margin: 14px 22px 20px; }
.lm-section-label { font-size: 11px; font-weight: 600; color: var(--text-dim, #9aa0ac); margin-bottom: 2px; }
.lm-empty {
  display: flex; flex-direction: column; align-items: center; gap: 10px;
  padding: 34px 0; text-align: center;
  color: var(--text-dim, #9aa0ac); font-size: 12px;
}
.lm-empty svg {
  width: 30px; height: 30px; opacity: .55;
  fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round;
}

/* 影视结果行 */
.lm-movie-row {
  display: flex; align-items: center; gap: 10px; width: 100%;
  padding: 12px 14px; text-align: left; cursor: pointer;
  border: 1px solid var(--fluent-stroke, rgba(17,17,17,.06));
  border-radius: 12px; background: var(--surface, #ffffff);
  transition:
    border-color var(--d2, 200ms) var(--fluent-ease, ease),
    background-color var(--d2, 200ms) var(--fluent-ease, ease),
    transform var(--d1, 100ms) var(--fluent-ease, ease);
}
.lm-movie-row:hover {
  border-color: var(--stroke-strong, rgba(17,17,17,.14));
  background: color-mix(in srgb, var(--accent-ink, #1f2329) 4%, transparent);
}
.lm-movie-row:active { transform: scale(.99); }
.lm-movie-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.lm-movie-text strong {
  font-size: 13.5px; font-weight: 600; color: var(--text-strong, #1f2329);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.lm-movie-meta { font-size: 11px; color: var(--text-dim, #9aa0ac); }
.lm-chevron {
  flex: 0 0 auto; width: 16px; height: 16px; color: var(--text-dim, #9aa0ac);
  fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round;
}

/* 已选影视步骤 */
.lm-back {
  display: inline-flex; align-items: center; gap: 4px; align-self: flex-start;
  margin: 14px 22px 0; padding: 4px 8px;
  border: 0; border-radius: 7px; background: transparent;
  color: var(--text, #555555); font-size: 12px; cursor: pointer;
  transition: color var(--d1, 100ms) var(--fluent-ease, ease);
}
.lm-back:hover { color: var(--accent-ink, #1f2329); }
.lm-back svg {
  width: 14px; height: 14px; fill: none; stroke: currentColor;
  stroke-width: 2; stroke-linecap: round; stroke-linejoin: round;
}
.lm-movie-head { display: flex; align-items: center; gap: 10px; margin: 12px 22px 0; }
.lm-movie-pick { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.lm-pick-label { font-size: 10.5px; color: var(--text-dim, #9aa0ac); }
.lm-movie-pick strong {
  font-size: 14px; font-weight: 600; color: var(--text-strong, #1f2329);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.lm-new-ep {
  flex: 0 0 auto; padding: 7px 13px; white-space: nowrap;
  border: 1px solid var(--accent, #1f2329); border-radius: 9px;
  background: var(--accent, #1f2329); color: var(--on-accent, #ffffff);
  font-size: 11.5px; cursor: pointer;
  transition: background-color var(--d1, 100ms) var(--fluent-ease, ease);
}
.lm-new-ep:hover:not(:disabled) { background: var(--accent-hover, #3a3f45); }
.lm-new-ep:disabled { opacity: .5; cursor: default; }
.lm-batch-btn {
  display: flex; align-items: center; justify-content: center; gap: 7px;
  width: calc(100% - 44px); margin: 12px 22px 0; padding: 11px 14px;
  border: 1px solid var(--accent, #1f2329); border-radius: 11px;
  background: var(--accent, #1f2329); color: var(--on-accent, #ffffff);
  font-size: 12.5px; font-weight: 500; cursor: pointer;
  transition:
    background-color var(--d1, 100ms) var(--fluent-ease, ease),
    transform var(--d1, 100ms) var(--fluent-ease, ease);
}
.lm-batch-btn:hover:not(:disabled) { background: var(--accent-hover, #3a3f45); }
.lm-batch-btn:active:not(:disabled) { transform: scale(.985); background: var(--accent-pressed, #000000); }
.lm-batch-btn:disabled { opacity: .5; cursor: default; }
.lm-batch-btn svg {
  width: 15px; height: 15px; fill: none; stroke: currentColor;
  stroke-width: 2; stroke-linecap: round; stroke-linejoin: round;
}

/* 剧集行：序号徽章 + 标题 + 已观看标记 */
.lm-ep-row {
  display: flex; align-items: center; gap: 11px; width: 100%;
  padding: 9px 12px; text-align: left; cursor: pointer;
  border: 1px solid var(--fluent-stroke, rgba(17,17,17,.06));
  border-radius: 11px; background: var(--surface, #ffffff);
  color: var(--text-strong, #1f2329); font-size: 12.5px;
  transition:
    border-color var(--d2, 200ms) var(--fluent-ease, ease),
    background-color var(--d2, 200ms) var(--fluent-ease, ease);
}
.lm-ep-row:hover:not(:disabled) {
  border-color: var(--stroke-strong, rgba(17,17,17,.14));
  background: color-mix(in srgb, var(--accent-ink, #1f2329) 4%, transparent);
}
.lm-ep-row:disabled { opacity: .6; cursor: default; }
.lm-ep-no {
  flex: 0 0 auto; width: 26px; height: 26px; display: grid; place-items: center;
  border-radius: 8px; font-size: 11.5px; font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--accent-ink, #1f2329);
  background: color-mix(in srgb, var(--accent-ink, #1f2329) 8%, transparent);
}
.lm-ep-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.lm-done-tag {
  flex: 0 0 auto; display: inline-flex; align-items: center; gap: 3px;
  padding: 3px 8px; border-radius: 999px;
  color: #15803d; background: rgba(22,163,74,.1); font-size: 10.5px;
}
.lm-done-tag svg {
  width: 11px; height: 11px; fill: none; stroke: currentColor;
  stroke-width: 2.4; stroke-linecap: round; stroke-linejoin: round;
}
/* ============ 全屏模式：容器全屏，自定义控件浮层化 ============ */
.stage-wrap:fullscreen {
  width: 100vw;
  height: 100vh;
  background: #000000;
  border-radius: 0;
}
.stage-wrap:fullscreen .stage {
  background: #000000;
  border-radius: 0;
}
.stage-wrap:fullscreen video {
  width: 100%;
  height: 100%;
  background: #000000;
}
/* 顶部/底部渐变遮罩，让悬浮控件在任何画面上都可读 */
.stage-wrap:fullscreen .stage::before {
  content: '';
  position: absolute; inset: 0 0 auto 0; height: 90px; z-index: 1; pointer-events: none;
  background: linear-gradient(to bottom, rgba(0,0,0,.55), transparent);
  opacity: 0; transition: opacity .25s ease;
}
/* 控制条：悬浮在画面底部的玻璃条 */
.stage-wrap:fullscreen .controls {
  position: absolute; left: 0; right: 0; bottom: 0; z-index: 3;
  flex: none; width: 100%;
  padding: 26px 28px 18px;
  border-top: 0;
  background: linear-gradient(to top, rgba(0,0,0,.72), rgba(0,0,0,.28) 62%, transparent);
  backdrop-filter: blur(14px) saturate(1.3);
  -webkit-backdrop-filter: blur(14px) saturate(1.3);
  color: #f5f5f7;
  transition: opacity .28s ease, transform .28s ease;
}
.stage-wrap:fullscreen .control-title { color: rgba(255,255,255,.92); }
.stage-wrap:fullscreen .time,
.stage-wrap:fullscreen .time b { color: rgba(255,255,255,.85); }
.stage-wrap:fullscreen .time b { color: #ffffff; }
.stage-wrap:fullscreen .controls button { color: rgba(255,255,255,.88); }
.stage-wrap:fullscreen .controls button:hover:not(:disabled) {
  color: #ffffff; background: rgba(255,255,255,.14);
}
.stage-wrap:fullscreen .play-btn {
  color: #1f2329 !important; background: #ffffff !important;
}
.stage-wrap:fullscreen .play-btn:hover { background: rgba(255,255,255,.88) !important; }
.stage-wrap:fullscreen .play-btn:disabled {
  color: rgba(255,255,255,.5) !important; background: rgba(255,255,255,.18) !important;
}
/* 全屏进度条加深对比 */
.stage-wrap:fullscreen .timeline-track { background: rgba(255,255,255,.24); box-shadow: none; }
.stage-wrap:fullscreen .timeline-buffered { background: rgba(255,255,255,.4); }
.stage-wrap:fullscreen .timeline-played { background: #ffffff; }
.stage-wrap:fullscreen .timeline::-webkit-slider-thumb {
  background: #ffffff; border-color: #1f2329;
  box-shadow: 0 1px 6px rgba(0,0,0,.5);
}
/* 自动隐藏：鼠标静止后控件和顶部渐变一起淡出，光标也隐藏 */
.stage-wrap.controls-hidden:fullscreen { cursor: none; }
.stage-wrap.controls-hidden:fullscreen .controls {
  opacity: 0; transform: translateY(12px); pointer-events: none;
}
.stage-wrap.controls-hidden:fullscreen .stage::before { opacity: 0; }
.stage-wrap:not(.controls-hidden):fullscreen .stage::before { opacity: 1; }
/* 暂停时空状态文字（全屏黑底下） */
.stage-wrap:fullscreen .welcome h2 { color: #f5f5f7; }
.stage-wrap:fullscreen .welcome p { color: rgba(255,255,255,.6); }
/* 在线详情态的舞台有圆角/宽度/透明背景限制，全屏全部重置 */
.mode-online-detail .stage-wrap:fullscreen {
  width: 100vw; max-width: none; margin: 0; padding: 0;
  background: #000000;
}
.mode-online-detail .stage-wrap:fullscreen .stage {
  aspect-ratio: auto; max-height: none; height: 100%; border-radius: 0;
  background: #000000;
}
.mode-online-detail .stage-wrap:fullscreen .controls { background: transparent; }

@media (max-width: 1100px) {
  .control-title { display: none; }
  .control-row { gap: 6px; padding-inline: 9px; }
  .volume { width: 54px; }
}
@media (max-width: 900px) {
  .player-toolbar { grid-template-columns: auto 1fr; gap: 10px; }
  .toolbar-title { display: none; }
  .mode-tabs { justify-self: start; }
  .player-body { grid-template-columns: minmax(370px,1fr) 270px; }
  .toolbar-actions .plain-btn { font-size: 0; }
  .volume-icon, .volume { display: none; }
  .result-grid { grid-template-columns: repeat(auto-fill, minmax(128px, 1fr)); gap: 12px; }
  .detail-hero { gap: 14px; }
  .detail-poster { flex-basis: 112px; width: 112px; }
  .detail-meta h2 { font-size: 17px; }
  .online-search-view, .online-info, .online-episodes,
  .mode-online-detail .stage-wrap { padding-left: 14px; padding-right: 14px; }
}
</style>
