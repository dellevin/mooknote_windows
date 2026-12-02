<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { NButton, NEmpty, NImage, NImageGroup, NInput, NModal, NSpin, NTag } from 'naive-ui'
import type { ReviewBrowseItem, ReviewBrowseKind } from '@shared/types'
import { REVIEW_TYPE_LABELS } from '@shared/types'
import { formatDate, toImgUrl } from '@/utils/image'
import { plainPreview } from '@/utils/markdown'

type BrowsePageKind = ReviewBrowseKind | 'reviews'
type ReviewFilter = 'all' | 'movieReview' | 'bookReview'

const props = defineProps<{ kind: BrowsePageKind }>()

const items = ref<ReviewBrowseItem[]>([])
const loading = ref(false)
const keyword = ref('')
const reviewFilter = ref<ReviewFilter>('all')
const previewShow = ref(false)
const previewItem = ref<ReviewBrowseItem | null>(null)
const filterOptions: { value: ReviewFilter; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'movieReview', label: '影评' },
  { value: 'bookReview', label: '书评' },
]

const meta = computed(() => {
  if (props.kind === 'reviews')
    return { title: '影评 / 书评', empty: '暂无评论', placeholder: '搜索作品、内容、评论人或来源' }
  if (props.kind === 'movieReview')
    return { title: '影评', empty: '暂无影评', placeholder: '搜索作品、内容、评论人或来源' }
  if (props.kind === 'bookReview')
    return { title: '书评', empty: '暂无书评', placeholder: '搜索作品、内容、书评人或来源' }
  return { title: '书摘', empty: '暂无书摘', placeholder: '搜索书名、摘抄、章节或感想' }
})

const typeFiltered = computed(() => {
  if (props.kind !== 'reviews' || reviewFilter.value === 'all') return items.value
  return items.value.filter((item) => item.kind === reviewFilter.value)
})

const filtered = computed(() => {
  const key = keyword.value.trim().toLocaleLowerCase()
  if (!key) return typeFiltered.value
  return typeFiltered.value.filter((item) =>
    [item.workTitle, item.content, item.reviewer, item.source, item.chapter, item.comment]
      .filter(Boolean)
      .some((value) => String(value).toLocaleLowerCase().includes(key)),
  )
})

async function load(): Promise<void> {
  loading.value = true
  try {
    if (props.kind === 'reviews') {
      const [movieReviews, bookReviews] = await Promise.all([
        window.mook.review.browse('movieReview'),
        window.mook.review.browse('bookReview'),
      ])
      items.value = [...movieReviews, ...bookReviews].sort((a, b) => b.date.localeCompare(a.date))
    } else {
      items.value = await window.mook.review.browse(props.kind)
    }
  } finally {
    loading.value = false
  }
}

function openPreview(item: ReviewBrowseItem): void {
  previewItem.value = item
  previewShow.value = true
}

watch(
  () => props.kind,
  () => {
    keyword.value = ''
    reviewFilter.value = 'all'
    void load()
  },
)
onMounted(load)
</script>

<template>
  <main class="browse-page">
    <header class="page-head">
      <div>
        <h1>{{ meta.title }}</h1>
        <p>{{ typeFiltered.length }} 条记录</p>
      </div>
      <div class="head-actions">
        <div v-if="props.kind === 'reviews'" class="review-filter">
          <NButton
            v-for="option in filterOptions"
            :key="option.value"
            size="small"
            :type="reviewFilter === option.value ? 'primary' : 'default'"
            @click="reviewFilter = option.value"
          >
            {{ option.label }}
          </NButton>
        </div>
        <NInput v-model:value="keyword" clearable :placeholder="meta.placeholder" class="search" />
      </div>
    </header>

    <NSpin :show="loading">
      <NEmpty v-if="!loading && !filtered.length" :description="meta.empty" class="empty" />
      <section v-else class="items">
        <article
          v-for="item in filtered"
          :key="`${item.kind}-${item.id}`"
          class="review-card"
          @click="openPreview(item)"
        >
          <img
            v-if="item.images[0]"
            :src="toImgUrl(item.images[0])"
            class="cover-image"
            loading="lazy"
          />
          <div class="card-body">
            <div class="card-top">
              <NTag v-if="props.kind === 'reviews'" size="small" :bordered="false">
                {{ item.kind === 'movieReview' ? '影评' : '书评' }}
              </NTag>
              <NTag v-if="item.reviewType" size="small" :bordered="false">
                {{ REVIEW_TYPE_LABELS[item.reviewType] }}
              </NTag>
              <span v-if="item.chapter" class="chapter">{{ item.chapter }}</span>
              <time>{{ formatDate(item.date) }}</time>
            </div>
            <h2>{{ item.workTitle || '未命名作品' }}</h2>
            <p class="content">{{ plainPreview(item.content, 220) }}</p>
            <p v-if="item.comment" class="comment">感想：{{ plainPreview(item.comment, 120) }}</p>
            <div v-if="item.reviewer || item.source" class="meta-line">
              <span v-if="item.reviewer">{{ item.reviewer }}</span>
              <span v-if="item.source">{{ item.source }}</span>
            </div>
          </div>
        </article>
      </section>
    </NSpin>

    <NModal v-model:show="previewShow" :auto-focus="false">
      <article v-if="previewItem" class="review-preview">
        <header class="preview-head">
          <div>
            <div class="preview-tags">
              <NTag v-if="previewItem.kind !== 'bookExcerpt'" size="small" :bordered="false">
                {{ previewItem.kind === 'movieReview' ? '影评' : '书评' }}
              </NTag>
              <NTag v-if="previewItem.reviewType" size="small" :bordered="false">
                {{ REVIEW_TYPE_LABELS[previewItem.reviewType] }}
              </NTag>
              <NTag v-if="previewItem.chapter" size="small" :bordered="false">
                {{ previewItem.chapter }}
              </NTag>
            </div>
            <h2>{{ previewItem.workTitle || '未命名作品' }}</h2>
          </div>
          <NButton quaternary circle aria-label="关闭" @click="previewShow = false">×</NButton>
        </header>

        <div class="preview-meta">
          <span v-if="previewItem.reviewer">{{ previewItem.reviewer }}</span>
          <span v-if="previewItem.source">来自 {{ previewItem.source }}</span>
          <time>{{ formatDate(previewItem.date) }}</time>
        </div>

        <div class="preview-content">{{ previewItem.content }}</div>
        <div v-if="previewItem.comment" class="preview-comment">
          <strong>感想</strong>
          <p>{{ previewItem.comment }}</p>
        </div>

        <NImageGroup v-if="previewItem.images.length">
          <div class="preview-images">
            <NImage
              v-for="image in previewItem.images"
              :key="image"
              :src="toImgUrl(image)"
              object-fit="cover"
              class="preview-image"
            />
          </div>
        </NImageGroup>
      </article>
    </NModal>
  </main>
</template>

<style scoped>
.browse-page {
  padding: 24px 28px 40px;
}
.page-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 20px;
  margin-bottom: 22px;
}
h1 {
  margin: 0;
  font-size: 24px;
  color: var(--text-strong);
}
.page-head p {
  margin: 5px 0 0;
  font-size: 12px;
  color: #8b919d;
}
.head-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}
.review-filter {
  display: flex;
  gap: 6px;
}
.search {
  width: 300px;
}
.empty {
  padding: 90px 0;
}
.items {
  columns: 3 260px;
  column-gap: 14px;
}
.review-card {
  break-inside: avoid;
  overflow: hidden;
  margin: 0 0 14px;
  border: 1px solid rgba(17, 17, 17, 0.09);
  border-radius: 12px;
  background: var(--surface);
  box-shadow: 0 2px 10px rgba(20, 24, 36, 0.05);
  cursor: pointer;
  transition:
    transform 0.18s ease,
    box-shadow 0.18s ease;
}
.review-card:hover {
  transform: translateY(-2px);
  box-shadow: 0 7px 22px rgba(20, 24, 36, 0.1);
}
.cover-image {
  display: block;
  width: 100%;
  max-height: 260px;
  object-fit: cover;
}
.card-body {
  padding: 14px 16px 16px;
  min-width: 0;
}
.card-top {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 22px;
}
.card-top time {
  margin-left: auto;
  font-size: 11px;
  color: #9aa0ab;
}
.chapter {
  overflow: hidden;
  color: #7a8190;
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
h2 {
  margin: 9px 0 7px;
  font-size: 15px;
  color: var(--text-strong);
}
.content {
  margin: 0;
  color: #4f5663;
  font-size: 13px;
  line-height: 1.7;
  white-space: pre-line;
}
.comment {
  margin: 10px 0 0;
  padding: 8px 10px;
  border-left: 3px solid rgba(17, 17, 17, 0.16);
  background: rgba(17, 17, 17, 0.035);
  color: #68707d;
  font-size: 12px;
  line-height: 1.6;
}
.meta-line {
  display: flex;
  gap: 12px;
  margin-top: 12px;
  color: #8b919c;
  font-size: 11px;
}
.review-preview {
  width: min(760px, calc(100vw - 48px));
  max-height: 85vh;
  overflow-y: auto;
  padding: 24px;
  border-radius: 14px;
  background: var(--surface);
  box-shadow: 0 18px 60px rgba(20, 24, 36, 0.2);
}
.preview-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 20px;
}
.preview-head h2 {
  margin: 10px 0 0;
  font-size: 20px;
}
.preview-tags,
.preview-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.preview-meta {
  margin-top: 12px;
  color: #8b919c;
  font-size: 12px;
}
.preview-content {
  margin-top: 24px;
  color: var(--text-strong);
  font-size: 14px;
  line-height: 1.85;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.preview-comment {
  margin-top: 20px;
  padding: 12px 14px;
  border-left: 3px solid rgba(17, 17, 17, 0.16);
  background: rgba(17, 17, 17, 0.035);
  color: #68707d;
  font-size: 13px;
  line-height: 1.7;
}
.preview-comment p {
  margin: 4px 0 0;
  white-space: pre-wrap;
}
.preview-images {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
  gap: 10px;
  margin-top: 20px;
}
.preview-image {
  width: 100%;
  height: 160px;
  border-radius: 8px;
  overflow: hidden;
}
@media (max-width: 900px) {
  .page-head {
    align-items: stretch;
    flex-direction: column;
  }
  .head-actions {
    flex-wrap: wrap;
  }
  .search {
    flex: 1;
    min-width: 240px;
  }
}
</style>
