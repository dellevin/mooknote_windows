<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import {
  NButton,
  NEmpty,
  NTag,
  NSpin,
  NModal,
  NForm,
  NFormItem,
  NInput,
  NDatePicker,
  NRadioGroup,
  NRadioButton,
  NSpace,
  NImage,
  NImageGroup,
  NPopconfirm,
  NCheckbox,
  useMessage,
  useDialog
} from 'naive-ui'
import type { Review, ReviewKind, ReviewInput, ReviewType } from '@shared/types'
import { REVIEW_TYPE_LABELS } from '@shared/types'
import { toImgUrl, isoToTs, tsToIso, formatDate, plain } from '@/utils/image'

const props = defineProps<{ kind: ReviewKind; parentId: string }>()

const message = useMessage()
const dialog = useDialog()
const reviews = ref<Review[]>([])
const loading = ref(false)

// 多选批量删除
const selectMode = ref(false)
const selectedIds = ref<Set<string>>(new Set())
const allSelected = computed(
  () => reviews.value.length > 0 && selectedIds.value.size === reviews.value.length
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
    : new Set(reviews.value.map((r: Review) => r.id))
}
function batchRemove(): void {
  const n = selectedIds.value.size
  if (!n) return
  dialog.warning({
    title: '批量删除',
    content: `确定删除选中的 ${n} 条评价吗？删除后不可恢复。`,
    positiveText: '删除',
    negativeText: '取消',
    onPositiveClick: async () => {
      await Promise.all(
        [...selectedIds.value].map((id) => window.mook.review.remove(props.kind, id))
      )
      exitSelect()
      await load()
    }
  })
}

async function load(): Promise<void> {
  loading.value = true
  try {
    reviews.value = await window.mook.review.list(props.kind, props.parentId)
  } finally {
    loading.value = false
  }
}
onMounted(load)
defineExpose({ reload: load })

// ---- 评价详情 ----
const previewShow = ref(false)
const previewReview = ref<Review | null>(null)
const reviewKindLabel = computed(
  () => ({ movie: '影视评价', book: '书籍评价', game: '游戏评价' })[props.kind]
)

function openPreview(r: Review): void {
  if (selectMode.value) {
    toggleSelect(r.id)
    return
  }
  previewReview.value = r
  previewShow.value = true
}

function editFromPreview(): void {
  if (!previewReview.value) return
  const review = previewReview.value
  previewShow.value = false
  openEdit(review)
}

// ---- 编辑弹窗 ----
const editorShow = ref(false)
const editingId = ref<string | null>(null)
const saving = ref(false)
const picking = ref(false)
const form = ref<{
  content: string
  reviewer: string
  source: string
  reviewType: ReviewType
  dateTs: number | null
  images: string[]
}>({ content: '', reviewer: '', source: '', reviewType: 1, dateTs: null, images: [] })

function resetForm(): void {
  form.value = {
    content: '',
    reviewer: '',
    source: '',
    reviewType: 1,
    dateTs: Date.now(),
    images: []
  }
}

async function openAdd(): Promise<void> {
  editingId.value = null
  resetForm()
  editorShow.value = true
}
function openEdit(r: Review): void {
  editingId.value = r.id
  form.value = {
    content: r.content,
    reviewer: r.reviewer ?? '',
    source: r.source ?? '',
    reviewType: r.reviewType,
    dateTs: isoToTs(r.reviewDate) ?? Date.now(),
    images: [...r.images]
  }
  editorShow.value = true
}

async function pickImages(): Promise<void> {
  // 图片按 reviewId 落盘；新建时先申请一个 id
  if (!editingId.value) editingId.value = await window.mook.review.newId()
  picking.value = true
  try {
    const paths = await window.mook.review.pickImages(editingId.value)
    form.value.images.push(...paths)
  } finally {
    picking.value = false
  }
}

async function save(): Promise<void> {
  if (!form.value.content.trim()) {
    message.warning('请填写评价内容')
    return
  }
  saving.value = true
  try {
    if (!editingId.value) editingId.value = await window.mook.review.newId()
    const payload: ReviewInput = {
      id: editingId.value,
      parentId: props.parentId,
      content: form.value.content.trim(),
      reviewer: form.value.reviewer.trim() || null,
      source: form.value.source.trim() || null,
      reviewType: form.value.reviewType,
      reviewDate: tsToIso(form.value.dateTs),
      images: form.value.images
    }
    const isNew = !reviews.value.some((r) => r.id === payload.id)
    await window.mook.review.save(props.kind, plain(payload), isNew)
    message.success('已保存')
    editorShow.value = false
    await load()
  } catch (e) {
    message.error('保存失败：' + String(e))
  } finally {
    saving.value = false
  }
}

async function remove(r: Review): Promise<void> {
  await window.mook.review.remove(props.kind, r.id)
  await load()
}
</script>

<template>
  <div class="section">
    <div class="section-head">
      <span class="section-title">评价（{{ reviews.length }}）</span>
      <NSpace :size="6">
        <template v-if="selectMode">
          <NButton size="tiny" quaternary @click="toggleSelectAll">
            {{ allSelected ? '取消全选' : '全选' }}
          </NButton>
          <NButton
            size="tiny"
            type="error"
            ghost
            :disabled="!selectedIds.size"
            @click="batchRemove"
          >
            删除<span v-if="selectedIds.size">（{{ selectedIds.size }}）</span>
          </NButton>
          <NButton size="tiny" quaternary @click="exitSelect">完成</NButton>
        </template>
        <template v-else>
          <NButton size="tiny" quaternary :disabled="!reviews.length" @click="enterSelect">
            多选
          </NButton>
          <NButton size="tiny" type="primary" ghost @click="openAdd">＋ 写评价</NButton>
        </template>
      </NSpace>
    </div>

    <NSpin :show="loading">
      <NEmpty
        v-if="!reviews.length && !loading"
        description="还没有评价，写下第一条记录吧"
        size="small"
        class="review-empty"
      />
      <div v-else class="review-list">
        <article
          v-for="r in reviews"
          :key="r.id"
          class="review"
          :class="{ picked: selectMode && selectedIds.has(r.id) }"
          :tabindex="selectMode ? -1 : 0"
          :aria-label="`查看${REVIEW_TYPE_LABELS[r.reviewType]}详情`"
          @click="openPreview(r)"
          @keydown.enter.prevent="openPreview(r)"
          @keydown.space.prevent="openPreview(r)"
        >
          <div v-if="selectMode" class="pick-row">
            <NCheckbox
              :checked="selectedIds.has(r.id)"
              @click.stop
              @update:checked="() => toggleSelect(r.id)"
            />
          </div>

          <div class="review-main">
            <div class="review-meta">
              <NTag class="review-type" size="tiny" :bordered="false">
                {{ REVIEW_TYPE_LABELS[r.reviewType] }}
              </NTag>
              <span v-if="r.reviewer" class="who">{{ r.reviewer }}</span>
              <span v-if="r.source" class="muted">来自 {{ r.source }}</span>
              <time v-if="r.reviewDate" class="review-date">{{ formatDate(r.reviewDate) }}</time>
            </div>
            <p class="review-content">{{ r.content }}</p>
          </div>

          <div v-if="r.images.length" class="review-images" @click.stop>
            <NImageGroup>
              <NImage
                v-for="img in r.images.slice(0, 4)"
                :key="img"
                :src="toImgUrl(img)"
                object-fit="cover"
                class="thumb"
              />
            </NImageGroup>
            <span v-if="r.images.length > 4" class="image-more">+{{ r.images.length - 4 }}</span>
          </div>

          <div v-if="!selectMode" class="review-actions" @keydown.stop>
            <span class="view-detail">查看详情</span>
            <NButton size="tiny" quaternary @click.stop="openEdit(r)">编辑</NButton>
            <NPopconfirm to="body" @positive-click="remove(r)">
              <template #trigger>
                <NButton size="tiny" quaternary type="error" @click.stop>删除</NButton>
              </template>
              删除这条评价？
            </NPopconfirm>
          </div>
        </article>
      </div>
    </NSpin>

    <NModal v-model:show="previewShow" :auto-focus="false">
      <article v-if="previewReview" class="review-detail">
        <header class="detail-head">
          <div>
            <span class="detail-eyebrow">{{ reviewKindLabel }}</span>
            <h3>评价详情</h3>
          </div>
          <NButton quaternary circle aria-label="关闭评价详情" @click="previewShow = false">×</NButton>
        </header>

        <div class="detail-meta">
          <NTag size="small" :bordered="false">
            {{ REVIEW_TYPE_LABELS[previewReview.reviewType] }}
          </NTag>
          <span v-if="previewReview.reviewer">{{ previewReview.reviewer }}</span>
          <span v-if="previewReview.source">来自 {{ previewReview.source }}</span>
          <time v-if="previewReview.reviewDate">{{ formatDate(previewReview.reviewDate) }}</time>
        </div>

        <div class="detail-content">{{ previewReview.content }}</div>

        <NImageGroup v-if="previewReview.images.length">
          <div class="detail-images">
            <NImage
              v-for="img in previewReview.images"
              :key="img"
              :src="toImgUrl(img)"
              object-fit="cover"
              class="detail-image"
            />
          </div>
        </NImageGroup>

        <footer class="detail-footer">
          <NButton @click="previewShow = false">关闭</NButton>
          <NButton type="primary" @click="editFromPreview">编辑评价</NButton>
        </footer>
      </article>
    </NModal>

    <NModal v-model:show="editorShow" :auto-focus="false">
      <div class="editor">
        <h3>{{ editingId && reviews.some((r) => r.id === editingId) ? '编辑评价' : '写评价' }}</h3>
        <NForm label-placement="top" size="small">
          <div class="editor-row">
            <NFormItem label="类型">
              <NRadioGroup v-model:value="form.reviewType">
                <NRadioButton :value="1">短评</NRadioButton>
                <NRadioButton :value="2">长评</NRadioButton>
              </NRadioGroup>
            </NFormItem>
            <NFormItem label="评价日期">
              <NDatePicker v-model:value="form.dateTs" type="date" clearable />
            </NFormItem>
          </div>
          <div class="editor-row">
            <NFormItem label="评价人">
              <NInput v-model:value="form.reviewer" placeholder="自己 / 他人" />
            </NFormItem>
            <NFormItem label="来源">
              <NInput v-model:value="form.source" placeholder="豆瓣 / 网页 等" />
            </NFormItem>
          </div>
          <NFormItem label="内容">
            <NInput
              v-model:value="form.content"
              type="textarea"
              :autosize="{ minRows: 4, maxRows: 10 }"
              placeholder="写下你的评价…"
            />
          </NFormItem>
          <NFormItem label="配图">
            <div class="img-edit">
              <NSpace :size="6">
                <div v-for="(img, i) in form.images" :key="img" class="img-cell">
                  <img :src="toImgUrl(img)" />
                  <button class="img-del" @click="form.images.splice(i, 1)">✕</button>
                </div>
              </NSpace>
              <NButton size="tiny" :loading="picking" @click="pickImages">＋ 添加图片</NButton>
            </div>
          </NFormItem>
        </NForm>
        <div class="editor-footer">
          <NSpace justify="end">
            <NButton @click="editorShow = false">取消</NButton>
            <NButton type="primary" :loading="saving" @click="save">保存</NButton>
          </NSpace>
        </div>
      </div>
    </NModal>
  </div>
</template>

<style scoped>
.section {
  width: 100%;
}
.section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 14px;
}
.section-title {
  color: var(--text-strong);
  font-size: 13px;
  font-weight: 650;
}
.review-empty {
  padding: 42px 0;
}
.review-list {
  display: grid;
  gap: 10px;
}
.review {
  position: relative;
  padding: 14px 16px 10px;
  overflow: hidden;
  border: 1px solid rgba(17, 17, 17, 0.08);
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.86);
  cursor: pointer;
  outline: none;
  transition:
    border-color var(--d1) var(--fluent-ease),
    background var(--d1) var(--fluent-ease),
    box-shadow var(--d2) var(--fluent-ease),
    transform var(--d1) var(--fluent-ease);
}
.review:hover {
  border-color: rgba(17, 17, 17, 0.14);
  background: #fff;
  box-shadow: 0 5px 16px rgba(20, 24, 36, 0.07);
  transform: translateY(-1px);
}
.review:focus-visible {
  border-color: var(--accent-ink);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent-ink) 18%, transparent);
}
.review.picked {
  border-color: var(--accent-ink);
  background: color-mix(in srgb, var(--accent-ink) 5%, #fff);
}
.pick-row {
  position: absolute;
  z-index: 1;
  top: 12px;
  right: 14px;
}
.review-main {
  min-width: 0;
}
.review-meta {
  min-height: 22px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding-right: 2px;
  color: var(--text-dim);
  font-size: 11px;
}
.review-type {
  background: rgba(31, 35, 41, 0.07) !important;
  color: var(--text-strong) !important;
}
.who {
  color: #4a5059;
  font-weight: 600;
}
.muted {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.review-date {
  margin-left: auto;
  color: var(--text-dim);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.review-content {
  display: -webkit-box;
  margin: 9px 0 0;
  overflow: hidden;
  color: #3f454e;
  font-size: 13px;
  line-height: 1.7;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
}
.review-images {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 11px;
}
.thumb,
.image-more {
  width: 60px;
  height: 60px;
  border-radius: 7px;
}
.thumb {
  overflow: hidden;
  border: 1px solid rgba(17, 17, 17, 0.07);
}
.image-more {
  display: grid;
  place-items: center;
  color: #737986;
  background: #f0f1f3;
  font-size: 12px;
  font-weight: 600;
}
.review-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  margin-top: 11px;
  padding-top: 7px;
  border-top: 1px solid rgba(17, 17, 17, 0.055);
}
.view-detail {
  margin-right: auto;
  color: #737986;
  font-size: 11px;
  transition: color var(--d1) var(--fluent-ease);
}
.review:hover .view-detail {
  color: var(--text-strong);
}

.review-detail {
  width: min(680px, calc(100vw - 48px));
  max-height: 84vh;
  padding: 22px 24px 18px;
  overflow-y: auto;
  border: 1px solid var(--fluent-stroke);
  border-radius: 14px;
  background: var(--surface);
  box-shadow: var(--fluent-shadow);
}
.detail-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 20px;
}
.detail-eyebrow {
  color: var(--text-dim);
  font-size: 11px;
}
.detail-head h3 {
  margin: 3px 0 0;
  color: var(--text-strong);
  font-size: 19px;
  line-height: 1.35;
}
.detail-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 12px;
  padding-bottom: 15px;
  border-bottom: 1px solid rgba(17, 17, 17, 0.07);
  color: var(--text-dim);
  font-size: 12px;
}
.detail-meta time {
  margin-left: auto;
  font-variant-numeric: tabular-nums;
}
.detail-content {
  margin-top: 20px;
  color: #30353d;
  font-size: 14px;
  line-height: 1.9;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
.detail-images {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(120px, 1fr));
  gap: 8px;
  margin-top: 20px;
}
.detail-image {
  width: 100%;
  height: 132px;
  overflow: hidden;
  border-radius: 8px;
  border: 1px solid rgba(17, 17, 17, 0.07);
}
.detail-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 22px;
  padding-top: 14px;
  border-top: 1px solid rgba(17, 17, 17, 0.07);
}

.editor {
  width: 620px;
  max-width: 92vw;
  padding: 20px 24px;
  border-radius: 14px;
  background: var(--surface);
}
.editor h3 {
  margin-bottom: 14px;
  font-size: 16px;
}
.editor-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0 14px;
}
.img-cell {
  position: relative;
  width: 72px;
  height: 72px;
}
.img-cell img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  border-radius: 6px;
}
.img-del {
  position: absolute;
  top: -6px;
  right: -6px;
  width: 18px;
  height: 18px;
  border: none;
  border-radius: 50%;
  background: rgba(0, 0, 0, 0.6);
  color: #fff;
  cursor: pointer;
  font-size: 10px;
}
.editor-footer {
  margin-top: 8px;
}

@media (max-width: 680px) {
  .review-meta {
    flex-wrap: wrap;
  }
  .review-date {
    margin-left: 0;
  }
  .editor-row {
    grid-template-columns: 1fr;
  }
  .detail-meta time {
    width: 100%;
    margin-left: 0;
  }
}
</style>
