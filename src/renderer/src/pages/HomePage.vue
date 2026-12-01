<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { NSpin } from 'naive-ui'
import type {
  StatsOverview,
  StatusCount,
  HomeStats,
  HeatDay,
  HomeTimelineItem,
  HomeTimelineKind,
  Movie,
  Book,
  Game
} from '@shared/types'
import {
  MOVIE_STATUS_LABELS,
  BOOK_STATUS_LABELS,
  GAME_STATUS_LABELS
} from '@shared/types'
import { toImgUrl } from '@/utils/image'
import { useInfiniteScroll } from '@/utils/infiniteScroll'
import MovieDetailModal from '@/components/MovieDetailModal.vue'
import BookDetailModal from '@/components/book/BookDetailModal.vue'
import GameDetailModal from '@/components/game/GameDetailModal.vue'
import MovieFormModal from '@/components/MovieFormModal.vue'
import BookFormModal from '@/components/book/BookFormModal.vue'
import GameFormModal from '@/components/game/GameFormModal.vue'

const overview = ref<StatsOverview | null>(null)
const home = ref<HomeStats | null>(null)
const nickname = ref('MookNote')
const loading = ref(true)

// ── 全部记录时间线抽屉 ──
const TIMELINE_PAGE_SIZE = 50
const TIMELINE_KINDS: HomeTimelineKind[] = ['movie', 'book', 'game', 'note', 'person']
const timelineShow = ref(false)
const timelineFiltersOpen = ref(false)
const timelineHiddenKinds = ref<HomeTimelineKind[]>([])
const visibleTimelineKinds = computed(() =>
  TIMELINE_KINDS.filter((kind) => !timelineHiddenKinds.value.includes(kind))
)
const timelineShowAllKinds = computed(
  () => visibleTimelineKinds.value.length === TIMELINE_KINDS.length
)
const timelineItems = ref<HomeTimelineItem[]>([])
const timelineOffset = ref(0)
const timelineLoading = ref(false)
const timelineHasMore = ref(true)
const timelineError = ref('')
const timelineScroll = ref<HTMLElement | null>(null)
const timelineSentinel = ref<HTMLElement | null>(null)
const timelineDrawer = ref<HTMLElement | null>(null)
let timelineRequestVersion = 0

async function loadTimeline(reset = false): Promise<void> {
  if (reset) {
    timelineRequestVersion += 1
    timelineItems.value = []
    timelineOffset.value = 0
    timelineHasMore.value = true
    timelineError.value = ''
  } else if (timelineLoading.value) {
    return
  }

  const requestVersion = timelineRequestVersion
  const selectedKinds = [...visibleTimelineKinds.value]
  if (!timelineHasMore.value) return
  if (!selectedKinds.length) {
    timelineHasMore.value = false
    timelineLoading.value = false
    return
  }

  timelineLoading.value = true
  timelineError.value = ''
  const targetCount = timelineItems.value.length + TIMELINE_PAGE_SIZE
  const visibleKinds = new Set(selectedKinds)
  try {
    // 主进程负责过滤；这里再次过滤作为运行中旧 preload 丢弃 kinds 参数时的兼容兜底。
    // timelineOffset 记录数据库实际返回数量，避免过滤后用可见数量作 offset 导致重复。
    while (timelineItems.value.length < targetCount && timelineHasMore.value) {
      const page = await window.mook.stats.timeline(
        timelineOffset.value,
        TIMELINE_PAGE_SIZE,
        selectedKinds
      )
      if (requestVersion !== timelineRequestVersion) return

      timelineOffset.value += page.items.length
      timelineItems.value.push(...page.items.filter((item) => visibleKinds.has(item.kind)))
      timelineHasMore.value = page.hasMore
      if (!page.items.length) break
    }
  } catch {
    if (requestVersion === timelineRequestVersion) {
      timelineError.value = '记录加载失败，请稍后重试'
    }
  } finally {
    if (requestVersion === timelineRequestVersion) {
      timelineLoading.value = false
    }
  }
}

async function openTimeline(): Promise<void> {
  timelineShow.value = true
  await nextTick()
  timelineDrawer.value?.focus()
  if (!timelineItems.value.length) await loadTimeline(true)
}

function closeTimeline(): void {
  timelineShow.value = false
}

function retryTimeline(): void {
  timelineHasMore.value = true
  void loadTimeline()
}

function normalizeTimelineKinds(value: unknown): HomeTimelineKind[] {
  if (!Array.isArray(value)) return []
  return [...new Set(value.filter((kind): kind is HomeTimelineKind =>
    typeof kind === 'string' && TIMELINE_KINDS.includes(kind as HomeTimelineKind)
  ))]
}

function timelineKindVisible(kind: HomeTimelineKind): boolean {
  return !timelineHiddenKinds.value.includes(kind)
}

function toggleTimelineKind(kind: HomeTimelineKind): void {
  timelineHiddenKinds.value = timelineKindVisible(kind)
    ? [...timelineHiddenKinds.value, kind]
    : timelineHiddenKinds.value.filter((hidden) => hidden !== kind)

  const selectedKinds = new Set(visibleTimelineKinds.value)
  timelineItems.value = timelineItems.value.filter((item) => selectedKinds.has(item.kind))
  timelineScroll.value?.scrollTo({ top: 0 })
  void loadTimeline(true)
  void window.mook.prefs
    .set('homeTimelineHiddenKinds', [...timelineHiddenKinds.value])
    .catch(() => undefined)
}

useInfiniteScroll(timelineSentinel, () => loadTimeline(), {
  root: () => timelineScroll.value,
  canLoad: () =>
    timelineShow.value &&
    timelineHasMore.value &&
    !timelineLoading.value &&
    !timelineError.value,
  margin: '240px 0px'
})

function timelineDate(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso.slice(0, 10)
  const prefix = date.getFullYear() === new Date().getFullYear() ? '' : `${date.getFullYear()}年`
  return `${prefix}${date.getMonth() + 1}月${date.getDate()}日`
}

function timelineTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

function timelineStatus(item: HomeTimelineItem): string {
  if (!item.status) return ''
  if (item.kind === 'movie') {
    return (MOVIE_STATUS_LABELS as Record<string, string>)[item.status] ?? item.status
  }
  if (item.kind === 'book') {
    return (BOOK_STATUS_LABELS as Record<string, string>)[item.status] ?? item.status
  }
  if (item.kind === 'game') {
    return (GAME_STATUS_LABELS as Record<string, string>)[item.status] ?? item.status
  }
  return ''
}

// ── 封面瓦片（进行中 / 最近添加共用） ──
type TileKind = 'movie' | 'book' | 'game'
interface Tile {
  id: string
  title: string
  cover: string | null
  kind: TileKind
  createdAt: string
}
const TILE_KIND_LABEL: Record<TileKind, string> = {
  movie: '影视',
  book: '书籍',
  game: '游戏'
}

const inProgress = ref<Tile[]>([])
const recent = ref<Tile[]>([])

// 封面行内滚轮 → 横向滚动（仅在内容溢出可横滚时拦截，避免挡住页面纵向滚动）
function onShelfWheel(e: WheelEvent): void {
  const el = e.currentTarget as HTMLElement
  if (el.scrollWidth <= el.clientWidth || e.deltaY === 0) return
  el.scrollLeft += e.deltaY
  e.preventDefault()
}

// 三个详情弹窗
const detailId = ref<string | null>(null)
const detailKind = ref<TileKind | null>(null)
const detailShow = ref(false)
function openTile(t: Tile): void {
  detailKind.value = t.kind
  detailId.value = t.id
  detailShow.value = true
}

// 编辑表单：详情弹窗的 edit 事件在此承接（与 TagsPage 同一模式）
const formShow = ref(false)
const formEditId = ref<string | null>(null)
const movieFormRef = ref<InstanceType<typeof MovieFormModal> | null>(null)
const bookFormRef = ref<InstanceType<typeof BookFormModal> | null>(null)
const gameFormRef = ref<InstanceType<typeof GameFormModal> | null>(null)

function openEdit(id: string): void {
  detailShow.value = false
  formEditId.value = id
  formShow.value = true
  if (detailKind.value === 'movie') void movieFormRef.value?.hydrate()
  else if (detailKind.value === 'book') void bookFormRef.value?.hydrate()
  else if (detailKind.value === 'game') void gameFormRef.value?.hydrate()
}

// 编辑保存后刷新书架与时间线
function onFormSaved(): void {
  void loadShelves()
  void loadTimeline(true)
}

const KINDS: {
  key: 'movies' | 'books' | 'games'
  title: string
  labels: Record<string, string>
}[] = [
  { key: 'movies', title: '影视', labels: MOVIE_STATUS_LABELS },
  { key: 'books', title: '书籍', labels: BOOK_STATUS_LABELS },
  { key: 'games', title: '游戏', labels: GAME_STATUS_LABELS }
]

// ── 贡献热力图：按「周」分列，每列 7 格（周日起），对齐 GitHub ──
interface Cell extends HeatDay {
  level: number
}
interface Week {
  cells: (Cell | null)[]
  month: string | null
}

const MONTHS = ['1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月']
const CALENDAR_WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六']
const calendarNow = new Date()
const calendarYear = calendarNow.getFullYear()
const calendarMonth = calendarNow.getMonth()
const calendarToday = calendarNow.getDate()
const calendarTitle = `${calendarYear}年 ${MONTHS[calendarMonth]}`
const calendarFeature = ref<HomeTimelineItem | null>(null)
const calendarFeatureLoading = ref(false)

async function refreshCalendarFeature(): Promise<void> {
  if (calendarFeatureLoading.value) return
  calendarFeatureLoading.value = true
  try {
    const currentKey = calendarFeature.value
      ? `${calendarFeature.value.kind}:${calendarFeature.value.id}`
      : ''
    let next = await window.mook.stats.randomMedia()
    for (let attempt = 0; attempt < 2 && next && `${next.kind}:${next.id}` === currentKey; attempt++) {
      next = await window.mook.stats.randomMedia()
    }
    calendarFeature.value = next
  } finally {
    calendarFeatureLoading.value = false
  }
}

interface CalendarDay {
  day: number
  date: string
  count: number
}

const calendarDays = computed<(CalendarDay | null)[]>(() => {
  const countByDate = new Map((home.value?.days ?? []).map((d) => [d.date, d.count]))
  const firstDay = new Date(calendarYear, calendarMonth, 1).getDay()
  const daysInMonth = new Date(calendarYear, calendarMonth + 1, 0).getDate()
  const cells: (CalendarDay | null)[] = Array.from({ length: firstDay }, () => null)

  for (let day = 1; day <= daysInMonth; day++) {
    const month = String(calendarMonth + 1).padStart(2, '0')
    const date = `${calendarYear}-${month}-${String(day).padStart(2, '0')}`
    cells.push({ day, date, count: countByDate.get(date) ?? 0 })
  }
  return cells
})

function levelOf(count: number): number {
  if (count <= 0) return 0
  if (count <= 2) return 1
  if (count <= 5) return 2
  if (count <= 9) return 3
  return 4
}

const weeks = computed<Week[]>(() => {
  const days = home.value?.days ?? []
  if (!days.length) return []
  // 第一天是周几，就在前面补 null 让首列从周日开始
  const firstDow = new Date(days[0].date + 'T00:00:00').getDay()
  const stream: (Cell | null)[] = [
    ...Array.from({ length: firstDow }, () => null),
    ...days.map((d) => ({ ...d, level: levelOf(d.count) }))
  ]
  const out: Week[] = []
  for (let i = 0; i < stream.length; i += 7) {
    const cells = stream.slice(i, i + 7)
    while (cells.length < 7) cells.push(null)
    const first = cells.find((c): c is Cell => !!c)
    out.push({ cells, month: first ? MONTHS[Number(first.date.slice(5, 7)) - 1] : null })
  }
  // 月份标签去重：与上一列出现在同一月则清空
  let last = -1
  for (const w of out) {
    if (!w.month) continue
    const idx = MONTHS.indexOf(w.month)
    if (idx === last) w.month = null
    else last = idx
  }
  return out
})

const longestStreak = computed(() => {
  let best = 0
  let run = 0
  for (const d of home.value?.days ?? []) {
    if (d.count > 0) {
      run++
      best = Math.max(best, run)
    } else run = 0
  }
  return best
})

// ── 热力图格子悬停 / 点击：查看当天条目 ──
type DayKind = 'movie' | 'book' | 'game' | 'person' | 'note'
interface DayItem {
  kind: DayKind
  id: string
  title: string
  cover: string | null
}
const KIND_LABEL: Record<DayKind, string> = {
  movie: '影视',
  book: '书籍',
  game: '游戏',
  person: '人物',
  note: '笔记'
}
// 底部分类跳转：只显示当天出现过的分类（人物归入…无列表页，不提供跳转）
const KIND_ROUTE: Partial<Record<DayKind, { label: string; to: string }>> = {
  movie: { label: '影视', to: '/movies' },
  book: { label: '阅读', to: '/books' },
  game: { label: '游戏', to: '/games' },
  note: { label: '笔记', to: '/notes' }
}
const dayCache = new Map<string, DayItem[]>()
const tip = ref<{ x: number; y: number; date: string; items: DayItem[] | null } | null>(null)
const pinned = ref<{ date: string; items: DayItem[] | null } | null>(null)
let tipSeq = 0
const router = useRouter()

function fmtDay(date: string): string {
  const [y, m, d] = date.split('-').map(Number)
  return `${y} 年 ${m} 月 ${d} 日`
}
const tipPos = computed(() => {
  if (!tip.value) return {}
  const w = 250
  const left =
    tip.value.x + 14 + w > window.innerWidth ? tip.value.x - w - 10 : tip.value.x + 14
  const top = Math.min(tip.value.y + 14, window.innerHeight - 220)
  return { left: left + 'px', top: top + 'px', width: w + 'px' }
})

async function loadDay(date: string): Promise<DayItem[]> {
  const cached = dayCache.get(date)
  if (cached) return cached
  const items = (await window.mook.stats.dayItems(date)).map((r) => ({
    ...r,
    kind: r.kind as DayKind
  }))
  dayCache.set(date, items)
  return items
}

async function onCellEnter(e: MouseEvent, c: Cell): Promise<void> {
  if (!c.count || pinned.value) {
    tip.value = null
    return
  }
  tip.value = { x: e.clientX, y: e.clientY, date: c.date, items: dayCache.get(c.date) ?? null }
  if (!dayCache.has(c.date)) {
    const seq = ++tipSeq
    const items = await loadDay(c.date)
    if (seq === tipSeq && tip.value?.date === c.date) {
      tip.value = { ...tip.value, items }
    }
  }
}
function onCellMove(e: MouseEvent): void {
  if (tip.value) tip.value = { ...tip.value, x: e.clientX, y: e.clientY }
}
function onCellLeave(): void {
  tipSeq++
  tip.value = null
}

// 点击格子：常驻面板。优先用缓存，否则先展示加载态
async function onCellClick(c: Cell): Promise<void> {
  if (!c.count) return
  onCellLeave()
  pinned.value = { date: c.date, items: dayCache.get(c.date) ?? null }
  if (!dayCache.has(c.date)) {
    pinned.value = { ...pinned.value, items: await loadDay(c.date) }
  }
}
function closePinned(): void {
  pinned.value = null
}

// 常驻面板里点条目：影视/书籍/游戏打开详情；人物/笔记暂无首页详情，不处理
function openDayItem(it: DayItem): void {
  if (it.kind === 'movie' || it.kind === 'book' || it.kind === 'game') {
    detailKind.value = it.kind
    detailId.value = it.id
    detailShow.value = true
  }
}

const pinnedLinks = computed(() => {
  const kinds = new Set<DayKind>(pinned.value?.items?.map((i: DayItem) => i.kind) ?? [])
  return (Object.keys(KIND_ROUTE) as DayKind[])
    .filter((k) => kinds.has(k))
    .map((k) => KIND_ROUTE[k]!)
})

function goKind(to: string): void {
  closePinned()
  void router.push(to)
}

function kindRows(key: 'movies' | 'books' | 'games'): StatusCount[] {
  return overview.value?.[key].byStatus ?? []
}
function kindPct(key: 'movies' | 'books' | 'games', count: number): number {
  const total = overview.value?.[key].total ?? 0
  return total > 0 ? (count / total) * 100 : 0
}

const RECENT_PER_KIND = 6

function toMovieTile(m: Movie): Tile {
  return { id: m.id, title: m.title, cover: m.posterPath, kind: 'movie', createdAt: m.createdAt }
}
function toBookTile(b: Book): Tile {
  return { id: b.id, title: b.title, cover: b.coverPath, kind: 'book', createdAt: b.createdAt }
}
function toGameTile(g: Game): Tile {
  return { id: g.id, title: g.title, cover: g.coverPath, kind: 'game', createdAt: g.createdAt }
}

async function loadShelves(): Promise<void> {
  const [watching, reading, playing, movies, books, games] = await Promise.all([
    window.mook.movie.list({ status: 'watching', sortMode: 0, limit: RECENT_PER_KIND }),
    window.mook.book.list({ status: 'reading', sortMode: 0, limit: RECENT_PER_KIND }),
    window.mook.game.list({ status: 'playing', sortMode: 0, limit: RECENT_PER_KIND }),
    window.mook.movie.list({ sortMode: 1, limit: RECENT_PER_KIND }),
    window.mook.book.list({ sortMode: 1, limit: RECENT_PER_KIND }),
    window.mook.game.list({ sortMode: 1, limit: RECENT_PER_KIND })
  ])
  inProgress.value = [
    ...watching.map(toMovieTile),
    ...reading.map(toBookTile),
    ...playing.map(toGameTile)
  ]
  recent.value = [...movies.map(toMovieTile), ...books.map(toBookTile), ...games.map(toGameTile)]
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
    .slice(0, 12)
}

onMounted(async () => {
  try {
    const [ov, hm, prefs, feature] = await Promise.all([
      window.mook.stats.overview(),
      window.mook.stats.home(),
      window.mook.prefs.all(),
      window.mook.stats.randomMedia()
    ])
    overview.value = ov
    home.value = hm
    calendarFeature.value = feature
    nickname.value = (prefs.nickname as string) || 'MookNote'
    timelineHiddenKinds.value = normalizeTimelineKinds(prefs.homeTimelineHiddenKinds)
    void loadShelves()
  } finally {
    loading.value = false
  }
})
</script>

<template>
  <div class="page">
    <NSpin :show="loading">
      <div class="head">
        <div>
          <h1 class="hello">{{ nickname }}</h1>
          <p class="hello-sub">记录你看过、读过、玩过的一切</p>
        </div>
        <button
          v-if="home"
          type="button"
          class="head-stat"
          aria-label="查看全部记录时间线"
          @click="openTimeline"
        >
          <span><strong>{{ home.totalCount }}</strong> 条记录 · {{ home.activeDays }} 个活跃日</span>
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="m9 18 6-6-6-6" />
          </svg>
        </button>
      </div>

      <div v-if="home" class="activity-row">
        <section class="card calendar-card">
          <div class="calendar-head">
            <span class="calendar-title">{{ calendarTitle }}</span>
            <span class="calendar-today">
              <span class="muted">今天 {{ calendarToday }} 日</span>
              <button
                type="button"
                class="calendar-feature-refresh"
                :class="{ loading: calendarFeatureLoading }"
                :disabled="calendarFeatureLoading"
                title="换一条记录"
                aria-label="换一条随机记录"
                @click="refreshCalendarFeature"
              >
                <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M20 7h-5V2" /><path d="M20 7a8 8 0 1 0 1.5 7" />
                </svg>
              </button>
            </span>
          </div>
          <div class="calendar-feature">
            <Transition name="calendar-feature-swap" mode="out-in">
              <article
                v-if="calendarFeature"
                :key="calendarFeature.kind + calendarFeature.id"
                class="calendar-feature-content"
              >
                <div class="calendar-feature-poster">
                  <img
                    v-if="calendarFeature.cover"
                    :src="toImgUrl(calendarFeature.cover)"
                    :alt="calendarFeature.title"
                    class="calendar-feature-cover"
                  />
                  <span v-else class="calendar-feature-cover calendar-feature-cover-empty" :class="'k-' + calendarFeature.kind">
                    {{ calendarFeature.title.slice(0, 1) }}
                  </span>
                  <span class="calendar-feature-kind" :class="'k-' + calendarFeature.kind">
                    {{ KIND_LABEL[calendarFeature.kind] }}
                  </span>
                </div>
                <div class="calendar-feature-info">
                  <strong :title="calendarFeature.title">{{ calendarFeature.title }}</strong>
                  <span>记录于 {{ timelineDate(calendarFeature.createdAt) }}</span>
                </div>
              </article>
              <div v-else key="empty" class="calendar-feature-empty">还没有影视、书籍或游戏记录</div>
            </Transition>
          </div>
          <div class="calendar-weekdays" aria-hidden="true">
            <span v-for="weekday in CALENDAR_WEEKDAYS" :key="weekday">{{ weekday }}</span>
          </div>
          <div class="calendar-grid" aria-label="本月日历">
            <template v-for="(day, index) in calendarDays" :key="day?.date ?? 'blank-' + index">
              <span
                v-if="day"
                class="calendar-day"
                :class="{ today: day.day === calendarToday, active: day.count > 0 }"
                :title="day.count ? `${day.date} · ${day.count} 条记录` : day.date"
              >
                {{ day.day }}
                <span v-if="day.count" class="calendar-dot" aria-hidden="true"></span>
              </span>
              <span v-else class="calendar-day blank"></span>
            </template>
          </div>
        </section>

        <section class="card heat-card">
          <div class="card-title">
            <span>{{ home.days[home.days.length - 1]?.count ? '今天也有新记录' : '最近一年的记录' }}</span>
            <span class="muted">最长连续 {{ longestStreak }} 天</span>
          </div>
          <div class="heat-scroll">
            <div class="heat">
              <div class="heat-months">
                <span v-for="(w, i) in weeks" :key="'m' + i" class="heat-month">
                  {{ w.month ?? '' }}
                </span>
              </div>
              <div class="heat-grid">
                <div v-for="(w, i) in weeks" :key="'w' + i" class="heat-col">
                  <div
                    v-for="(c, j) in w.cells"
                    :key="j"
                    class="heat-cell"
                    :class="[c ? 'lvl' + c.level : 'blank', { hoverable: c && c.count > 0 }]"
                    @mouseenter="c && onCellEnter($event, c)"
                    @mousemove="onCellMove"
                    @mouseleave="onCellLeave"
                    @click="c && onCellClick(c)"
                  ></div>
                </div>
              </div>
            </div>
          </div>
          <div class="heat-legend">
            <span class="muted">少</span>
            <span class="heat-cell lvl0"></span>
            <span class="heat-cell lvl1"></span>
            <span class="heat-cell lvl2"></span>
            <span class="heat-cell lvl3"></span>
            <span class="heat-cell lvl4"></span>
            <span class="muted">多</span>
          </div>
        </section>
      </div>

      <div v-if="inProgress.length || recent.length" class="shelf-row">
        <section v-if="inProgress.length" class="card shelf-card">
          <div class="card-title">
            <span>进行中</span>
            <span class="muted">继续上次的记录</span>
          </div>
          <div class="shelf" @wheel="onShelfWheel">
            <button
              v-for="t in inProgress"
              :key="t.kind + t.id"
              type="button"
              class="tile"
              :title="t.title"
              @click="openTile(t)"
            >
              <img v-if="t.cover" :src="toImgUrl(t.cover)" :alt="t.title" class="tile-img" />
              <div v-else class="tile-img tile-empty">
                <span>{{ t.title.slice(0, 1) }}</span>
              </div>
              <span class="tile-kind" :class="'tk-' + t.kind">{{ TILE_KIND_LABEL[t.kind] }}</span>
              <span class="tile-name">{{ t.title }}</span>
            </button>
          </div>
        </section>

        <section v-if="recent.length" class="card shelf-card">
          <div class="card-title">
            <span>最近添加</span>
            <span class="muted">最新录入的 {{ recent.length }} 条</span>
          </div>
          <div class="shelf" @wheel="onShelfWheel">
            <button
              v-for="t in recent"
              :key="t.kind + t.id"
              type="button"
              class="tile"
              :title="t.title"
              @click="openTile(t)"
            >
              <img v-if="t.cover" :src="toImgUrl(t.cover)" :alt="t.title" class="tile-img" />
              <div v-else class="tile-img tile-empty">
                <span>{{ t.title.slice(0, 1) }}</span>
              </div>
              <span class="tile-kind" :class="'tk-' + t.kind">{{ TILE_KIND_LABEL[t.kind] }}</span>
              <span class="tile-name">{{ t.title }}</span>
            </button>
          </div>
        </section>
      </div>

      <div class="cards">
        <section v-for="kind in KINDS" :key="kind.key" class="card">
          <div class="card-title">
            <span>{{ kind.title }}</span>
            <span class="muted">
              {{ overview?.[kind.key].total }} 部
              <template v-if="overview?.[kind.key].avgRating != null">
                · ★ {{ overview?.[kind.key].avgRating }}
              </template>
            </span>
          </div>
          <div v-for="s in kindRows(kind.key)" :key="s.status" class="mini-row">
            <span class="mini-label">{{ kind.labels[s.status] ?? s.status }}</span>
            <div class="mini-track">
              <div class="mini-fill" :style="{ width: kindPct(kind.key, s.count) + '%' }"></div>
            </div>
            <span class="mini-count">{{ s.count }}</span>
          </div>
        </section>
      </div>
    </NSpin>

    <!-- 热力图当天条目浮层（跟随鼠标，轻量预览） -->
    <Teleport to="body">
      <div v-if="tip" class="heat-tip" :style="tipPos">
        <div class="heat-tip-head">
          <span>{{ fmtDay(tip.date) }}</span>
          <span class="heat-tip-count">{{ tip.items?.length ?? 0 }} 条</span>
        </div>
        <div v-if="tip.items === null" class="heat-tip-loading">加载中…</div>
        <ul v-else-if="tip.items.length" class="heat-tip-list">
          <li v-for="(it, i) in tip.items.slice(0, 8)" :key="i">
            <img
              v-if="it.cover"
              :src="toImgUrl(it.cover)"
              class="heat-tip-cover"
              loading="lazy"
            />
            <span v-else class="heat-tip-cover heat-tip-cover-empty">
              {{ it.title.slice(0, 1) }}
            </span>
            <span class="heat-tip-kind" :class="'k-' + it.kind">{{ KIND_LABEL[it.kind] }}</span>
            <span class="heat-tip-title">{{ it.title }}</span>
          </li>
          <li v-if="tip.items.length > 8" class="heat-tip-more">
            等 {{ tip.items.length }} 条，点击查看
          </li>
        </ul>
        <div v-else class="heat-tip-empty">当天没有记录</div>
      </div>

      <!-- 点击格子后的常驻面板 -->
      <transition name="day-pop">
        <div v-if="pinned" class="day-mask" @click.self="closePinned">
          <div class="day-panel">
            <div class="day-head">
              <div>
                <div class="day-title">{{ fmtDay(pinned.date) }}</div>
                <div class="day-count">{{ pinned.items?.length ?? 0 }} 条记录</div>
              </div>
              <button class="day-close" title="关闭" @click="closePinned">
                <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
                  <path d="M18 6 6 18M6 6l12 12" />
                </svg>
              </button>
            </div>

            <div v-if="pinned.items === null" class="day-loading">加载中…</div>
            <div v-else-if="!pinned.items.length" class="day-loading">当天没有记录</div>
            <ul v-else class="day-list">
              <li
                v-for="it in pinned.items"
                :key="it.kind + it.id"
                class="day-row"
                :class="{ clickable: it.kind === 'movie' || it.kind === 'book' || it.kind === 'game' }"
                @click="openDayItem(it)"
              >
                <img v-if="it.cover" :src="toImgUrl(it.cover)" class="day-cover" loading="lazy" />
                <span v-else class="day-cover day-cover-empty">{{ it.title.slice(0, 1) }}</span>
                <span class="day-meta">
                  <span class="day-kind" :class="'k-' + it.kind">{{ KIND_LABEL[it.kind] }}</span>
                  <span class="day-name">{{ it.title }}</span>
                </span>
              </li>
            </ul>

            <div v-if="pinnedLinks.length" class="day-footer">
              <button
                v-for="link in pinnedLinks"
                :key="link.to"
                class="day-link"
                @click="goKind(link.to)"
              >
                查看{{ link.label }}界面
                <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M5 12h14" /><path d="m12 5 7 7-7 7" />
                </svg>
              </button>
            </div>
          </div>
        </div>
      </transition>
    </Teleport>

    <Teleport to="body">
      <Transition name="timeline-drawer">
        <div v-if="timelineShow" class="timeline-mask" @click.self="closeTimeline">
          <aside
            ref="timelineDrawer"
            class="timeline-drawer"
            role="dialog"
            aria-modal="true"
            aria-labelledby="timeline-title"
            tabindex="-1"
            @keydown.esc="closeTimeline"
          >
            <header class="timeline-head">
              <div>
                <h2 id="timeline-title">全部记录</h2>
                <p>
                  {{ home?.totalCount ?? timelineItems.length }} 条记录 ·
                  显示 {{ visibleTimelineKinds.length }} 类
                </p>
              </div>
              <div class="timeline-actions">
                <button
                  type="button"
                  class="timeline-filter-toggle"
                  :class="{ filtered: !timelineShowAllKinds }"
                  :aria-expanded="timelineFiltersOpen"
                  aria-label="设置显示类别"
                  title="设置显示类别"
                  @click="timelineFiltersOpen = !timelineFiltersOpen"
                >
                  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M4 5h16M7 12h10M10 19h4" />
                  </svg>
                </button>
                <button type="button" class="timeline-close" title="关闭" @click="closeTimeline">
                  <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
                    <path d="M18 6 6 18M6 6l12 12" />
                  </svg>
                </button>
              </div>
            </header>

            <Transition name="timeline-filter">
              <section v-if="timelineFiltersOpen" class="timeline-filter-panel" aria-label="记录类别设置">
                <div class="timeline-filter-copy">
                  <strong>显示类别</strong>
                  <span>关闭的类别不会出现在时间线中</span>
                </div>
                <div class="timeline-filter-options">
                  <button
                    v-for="kind in TIMELINE_KINDS"
                    :key="kind"
                    type="button"
                    class="timeline-filter-option"
                    :class="[{ active: timelineKindVisible(kind) }, 'k-' + kind]"
                    :aria-pressed="timelineKindVisible(kind)"
                    @click="toggleTimelineKind(kind)"
                  >
                    <span class="timeline-filter-dot" aria-hidden="true"></span>
                    {{ KIND_LABEL[kind] }}
                    <svg v-if="timelineKindVisible(kind)" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="m5 12 4 4L19 6" />
                    </svg>
                  </button>
                </div>
              </section>
            </Transition>

            <div ref="timelineScroll" class="timeline-body">
              <div v-if="timelineLoading && !timelineItems.length" class="timeline-state">
                <NSpin size="small" />
                <span>正在整理时间线…</span>
              </div>

              <div v-else-if="!timelineItems.length && !timelineError" class="timeline-empty">
                <span class="timeline-empty-mark">○</span>
                <strong>{{ visibleTimelineKinds.length ? '当前类别还没有记录' : '所有类别都已隐藏' }}</strong>
                <span v-if="visibleTimelineKinds.length">
                  新增符合当前类别的记录后，它会出现在这里。
                </span>
                <span v-else>打开上方的类别筛选，即可重新显示记录。</span>
              </div>

              <div v-else class="timeline-list">
                <article v-for="item in timelineItems" :key="item.kind + item.id" class="timeline-entry">
                  <time :datetime="item.createdAt" class="timeline-stamp">
                    <strong>{{ timelineDate(item.createdAt) }}</strong>
                    <span>{{ timelineTime(item.createdAt) }}</span>
                  </time>
                  <span class="timeline-rail" aria-hidden="true">
                    <i :class="'k-' + item.kind"></i>
                  </span>
                  <div class="timeline-record">
                    <img v-if="item.cover" :src="toImgUrl(item.cover)" class="timeline-cover" loading="lazy" />
                    <span v-else class="timeline-cover timeline-cover-empty" :class="'k-' + item.kind">
                      {{ item.title.slice(0, 1) }}
                    </span>
                    <div class="timeline-info">
                      <div class="timeline-title-row">
                        <span class="timeline-kind" :class="'k-' + item.kind">{{ KIND_LABEL[item.kind] }}</span>
                        <h3>{{ item.title }}</h3>
                      </div>
                      <div v-if="timelineStatus(item) || item.rating != null" class="timeline-meta">
                        <span v-if="timelineStatus(item)">{{ timelineStatus(item) }}</span>
                        <span v-if="item.rating != null">★ {{ item.rating.toFixed(1) }}</span>
                      </div>
                      <p v-if="item.description">{{ item.description }}</p>
                    </div>
                  </div>
                </article>

                <div v-if="timelineError" class="timeline-load-state error">
                  <span>{{ timelineError }}</span>
                  <button type="button" @click="retryTimeline">重新加载</button>
                </div>
                <div v-else-if="timelineHasMore" ref="timelineSentinel" class="timeline-load-state">
                  <NSpin v-if="timelineLoading" size="small" />
                  <span>{{ timelineLoading ? '正在加载更多…' : '继续滚动加载更多' }}</span>
                </div>
                <div v-else class="timeline-load-state">已经到底了 · 共 {{ timelineItems.length }} 条</div>
              </div>
            </div>
          </aside>
        </div>
      </Transition>
    </Teleport>

    <MovieDetailModal v-if="detailKind === 'movie'" v-model:show="detailShow" :id="detailId" @edit="openEdit" />
    <BookDetailModal v-if="detailKind === 'book'" v-model:show="detailShow" :id="detailId" @edit="openEdit" />
    <GameDetailModal v-if="detailKind === 'game'" v-model:show="detailShow" :id="detailId" @edit="openEdit" />

    <MovieFormModal
      v-if="detailKind === 'movie'"
      ref="movieFormRef"
      v-model:show="formShow"
      :edit-id="formEditId"
      @saved="onFormSaved"
    />
    <BookFormModal
      v-else-if="detailKind === 'book'"
      ref="bookFormRef"
      v-model:show="formShow"
      :edit-id="formEditId"
      @saved="onFormSaved"
    />
    <GameFormModal
      v-else-if="detailKind === 'game'"
      ref="gameFormRef"
      v-model:show="formShow"
      :edit-id="formEditId"
      @saved="onFormSaved"
    />
  </div>
</template>

<style scoped>
.page {
  padding: 26px 30px 40px;
  max-width: 1200px;
  margin: 0 auto;
}
.head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  margin-bottom: 18px;
}
.hello {
  font-size: 24px;
  font-weight: 700;
  color: var(--text-strong);
}
.hello-sub {
  font-size: 13px;
  color: #8a909c;
  margin-top: 4px;
}
.head-stat {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px 6px 14px;
  border: 1px solid #d8dee4;
  border-radius: 999px;
  background: #f6f8fa;
  color: #57606a;
  font: inherit;
  font-size: 13px;
  white-space: nowrap;
  cursor: pointer;
  transition:
    border-color 0.14s cubic-bezier(0.2, 0, 0, 1),
    background 0.14s cubic-bezier(0.2, 0, 0, 1),
    transform 0.14s cubic-bezier(0.2, 0, 0, 1);
}
.head-stat:hover {
  border-color: color-mix(in srgb, var(--accent) 35%, #d8dee4);
  background: color-mix(in srgb, var(--accent) 6%, #f6f8fa);
}
.head-stat:hover svg {
  transform: translateX(2px);
}
.head-stat:active {
  transform: scale(0.98);
}
.head-stat:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--accent) 45%, transparent);
  outline-offset: 2px;
}
.head-stat svg {
  transition: transform 0.14s cubic-bezier(0.2, 0, 0, 1);
}
.head-stat strong {
  color: var(--text-strong);
  font-size: 15px;
}

/* 封面横排（进行中 / 最近添加），两块一行各占一半 */
.shelf-row {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
  margin-bottom: 16px;
}
.shelf-card {
  min-width: 0;
}
.shelf {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: 104px;
  gap: 12px;
  overflow-x: auto;
  padding-bottom: 4px;
  scrollbar-width: none; /* Firefox */
}
.shelf::-webkit-scrollbar {
  display: none; /* Chrome / Electron */
}
.tile {
  display: flex;
  flex-direction: column;
  gap: 5px;
  width: 104px;
  min-width: 0;
  padding: 0;
  border: none;
  background: transparent;
  cursor: pointer;
  text-align: left;
}
.tile-img {
  width: 104px;
  height: 146px;
  object-fit: cover;
  border-radius: 8px;
  border: 1px solid rgba(17, 17, 17, 0.08);
  background: #f0f1f4;
}
.tile-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  color: #b6bcc6;
  font-size: 30px;
}
.tile-kind {
  align-self: flex-start;
  font-size: 10px;
  line-height: 1;
  padding: 2px 6px;
  border-radius: 4px;
  color: #fff;
}
.tile-kind.tk-movie {
  background: #3b82f6;
}
.tile-kind.tk-book {
  background: #8b5cf6;
}
.tile-kind.tk-game {
  background: #f59e0b;
}
.tile-name {
  display: block;
  width: 100%;
  min-width: 0;
  font-size: 12px;
  color: var(--text-strong);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.card {
  background: var(--surface);
  border: 1px solid #d8dee4;
  border-radius: 10px;
  padding: 16px 18px;
}
.card-title {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  font-size: 14px;
  font-weight: 600;
  color: var(--text-strong);
  margin-bottom: 14px;
}
.muted {
  font-size: 12px;
  font-weight: 400;
  color: #8a909c;
}

.activity-row {
  display: grid;
  grid-template-columns: 228px minmax(0, 1fr);
  gap: 16px;
  margin-bottom: 16px;
}
.calendar-card,
.heat-card {
  min-width: 0;
}
.calendar-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 12px;
}
.calendar-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-strong);
  white-space: nowrap;
}
.calendar-today {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}
.calendar-feature {
  display: none;
  min-width: 0;
}
.calendar-feature-content {
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
}
.calendar-feature-poster {
  position: relative;
}
.calendar-feature-cover {
  display: block;
  width: 112px;
  height: 154px;
  object-fit: cover;
  border: 1px solid rgba(17, 17, 17, 0.08);
  border-radius: 10px;
  background: #f0f1f4;
  box-shadow: 0 7px 18px rgba(17, 17, 17, 0.12);
}
.calendar-feature-cover-empty {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: #fff;
  font-size: 30px;
  font-weight: 600;
}
.calendar-feature-cover-empty.k-movie { background: #76a7f4; }
.calendar-feature-cover-empty.k-book { background: #a78bda; }
.calendar-feature-cover-empty.k-game { background: #e5a93f; }
.calendar-feature-kind {
  position: absolute;
  top: 8px;
  left: 8px;
  padding: 3px 7px;
  border-radius: 5px;
  color: #fff;
  font-size: 10px;
  line-height: 1.2;
  box-shadow: 0 2px 7px rgba(17, 17, 17, 0.18);
}
.calendar-feature-kind.k-movie { background: #3b82f6; }
.calendar-feature-kind.k-book { background: #8b5cf6; }
.calendar-feature-kind.k-game { background: #f59e0b; }
.calendar-feature-info {
  min-width: 0;
  width: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  margin-top: 9px;
  text-align: center;
}
.calendar-feature-info strong {
  width: 100%;
  display: -webkit-box;
  overflow: hidden;
  color: var(--text-strong);
  font-size: 14px;
  font-weight: 600;
  line-height: 1.35;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}
.calendar-feature-info > span {
  color: #8a909c;
  font-size: 11px;
}
.calendar-feature-refresh {
  width: 24px;
  height: 24px;
  display: none;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: none;
  border-radius: 7px;
  background: transparent;
  color: #8a909c;
  cursor: pointer;
  transition:
    color 0.14s cubic-bezier(0.2, 0, 0, 1),
    background 0.14s cubic-bezier(0.2, 0, 0, 1),
    transform 0.14s cubic-bezier(0.2, 0, 0, 1);
}
.calendar-feature-refresh:hover {
  background: rgba(17, 17, 17, 0.06);
  color: var(--accent);
  transform: translateY(-1px);
}
.calendar-feature-refresh:active {
  transform: scale(0.94);
}
.calendar-feature-refresh:disabled {
  cursor: wait;
  opacity: 0.65;
}
.calendar-feature-refresh.loading svg {
  animation: calendar-feature-spin 0.7s linear infinite;
}
.calendar-feature-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 190px;
  color: #8a909c;
  font-size: 11px;
  line-height: 1.5;
  text-align: center;
}
.calendar-feature-swap-enter-active,
.calendar-feature-swap-leave-active {
  transition:
    opacity 0.16s ease,
    transform 0.22s cubic-bezier(0.16, 1, 0.3, 1);
}
.calendar-feature-swap-enter-from {
  opacity: 0;
  transform: translateY(7px) scale(0.97);
}
.calendar-feature-swap-leave-to {
  opacity: 0;
  transform: translateY(-5px) scale(0.98);
}
@keyframes calendar-feature-spin {
  to { transform: rotate(360deg); }
}
.calendar-weekdays,
.calendar-grid {
  display: grid;
  grid-template-columns: repeat(7, 1fr);
  gap: 4px;
}
.calendar-weekdays {
  margin-bottom: 5px;
  color: #8a909c;
  font-size: 10px;
  text-align: center;
}
.calendar-day {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  aspect-ratio: 1;
  border-radius: 7px;
  color: #57606a;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.calendar-day.today {
  background: var(--accent);
  color: #fff;
  font-weight: 600;
  box-shadow: 0 3px 10px color-mix(in srgb, var(--accent) 26%, transparent);
}
.calendar-day.active:not(.today) {
  background: color-mix(in srgb, var(--accent) 8%, transparent);
  color: var(--text-strong);
}
.calendar-day.blank {
  visibility: hidden;
}
.calendar-dot {
  position: absolute;
  bottom: 3px;
  width: 3px;
  height: 3px;
  border-radius: 50%;
  background: var(--accent);
}
.calendar-day.today .calendar-dot {
  background: #fff;
}
.heat-scroll {
  overflow-x: auto;
  padding-bottom: 4px;
}
.heat {
  display: flex;
  flex-direction: column;
}
.heat-months {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: minmax(0, 1fr);
  gap: var(--heat-gap, 3px);
  margin-bottom: 5px;
  overflow: hidden;
}
.heat-month {
  font-size: 10px;
  color: #8a909c;
  white-space: nowrap;
  overflow: hidden;
}
.heat-grid {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: minmax(0, 1fr);
  gap: var(--heat-gap, 3px);
}
.heat-col {
  display: flex;
  flex-direction: column;
  gap: var(--heat-gap, 3px);
}
.heat-cell {
  aspect-ratio: 1;
  width: 100%;
  min-width: 0;
  border-radius: 2px;
}
.heat-cell.blank {
  visibility: hidden;
}
.heat-cell.hoverable {
  cursor: pointer;
  outline: 1px solid rgba(0, 0, 0, 0.15);
  outline-offset: -1px;
}
/* 热力色阶跟随皮肤强调色：空槽浅灰，有记录的格子用 accent 由浅到深 */
.lvl0 {
  background: var(--heat-0, #ebedf0);
}
.lvl1 {
  background: color-mix(in srgb, var(--accent) 22%, white);
}
.lvl2 {
  background: color-mix(in srgb, var(--accent) 46%, white);
}
.lvl3 {
  background: color-mix(in srgb, var(--accent) 72%, white);
}
.lvl4 {
  background: color-mix(in srgb, var(--accent) 100%, white);
}
.heat-legend {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-top: 10px;
}
.heat-legend .heat-cell {
  width: 11px;
  aspect-ratio: auto;
  height: 11px;
}

/* 悬停浮层 teleport 到 body，需用全局样式 */
.heat-tip {
  position: fixed;
  z-index: 3000;
  max-height: 260px;
  overflow-y: auto;
  padding: 10px 12px;
  border-radius: 10px;
  background: rgba(33, 38, 45, 0.94);
  color: #e6e8eb;
  box-shadow: 0 8px 28px rgba(0, 0, 0, 0.28);
  backdrop-filter: blur(12px);
  pointer-events: none;
  font-size: 12px;
}
.heat-tip-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  margin-bottom: 8px;
  font-weight: 600;
}
.heat-tip-count {
  font-weight: 400;
  color: #9aa3ad;
}
.heat-tip-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.heat-tip-list li {
  display: flex;
  align-items: center;
  gap: 7px;
}
.heat-tip-cover {
  width: 22px;
  height: 30px;
  flex-shrink: 0;
  object-fit: cover;
  border-radius: 3px;
  background: rgba(255, 255, 255, 0.12);
}
.heat-tip-cover-empty {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  color: #9aa3ad;
}
.heat-tip-kind {
  flex-shrink: 0;
  font-size: 10.5px;
  line-height: 1;
  padding: 2px 6px;
  border-radius: 4px;
  color: #fff;
}
.heat-tip-kind.k-movie {
  background: #3b82f6;
}
.heat-tip-kind.k-book {
  background: #8b5cf6;
}
.heat-tip-kind.k-game {
  background: #f59e0b;
}
.heat-tip-kind.k-person {
  background: #14b8a6;
}
.heat-tip-kind.k-note {
  background: #6b7280;
}
.heat-tip-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.heat-tip-more {
  color: #9aa3ad;
}
.heat-tip-empty,
.heat-tip-loading {
  color: #9aa3ad;
  padding: 2px 0;
}

/* 点击格子后的常驻面板 */
.day-mask {
  position: fixed;
  inset: 0;
  z-index: 3200;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(17, 17, 17, 0.22);
}
.day-panel {
  width: 380px;
  max-width: calc(100vw - 40px);
  max-height: 70vh;
  display: flex;
  flex-direction: column;
  border-radius: 12px;
  background: var(--surface, #fff);
  box-shadow: 0 12px 36px rgba(17, 17, 17, 0.2);
  overflow: hidden;
}
.day-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  padding: 14px 16px 10px;
}
.day-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-strong, #1f2329);
}
.day-count {
  margin-top: 2px;
  font-size: 12px;
  color: #8a909c;
}
.day-close {
  width: 26px;
  height: 26px;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: 7px;
  background: transparent;
  color: #8a909c;
  cursor: pointer;
}
.day-close:hover {
  background: rgba(17, 17, 17, 0.06);
  color: var(--text-strong, #1f2329);
}
.day-loading {
  padding: 4px 16px 18px;
  font-size: 13px;
  color: #8a909c;
}
.day-list {
  list-style: none;
  margin: 0;
  padding: 0 10px;
  overflow-y: auto;
}
.day-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 8px;
  border-radius: 8px;
}
.day-row.clickable {
  cursor: pointer;
}
.day-row.clickable:hover {
  background: rgba(17, 17, 17, 0.05);
}
.day-cover {
  width: 34px;
  height: 46px;
  flex-shrink: 0;
  object-fit: cover;
  border-radius: 5px;
  border: 1px solid rgba(17, 17, 17, 0.08);
  background: #f0f1f4;
}
.day-cover-empty {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 15px;
  color: #b6bcc6;
}
.day-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.day-kind {
  flex-shrink: 0;
  font-size: 10.5px;
  line-height: 1;
  padding: 3px 6px;
  border-radius: 4px;
  color: #fff;
}
.day-kind.k-movie {
  background: #3b82f6;
}
.day-kind.k-book {
  background: #8b5cf6;
}
.day-kind.k-game {
  background: #f59e0b;
}
.day-kind.k-person {
  background: #14b8a6;
}
.day-kind.k-note {
  background: #6b7280;
}
.day-name {
  font-size: 13px;
  color: var(--text-strong, #1f2329);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.day-footer {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding: 10px 14px 14px;
  border-top: 1px solid rgba(17, 17, 17, 0.07);
}
.day-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 6px 12px;
  font-size: 12.5px;
  font-family: inherit;
  color: var(--text-strong, #1f2329);
  background: rgba(17, 17, 17, 0.04);
  border: 1px solid rgba(17, 17, 17, 0.1);
  border-radius: 999px;
  cursor: pointer;
}
.day-link:hover {
  background: rgba(17, 17, 17, 0.08);
}
.day-pop-enter-active,
.day-pop-leave-active {
  transition: opacity 0.15s ease;
}
.day-pop-enter-active .day-panel,
.day-pop-leave-active .day-panel {
  transition: transform 0.18s cubic-bezier(0.16, 1, 0.3, 1);
}
.day-pop-enter-from,
.day-pop-leave-to {
  opacity: 0;
}
.day-pop-enter-from .day-panel,
.day-pop-leave-to .day-panel {
  transform: scale(0.96) translateY(6px);
}

.cards {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 16px;
  align-items: stretch;
}

.mini-row {
  display: flex;
  align-items: center;
  gap: 9px;
  margin-bottom: 7px;
}
.mini-row:last-child {
  margin-bottom: 0;
}
.mini-label {
  width: 52px;
  font-size: 12px;
  color: #57606a;
  flex-shrink: 0;
}
.mini-track {
  flex: 1;
  height: 8px;
  background: #f0f1f4;
  border-radius: 4px;
  overflow: hidden;
}
.mini-fill {
  height: 100%;
  background: var(--accent);
  border-radius: 4px;
  transition: width 0.3s;
}
.mini-count {
  width: 26px;
  text-align: right;
  font-size: 12px;
  color: #57606a;
}

/* 全部记录时间线抽屉 */
.timeline-mask {
  position: fixed;
  inset: 0;
  z-index: 3300;
  display: flex;
  justify-content: flex-end;
  background: rgba(17, 17, 17, 0.2);
  backdrop-filter: blur(2px);
}
.timeline-drawer {
  width: min(480px, calc(100vw - 32px));
  height: 100vh;
  display: flex;
  flex-direction: column;
  background: var(--surface, #fff);
  box-shadow: -18px 0 50px rgba(17, 17, 17, 0.18);
  outline: none;
}
.timeline-head {
  flex-shrink: 0;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 18px;
  padding: 24px 24px 17px;
  border-bottom: 1px solid rgba(17, 17, 17, 0.08);
}
.timeline-head h2 {
  margin: 0;
  color: var(--text-strong, #1f2329);
  font-size: 19px;
  font-weight: 700;
}
.timeline-head p {
  margin: 4px 0 0;
  color: #8a909c;
  font-size: 12px;
}
.timeline-actions {
  display: flex;
  gap: 4px;
}
.timeline-close,
.timeline-filter-toggle {
  position: relative;
  width: 30px;
  height: 30px;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: #8a909c;
  cursor: pointer;
  transition:
    color 0.14s cubic-bezier(0.2, 0, 0, 1),
    background 0.14s cubic-bezier(0.2, 0, 0, 1);
}
.timeline-close:hover,
.timeline-filter-toggle:hover {
  background: rgba(17, 17, 17, 0.06);
  color: var(--text-strong, #1f2329);
}
.timeline-filter-toggle.filtered {
  background: color-mix(in srgb, var(--accent) 10%, transparent);
  color: var(--accent);
}
.timeline-filter-panel {
  flex-shrink: 0;
  max-height: 140px;
  overflow: hidden;
  padding: 13px 22px 15px;
  border-bottom: 1px solid rgba(17, 17, 17, 0.08);
  background: color-mix(in srgb, var(--surface, #fff) 94%, #f0f1f4);
}
.timeline-filter-copy {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 10px;
}
.timeline-filter-copy strong {
  color: var(--text-strong, #1f2329);
  font-size: 12px;
}
.timeline-filter-copy span {
  color: #8a909c;
  font-size: 10px;
}
.timeline-filter-options {
  display: flex;
  gap: 6px;
}
.timeline-filter-option {
  --kind-color: #8a909c;
  min-width: 0;
  flex: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding: 6px 5px;
  border: 1px solid #d8dee4;
  border-radius: 7px;
  background: var(--surface, #fff);
  color: #8a909c;
  font: inherit;
  font-size: 11px;
  cursor: pointer;
  transition:
    border-color 0.14s cubic-bezier(0.2, 0, 0, 1),
    background 0.14s cubic-bezier(0.2, 0, 0, 1),
    color 0.14s cubic-bezier(0.2, 0, 0, 1);
}
.timeline-filter-option.k-movie { --kind-color: #3b82f6; }
.timeline-filter-option.k-book { --kind-color: #8b5cf6; }
.timeline-filter-option.k-game { --kind-color: #f59e0b; }
.timeline-filter-option.k-person { --kind-color: #14b8a6; }
.timeline-filter-option.k-note { --kind-color: #6b7280; }
.timeline-filter-option.active {
  border-color: color-mix(in srgb, var(--kind-color) 38%, #d8dee4);
  background: color-mix(in srgb, var(--kind-color) 8%, var(--surface, #fff));
  color: var(--kind-color);
}
.timeline-filter-option:disabled {
  cursor: wait;
  opacity: 0.58;
}
.timeline-filter-dot {
  width: 6px;
  height: 6px;
  flex-shrink: 0;
  border-radius: 50%;
  background: currentColor;
}
.timeline-filter-enter-active,
.timeline-filter-leave-active {
  transition:
    max-height 0.28s cubic-bezier(0.16, 1, 0.3, 1),
    padding 0.28s cubic-bezier(0.16, 1, 0.3, 1),
    opacity 0.18s ease;
}
.timeline-filter-enter-from,
.timeline-filter-leave-to {
  max-height: 0;
  padding-top: 0;
  padding-bottom: 0;
  opacity: 0;
}
.timeline-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 20px 22px 28px;
  overscroll-behavior: contain;
}
.timeline-list {
  display: flex;
  flex-direction: column;
}
.timeline-entry {
  display: grid;
  grid-template-columns: 66px 18px minmax(0, 1fr);
  align-items: stretch;
}
.timeline-stamp {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  padding: 3px 8px 24px 0;
  color: #8a909c;
  font-size: 10px;
  line-height: 1.35;
  font-style: normal;
  white-space: nowrap;
}
.timeline-stamp strong {
  color: #57606a;
  font-size: 11px;
  font-weight: 600;
}
.timeline-rail {
  position: relative;
  display: flex;
  justify-content: center;
}
.timeline-rail::before {
  content: '';
  position: absolute;
  top: 12px;
  bottom: 0;
  width: 1px;
  background: #d8dee4;
}
.timeline-entry:last-of-type .timeline-rail::before {
  bottom: 24px;
}
.timeline-rail i {
  position: relative;
  z-index: 1;
  width: 9px;
  height: 9px;
  margin-top: 7px;
  border: 2px solid var(--surface, #fff);
  border-radius: 50%;
  box-shadow: 0 0 0 1px #d8dee4;
}
.timeline-rail i.k-movie { background: #3b82f6; }
.timeline-rail i.k-book { background: #8b5cf6; }
.timeline-rail i.k-game { background: #f59e0b; }
.timeline-rail i.k-person { background: #14b8a6; }
.timeline-rail i.k-note { background: #6b7280; }

.timeline-record {
  min-width: 0;
  display: flex;
  gap: 11px;
  margin-bottom: 14px;
  padding: 11px;
  border: 1px solid rgba(17, 17, 17, 0.08);
  border-radius: 11px;
  background: color-mix(in srgb, var(--surface, #fff) 94%, #f0f1f4);
}
.timeline-cover {
  width: 44px;
  height: 60px;
  flex-shrink: 0;
  object-fit: cover;
  border: 1px solid rgba(17, 17, 17, 0.08);
  border-radius: 7px;
  background: #f0f1f4;
}
.timeline-cover-empty {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: #fff;
  font-size: 18px;
  font-weight: 600;
}
.timeline-cover-empty.k-movie { background: #76a7f4; }
.timeline-cover-empty.k-book { background: #a78bda; }
.timeline-cover-empty.k-game { background: #e5a93f; }
.timeline-cover-empty.k-person { background: #48ad9f; }
.timeline-cover-empty.k-note { background: #89909a; }
.timeline-info {
  min-width: 0;
  flex: 1;
}
.timeline-title-row {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}
.timeline-title-row h3 {
  min-width: 0;
  margin: 0;
  overflow: hidden;
  color: var(--text-strong, #1f2329);
  font-size: 13px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.timeline-kind {
  flex-shrink: 0;
  padding: 2px 6px;
  border-radius: 4px;
  color: #fff;
  font-size: 10px;
  line-height: 1.2;
}
.timeline-kind.k-movie { background: #3b82f6; }
.timeline-kind.k-book { background: #8b5cf6; }
.timeline-kind.k-game { background: #f59e0b; }
.timeline-kind.k-person { background: #14b8a6; }
.timeline-kind.k-note { background: #6b7280; }
.timeline-meta {
  display: flex;
  gap: 9px;
  margin-top: 6px;
  color: #717985;
  font-size: 11px;
}
.timeline-info p {
  display: -webkit-box;
  margin: 6px 0 0;
  overflow: hidden;
  color: #8a909c;
  font-size: 11px;
  line-height: 1.45;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}
.timeline-state,
.timeline-empty,
.timeline-load-state {
  display: flex;
  align-items: center;
  justify-content: center;
  color: #8a909c;
  font-size: 12px;
}
.timeline-state {
  gap: 10px;
  min-height: 180px;
}
.timeline-empty {
  min-height: 260px;
  flex-direction: column;
  gap: 7px;
  padding: 24px;
  text-align: center;
}
.timeline-empty-mark {
  color: color-mix(in srgb, var(--accent) 75%, #8a909c);
  font-size: 34px;
  line-height: 1;
}
.timeline-empty strong {
  color: var(--text-strong, #1f2329);
  font-size: 14px;
}
.timeline-empty span:last-child {
  max-width: 260px;
  line-height: 1.6;
}
.timeline-load-state {
  gap: 8px;
  min-height: 48px;
}
.timeline-load-state.error {
  flex-direction: column;
  gap: 7px;
  color: #b45353;
}
.timeline-load-state button {
  padding: 4px 10px;
  border: 1px solid #d8dee4;
  border-radius: 999px;
  background: var(--surface, #fff);
  color: var(--text-strong, #1f2329);
  font: inherit;
  cursor: pointer;
}
.timeline-drawer-enter-active,
.timeline-drawer-leave-active {
  transition: background 0.22s ease;
}
.timeline-drawer-enter-active .timeline-drawer {
  transition: transform 0.36s cubic-bezier(0.16, 1, 0.3, 1);
}
.timeline-drawer-leave-active .timeline-drawer {
  transition: transform 0.22s cubic-bezier(0.4, 0, 1, 1);
}
.timeline-drawer-enter-from,
.timeline-drawer-leave-to {
  background: rgba(17, 17, 17, 0);
}
.timeline-drawer-enter-from .timeline-drawer,
.timeline-drawer-leave-to .timeline-drawer {
  transform: translateX(100%);
}

@media (max-width: 1080px) {
  .activity-row {
    grid-template-columns: minmax(0, 1fr);
  }
  .calendar-card {
    display: grid;
    grid-template-columns: minmax(190px, 1fr) minmax(300px, 360px);
    grid-template-rows: auto 1fr;
    column-gap: 24px;
    align-items: center;
  }
  .calendar-head {
    grid-column: 1;
    grid-row: 1;
    align-self: start;
    align-items: flex-start;
    flex-direction: column;
    justify-content: flex-start;
    margin-bottom: 0;
  }
  .calendar-head .calendar-title {
    font-size: 18px;
  }
  .calendar-today {
    margin-top: 4px;
  }
  .calendar-head .muted {
    font-size: 12px;
  }
  .calendar-feature-refresh {
    display: inline-flex;
  }
  .calendar-feature {
    grid-column: 1;
    grid-row: 2;
    align-self: center;
    justify-self: center;
    width: 190px;
    display: block;
    margin-top: 12px;
  }
  .calendar-feature-empty {
    min-height: 190px;
  }
  .calendar-weekdays {
    grid-column: 2;
    grid-row: 1;
  }
  .calendar-grid {
    grid-column: 2;
    grid-row: 2;
  }
  .calendar-weekdays {
    font-size: 11px;
  }
  .calendar-day {
    font-size: 13px;
  }
  .cards {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .shelf-row {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
