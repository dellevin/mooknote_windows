<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { pinyin } from 'pinyin-pro'
import {
  NButton,
  NInput,
  NEmpty,
  NSpin,
  NTag,
  NSelect,
  NCheckbox,
  useDialog,
  useMessage
} from 'naive-ui'

type PersonSort = 'updated' | 'created' | 'name' | 'birth'
import type { Person, MediaKind } from '@shared/types'
import { toImgUrl } from '@/utils/image'
import { useInfiniteScroll } from '@/utils/infiniteScroll'
import PersonFormModal from '@/components/people/PersonFormModal.vue'
import PersonDetailModal from '@/components/people/PersonDetailModal.vue'

const people = ref<Person[]>([])
const loading = ref(false)
const keyword = ref('')
const sortMode = ref<PersonSort>('updated')
const dialog = useDialog()
const message = useMessage()

// 多选批量删除（移入回收站）
const selectMode = ref(false)
const selectedIds = ref<Set<string>>(new Set())
const allSelected = computed(
  () => people.value.length > 0 && selectedIds.value.size === people.value.length
)
function enterSelect(): void {
  selectMode.value = true
  selectedIds.value = new Set()
}
function exitSelect(): void {
  selectMode.value = false
  selectedIds.value = new Set()
}
function toggleSelect(id: string): void {
  const next = new Set(selectedIds.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  selectedIds.value = next
}
function toggleSelectAll(): void {
  selectedIds.value = allSelected.value
    ? new Set()
    : new Set(people.value.map((p: Person) => p.id))
}
function batchDelete(): void {
  const n = selectedIds.value.size
  if (!n) return
  dialog.warning({
    title: '批量删除',
    content: `确定将选中的 ${n} 位人物移入回收站吗？可在回收站恢复。`,
    positiveText: '删除',
    negativeText: '取消',
    onPositiveClick: async () => {
      await Promise.all(
        [...selectedIds.value].map((id) => window.mook.person.softDelete(id))
      )
      exitSelect()
      await load()
    }
  })
}

const sortOptions: { label: string; value: PersonSort }[] = [
  { label: '按更新时间', value: 'updated' },
  { label: '按创建时间', value: 'created' },
  { label: '按人名', value: 'name' },
  { label: '按出生日期', value: 'birth' }
]

async function onSortChange(v: PersonSort): Promise<void> {
  sortMode.value = v
  await window.mook.prefs.set('peopleSortMode', v)
  renderCount.value = PAGE
  await load()
}

// 渲染窗口：人物已在内存，分批挂载卡片
const PAGE = 60
const renderCount = ref(PAGE)
const peopleSentinel = ref<HTMLElement | null>(null)
useInfiniteScroll(
  peopleSentinel,
  () => {
    renderCount.value += PAGE
  },
  {
    root: () => document.querySelector('.content'),
    canLoad: () => renderCount.value < flatItems.value.length,
    margin: '600px 0px'
  }
)
watch(keyword, () => (renderCount.value = PAGE))

// ── A-Z 字母索引（仅按人名排序时启用，与手机端人物页同款）──────────────
const LETTERS = [
  'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M',
  'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z', '#'
]
const letterCache = new Map<string, string>()
// 取姓名首字母：英文直接取首字符，中文走拼音首字母，其余归 '#'
function firstLetter(name: string): string {
  const cached = letterCache.get(name)
  if (cached) return cached
  const s = name.trim()
  let letter = '#'
  if (s) {
    const first = s[0]
    if (/[A-Za-z]/.test(first)) {
      letter = first.toUpperCase()
    } else {
      const py = pinyin(first, { pattern: 'first', toneType: 'none' })[0]
      if (py && /[A-Za-z]/.test(py)) letter = py.toUpperCase()
    }
  }
  letterCache.set(name, letter)
  return letter
}
const pinyinCache = new Map<string, string>()
// 完整拼音（无声调），用于组内按姓名排序
function pinyinOf(name: string): string {
  let v = pinyinCache.get(name)
  if (!v) {
    v = pinyin(name, { toneType: 'none', type: 'array' }).join('').toLowerCase()
    pinyinCache.set(name, v)
  }
  return v
}

type FlatItem =
  | { kind: 'header'; key: string; letter: string }
  | { kind: 'person'; key: string; person: Person; letter: string }

const alphaEnabled = computed(() => sortMode.value === 'name')

// 按人名模式：按首字母分组（A-Z 在前、# 收尾），组内按拼音排序，
// 扁平化为「分组标题 + 人物」交替数组；其他排序模式保持纯人物序列
const flatItems = computed<FlatItem[]>(() => {
  if (!alphaEnabled.value) {
    return people.value.map((p) => ({
      kind: 'person' as const,
      key: p.id,
      person: p,
      letter: firstLetter(p.name)
    }))
  }
  const groups = new Map<string, Person[]>()
  for (const p of people.value) {
    const letter = firstLetter(p.name)
    const list = groups.get(letter)
    if (list) list.push(p)
    else groups.set(letter, [p])
  }
  const keys = [...groups.keys()].sort((a, b) => {
    if (a === '#') return 1
    if (b === '#') return -1
    return a.localeCompare(b)
  })
  const out: FlatItem[] = []
  for (const letter of keys) {
    out.push({ kind: 'header', key: `h-${letter}`, letter })
    for (const p of groups.get(letter)!.sort((a, b) =>
      pinyinOf(a.name).localeCompare(pinyinOf(b.name))
    )) {
      out.push({ kind: 'person', key: p.id, person: p, letter })
    }
  }
  return out
})
const visibleItems = computed(() => flatItems.value.slice(0, renderCount.value))
const presentLetters = computed(() => {
  const set = new Set<string>()
  for (const item of flatItems.value) if (item.kind === 'header') set.add(item.letter)
  return set
})
// 切换排序或数据变化后，字母模式回到初始渲染窗口
watch([alphaEnabled, people], () => (renderCount.value = PAGE))

const activeLetter = ref('')
const gridEl = ref<HTMLElement | null>(null)
const alphaBarEl = ref<HTMLElement | null>(null)
// 字母条 fixed 定位：位置跟随 .content 滚动容器的视口矩形，滚动时保持不动
const barPos = ref<{ left: number; top: number; height: number } | null>(null)
let contentObserver: ResizeObserver | null = null
function updateBarPosition(): void {
  const content = document.querySelector('.content')
  if (!content) return
  const rect = content.getBoundingClientRect()
  barPos.value = {
    left: rect.right - 26,
    top: rect.top + 8,
    height: Math.max(0, rect.height - 16)
  }
}

function raf(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve(null)))
}

async function jumpToLetter(letter: string): Promise<void> {
  if (!presentLetters.value.has(letter)) return
  activeLetter.value = letter
  // 懒加载窗口外的标题/卡片未挂载：首次跳转全量挂载，之后保持全量
  if (renderCount.value < flatItems.value.length) {
    renderCount.value = flatItems.value.length
  }
  await nextTick()
  await nextTick()
  await raf()
  const content = document.querySelector('.content')
  const header = gridEl.value?.querySelector<HTMLElement>(
    `.letter-header[data-letter="${CSS.escape(letter)}"]`
  )
  if (!content || !header) return
  // 直接写滚动容器的 scrollTop：scrollIntoView 在嵌套滚动容器里定位不可靠
  const base = content.getBoundingClientRect().top
  const targetTop =
    header.getBoundingClientRect().top - base + (content as HTMLElement).scrollTop - 4
  ;(content as HTMLElement).scrollTo({ top: Math.max(0, targetTop) })
  // 下一帧再校正一次，兜底图片/网格异步重排导致的偏移
  await raf()
  const h2 = gridEl.value?.querySelector<HTMLElement>(
    `.letter-header[data-letter="${CSS.escape(letter)}"]`
  )
  if (h2) {
    const corrected =
      h2.getBoundingClientRect().top - base + (content as HTMLElement).scrollTop - 4
    ;(content as HTMLElement).scrollTop = Math.max(0, corrected)
  }
}

function letterFromPointer(e: PointerEvent): string | null {
  const bar = alphaBarEl.value
  if (!bar) return null
  const rect = bar.getBoundingClientRect()
  const i = Math.max(
    0,
    Math.min(LETTERS.length - 1, Math.floor(((e.clientY - rect.top) / rect.height) * LETTERS.length))
  )
  return LETTERS[i]
}
function onBarPointerDown(e: PointerEvent): void {
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  const letter = letterFromPointer(e)
  if (letter) void jumpToLetter(letter)
}
function onBarPointerMove(e: PointerEvent): void {
  if (e.buttons !== 1) return // 仅按住拖动时响应
  const letter = letterFromPointer(e)
  if (letter && letter !== activeLetter.value) void jumpToLetter(letter)
}

// 滚动内容区时按分组标题反查当前字母并高亮（rAF 节流）
let scrollRaf = 0
function onContentScroll(): void {
  if (scrollRaf) return
  scrollRaf = requestAnimationFrame(() => {
    scrollRaf = 0
    if (!alphaEnabled.value) return
    const container = document.querySelector('.content')
    const grid = gridEl.value
    if (!container || !grid) return
    const top = container.getBoundingClientRect().top
    let current = ''
    grid.querySelectorAll<HTMLElement>('.letter-header').forEach((header) => {
      if (header.getBoundingClientRect().top <= top + 24) current = header.dataset.letter || ''
    })
    if (current && current !== activeLetter.value) activeLetter.value = current
  })
}

const formShow = ref(false)
const editPerson = ref<Person | null>(null)
const detailShow = ref(false)
const detailId = ref<string | null>(null)

async function load(): Promise<void> {
  loading.value = true
  try {
    people.value = await window.mook.person.list(keyword.value, false, sortMode.value)
  } finally {
    loading.value = false
  }
}

// 从影视/书籍/游戏条目的人员名字回填人物档案（只增不删，与标签「从条目同步」一致）
async function syncFromData(): Promise<void> {
  const n = await window.mook.person.sync()
  message.success(n ? `已从条目同步 ${n} 位新人物` : '人物档案已是最新')
  await load()
}
onMounted(async () => {
  sortMode.value = await window.mook.prefs.get<PersonSort>('peopleSortMode', 'updated')
  await load()
  document.querySelector('.content')?.addEventListener('scroll', onContentScroll, { passive: true })
  updateBarPosition()
  const content = document.querySelector('.content')
  if (content) {
    // 侧栏折叠、窗口缩放等导致容器矩形变化时重新定位
    contentObserver = new ResizeObserver(updateBarPosition)
    contentObserver.observe(content)
  }
  window.addEventListener('resize', updateBarPosition)
})

onBeforeUnmount(() => {
  document.querySelector('.content')?.removeEventListener('scroll', onContentScroll)
  contentObserver?.disconnect()
  window.removeEventListener('resize', updateBarPosition)
  if (scrollRaf) cancelAnimationFrame(scrollRaf)
})

function openCreate(): void {
  editPerson.value = null
  formShow.value = true
}
function openCard(p: Person): void {
  detailId.value = p.id
  detailShow.value = true
}
function onSaved(): void {
  void load()
}
// 作品详情统一在对应媒体页查看：首版仅关闭弹窗并跳转
function openWork(kind: MediaKind): void {
  detailShow.value = false
  window.location.hash =
    kind === 'movie' ? '#/movies' : kind === 'book' ? '#/books' : '#/games'
}
</script>

<template>
  <div class="page">
    <div class="toolbar">
      <h2 class="page-title">人物</h2>
      <div class="tools">
        <NInput
          v-model:value="keyword"
          placeholder="搜索姓名 / 别名"
          clearable
          size="small"
          class="search"
          @update:value="() => load()"
          @keyup.enter="load"
        />
        <NSelect
          :value="sortMode"
          :options="sortOptions"
          size="small"
          class="sort-select"
          @update:value="onSortChange"
        />
        <NButton size="small" :loading="loading" @click="load">刷新</NButton>
        <NButton size="small" quaternary @click="syncFromData">从条目同步</NButton>
        <NButton
          v-if="!selectMode && people.length"
          size="small"
          type="primary"
          ghost
          @click="enterSelect"
        >
          多选
        </NButton>
        <NButton size="small" type="primary" @click="openCreate">＋ 添加人物</NButton>
      </div>
    </div>

    <NSpin :show="loading">
      <NEmpty v-if="!people.length && !loading" description="还没有人物档案" class="empty" />
      <div v-else ref="gridEl" class="grid">
        <template v-for="item in visibleItems">
          <!-- 按人名排序时的 A-Z 分组标题，独占整行 -->
          <div
            v-if="item.kind === 'header'"
            :key="item.key"
            class="letter-header"
            :data-letter="item.letter"
          >
            {{ item.letter }}
          </div>
          <div
            v-else
            :key="item.key"
            class="person-card"
            :class="{ picked: selectMode && selectedIds.has(item.person.id) }"
            :data-pid="item.person.id"
            :data-letter="item.letter"
            @click="selectMode ? toggleSelect(item.person.id) : openCard(item.person)"
          >
            <NCheckbox
              v-if="selectMode"
              class="pick-box"
              :checked="selectedIds.has(item.person.id)"
              @click.stop
              @update:checked="() => toggleSelect(item.person.id)"
            />
            <div class="avatar">
              <img v-if="item.person.photoPath" :src="toImgUrl(item.person.photoPath)" />
              <div v-else class="avatar-empty">{{ item.person.name.slice(0, 1) }}</div>
            </div>
            <div class="name">{{ item.person.name }}</div>
            <div class="occ">
              <NTag
                v-for="o in item.person.occupation.slice(0, 2)"
                :key="o"
                size="tiny"
                :bordered="false"
              >
                {{ o }}
              </NTag>
            </div>
          </div>
        </template>
      </div>
      <div v-if="renderCount < flatItems.length" ref="peopleSentinel" class="load-more">
        加载中…
      </div>
    </NSpin>

    <!-- A-Z 字母索引条：仅按人名排序时出现，fixed 定位始终固定在内容区右侧 -->
    <Teleport to="body">
      <div
        v-if="alphaEnabled && people.length && barPos"
        ref="alphaBarEl"
        class="alpha-bar"
        :style="{
          left: barPos.left + 'px',
          top: barPos.top + 'px',
          height: barPos.height + 'px'
        }"
        @pointerdown="onBarPointerDown"
        @pointermove="onBarPointerMove"
      >
        <span
          v-for="letter in LETTERS"
          :key="letter"
          class="alpha-cell"
          :class="{
            active: activeLetter === letter,
            missing: !presentLetters.has(letter)
          }"
          >{{ letter }}</span
        >
      </div>
    </Teleport>

    <Teleport to="body">
      <div v-if="selectMode" class="select-bar">
        <NButton size="small" quaternary @click="toggleSelectAll">
          {{ allSelected ? '取消全选' : '全选' }}
        </NButton>
        <span class="sel-count">已选 {{ selectedIds.size }}</span>
        <NButton
          size="small"
          type="error"
          secondary
          :disabled="!selectedIds.size"
          @click="batchDelete"
        >
          删除
        </NButton>
        <NButton size="small" quaternary @click="exitSelect">取消</NButton>
      </div>
    </Teleport>

    <PersonFormModal
      v-model:show="formShow"
      :person="editPerson"
      @saved="onSaved"
    />
    <PersonDetailModal
      v-model:show="detailShow"
      :id="detailId"
      @changed="load"
      @open-work="openWork"
    />
  </div>
</template>

<style scoped>
.page {
  padding: 18px 24px 28px;
  height: 100%;
  display: flex;
  flex-direction: column;
}
.toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 18px;
}
.page-title {
  font-size: 18px;
  color: var(--text-strong);
}
.tools {
  display: flex;
  gap: 10px;
}
.search {
  width: 220px;
}
.sort-select {
  width: 130px;
}
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(130px, 1fr));
  gap: 18px 16px;
  align-content: start;
  /* 给右侧字母条预留槽位，避免压住最右列卡片 */
  padding-right: 22px;
}
.person-card {
  position: relative;
  text-align: center;
  cursor: pointer;
  padding: 10px 6px;
  border-radius: 12px;
  border: 2px solid transparent;
  /* 字母条跳转定位时与内容区顶部保持间距 */
  scroll-margin-top: 12px;
}
/* A-Z 分组标题：网格内独占整行，样式对齐手机端分组头 */
.letter-header {
  grid-column: 1 / -1;
  display: flex;
  align-items: center;
  gap: 8px;
  height: 30px;
  margin-top: 8px;
  font-size: 15px;
  font-weight: 800;
  color: var(--text-strong);
  opacity: 0.65;
  letter-spacing: 0.5px;
}
.letter-header:first-child {
  margin-top: 0;
}
.letter-header::after {
  content: '';
  flex: 1;
  height: 1px;
  background: var(--fluent-stroke, rgba(0, 0, 0, 0.08));
}
.person-card:hover {
  background: var(--surface);
  box-shadow: 0 2px 12px rgba(0, 0, 0, 0.06);
}
.person-card.picked {
  border-color: var(--accent, #2563eb);
  background: color-mix(in srgb, var(--accent, #2563eb) 5%, var(--surface));
}
.pick-box {
  position: absolute;
  top: 8px;
  right: 8px;
  z-index: 1;
}
.load-more {
  padding: 16px 0 8px;
  text-align: center;
  font-size: 12.5px;
  color: #a8adb8;
}
.avatar {
  width: 96px;
  height: 96px;
  border-radius: 50%;
  overflow: hidden;
  margin: 0 auto 8px;
  background: #e2e5ee;
}
.avatar img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.avatar-empty {
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 34px;
  color: #9aa0ac;
}
.name {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-strong);
  margin-bottom: 4px;
}
.occ {
  display: flex;
  justify-content: center;
  gap: 4px;
}
.empty {
  margin-top: 80px;
}

/* 右侧 A-Z 字母索引条（fixed 定位，位置由 JS 对齐 .content 容器） */
.alpha-bar {
  position: fixed;
  width: 22px;
  z-index: 800;
  display: flex;
  flex-direction: column;
  user-select: none;
  touch-action: none;
}
.alpha-cell {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 10.5px;
  font-weight: 500;
  line-height: 1;
  color: var(--text-strong);
  opacity: 0.55;
  transition: font-size 0.15s ease, opacity 0.15s ease;
}
.alpha-cell.missing {
  opacity: 0.18;
}
.alpha-cell.active {
  opacity: 1;
  font-size: 13px;
  font-weight: 800;
  color: var(--accent);
}
</style>
