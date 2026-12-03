<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import {
  NModal,
  NTabs,
  NTabPane,
  NInput,
  NButton,
  NEmpty,
  NTag,
  useMessage
} from 'naive-ui'
import TmdbPanel from '@/components/search/TmdbPanel.vue'
import BgmPanel from '@/components/search/BgmPanel.vue'
import DoubanPanel from '@/components/search/DoubanPanel.vue'
import SearchDetailCard from '@/components/search/SearchDetailCard.vue'
import DuplicateChoiceDialog from '@/components/search/DuplicateChoiceDialog.vue'
import {
  vipToMovie,
  vipToBook,
  normalizeTitle,
  findExistingByTitle
} from '@/components/search/importHelper'
import { MOVIE_STATUS_LABELS, BOOK_STATUS_LABELS } from '@shared/types'
import type { Movie, MovieInput, Book, BookInput } from '@shared/types'
import MovieDetailModal from '@/components/MovieDetailModal.vue'
import BookDetailModal from '@/components/book/BookDetailModal.vue'
import GameDetailModal from '@/components/game/GameDetailModal.vue'
import PersonDetailModal from '@/components/people/PersonDetailModal.vue'
import MovieFormModal from '@/components/MovieFormModal.vue'
import BookFormModal from '@/components/book/BookFormModal.vue'
import GameFormModal from '@/components/game/GameFormModal.vue'
import { toImgUrl, remoteImg } from '@/utils/image'
import type { MediaKind } from '@shared/types'

const router = useRouter()
const message = useMessage()

const show = ref(false)
const tab = ref<'local' | 'vip' | 'tmdb' | 'bgm' | 'douban'>('local')
const vipEnabled = ref(true)
const tmdbEnabled = ref(true)
const bgmEnabled = ref(true)
const doubanEnabled = ref(true)
const hasOnlineSource = computed(
  () => vipEnabled.value || tmdbEnabled.value || bgmEnabled.value || doubanEnabled.value
)
// 每次打开弹窗自增：用作在线搜索子面板的 key，强制重新挂载、清空上次的搜索状态
const openSeq = ref(0)

// ── 本地搜索：聚合 影视/书籍/游戏/笔记/人物 ──
type LocalEntity = 'movie' | 'book' | 'game' | 'note' | 'person'
const KIND_LABEL: Record<LocalEntity, string> = {
  movie: '影视',
  book: '书籍',
  game: '游戏',
  note: '笔记',
  person: '人物'
}
interface LocalItem {
  entity: LocalEntity
  id: string
  to: string
  title: string
  sub: string
  cover: string
}

const TAG_TYPE: Record<
  LocalEntity,
  'default' | 'primary' | 'info' | 'success' | 'warning' | 'error'
> = {
  movie: 'info',
  book: 'success',
  game: 'warning',
  note: 'default',
  person: 'primary'
}

const localKeyword = ref('')
const localLoading = ref(false)
const localSearched = ref(false)
const localResults = ref<LocalItem[]>([])
let searchSeq = 0

async function searchLocal(): Promise<void> {
  const q = localKeyword.value.trim()
  const seq = ++searchSeq
  if (!q) {
    localResults.value = []
    localSearched.value = false
    localLoading.value = false
    return
  }
  localLoading.value = true
  localSearched.value = true
  try {
    const [movies, books, games, notes, people] = await Promise.all([
      window.mook.movie.list({ keyword: q }),
      window.mook.book.list({ keyword: q }),
      window.mook.game.list({ keyword: q }),
      window.mook.note.list({ keyword: q, limit: 20 }),
      window.mook.person.list(q)
    ])
    if (seq !== searchSeq) return
    const items: LocalItem[] = []
    for (const m of movies) {
      if (m.isDeleted) continue
      items.push({
        entity: 'movie',
        id: m.id,
        to: '/movies',
        title: m.title,
        sub: m.directors?.join('、') ?? '',
        cover: toImgUrl(m.posterPath)
      })
    }
    for (const b of books) {
      if (b.isDeleted) continue
      items.push({
        entity: 'book',
        id: b.id,
        to: '/books',
        title: b.title,
        sub: b.authors?.join('、') ?? '',
        cover: toImgUrl(b.coverPath)
      })
    }
    for (const g of games) {
      if (g.isDeleted) continue
      items.push({
        entity: 'game',
        id: g.id,
        to: '/games',
        title: g.title,
        sub: g.developer?.join('、') ?? '',
        cover: toImgUrl(g.coverPath)
      })
    }
    for (const n of notes) {
      if (n.isDeleted) continue
      items.push({
        entity: 'note',
        id: n.id,
        to: '/notes',
        title: n.title || '无标题笔记',
        sub: n.content?.replace(/[#>*`\n]/g, ' ').slice(0, 60) ?? '',
        cover: ''
      })
    }
    for (const p of people) {
      if (p.isDeleted) continue
      items.push({
        entity: 'person',
        id: p.id,
        to: '/people',
        title: p.name,
        sub: p.occupation?.join('、') ?? '',
        cover: toImgUrl(p.photoPath)
      })
    }
    localResults.value = items.slice(0, 60)
  } catch (e) {
    if (seq === searchSeq) message.error('本地搜索失败：' + String(e))
  } finally {
    if (seq === searchSeq) localLoading.value = false
  }
}

// 详情弹窗（影视/书籍/游戏/人物直接弹详情；笔记无详情弹窗，跳转笔记页）
const detailShow = ref(false)
const detailEntity = ref<Exclude<LocalEntity, 'note'> | null>(null)
const detailId = ref<string | null>(null)

function openLocal(it: LocalItem): void {
  if (it.entity === 'note') {
    show.value = false
    void router.push(it.to)
    return
  }
  show.value = false
  detailEntity.value = it.entity
  detailId.value = it.id
  detailShow.value = true
}
function openWork(kind: MediaKind, id: string): void {
  detailEntity.value = kind
  detailId.value = id
  detailShow.value = true
}
function onDetailChanged(): void {
  // 详情内删除/编辑后无需刷新搜索结果外的状态，结果列表下次输入时重建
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
  if (detailEntity.value === 'movie') void movieFormRef.value?.hydrate()
  else if (detailEntity.value === 'book') void bookFormRef.value?.hydrate()
  else if (detailEntity.value === 'game') void gameFormRef.value?.hydrate()
}

// ── 增强搜索：影视 / 书籍 ──
type VipItem = {
  id: string
  title: string
  cover: string
  subtitle: string
  extra: string
  raw: Record<string, unknown>
}
const vipKind = ref<'movie' | 'book'>('movie')
const vipKeyword = ref('')
const vipLoading = ref(false)
const vipSearched = ref(false)
const vipResults = ref<VipItem[]>([])
const vipPage = ref(1)
const vipTotalPages = ref(1)
// vip 条目 id -> 本地库条目 id（同名即视为已在库）
const vipExisting = ref<Record<string, string>>({})

async function refreshVipExisting(q: string, results: VipItem[]): Promise<void> {
  const locals =
    vipKind.value === 'movie'
      ? await window.mook.movie.list({ keyword: q })
      : await window.mook.book.list({ keyword: q })
  const byTitle = new Map<string, string>()
  for (const it of locals) {
    if (it.isDeleted) continue
    byTitle.set(normalizeTitle(it.title), it.id)
  }
  const map: Record<string, string> = {}
  for (const r of results) {
    const localId = byTitle.get(normalizeTitle(r.title))
    if (localId) map[r.id] = localId
  }
  vipExisting.value = map
}

async function searchVip(targetPage = 1): Promise<void> {
  const q = vipKeyword.value.trim()
  if (!q) return
  vipLoading.value = true
  vipSearched.value = true
  try {
    const r = await window.mook.search.vipSearch(vipKind.value, q, targetPage)
    vipResults.value = r.results
    vipPage.value = r.page
    vipTotalPages.value = r.totalPages
    await refreshVipExisting(q, r.results)
  } catch (e) {
    message.error('增强搜索失败：' + String(e))
  } finally {
    vipLoading.value = false
  }
}

// 增强搜索结果详情弹窗
const vipDetailShow = ref(false)
const vipDetail = ref<VipItem | null>(null)
const vipChoosing = ref(false)
const adding = ref(false)
const addStatus = ref<MovieInput['status'] | BookInput['status'] | null>(null)
const duplicateDialog = ref<InstanceType<typeof DuplicateChoiceDialog> | null>(null)

function clickVip(r: VipItem): void {
  vipDetail.value = r
  vipChoosing.value = false
  vipDetailShow.value = true
}

function vRaw(k: string): string {
  const o = vipDetail.value?.raw
  return o && typeof o[k] === 'string' ? (o[k] as string) : ''
}
function stripHtml(s: string): string {
  return s
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}
function vipSummary(): string {
  return stripHtml(vRaw('vod_content') || vRaw('vod_blurb') || vRaw('intro') || vRaw('summary'))
}
function vipTags(): string[] {
  const raw = vipKind.value === 'movie' ? vRaw('vod_class') : vRaw('sortname')
  return raw.split(/[,，/、]/).map((item) => item.trim()).filter(Boolean).slice(0, 8)
}
function vipDetailRows(): { label: string; value: string }[] {
  const rows = vipKind.value === 'movie'
    ? [
        { label: '导演', value: vRaw('vod_director') },
        { label: '主演', value: vRaw('vod_actor') },
        { label: '地区', value: vRaw('vod_area') },
        { label: '语言', value: vRaw('vod_lang') },
        { label: '上映', value: vRaw('vod_pubdate') || vRaw('vod_year') },
        { label: '片长', value: vRaw('vod_duration') },
        { label: '备注', value: vRaw('vod_remarks') }
      ]
    : [
        { label: '作者', value: vRaw('author') },
        { label: '出版社', value: vRaw('press') },
        { label: '出版年', value: vRaw('publishedDate') },
        { label: 'ISBN', value: vRaw('isbn') },
        { label: '来源', value: vRaw('source') }
      ]
  return rows.filter((row) => row.value.trim())
}

async function addVip(status: MovieInput['status'] | BookInput['status']): Promise<void> {
  const r = vipDetail.value
  if (!r || adding.value) return
  const matched =
    vipKind.value === 'movie'
      ? await findExistingByTitle('movie', r.title)
      : await findExistingByTitle('book', r.title)
  let overwrite = false
  if (matched) {
    const action = await duplicateDialog.value?.confirm(
      vipKind.value === 'movie' ? '影视' : '书籍',
      matched.title
    )
    if (!action) return
    overwrite = action === 'overwrite'
  }

  adding.value = true
  addStatus.value = status
  try {
    if (vipKind.value === 'movie') {
      const old = matched as Movie | null
      const id = overwrite ? old!.id : await window.mook.movie.newId()
      const incoming = vipToMovie(r.raw, id, status as MovieInput['status'])
      if (r.cover) {
        incoming.posterPath = await window.mook.search.downloadImage(r.cover, 'vip', 'movies', id)
      }
      if (overwrite) {
        const input: MovieInput = {
          ...incoming,
          posterPath: incoming.posterPath ?? old!.posterPath,
          writers: old!.writers,
          alternateTitles: old!.alternateTitles,
          category: old!.category,
          watchDate: old!.watchDate,
          watchCount: old!.watchCount,
          duration: old!.duration,
          coverOffset: old!.coverOffset
        }
        await window.mook.movie.update(JSON.parse(JSON.stringify(input)) as MovieInput)
        message.success(`已更新「${input.title}」`)
      } else {
        await window.mook.movie.create(JSON.parse(JSON.stringify(incoming)) as MovieInput)
        message.success(`已添加到「${MOVIE_STATUS_LABELS[status as MovieInput['status']]}」`)
      }
    } else {
      const old = matched as Book | null
      const id = overwrite ? old!.id : await window.mook.book.newId()
      const incoming = vipToBook(r.raw, id, status as BookInput['status'])
      if (r.cover) {
        incoming.coverPath = await window.mook.search.downloadImage(r.cover, 'vip', 'books', id)
      }
      if (overwrite) {
        const input: BookInput = {
          ...incoming,
          coverPath: incoming.coverPath ?? old!.coverPath,
          translators: old!.translators,
          alternateTitles: old!.alternateTitles,
          publisher: old!.publisher,
          rating: old!.rating,
          isbn: old!.isbn,
          publishDate: old!.publishDate,
          startDate: old!.startDate,
          finishDate: old!.finishDate,
          readCount: old!.readCount,
          readDuration: old!.readDuration,
          coverOffset: old!.coverOffset
        }
        await window.mook.book.update(JSON.parse(JSON.stringify(input)) as BookInput)
        message.success(`已更新「${input.title}」`)
      } else {
        await window.mook.book.create(JSON.parse(JSON.stringify(incoming)) as BookInput)
        message.success(`已添加到「${BOOK_STATUS_LABELS[status as BookInput['status']]}」`)
      }
    }
    vipChoosing.value = false
    await refreshVipExisting(vipKeyword.value.trim(), vipResults.value)
  } catch (e) {
    message.error((overwrite ? '覆盖' : '添加') + '失败：' + String(e))
  } finally {
    adding.value = false
    addStatus.value = null
  }
}

function switchVipKind(k: 'movie' | 'book'): void {
  if (vipKind.value === k) return
  vipKind.value = k
  vipResults.value = []
  vipSearched.value = false
  vipExisting.value = {}
}

function reset(): void {
  tab.value = 'local'
  localKeyword.value = ''
  localResults.value = []
  localSearched.value = false
  vipKeyword.value = ''
  vipResults.value = []
  vipSearched.value = false
  vipExisting.value = {}
  vipPage.value = 1
  vipTotalPages.value = 1
}

async function loadSourceSettings(): Promise<void> {
  openSeq.value++
  const [enhanced, tmdb, bgm, douban] = await Promise.all([
    window.mook.prefs.get<boolean>('enhancedSearchEnabled', true),
    window.mook.prefs.get<boolean>('tmdbSearchEnabled', true),
    window.mook.prefs.get<boolean>('bangumiSearchEnabled', true),
    window.mook.prefs.get<boolean>('doubanSearchEnabled', true)
  ])
  vipEnabled.value = enhanced !== false
  tmdbEnabled.value = tmdb !== false
  bgmEnabled.value = bgm !== false
  doubanEnabled.value = douban !== false
  if (!hasOnlineSource.value) tab.value = 'local'
}

onMounted(loadSourceSettings)

watch(show, (visible) => {
  if (visible) void loadSourceSettings()
  else reset()
})
</script>

<template>
  <!-- 右下角悬浮搜索按钮：Teleport 到 body，与页面「添加」按钮同一定位参照（视口） -->
  <Teleport to="body">
    <button type="button" class="fab" title="搜索" @click="show = true">
      <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor"
        stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <circle cx="11" cy="11" r="8" />
        <path d="m21 21-4.3-4.3" />
      </svg>
    </button>
  </Teleport>

  <NModal
    v-model:show="show"
    preset="card"
    title="搜索"
    :style="{ width: '880px', maxWidth: 'calc(100vw - 48px)' }"
  >
    <NTabs
      v-model:value="tab"
      type="line"
      animated
      :class="{ 'single-source': !hasOnlineSource }"
    >
      <!-- 本地 -->
      <NTabPane name="local" tab="本地搜索">
        <div class="local-search">
          <svg class="ls-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="11" cy="11" r="8" />
            <path d="m21 21-4.3-4.3" />
          </svg>
          <NInput
            v-model:value="localKeyword"
            size="large"
            clearable
            :bordered="false"
            placeholder="搜索本地影视 / 书籍 / 游戏 / 笔记 / 人物，回车搜索"
            @keyup.enter="searchLocal"
          />
          <NButton size="small" type="primary" :loading="localLoading" @click="searchLocal">
            搜索
          </NButton>
        </div>
        <div class="result-area">
          <div v-if="localLoading" class="local-list">
            <div v-for="n in 8" :key="n" class="local-row sk-row">
              <div class="lr-cover sk" />
              <div class="lr-main">
                <div class="sk sk-line w60" />
                <div class="sk sk-line w40" />
              </div>
              <div class="sk sk-tag" />
            </div>
          </div>
          <template v-else>
          <div v-if="!localSearched" class="local-hint">
            输入关键词，回车或点击搜索全部本地内容
          </div>
          <NEmpty
            v-else-if="!localResults.length"
            description="没有结果"
            class="empty"
          />
          <div v-if="localResults.length" class="local-list">
            <div
              v-for="it in localResults"
              :key="it.entity + it.id"
              class="local-row"
              @click="openLocal(it)"
            >
              <div class="lr-cover">
                <img v-if="it.cover" :src="it.cover" />
                <span v-else>{{ it.title.slice(0, 1) }}</span>
              </div>
              <div class="lr-main">
                <div class="lr-title">{{ it.title }}</div>
                <div class="lr-sub">{{ it.sub }}</div>
              </div>
              <NTag
                size="small"
                :bordered="false"
                :type="TAG_TYPE[it.entity]"
              >{{ KIND_LABEL[it.entity] }}</NTag>
            </div>
          </div>
          </template>
        </div>
      </NTabPane>

      <!-- 增强 -->
      <NTabPane v-if="vipEnabled" name="vip" tab="增强搜索">
        <div class="local-search vip-search">
          <div class="kind-toggle">
            <button
              type="button"
              class="kind-btn"
              :class="{ on: vipKind === 'movie' }"
              @click="switchVipKind('movie')"
            >
              影视
            </button>
            <button
              type="button"
              class="kind-btn"
              :class="{ on: vipKind === 'book' }"
              @click="switchVipKind('book')"
            >
              书籍
            </button>
          </div>
          <span class="ls-divider" />
          <svg class="ls-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="11" cy="11" r="8" />
            <path d="m21 21-4.3-4.3" />
          </svg>
          <NInput
            v-model:value="vipKeyword"
            size="large"
            clearable
            :bordered="false"
            :placeholder="vipKind === 'movie' ? '搜索增强影视库（7w+ 数据），回车搜索' : '搜索增强书籍库（300w+ 数据），回车搜索'"
            @keyup.enter="searchVip(1)"
          />
          <NButton size="small" type="primary" :loading="vipLoading" @click="searchVip(1)">
            搜索
          </NButton>
        </div>
        <div class="result-area">
          <div v-if="vipLoading" class="grid">
            <div v-for="n in 10" :key="n" class="v-card">
              <div class="poster sk" />
              <div class="sk sk-line w80" />
              <div class="sk sk-line w50" />
            </div>
          </div>
          <template v-else>
            <div v-if="!vipSearched" class="local-hint">
              输入关键词，回车或点击搜索增强内容库
            </div>
            <NEmpty v-else-if="!vipResults.length" description="没有结果" class="empty" />
            <div v-if="vipResults.length" class="grid">
              <div
                v-for="r in vipResults"
                :key="r.id"
                class="v-card"
                @click="clickVip(r)"
              >
                <div class="poster">
                  <img v-if="r.cover" :src="remoteImg(r.cover, 'vip')" referrerpolicy="no-referrer" />
                  <div v-else class="fallback">🔍</div>
                  <span v-if="vipExisting[r.id]" class="in-lib">已在库</span>
                </div>
                <div class="v-title" :title="r.title">{{ r.title }}</div>
                <div class="v-sub">{{ r.subtitle }}</div>
                <div v-if="r.extra" class="v-extra" :title="r.extra">{{ r.extra }}</div>
              </div>
            </div>
            <div v-if="vipTotalPages > 1" class="pager">
              <NButton size="tiny" :disabled="vipPage <= 1" @click="searchVip(vipPage - 1)">
                上一页
              </NButton>
              <span class="pg">{{ vipPage }} / {{ vipTotalPages }}</span>
              <NButton
                size="tiny"
                :disabled="vipPage >= vipTotalPages"
                @click="searchVip(vipPage + 1)"
              >
                下一页
              </NButton>
            </div>
          </template>
        </div>
      </NTabPane>

      <!-- TMDB -->
      <NTabPane v-if="tmdbEnabled" name="tmdb" tab="TMDB搜索">
        <TmdbPanel :key="'tmdb-' + openSeq" />
      </NTabPane>

      <!-- Bangumi -->
      <NTabPane v-if="bgmEnabled" name="bgm" tab="Bangumi搜索">
        <BgmPanel :key="'bgm-' + openSeq" />
      </NTabPane>

      <!-- 豆瓣 -->
      <NTabPane v-if="doubanEnabled" name="douban" tab="豆瓣搜索">
        <DoubanPanel :key="'douban-' + openSeq" />
      </NTabPane>
    </NTabs>

  </NModal>

  <!-- 增强搜索详情：查看后再决定是否添加到本地 -->
  <NModal
    :show="vipDetailShow"
    @update:show="(v: boolean) => (vipDetailShow = v)"
    :auto-focus="false"
  >
    <SearchDetailCard
      v-if="vipDetail"
      source="增强搜索"
      :type="vipKind === 'movie' ? '影视' : '书籍'"
      :title="vipDetail.title"
      :subtitle="vipDetail.subtitle || vipDetail.extra"
      :summary="vipSummary()"
      :has-metadata="vipDetailRows().length > 0"
      @close="vipDetailShow = false"
    >
      <template #cover>
        <img
          v-if="vipDetail.cover"
          :src="remoteImg(vipDetail.cover, 'vip')"
          :alt="vipDetail.title"
          referrerpolicy="no-referrer"
        />
        <div v-else class="detail-cover-fallback">{{ vipKind === 'movie' ? '影' : '书' }}</div>
      </template>
      <template #badges>
        <NTag v-if="vipDetail.extra" size="small" :bordered="false">{{ vipDetail.extra }}</NTag>
        <NTag v-for="tag in vipTags()" :key="tag" size="small" :bordered="false">{{ tag }}</NTag>
      </template>
      <template v-if="vRaw('vod_score')" #rating>
        <div class="vip-score"><strong>{{ vRaw('vod_score') }}</strong><span>/ 10</span></div>
      </template>
      <template #metadata>
        <p v-for="row in vipDetailRows()" :key="row.label"><label>{{ row.label }}</label>{{ row.value }}</p>
      </template>
      <template #footer>
        <div class="action-content">
          <span class="action-note">
            <i v-if="vipExisting[vipDetail.id]" class="duplicate-dot" />
            {{ vipExisting[vipDetail.id] ? `本地已有同名${vipKind === 'movie' ? '影视' : '书籍'}，添加时可选择覆盖或新增` : '选择状态后添加到本地库' }}
          </span>
          <div class="action-buttons">
            <template v-if="vipChoosing">
              <template v-if="vipKind === 'movie'">
                <NButton size="small" :loading="addStatus === 'want_to_watch'" @click="addVip('want_to_watch')">想看</NButton>
                <NButton size="small" :loading="addStatus === 'watching'" @click="addVip('watching')">在看</NButton>
                <NButton size="small" :loading="addStatus === 'watched'" @click="addVip('watched')">已看</NButton>
              </template>
              <template v-else>
                <NButton size="small" :loading="addStatus === 'want_to_read'" @click="addVip('want_to_read')">想读</NButton>
                <NButton size="small" :loading="addStatus === 'reading'" @click="addVip('reading')">在读</NButton>
                <NButton size="small" :loading="addStatus === 'read'" @click="addVip('read')">读过</NButton>
              </template>
              <NButton size="small" :disabled="adding" @click="vipChoosing = false">取消</NButton>
            </template>
            <NButton v-else size="small" type="primary" @click="vipChoosing = true">添加到本地库</NButton>
          </div>
        </div>
      </template>
    </SearchDetailCard>
  </NModal>
  <DuplicateChoiceDialog ref="duplicateDialog" />

  <!-- 本地搜索结果详情：影视/书籍/游戏/人物 -->
  <MovieDetailModal
    v-if="detailEntity === 'movie'"
    v-model:show="detailShow"
    :id="detailId"
    @edit="openEdit"
    @changed="onDetailChanged"
  />
  <BookDetailModal
    v-else-if="detailEntity === 'book'"
    v-model:show="detailShow"
    :id="detailId"
    @edit="openEdit"
    @changed="onDetailChanged"
  />
  <GameDetailModal
    v-else-if="detailEntity === 'game'"
    v-model:show="detailShow"
    :id="detailId"
    @edit="openEdit"
    @changed="onDetailChanged"
  />
  <PersonDetailModal
    v-else-if="detailEntity === 'person'"
    v-model:show="detailShow"
    :id="detailId"
    @open-work="openWork"
    @changed="onDetailChanged"
  />

  <!-- 编辑表单：v-if 跟随 detailEntity，保证 openEdit 时组件已挂载、ref 可用 -->
  <MovieFormModal
    v-if="detailEntity === 'movie'"
    ref="movieFormRef"
    v-model:show="formShow"
    :edit-id="formEditId"
  />
  <BookFormModal
    v-else-if="detailEntity === 'book'"
    ref="bookFormRef"
    v-model:show="formShow"
    :edit-id="formEditId"
  />
  <GameFormModal
    v-else-if="detailEntity === 'game'"
    ref="gameFormRef"
    v-model:show="formShow"
    :edit-id="formEditId"
  />
</template>

<style scoped>
.fab {
  position: fixed;
  right: 30px;
  bottom: 26px;
  width: 58px;
  height: 58px;
  border-radius: 19px;
  border: none;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--on-accent);
  background: var(--accent);
  box-shadow: 0 10px 26px rgba(0, 0, 0, 0.28);
  z-index: 900;
  transition: transform 0.14s ease;
}
.fab:hover {
  background: var(--accent-hover);
  transform: translateY(-2px) scale(1.04);
}
.fab:active {
  transform: scale(0.95);
}
.local-search {
  position: relative;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 14px;
  margin: 2px 0 14px;
  height: 46px;
  border-radius: 12px;
  background: #f4f5f8;
  border: 1px solid transparent;
  transition:
    border-color 0.15s,
    background-color 0.15s,
    box-shadow 0.15s;
}
.local-search:focus-within {
  background: var(--surface);
  border-color: color-mix(in srgb, var(--accent-ink) 45%, var(--surface));
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent-ink) 8%, transparent);
}
.ls-icon {
  width: 18px;
  height: 18px;
  color: #9aa0ac;
  flex-shrink: 0;
}
.local-search :deep(.n-input) {
  flex: 1;
  min-width: 0;
}
.local-search :deep(.n-input .n-input__border),
.local-search :deep(.n-input .n-input__state-border) {
  display: none;
}
.local-hint {
  padding: 40px 0;
  text-align: center;
  font-size: 13px;
  color: #b0b5bd;
}
.bar {
  display: flex;
  gap: 10px;
  margin-bottom: 14px;
  align-items: center;
}
.kind-toggle {
  display: flex;
  gap: 4px;
  flex-shrink: 0;
}
.kind-btn {
  border: none;
  background: transparent;
  font-size: 13px;
  font-weight: 500;
  color: #8a909c;
  padding: 5px 10px;
  border-radius: 8px;
  cursor: pointer;
  font-family: inherit;
  transition: all 0.12s ease;
}
.kind-btn:hover {
  color: var(--text-strong);
  background: rgba(17, 17, 17, 0.05);
}
.kind-btn.on {
  color: #fff;
  background: var(--accent);
}
.ls-divider {
  width: 1px;
  height: 20px;
  background: #dfe2e9;
  flex-shrink: 0;
}
.empty {
  height: 56vh;
  display: flex;
  align-items: center;
  justify-content: center;
}

/* 骨架屏 */
.sk {
  position: relative;
  overflow: hidden;
  background: #eef0f4;
}
.sk::after {
  content: '';
  position: absolute;
  inset: 0;
  transform: translateX(-100%);
  background: linear-gradient(
    90deg,
    transparent,
    rgba(255, 255, 255, 0.65),
    transparent
  );
  animation: sk-shimmer 1.3s infinite;
}
@keyframes sk-shimmer {
  100% {
    transform: translateX(100%);
  }
}
.sk-row {
  pointer-events: none;
}
.sk-line {
  height: 12px;
  border-radius: 5px;
  margin-bottom: 7px;
}
.sk-line:last-child {
  margin-bottom: 0;
}
.w40 {
  width: 40%;
}
.w50 {
  width: 50%;
}
.w60 {
  width: 60%;
}
.w80 {
  width: 80%;
}
.sk-tag {
  width: 38px;
  height: 20px;
  border-radius: 5px;
  flex-shrink: 0;
}
.local-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  height: 56vh;
  overflow-y: auto;
}
.local-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px 10px;
  border-radius: 8px;
  cursor: pointer;
}
.local-row:hover {
  background: #f4f5f7;
}
.lr-cover {
  width: 40px;
  height: 40px;
  border-radius: 6px;
  overflow: hidden;
  background: #eef0f4;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  color: #9aa0ac;
  font-size: 16px;
}
.lr-cover img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.lr-main {
  flex: 1;
  min-width: 0;
}
.lr-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-strong);
}
.lr-sub {
  font-size: 12px;
  color: #9aa0ac;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(130px, 1fr));
  gap: 14px;
  height: 56vh;
  overflow-y: auto;
  align-content: start;
  padding-right: 4px;
}
.poster {
  position: relative;
  width: 100%;
  aspect-ratio: 2 / 3;
  border-radius: 8px;
  overflow: hidden;
  background: #f2f3f7;
}
.poster img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.v-card {
  cursor: pointer;
}
.in-lib {
  position: absolute;
  right: 6px;
  top: 6px;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 11px;
  color: #fff;
  background: rgba(31, 35, 41, 0.72);
  backdrop-filter: blur(6px);
}
.detail-cover-fallback {
  display: grid;
  width: 100%;
  height: 100%;
  place-items: center;
  color: #a4aab4;
  font-size: 38px;
  font-weight: 600;
  background: linear-gradient(145deg, #f4f5f7, #e8eaf0);
}
.vip-score {
  display: flex;
  align-items: baseline;
  gap: 5px;
  color: var(--text-dim);
  font-size: 12px;
}
.vip-score strong {
  color: var(--text-strong);
  font-size: 18px;
}
.fallback {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 32px;
  color: #c2c7d2;
}
.v-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-strong);
  margin-top: 6px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.v-sub {
  font-size: 12px;
  color: #7a808a;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.v-extra {
  font-size: 11px;
  color: #b0b5bd;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.pager {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  margin-top: 16px;
}
.pg {
  font-size: 12.5px;
  color: #5b616c;
}
.single-source :deep(.n-tabs-nav) {
  display: none;
}
</style>
