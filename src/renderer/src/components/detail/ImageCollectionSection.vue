<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import {
  NButton,
  NEmpty,
  NSpin,
  NImage,
  NImageGroup,
  NPopconfirm,
  NCheckbox,
  NSpace,
  useMessage,
  useDialog
} from 'naive-ui'
import type { MediaImage } from '@shared/types'
import { toImgUrl } from '@/utils/image'

const props = defineProps<{
  kind: 'poster' | 'screenshot'
  parentId: string
  title: string
}>()

const message = useMessage()
const dialog = useDialog()
const items = ref<MediaImage[]>([])
const loading = ref(false)
const adding = ref(false)

// 多选批量删除
const selectMode = ref(false)
const selectedIds = ref<Set<string>>(new Set())
const allSelected = computed(
  () => items.value.length > 0 && selectedIds.value.size === items.value.length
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
    : new Set(items.value.map((it: MediaImage) => it.id))
}
function batchRemove(): void {
  const n = selectedIds.value.size
  if (!n) return
  dialog.warning({
    title: '批量删除',
    content: `确定移除选中的 ${n} 张图片吗？删除后不可恢复。`,
    positiveText: '删除',
    negativeText: '取消',
    onPositiveClick: async () => {
      await Promise.all(
        [...selectedIds.value].map((id) => window.mook.imageCollection.remove(props.kind, id))
      )
      exitSelect()
      await load()
    }
  })
}

async function load(): Promise<void> {
  loading.value = true
  try {
    items.value = await window.mook.imageCollection.list(props.kind, props.parentId)
  } finally {
    loading.value = false
  }
}
onMounted(load)

async function add(): Promise<void> {
  adding.value = true
  try {
    items.value = await window.mook.imageCollection.add(props.kind, props.parentId)
  } catch (e) {
    message.error('添加失败：' + String(e))
  } finally {
    adding.value = false
  }
}

async function remove(id: string): Promise<void> {
  await window.mook.imageCollection.remove(props.kind, id)
  await load()
}
</script>

<template>
  <div class="section">
    <div class="section-head">
      <span class="section-title">{{ title }}（{{ items.length }}）</span>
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
          <NButton size="tiny" quaternary :disabled="!items.length" @click="enterSelect">
            多选
          </NButton>
          <NButton size="tiny" type="primary" ghost :loading="adding" @click="add">＋ 添加</NButton>
        </template>
      </NSpace>
    </div>
    <NSpin :show="loading">
      <NEmpty
        v-if="!items.length && !loading"
        :description="`还没有${title}`"
        size="small"
        class="gallery-empty"
      />
      <NImageGroup v-else>
        <div class="gallery" :class="`${kind}-gallery`">
          <div
            v-for="(it, index) in items"
            :key="it.id"
            class="cell"
            :class="{ picked: selectMode && selectedIds.has(it.id) }"
            @click="selectMode ? toggleSelect(it.id) : undefined"
          >
            <NImage
              :src="toImgUrl(it.imagePath)"
              width="100%"
              :height="kind === 'screenshot' ? '100%' : undefined"
              :object-fit="kind === 'poster' ? 'contain' : 'cover'"
              class="img"
              :preview-disabled="selectMode"
            />
            <span v-if="!selectMode" class="image-index">
              {{ String(index + 1).padStart(2, '0') }}
            </span>
            <div v-if="selectMode" class="selection-mask"></div>
            <div v-if="selectMode" class="pick-box">
              <NCheckbox
                :checked="selectedIds.has(it.id)"
                @click.stop
                @update:checked="() => toggleSelect(it.id)"
              />
            </div>
            <NPopconfirm v-if="!selectMode" to="body" @positive-click="remove(it.id)">
              <template #trigger>
                <button class="del" type="button" aria-label="移除图片" @click.stop>✕</button>
              </template>
              移除这张图片？
            </NPopconfirm>
          </div>
        </div>
      </NImageGroup>
    </NSpin>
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
.gallery-empty {
  padding: 42px 0;
}

/* 海报保留原始比例，以 CSS 多列实现纵向瀑布流。 */
.poster-gallery {
  column-width: 132px;
  column-count: 4;
  column-gap: 12px;
}
.poster-gallery .cell {
  width: 100%;
  margin-bottom: 12px;
  break-inside: avoid;
}
.poster-gallery .img,
.poster-gallery .img :deep(img) {
  width: 100%;
  height: auto;
  display: block;
}

/* 截图保持横向网格，不强行套用竖版海报比例。 */
.screenshot-gallery {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(190px, 1fr));
  gap: 12px;
}
.screenshot-gallery .cell {
  aspect-ratio: 16 / 9;
}
.screenshot-gallery .img,
.screenshot-gallery .img :deep(img) {
  width: 100%;
  height: 100%;
  display: block;
}

.cell {
  position: relative;
  overflow: hidden;
  border: 1px solid rgba(17, 17, 17, 0.08);
  border-radius: 9px;
  background: #eef0f3;
  box-shadow: 0 1px 3px rgba(20, 24, 36, 0.06);
  cursor: zoom-in;
  transition:
    border-color var(--d1) var(--fluent-ease),
    box-shadow var(--d2) var(--fluent-ease),
    transform var(--d2) var(--fluent-ease);
}
.cell:hover {
  border-color: rgba(17, 17, 17, 0.16);
  box-shadow: 0 8px 22px rgba(20, 24, 36, 0.13);
  transform: translateY(-2px);
}
.cell.picked {
  border-color: var(--accent-ink);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent-ink) 24%, transparent);
  cursor: pointer;
}
.img {
  overflow: hidden;
}
.selection-mask {
  position: absolute;
  z-index: 1;
  inset: 0;
  background: color-mix(in srgb, var(--accent-ink) 12%, transparent);
  pointer-events: none;
}
.pick-box {
  position: absolute;
  z-index: 2;
  top: 7px;
  left: 7px;
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.9);
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.18);
}
.image-index {
  position: absolute;
  z-index: 1;
  left: 7px;
  bottom: 7px;
  padding: 2px 6px;
  border-radius: 5px;
  color: rgba(255, 255, 255, 0.9);
  background: rgba(0, 0, 0, 0.5);
  backdrop-filter: blur(6px);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  opacity: 0;
  transform: translateY(3px);
  transition:
    opacity var(--d1) var(--fluent-ease),
    transform var(--d1) var(--fluent-ease);
  pointer-events: none;
}
.del {
  position: absolute;
  z-index: 2;
  top: 7px;
  right: 7px;
  width: 25px;
  height: 25px;
  border: 1px solid rgba(255, 255, 255, 0.28);
  border-radius: 7px;
  background: rgba(20, 22, 27, 0.66);
  backdrop-filter: blur(8px);
  color: #fff;
  cursor: pointer;
  font-size: 11px;
  opacity: 0;
  transform: translateY(-3px);
  transition:
    opacity var(--d1) var(--fluent-ease),
    background var(--d1) var(--fluent-ease),
    transform var(--d1) var(--fluent-ease);
}
.del:hover {
  background: rgba(196, 43, 28, 0.88);
}
.cell:hover .del,
.cell:hover .image-index,
.del:focus-visible {
  opacity: 1;
  transform: translateY(0);
}
.del:focus-visible {
  outline: 2px solid #fff;
  outline-offset: 1px;
}

@media (max-width: 680px) {
  .poster-gallery {
    column-width: 118px;
    column-count: 3;
    column-gap: 9px;
  }
  .poster-gallery .cell {
    margin-bottom: 9px;
  }
  .screenshot-gallery {
    grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
    gap: 9px;
  }
}
</style>
