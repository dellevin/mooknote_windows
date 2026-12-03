<script setup lang="ts">
import { onMounted, ref } from 'vue'
import {
  NButton,
  NEmpty,
  NInput,
  NModal,
  NRate,
  NSpin,
  NTag,
  useMessage
} from 'naive-ui'
import type {
  Book,
  BookInput,
  DoubanDetail,
  DoubanSearchItem,
  Movie,
  MovieInput
} from '@shared/types'
import { BOOK_STATUS_LABELS, MOVIE_STATUS_LABELS } from '@shared/types'
import {
  doubanToBook,
  doubanToMovie,
  normalizeTitle,
  findExistingByTitle
} from './importHelper'
import DoubanImage from './DoubanImage.vue'
import SearchDetailCard from './SearchDetailCard.vue'
import DuplicateChoiceDialog from './DuplicateChoiceDialog.vue'

const message = useMessage()
const keyword = ref('')
const segment = ref<'mix' | 'book' | 'movie'>('mix')
const loading = ref(false)
const searched = ref(false)
const results = ref<DoubanSearchItem[]>([])
const start = ref(0)
const total = ref(0)
const loggedIn = ref(false)
const authRequired = ref(false)
const PAGE = 20
let searchSeq = 0

function hasLoginCookie(raw: string): boolean {
  try {
    const value = JSON.parse(raw) as { dbcl2?: unknown }
    return typeof value.dbcl2 === 'string' && value.dbcl2.length > 0
  } catch {
    return false
  }
}

const detailShow = ref(false)
const detailLoading = ref(false)
const detail = ref<DoubanDetail | null>(null)
const selected = ref<DoubanSearchItem | null>(null)
const choosing = ref(false)
const duplicateDialog = ref<InstanceType<typeof DuplicateChoiceDialog> | null>(null)
const importing = ref(false)
const importStatus = ref<string | null>(null)
const existing = ref<{ movie: Set<string>; book: Set<string> }>({
  movie: new Set(),
  book: new Set()
})

onMounted(async () => {
  const saved = await window.mook.prefs.get<string>('doubanSearchSegment', 'mix')
  if (saved === 'mix' || saved === 'book' || saved === 'movie') segment.value = saved
  const cookies = await window.mook.prefs.get<string>('doubanCookies', '')
  loggedIn.value = hasLoginCookie(cookies)
})

function isBook(item: Pick<DoubanSearchItem, 'type'>): boolean {
  return item.type === 'book'
}

function titleExists(item: Pick<DoubanSearchItem, 'type' | 'title'>): boolean {
  const bucket = isBook(item) ? existing.value.book : existing.value.movie
  return bucket.has(normalizeTitle(item.title))
}

function switchSegment(value: 'mix' | 'book' | 'movie'): void {
  if (segment.value === value) return
  segment.value = value
  results.value = []
  searched.value = false
  authRequired.value = value !== 'mix' && !loggedIn.value
  start.value = 0
  total.value = 0
  void window.mook.prefs.set('doubanSearchSegment', value)
}

async function refreshExisting(q: string): Promise<void> {
  const [movies, books] = await Promise.all([
    window.mook.movie.list({ keyword: q }),
    window.mook.book.list({ keyword: q })
  ])
  existing.value = {
    movie: new Set(movies.filter((item) => !item.isDeleted).map((item) => normalizeTitle(item.title))),
    book: new Set(books.filter((item) => !item.isDeleted).map((item) => normalizeTitle(item.title)))
  }
}

async function search(targetStart = 0): Promise<void> {
  const q = keyword.value.trim()
  if (!q) return
  if (segment.value !== 'mix' && !loggedIn.value) {
    searched.value = true
    authRequired.value = true
    return
  }
  const seq = ++searchSeq
  loading.value = true
  searched.value = true
  authRequired.value = false
  try {
    const response = await window.mook.search.doubanSearch(segment.value, q, targetStart)
    if (seq !== searchSeq) return
    results.value = response.results
    total.value = response.total
    start.value = response.start
    await refreshExisting(q)
  } catch (error) {
    if (seq !== searchSeq) return
    if (String(error).includes('登录')) authRequired.value = true
    else message.error('豆瓣搜索失败：' + String(error))
  } finally {
    if (seq === searchSeq) loading.value = false
  }
}

async function login(): Promise<void> {
  const cookies = await window.mook.search.doubanLogin()
  if (!cookies) return
  await window.mook.prefs.set('doubanCookies', cookies)
  loggedIn.value = true
  authRequired.value = false
  message.success('豆瓣登录成功')
  if (keyword.value.trim()) await search(0)
}

async function openDetail(item: DoubanSearchItem): Promise<void> {
  selected.value = item
  detail.value = null
  choosing.value = false
  detailShow.value = true
  detailLoading.value = true
  try {
    const value = await window.mook.search.doubanDetail(item.type, item.id)
    detail.value = {
      ...value,
      title: value.title || item.title,
      coverUrl: value.coverUrl || item.coverUrl
    }
  } catch (error) {
    message.error('豆瓣详情加载失败：' + String(error))
    detailShow.value = false
  } finally {
    detailLoading.value = false
  }
}

async function addToLibrary(status: MovieInput['status'] | BookInput['status']): Promise<void> {
  if (!detail.value || !selected.value || importing.value) return
  const current = detail.value
  const kind = current.type === 'book' ? 'book' : 'movie'
  const matched =
    kind === 'book'
      ? await findExistingByTitle('book', current.title)
      : await findExistingByTitle('movie', current.title)
  let overwrite = false
  if (matched) {
    const action = await duplicateDialog.value?.confirm(
      kind === 'book' ? '书籍' : '影视',
      matched.title
    )
    if (!action) return
    overwrite = action === 'overwrite'
  }

  importing.value = true
  importStatus.value = status
  try {
    if (kind === 'book') {
      const old = matched as Book | null
      const id = overwrite ? old!.id : await window.mook.book.newId()
      const incoming = doubanToBook(current, id, status as BookInput['status'])
      if (current.coverUrl) {
        incoming.coverPath = await window.mook.search.downloadImage(
          current.coverUrl,
          'douban',
          'books',
          id
        )
      }
      if (overwrite) {
        const input: BookInput = {
          ...incoming,
          coverPath: incoming.coverPath ?? old!.coverPath,
          alternateTitles: old!.alternateTitles,
          status: old!.status,
          category: old!.category,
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
      existing.value.book.add(normalizeTitle(current.title))
    } else {
      const old = matched as Movie | null
      const id = overwrite ? old!.id : await window.mook.movie.newId()
      const incoming = doubanToMovie(current, id, status as MovieInput['status'])
      if (current.coverUrl) {
        incoming.posterPath = await window.mook.search.downloadImage(
          current.coverUrl,
          'douban',
          'movies',
          id
        )
      }
      if (overwrite) {
        const input: MovieInput = {
          ...incoming,
          posterPath: incoming.posterPath ?? old!.posterPath,
          writers: old!.writers,
          status: old!.status,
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
      existing.value.movie.add(normalizeTitle(current.title))
    }
    choosing.value = false
    detailShow.value = false
  } catch (error) {
    message.error((overwrite ? '覆盖' : '添加') + '失败：' + String(error))
  } finally {
    importing.value = false
    importStatus.value = null
  }
}

function detailRows(): { label: string; value: string }[] {
  const value = detail.value
  if (!value) return []
  if (value.type === 'book') {
    return [
      { label: '作者', value: value.authors.join(' / ') },
      { label: '译者', value: value.translators.join(' / ') },
      { label: '出版社', value: value.publisher },
      { label: '出版年', value: value.publishDate },
      { label: 'ISBN', value: value.isbn }
    ].filter((row) => row.value)
  }
  return [
    { label: '导演', value: value.directors.join(' / ') },
    { label: '主演', value: value.actors.join(' / ') },
    { label: '类型', value: value.genres.join(' / ') },
    { label: '制片国家/地区', value: value.countries.join(' / ') },
    { label: '片长', value: value.durations.join(' / ') },
    { label: '集数', value: value.episodesCount ? String(value.episodesCount) : '' },
    { label: '又名', value: value.alternateTitles.join(' / ') }
  ].filter((row) => row.value)
}
</script>

<template>
  <div class="panel">
    <div class="local-search">
      <div class="kind-toggle">
        <button type="button" class="kind-btn" :class="{ on: segment === 'mix' }" @click="switchSegment('mix')">综合</button>
        <button type="button" class="kind-btn" :class="{ on: segment === 'book' }" @click="switchSegment('book')">书籍</button>
        <button type="button" class="kind-btn" :class="{ on: segment === 'movie' }" @click="switchSegment('movie')">影视</button>
      </div>
      <span class="divider" />
      <NInput
        v-model:value="keyword"
        size="large"
        clearable
        :bordered="false"
        placeholder="搜索豆瓣影视 / 书籍，回车搜索"
        @keyup.enter="search(0)"
      />
      <NButton size="small" type="primary" :loading="loading" @click="search(0)">搜索</NButton>
    </div>

    <div v-if="loading" class="result-list loading-box"><NSpin size="small" /> 正在搜索…</div>
    <template v-else>
      <div v-if="authRequired" class="login-prompt">
        <p>书籍、影视分类翻页搜索需要先登录豆瓣</p>
        <NButton size="small" type="primary" @click="login">登录豆瓣</NButton>
      </div>
      <div v-else-if="!searched" class="hint">综合搜索无需登录；登录后可使用分类搜索和翻页</div>
      <NEmpty v-else-if="!results.length" description="没有结果" class="empty" />
      <div v-else class="result-list">
        <button
          v-for="item in results"
          :key="item.type + item.id"
          type="button"
          class="result-row"
          @click="openDetail(item)"
        >
          <div class="cover">
            <DoubanImage v-if="item.coverUrl" :url="item.coverUrl" :alt="item.title">
              <span>豆</span>
            </DoubanImage>
            <span v-else>豆</span>
          </div>
          <div class="row-main">
            <div class="row-title">{{ item.title }}</div>
            <div v-if="item.subtitle" class="row-sub">{{ item.subtitle }}</div>
            <div class="row-meta">
              <span v-if="item.year">{{ item.year }}</span>
              <span v-if="item.rating">★ {{ item.rating }}</span>
            </div>
          </div>
          <NTag size="small" :bordered="false">{{ item.typeName }}</NTag>
          <span v-if="titleExists(item)" class="in-lib">已在库</span>
        </button>
      </div>
      <div v-if="segment !== 'mix' && total > PAGE" class="pager">
        <NButton size="tiny" :disabled="start <= 0" @click="search(Math.max(0, start - PAGE))">上一页</NButton>
        <span>{{ Math.floor(start / PAGE) + 1 }} / {{ Math.max(1, Math.ceil(total / PAGE)) }}</span>
        <NButton size="tiny" :disabled="start + PAGE >= total" @click="search(start + PAGE)">下一页</NButton>
      </div>
    </template>

    <NModal :show="detailShow" :auto-focus="false" @update:show="(value: boolean) => (detailShow = value)">
      <SearchDetailCard
        v-if="detail"
        source="豆瓣"
        :type="detail.type === 'book' ? '书籍' : detail.type === 'tv' ? '电视剧' : '电影'"
        :title="detail.title"
        :subtitle="detail.originalTitle && detail.originalTitle !== detail.title ? detail.originalTitle : undefined"
        :summary="detail.intro"
        :has-metadata="detailRows().length > 0"
        @close="detailShow = false"
      >
        <template #cover>
          <DoubanImage v-if="detail.coverUrl" :url="detail.coverUrl" :alt="detail.title"><span>豆</span></DoubanImage>
          <div v-else class="detail-cover-fallback">豆</div>
        </template>
        <template #badges>
          <NTag v-if="detail.year" size="small" :bordered="false">{{ detail.year }}</NTag>
          <NTag v-for="genre in detail.genres.slice(0, 8)" :key="genre" size="small" :bordered="false">{{ genre }}</NTag>
        </template>
        <template v-if="detail.rating" #rating>
          <div class="rating-row">
            <NRate :value="detail.rating / 2" readonly allow-half size="small" />
            <strong>{{ detail.rating.toFixed(1) }}</strong><span>/ 10</span>
            <span v-if="detail.ratingCount">· {{ detail.ratingCount }} 人评价</span>
          </div>
        </template>
        <template #metadata>
          <p v-for="row in detailRows()" :key="row.label"><label>{{ row.label }}</label>{{ row.value }}</p>
        </template>
        <template #footer>
          <div class="action-content">
            <span class="action-note">
              <i v-if="selected && titleExists(selected)" class="duplicate-dot" />
              {{ selected && titleExists(selected) ? `本地已有同名${detail.type === 'book' ? '书籍' : '影视'}，添加时可选择覆盖或新增` : '选择状态后添加到本地库' }}
            </span>
            <div class="action-buttons">
              <template v-if="choosing">
                <template v-if="detail.type === 'book'">
                  <NButton size="small" :loading="importStatus === 'want_to_read'" @click="addToLibrary('want_to_read')">想读</NButton>
                  <NButton size="small" :loading="importStatus === 'reading'" @click="addToLibrary('reading')">在读</NButton>
                  <NButton size="small" :loading="importStatus === 'read'" @click="addToLibrary('read')">读过</NButton>
                </template>
                <template v-else>
                  <NButton size="small" :loading="importStatus === 'want_to_watch'" @click="addToLibrary('want_to_watch')">想看</NButton>
                  <NButton size="small" :loading="importStatus === 'watching'" @click="addToLibrary('watching')">在看</NButton>
                  <NButton size="small" :loading="importStatus === 'watched'" @click="addToLibrary('watched')">已看</NButton>
                </template>
                <NButton size="small" :disabled="importing" @click="choosing = false">取消</NButton>
              </template>
              <NButton v-else size="small" type="primary" @click="choosing = true">添加到本地库</NButton>
            </div>
          </div>
        </template>
      </SearchDetailCard>
      <div v-else-if="detailLoading" class="detail-loading"><NSpin size="small" /> 加载中…</div>
    </NModal>
    <DuplicateChoiceDialog ref="duplicateDialog" />
  </div>
</template>

<style scoped>
.local-search {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 46px;
  padding: 0 14px;
  margin: 2px 0 14px;
  border: 1px solid transparent;
  border-radius: 12px;
  background: #f4f5f8;
}
.local-search:focus-within {
  background: var(--surface);
  border-color: color-mix(in srgb, var(--accent-ink) 45%, var(--surface));
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent-ink) 8%, transparent);
}
.local-search :deep(.n-input) { flex: 1; min-width: 0; }
.local-search :deep(.n-input .n-input__border),
.local-search :deep(.n-input .n-input__state-border) { display: none; }
.kind-toggle { display: flex; gap: 4px; }
.kind-btn {
  border: 0;
  border-radius: 8px;
  padding: 5px 10px;
  color: #8a909c;
  background: transparent;
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}
.kind-btn.on { color: #fff; background: var(--accent); }
.divider { width: 1px; height: 20px; background: #dfe2e9; }
.hint, .login-prompt, .empty, .loading-box {
  height: 56vh;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  color: #9aa0ac;
  font-size: 13px;
}
.login-prompt { flex-direction: column; }
.result-list {
  height: 56vh;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.result-row {
  position: relative;
  width: 100%;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px 10px;
  border: 0;
  border-radius: 9px;
  text-align: left;
  color: inherit;
  background: transparent;
  font: inherit;
  cursor: pointer;
}
.result-row:hover { background: #f4f5f7; }
.cover {
  width: 48px;
  height: 64px;
  flex-shrink: 0;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 6px;
  color: #9aa0ac;
  background: #eef0f4;
}
.cover img { width: 100%; height: 100%; object-fit: cover; }
.row-main { flex: 1; min-width: 0; }
.row-title { font-size: 14px; font-weight: 600; color: var(--text-strong); }
.row-sub { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; color: #7a808a; font-size: 12px; margin-top: 3px; }
.row-meta { display: flex; gap: 10px; color: #9aa0ac; font-size: 11px; margin-top: 4px; }
.in-lib { color: #8a909c; font-size: 11px; }
.pager { display: flex; justify-content: center; align-items: center; gap: 12px; margin-top: 14px; color: #5b616c; font-size: 12px; }
.detail-loading {
  display: flex;
  width: 360px;
  max-width: 90vw;
  min-height: 180px;
  align-items: center;
  justify-content: center;
  gap: 10px;
  color: var(--text-dim);
  background: var(--fluent-card);
  border: 1px solid var(--fluent-stroke);
  border-radius: 14px;
  box-shadow: var(--fluent-shadow);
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
.rating-row {
  display: flex;
  align-items: center;
  gap: 7px;
  color: var(--text-dim);
  font-size: 12px;
}
.rating-row strong {
  color: var(--text-strong);
  font-size: 16px;
}
</style>
