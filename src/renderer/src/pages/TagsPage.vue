<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import {
  NInput,
  NInputNumber,
  NButton,
  NTag,
  NSpin,
  NEmpty,
  NModal,
  NRadioGroup,
  NRadio,
  NSelect,
  useMessage
} from 'naive-ui'
import {
  TAG_TYPE_LABELS,
  BOOK_STATUS_LABELS,
  GAME_STATUS_LABELS,
  type Tag,
  type TagType,
  type Movie,
  type Book,
  type Game,
  type Note
} from '@shared/types'
import { useInfiniteScroll } from '@/utils/infiniteScroll'
import PosterCard from '@/components/PosterCard.vue'
import CoverCard from '@/components/CoverCard.vue'
import MovieDetailModal from '@/components/MovieDetailModal.vue'
import BookDetailModal from '@/components/book/BookDetailModal.vue'
import GameDetailModal from '@/components/game/GameDetailModal.vue'
import MovieFormModal from '@/components/MovieFormModal.vue'
import BookFormModal from '@/components/book/BookFormModal.vue'
import GameFormModal from '@/components/game/GameFormModal.vue'

const TYPES: TagType[] = ['movie_genre', 'book_genre', 'game_genre', 'note_tag']
const message = useMessage()

const loading = ref(false)
const tags = ref<Tag[]>([])
const usage = ref<Record<string, number>>({})
const active = ref<TagType>('movie_genre')
// 标签搜索（仅过滤当前类型页签，跨层级名称匹配）
const keyword = ref('')

const adding = ref(false)
const addShow = ref(false)
const newName = ref('')
const addInputRef = ref<{ focus?: () => void } | null>(null)
function focusAddInput(): void {
  addInputRef.value?.focus?.()
}
const editingId = ref<string | null>(null)
const editingName = ref('')
const editInputRef = ref<{ focus?: () => void } | null>(null)
function focusEditInput(): void {
  editInputRef.value?.focus?.()
}

function openAdd(): void {
  newName.value = ''
  addShow.value = true
}

async function confirmAdd(): Promise<void> {
  const name = newName.value.trim()
  if (!name) return
  adding.value = true
  try {
    await window.mook.tag.add(active.value, name)
    addShow.value = false
    newName.value = ''
    await load()
  } catch (e) {
    message.error('添加失败：' + String(e))
  } finally {
    adding.value = false
  }
}

// 标签按 parentId/sortOrder 组织成树（DAO 返回时已 ORDER BY sort_order, name）
interface FlatNode {
  tag: Tag
  depth: number
  childCount: number
}
const collapsed = ref<Set<string>>(new Set())
const COLLAPSE_KEY = 'tagCollapsed'
function persistCollapsed(next: Set<string>): void {
  collapsed.value = next
  const arr: string[] = []
  next.forEach((id) => arr.push(id))
  void window.mook.prefs.set(COLLAPSE_KEY, arr)
}
function toggleCollapse(id: string): void {
  const next = new Set(collapsed.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  persistCollapsed(next)
}

// 当前分类下所有含子标签的父节点 id
const parentIds = computed(() => {
  const ids = new Set<string>()
  for (const t of tags.value.filter((x: Tag) => x.type === active.value)) {
    if (childrenMap.value.get(t.id)?.length) ids.add(t.id)
  }
  return ids
})
const allCollapsed = computed(
  () => parentIds.value.size > 0 && [...parentIds.value].every((id) => collapsed.value.has(id))
)
function toggleCollapseAll(): void {
  persistCollapsed(allCollapsed.value ? new Set() : new Set(parentIds.value))
}

const childrenMap = computed(() => {
  const m = new Map<string, Tag[]>()
  for (const t of tags.value.filter((x: Tag) => x.type === active.value)) {
    const key = t.parentId || ''
    const arr = m.get(key)
    if (arr) arr.push(t)
    else m.set(key, [t])
  }
  return m
})

const flat = computed<FlatNode[]>(() => {
  // 搜索态：跨层级按名称过滤，结果拍平展示（不渲染折叠箭头、禁用拖拽）
  const kw = keyword.value.trim().toLowerCase()
  if (kw) {
    return tags.value
      .filter((x: Tag) => x.type === active.value && x.name.toLowerCase().includes(kw))
      .map((t) => ({ tag: t, depth: 0, childCount: 0 }))
  }
  const out: FlatNode[] = []
  const walk = (parentId: string, depth: number): void => {
    for (const t of childrenMap.value.get(parentId) ?? []) {
      const childCount = childrenMap.value.get(t.id)?.length ?? 0
      out.push({ tag: t, depth, childCount })
      if (childCount > 0 && !collapsed.value.has(t.id)) walk(t.id, depth + 1)
    }
  }
  walk('', 0)
  return out
})
const shown = computed(() => flat.value)
const searching = computed(() => keyword.value.trim().length > 0)

// 渲染窗口：标签本身已在内存，只分批挂载到 DOM，避免一次渲染上千行卡顿
const PAGE = 80
const renderCount = ref(PAGE)
const visible = computed(() => flat.value.slice(0, renderCount.value))
const tagSentinel = ref<HTMLElement | null>(null)
useInfiniteScroll(
  tagSentinel,
  () => {
    renderCount.value += PAGE
  },
  {
    root: () => document.querySelector('.content'),
    canLoad: () => renderCount.value < flat.value.length,
    margin: '500px 0px'
  }
)
watch([flat, active], () => (renderCount.value = PAGE))

// ── 拖拽排序 / 改层级（与手机端树形排列一致）──
type DropZone = 'before' | 'after' | 'into'
const dragId = ref<string | null>(null)
const dropHint = ref<{ id: string; zone: DropZone } | null>(null)
const rootDragOver = ref(false)

function onDragStart(e: DragEvent, t: Tag): void {
  dragId.value = t.id
  dropHint.value = null
  e.dataTransfer?.setData('text/plain', t.id)
  if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'
}
function onDragOverRow(e: DragEvent, t: Tag): void {
  if (!dragId.value || dragId.value === t.id) return
  e.preventDefault()
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
  const el = e.currentTarget as HTMLElement
  const ratio = (e.clientY - el.getBoundingClientRect().top) / el.offsetHeight
  const zone: DropZone = ratio < 0.3 ? 'before' : ratio > 0.72 ? 'after' : 'into'
  if (dropHint.value?.id !== t.id || dropHint.value.zone !== zone) {
    dropHint.value = { id: t.id, zone }
  }
  rootDragOver.value = false
}
function onDragLeaveRow(t: Tag): void {
  if (dropHint.value?.id === t.id) dropHint.value = null
}
async function onDropRow(e: DragEvent, t: Tag): Promise<void> {
  e.preventDefault()
  e.stopPropagation()
  const id = dragId.value
  const hint = dropHint.value
  dragId.value = null
  dropHint.value = null
  rootDragOver.value = false
  if (!id || !hint || id === t.id) return
  try {
    if (hint.zone === 'into') {
      const next = new Set(collapsed.value)
      next.delete(t.id)
      collapsed.value = next
      await window.mook.tag.move(id, t.id, null)
    } else {
      const parent = t.parentId || ''
      const siblings = (childrenMap.value.get(parent) ?? []).filter(
        (s: Tag) => s.id !== id
      )
      const idx = siblings.findIndex((s: Tag) => s.id === t.id)
      let beforeId: string | null
      if (hint.zone === 'before') {
        beforeId = t.id
      } else {
        beforeId = idx >= 0 && idx + 1 < siblings.length ? siblings[idx + 1].id : null
      }
      await window.mook.tag.move(id, parent, beforeId)
    }
    await load()
  } catch (err) {
    message.error(String(err))
  }
}
async function onDropRoot(e: DragEvent): Promise<void> {
  e.preventDefault()
  const id = dragId.value
  dragId.value = null
  dropHint.value = null
  rootDragOver.value = false
  if (!id) return
  await window.mook.tag.move(id, '', null)
  await load()
}
function endDrag(): void {
  dragId.value = null
  dropHint.value = null
  rootDragOver.value = false
}
function hintClass(t: Tag): Record<string, boolean> {
  return {
    'drop-before': dropHint.value?.id === t.id && dropHint.value.zone === 'before',
    'drop-after': dropHint.value?.id === t.id && dropHint.value.zone === 'after',
    'drop-into': dropHint.value?.id === t.id && dropHint.value.zone === 'into',
    dragging: dragId.value === t.id
  }
}

async function load(): Promise<void> {
  loading.value = true
  try {
    const [all, counts] = await Promise.all([
      window.mook.tag.list(),
      window.mook.tag.usage(active.value)
    ])
    tags.value = all
    usage.value = counts
  } finally {
    loading.value = false
  }
}

async function switchType(t: TagType): Promise<void> {
  active.value = t
  keyword.value = ''
  usage.value = await window.mook.tag.usage(t)
}

const editShow = ref(false)
const editOrder = ref(1)
const editParentId = ref('')
// 收集 t 的全部后代 id（含自身），用于父级候选防环
function collectDescendants(t: Tag): Set<string> {
  const out = new Set<string>([t.id])
  let size = 0
  while (size !== out.size) {
    size = out.size
    for (const x of tags.value) {
      if (x.parentId && out.has(x.parentId)) out.add(x.id)
    }
  }
  return out
}
// 父级候选：同类型、排除自身与子孙；空串代表根标签
const parentOptions = computed(() => {
  const current = tags.value.find((t: Tag) => t.id === editingId.value)
  const blocked = current ? collectDescendants(current) : new Set<string>()
  const opts = [{ label: '无（根标签）', value: '' }]
  for (const t of tags.value.filter((x: Tag) => x.type === active.value && !blocked.has(x.id))) {
    opts.push({ label: t.name, value: t.id })
  }
  return opts
})
// 当前选中父级下的兄弟总数（顺序上限，随父级选择动态变化）
const currentSiblingCount = computed(() => {
  if (!editingId.value) return 1
  const siblings = childrenMap.value.get(editParentId.value || '') ?? []
  return Math.max(1, siblings.filter((s: Tag) => s.id !== editingId.value).length + 1)
})
// 父级变化时把序号夹取到新层级的合法范围
watch(editParentId, () => {
  editOrder.value = Math.min(editOrder.value, currentSiblingCount.value)
})
function startEdit(t: Tag): void {
  editingId.value = t.id
  editingName.value = t.name
  editParentId.value = t.parentId || ''
  // 当前同级序号（1-based）
  const siblings = childrenMap.value.get(t.parentId || '') ?? []
  editOrder.value = siblings.findIndex((s: Tag) => s.id === t.id) + 1
  editShow.value = true
}

async function confirmEdit(): Promise<void> {
  const id = editingId.value
  const name = editingName.value.trim()
  if (!id) return
  editShow.value = false
  editingId.value = null
  if (!name) return
  const target = tags.value.find((t: Tag) => t.id === id)
  if (!target) return
  try {
    const tasks: Promise<unknown>[] = []
    if (name !== target.name) tasks.push(window.mook.tag.rename(id, name))
    const nextParent = editParentId.value || ''
    if (nextParent !== (target.parentId || '')) {
      // 改父级：move 内部带防环校验，beforeId=null 先放末尾，再用 setOrder 定位
      tasks.push(window.mook.tag.move(id, nextParent, null))
    }
    const order = Math.min(
      Math.max(1, Math.trunc(editOrder.value) || 1),
      currentSiblingCount.value
    )
    if (order !== target.sortOrder + 1 || nextParent !== (target.parentId || '')) {
      tasks.push(window.mook.tag.setOrder(id, order))
    }
    if (tasks.length) await Promise.all(tasks)
    await load()
  } catch (e) {
    message.error(String(e))
  }
}

async function toggleHidden(t: Tag): Promise<void> {
  await window.mook.tag.toggleHidden(t.id)
  await load()
}

async function sync(): Promise<void> {
  const n = await window.mook.tag.sync()
  message.success(n ? `已从条目同步 ${n} 个新标签` : '标签已是最新')
  await load()
}

const refreshing = ref(false)
async function refreshTags(): Promise<void> {
  if (refreshing.value) return
  refreshing.value = true
  try {
    await load()
  } finally {
    refreshing.value = false
  }
}

// ── 删除 / 合并弹窗 ──
const deleteTarget = ref<Tag | null>(null)
const deleteMode = ref<'detach' | 'purge' | 'merge'>('purge')
const mergeName = ref<string | null>(null)

const mergeOptions = computed(() =>
  tags.value
    .filter((t: Tag) => t.type === active.value && t.id !== deleteTarget.value?.id)
    .map((t: Tag) => ({
      label: `${t.name}（${usage.value[t.name] ?? 0} 次使用）`,
      value: t.name
    }))
)

function openDelete(t: Tag): void {
  deleteTarget.value = t
  deleteMode.value = 'purge'
  mergeName.value = null
}

async function confirmDelete(): Promise<void> {
  if (!deleteTarget.value) return
  if (deleteMode.value === 'merge' && !mergeName.value) {
    message.warning('请选择合并目标标签')
    return
  }
  try {
    await window.mook.tag.remove(
      deleteTarget.value.id,
      deleteMode.value,
      deleteMode.value === 'merge' ? (mergeName.value as string) : undefined
    )
    deleteTarget.value = null
    await load()
  } catch (e) {
    message.error(String(e))
  }
}

onMounted(async () => {
  const saved = await window.mook.prefs.get<string[]>(COLLAPSE_KEY, [])
  collapsed.value = new Set(Array.isArray(saved) ? saved : [])
  await load()
})

// ── 查看标签关联条目 ──
const viewTarget = ref<Tag | null>(null)
const viewLoading = ref(false)
const viewMovies = ref<Movie[]>([])
const viewBooks = ref<Book[]>([])
const viewGames = ref<Game[]>([])
const viewNotes = ref<Note[]>([])

// 标签只存名称字符串，note.list 的 tag 是 LIKE 子串匹配；影视/书/游戏没有按标签
// 查询接口，直接全量取未删除条目后在内存里按数组精确匹配（与 tagDao.usage 同思路）。
async function openView(t: Tag): Promise<void> {
  viewTarget.value = t
  viewMovies.value = []
  viewBooks.value = []
  viewGames.value = []
  viewNotes.value = []
  viewLoading.value = true
  try {
    if (t.type === 'note_tag') {
      viewNotes.value = (await window.mook.note.list({ tag: t.name })).filter((n) =>
        n.tags.includes(t.name)
      )
    } else if (t.type === 'movie_genre') {
      viewMovies.value = (await window.mook.movie.list()).filter((m) =>
        m.genres.includes(t.name)
      )
    } else if (t.type === 'book_genre') {
      viewBooks.value = (await window.mook.book.list()).filter((b) =>
        b.genres.includes(t.name)
      )
    } else {
      viewGames.value = (await window.mook.game.list()).filter((g) =>
        g.genres.includes(t.name)
      )
    }
  } catch (e) {
    message.error('加载关联条目失败：' + String(e))
  } finally {
    viewLoading.value = false
  }
}

const viewCount = computed(
  () =>
    viewMovies.value.length +
    viewBooks.value.length +
    viewGames.value.length +
    viewNotes.value.length
)

function notePreview(n: Note): string {
  return n.content.replace(/[#>*`\-\[\]()!]/g, '').trim().slice(0, 80) || '（无内容）'
}

// 详情弹窗
const detailShow = ref(false)
const detailId = ref<string | null>(null)
const detailKind = ref<'movie' | 'book' | 'game'>('movie')
function openDetail(kind: 'movie' | 'book' | 'game', id: string): void {
  detailKind.value = kind
  detailId.value = id
  detailShow.value = true
}

// 编辑表单弹窗（详情弹窗点「编辑」后进入，与各媒体页一致）
const formShow = ref(false)
const formEditId = ref<string | null>(null)
const movieFormRef = ref<InstanceType<typeof MovieFormModal> | null>(null)
const bookFormRef = ref<InstanceType<typeof BookFormModal> | null>(null)
const gameFormRef = ref<InstanceType<typeof GameFormModal> | null>(null)
function openEdit(id: string): void {
  detailShow.value = false
  formEditId.value = id
  formShow.value = true
  const refMap: Record<
    'movie' | 'book' | 'game',
    typeof movieFormRef | typeof bookFormRef | typeof gameFormRef
  > = { movie: movieFormRef, book: bookFormRef, game: gameFormRef }
  void refMap[detailKind.value].value?.hydrate()
}
async function onSaved(): Promise<void> {
  if (viewTarget.value) await openView(viewTarget.value)
}
</script>

<template>
  <div class="page">
    <div class="toolbar">
      <h2 class="title">标签管理</h2>
      <div class="toolbar-ops">
        <NInput
          v-model:value="keyword"
          size="small"
          round
          clearable
          class="tag-search"
          placeholder="搜索标签"
        >
          <template #prefix>
            <svg class="ts-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor"
              stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="11" cy="11" r="8" />
              <path d="m21 21-4.3-4.3" />
            </svg>
          </template>
        </NInput>
        <NButton
          size="small"
          quaternary
          :disabled="!parentIds.size"
          @click="toggleCollapseAll"
        >
          {{ allCollapsed ? '全部展开' : '全部折叠' }}
        </NButton>
        <NButton size="small" quaternary :loading="refreshing" @click="refreshTags">
          <template #icon>
            <svg class="refresh-icon" :class="{ spinning: refreshing }" viewBox="0 0 24 24"
              fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"
              stroke-linejoin="round">
              <path d="M21 12a9 9 0 1 1-2.64-6.36" />
              <path d="M21 3v6h-6" />
            </svg>
          </template>
          刷新
        </NButton>
        <NButton size="small" quaternary @click="sync">从条目同步</NButton>
        <NButton size="small" type="primary" @click="openAdd">＋ 新建标签</NButton>
      </div>
    </div>

    <div class="tabs">
      <button
        v-for="t in TYPES"
        :key="t"
        type="button"
        class="tab"
        :class="{ on: active === t }"
        @click="switchType(t)"
      >
        {{ TAG_TYPE_LABELS[t] }}
      </button>
    </div>

    <NSpin :show="loading">
      <NEmpty
        v-if="!flat.length && !loading"
        :description="keyword.trim() ? '没有匹配的标签' : '还没有标签'"
        class="empty"
      />
      <div
        v-else
        class="list"
        :class="{ 'root-over': rootDragOver }"
        @dragover.prevent
        @dragenter.prevent="rootDragOver = true"
        @drop="onDropRoot"
      >
        <div
          v-for="node in visible"
          :key="node.tag.id"
          class="row"
          :class="hintClass(node.tag)"
          :style="{ paddingLeft: 8 + node.depth * 22 + 'px' }"
          :draggable="!searching"
          @dragstart="searching ? null : onDragStart($event, node.tag)"
          @dragover="searching ? null : onDragOverRow($event, node.tag)"
          @dragleave="searching ? null : onDragLeaveRow(node.tag)"
          @drop="searching ? null : onDropRow($event, node.tag)"
          @dragend="endDrag"
        >
          <button
            v-if="node.childCount > 0"
            type="button"
            class="caret"
            :class="{ open: !collapsed.has(node.tag.id) }"
            title="折叠/展开子标签"
            @click="toggleCollapse(node.tag.id)"
          >
            ▸
          </button>
          <span v-else class="caret-placeholder"></span>
          <button
            v-if="node.childCount > 0"
            type="button"
            class="name name-toggle"
            :class="{ hidden: node.tag.isHidden }"
            :title="`${collapsed.has(node.tag.id) ? '展开' : '折叠'}子标签`"
            @click.stop="toggleCollapse(node.tag.id)"
          >
            {{ node.tag.name }}
          </button>
          <span
            v-else
            class="name"
            :class="{ hidden: node.tag.isHidden }"
            title="双击编辑"
            @dblclick.stop="startEdit(node.tag)"
          >{{ node.tag.name }}</span>
          <NTag v-if="node.tag.isHidden" size="tiny" :bordered="false">已隐藏</NTag>
          <button
            type="button"
            class="count count-btn"
            :title="`查看带有「${node.tag.name}」的条目`"
            @click.stop="openView(node.tag)"
          >
            {{ usage[node.tag.name] ?? 0 }} 次使用
          </button>
          <div class="ops">
            <NButton size="tiny" quaternary @click.stop="startEdit(node.tag)">编辑</NButton>
            <NButton size="tiny" quaternary @click.stop="toggleHidden(node.tag)">
              {{ node.tag.isHidden ? '显示' : '隐藏' }}
            </NButton>
            <NButton size="tiny" type="error" quaternary @click.stop="openDelete(node.tag)">
              删除
            </NButton>
          </div>
        </div>
        <div v-if="renderCount < flat.length" ref="tagSentinel" class="load-more">
          加载中…
        </div>
      </div>
    </NSpin>

    <NModal
      :show="addShow"
      @update:show="(v: boolean) => !v && (addShow = false)"
      :auto-focus="false"
      @after-enter="focusAddInput"
    >
      <div class="dlg-card">
        <h3>新建标签 · {{ TAG_TYPE_LABELS[active] }}</h3>
        <NInput
          ref="addInputRef"
          v-model:value="newName"
          size="small"
          placeholder="输入标签名称"
          @keyup.enter="confirmAdd"
        />
        <div class="dlg-foot">
          <NButton size="small" @click="addShow = false">取消</NButton>
          <NButton size="small" type="primary" :loading="adding" @click="confirmAdd">
            添加
          </NButton>
        </div>
      </div>
    </NModal>

    <NModal
      :show="editShow"
      @update:show="(v: boolean) => !v && (editShow = false)"
      :auto-focus="false"
      @after-enter="focusEditInput"
    >
      <div class="dlg-card">
        <h3>编辑标签</h3>
        <label class="dlg-field">
          <span class="dlg-label">名称</span>
          <NInput
            ref="editInputRef"
            v-model:value="editingName"
            size="small"
            placeholder="输入标签名称"
            @keyup.enter="confirmEdit"
          />
        </label>
        <label class="dlg-field">
          <span class="dlg-label">父级标签</span>
          <NSelect
            :value="editParentId"
            :options="parentOptions"
            size="small"
            filterable
            clearable
            placeholder="搜索并选择父级，留空为根标签"
            @update:value="(v) => (editParentId = v || '')"
          />
        </label>
        <label class="dlg-field">
          <span class="dlg-label">顺序（1 - {{ currentSiblingCount }}）</span>
          <NInputNumber
            v-model:value="editOrder"
            size="small"
            :min="1"
            :max="currentSiblingCount"
            :show-button="false"
            class="dlg-order"
            placeholder="同层级显示位置"
          />
        </label>
        <div class="dlg-foot">
          <NButton size="small" @click="editShow = false">取消</NButton>
          <NButton size="small" type="primary" @click="confirmEdit">保存</NButton>
        </div>
      </div>
    </NModal>

    <NModal
      :show="!!deleteTarget"
      @update:show="(v: boolean) => !v && (deleteTarget = null)"
      :auto-focus="false"
    >
      <div v-if="deleteTarget" class="del-card">
        <h3>删除标签「{{ deleteTarget.name }}」</h3>
        <NRadioGroup v-model:value="deleteMode" class="modes">
          <NRadio value="purge">从所有条目中移除该标签</NRadio>
          <NRadio value="detach">仅删除标签，条目里保留名称</NRadio>
          <NRadio value="merge">合并到另一个标签</NRadio>
        </NRadioGroup>
        <NSelect
          v-if="deleteMode === 'merge'"
          v-model:value="mergeName"
          :options="mergeOptions"
          size="small"
          placeholder="选择合并目标"
          filterable
          class="merge-select"
        />
        <div class="del-foot">
          <NButton size="small" @click="deleteTarget = null">取消</NButton>
          <NButton size="small" type="error" @click="confirmDelete">确定</NButton>
        </div>
      </div>
    </NModal>

    <NModal
      :show="!!viewTarget"
      @update:show="(v: boolean) => !v && (viewTarget = null)"
    >
      <div v-if="viewTarget" class="view-card">
        <div class="view-head">
            <h3>
              标签「{{ viewTarget.name }}」的关联条目
              <span class="view-type">{{ TAG_TYPE_LABELS[viewTarget.type] }}</span>
            </h3>
            <NButton size="tiny" quaternary @click="viewTarget = null">关闭</NButton>
          </div>
          <NSpin :show="viewLoading" class="view-body">
            <div v-if="!viewLoading && !viewCount" class="view-empty">
              没有条目使用这个标签
            </div>

            <div v-if="viewMovies.length" class="view-grid">
              <PosterCard
                v-for="m in viewMovies"
                :key="m.id"
                :movie="m"
                @open="openDetail('movie', $event)"
              />
            </div>
            <div v-if="viewBooks.length" class="view-grid">
              <CoverCard
                v-for="b in viewBooks"
                :key="b.id"
                :title="b.title"
                :cover-path="b.coverPath"
                :rating="b.rating"
                :status-label="BOOK_STATUS_LABELS[b.status]"
                :date="b.publishDate"
                @open="openDetail('book', b.id)"
              />
            </div>
            <div v-if="viewGames.length" class="view-grid">
              <CoverCard
                v-for="g in viewGames"
                :key="g.id"
                :title="g.title"
                :cover-path="g.coverPath"
                :rating="g.rating"
                :status-label="GAME_STATUS_LABELS[g.status]"
                :date="g.releaseDate"
                @open="openDetail('game', g.id)"
              />
            </div>
            <div v-if="viewNotes.length" class="note-list">
              <div v-for="n in viewNotes" :key="n.id" class="note-row">
                <div class="note-title">{{ n.title || '无标题笔记' }}</div>
                <div class="note-preview">{{ notePreview(n) }}</div>
              </div>
            </div>
          </NSpin>
        </div>
      </NModal>

      <MovieDetailModal
        v-if="detailKind === 'movie'"
        v-model:show="detailShow"
        :id="detailId"
        @edit="openEdit"
        @changed="onSaved"
      />
      <BookDetailModal
        v-else-if="detailKind === 'book'"
        v-model:show="detailShow"
        :id="detailId"
        @edit="openEdit"
        @changed="onSaved"
      />
      <GameDetailModal
        v-else-if="detailKind === 'game'"
        v-model:show="detailShow"
        :id="detailId"
        @edit="openEdit"
        @changed="onSaved"
      />

      <MovieFormModal
        v-if="detailKind === 'movie'"
        ref="movieFormRef"
        v-model:show="formShow"
        :edit-id="formEditId"
        @saved="onSaved"
      />
      <BookFormModal
        v-else-if="detailKind === 'book'"
        ref="bookFormRef"
        v-model:show="formShow"
        :edit-id="formEditId"
        @saved="onSaved"
      />
      <GameFormModal
        v-else-if="detailKind === 'game'"
        ref="gameFormRef"
        v-model:show="formShow"
        :edit-id="formEditId"
        @saved="onSaved"
      />
  </div>
</template>

<style scoped>
.page {
  padding: 20px 26px 32px;
}
.toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 14px;
}
.title {
  font-size: 20px;
  font-weight: 700;
  color: var(--text-strong);
}
.tabs {
  display: flex;
  gap: 6px;
  margin-bottom: 14px;
}
.tab {
  font-size: 12.5px;
  padding: 6px 16px;
  border-radius: 999px;
  border: 1px solid #e6e8ee;
  background: rgba(255, 255, 255, 0.7);
  color: #555;
  cursor: pointer;
  transition:
    border-color var(--d1) var(--fluent-ease),
    background-color var(--d1) var(--fluent-ease),
    color var(--d1) var(--fluent-ease);
}
.tab:hover {
  border-color: var(--accent-ink);
}
.tab.on {
  background: color-mix(in srgb, var(--accent) 12%, var(--surface));
  border-color: color-mix(in srgb, var(--accent-ink) 40%, var(--surface));
  color: var(--accent-ink);
  font-weight: 600;
}
.toolbar-ops {
  display: flex;
  align-items: center;
  gap: 8px;
}
.list {
  display: flex;
  flex-direction: column;
  border-radius: 10px;
  transition: background 0.12s ease;
}
.list.root-over {
  background: #f2f6ff;
  outline: 2px dashed #9ab8f5;
  outline-offset: 2px;
}
.load-more {
  padding: 16px 0 8px;
  text-align: center;
  font-size: 12.5px;
  color: #a8adb8;
}
.row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 10px 10px 8px;
  border-bottom: 1px solid #f2f3f6;
  cursor: grab;
  user-select: none;
}
.row.dragging {
  opacity: 0.4;
}
/* 拖拽落点指示线：上 30% → 插前面；下 28% → 插后面；中间 → 成为子标签 */
.row.drop-before::before,
.row.drop-after::before {
  content: '';
  position: absolute;
  left: 8px;
  right: 8px;
  height: 2px;
  background: #3468f6;
  border-radius: 2px;
  pointer-events: none;
}
.row.drop-before::before {
  top: -1px;
}
.row.drop-after::before {
  bottom: -1px;
}
.row.drop-into {
  background: #eaf2ff;
  border-radius: 6px;
}
/* 折叠三角 */
.caret {
  flex-shrink: 0;
  width: 26px;
  height: 26px;
  padding: 0;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: #6b7280;
  font-size: 15px;
  line-height: 26px;
  text-align: center;
  cursor: pointer;
  transform: rotate(0deg);
  transition:
    transform 0.12s ease,
    background 0.12s ease,
    color 0.12s ease;
}
.caret:hover {
  background: rgba(17, 17, 17, 0.06);
  color: var(--accent-ink);
}
.caret.open {
  transform: rotate(90deg);
}
.caret-placeholder {
  flex-shrink: 0;
  width: 26px;
  height: 26px;
}
.name {
  font-size: 13.5px;
  color: var(--text-strong);
  max-width: 320px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.name.hidden {
  color: #a8adb8;
}
.name-toggle {
  padding: 0;
  border: none;
  background: transparent;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.name-toggle:hover {
  color: var(--accent-ink);
  text-decoration: underline;
}
.count {
  font-size: 11.5px;
  color: #a8adb8;
}
.count-btn {
  padding: 2px 8px;
  border: none;
  border-radius: 999px;
  background: transparent;
  font: inherit;
  cursor: pointer;
}
.count-btn:hover {
  color: var(--accent-ink);
  background: color-mix(in srgb, var(--accent) 10%, var(--surface));
}
.view-card {
  width: 780px;
  max-width: 94vw;
  max-height: 82vh;
  display: flex;
  flex-direction: column;
  background: var(--fluent-card);
  backdrop-filter: blur(32px) saturate(1.4);
  border: 1px solid var(--fluent-stroke);
  border-radius: 14px;
  box-shadow: var(--fluent-shadow);
  padding: 20px 22px;
}
.view-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 14px;
}
.view-head h3 {
  font-size: 16px;
  color: var(--text-strong);
}
.view-type {
  font-size: 11.5px;
  font-weight: 400;
  color: var(--accent-ink);
  margin-left: 8px;
}
.view-empty {
  padding: 48px 0;
  text-align: center;
  font-size: 13px;
  color: #a8adb8;
}
.view-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}
.view-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(104px, 1fr));
  gap: 14px 10px;
  align-content: start;
}
.view-grid + .view-grid {
  margin-top: 18px;
}
.note-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.note-row {
  padding: 10px 12px;
  border: 1px solid #eef0f4;
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.6);
}
.note-title {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-strong);
  margin-bottom: 3px;
}
.note-preview {
  font-size: 12.5px;
  color: #8a909c;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ops {
  margin-left: auto;
  display: flex;
  gap: 2px;
}
.empty {
  margin-top: 60px;
}
.dlg-card {
  width: 400px;
  max-width: 92vw;
  background: var(--fluent-card);
  backdrop-filter: blur(32px) saturate(1.4);
  border: 1px solid var(--fluent-stroke);
  border-radius: 14px;
  box-shadow: var(--fluent-shadow);
  padding: 22px 24px;
}
.dlg-card h3 {
  font-size: 16px;
  margin-bottom: 16px;
  color: var(--text-strong);
}
.dlg-field {
  display: block;
  margin-bottom: 14px;
}
.dlg-label {
  display: block;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-dim);
  margin-bottom: 6px;
}
.dlg-order {
  width: 100%;
}
.dlg-field :deep(.n-base-selection) {
  width: 100%;
}
.dlg-foot {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  margin-top: 20px;
}
.del-card {
  width: 440px;
  max-width: 92vw;
  background: var(--fluent-card);
  backdrop-filter: blur(32px) saturate(1.4);
  border: 1px solid var(--fluent-stroke);
  border-radius: 14px;
  box-shadow: var(--fluent-shadow);
  padding: 22px 24px;
}
.del-card h3 {
  font-size: 16px;
  margin-bottom: 16px;
  color: var(--text-strong);
}
.modes {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.merge-select {
  margin-top: 12px;
}
.del-foot {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  margin-top: 20px;
}
.tag-search {
  width: 200px;
  max-width: 38vw;
  margin-right: 6px;
}
.tag-search :deep(.n-input) {
  background: var(--surface);
  box-shadow: 0 1px 4px rgba(17, 17, 17, 0.05);
}
.tag-search :deep(.n-input .n-input__border),
.tag-search :deep(.n-input .n-input__state-border) {
  border: none;
}
.ts-icon {
  width: 16px;
  height: 16px;
  color: #9aa0ac;
}
.refresh-icon {
  width: 15px;
  height: 15px;
}
.refresh-icon.spinning {
  animation: tag-refresh-spin 0.8s linear infinite;
}
@keyframes tag-refresh-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
