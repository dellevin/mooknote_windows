<script setup lang="ts">
defineProps<{
  source: string
  type: string
  title: string
  subtitle?: string
  summary?: string
  hasMetadata?: boolean
}>()

const emit = defineEmits<{ (event: 'close'): void }>()
</script>

<template>
  <article class="search-detail-card">
    <button class="detail-close" type="button" aria-label="关闭详情" @click="emit('close')">
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M6 6l12 12M18 6 6 18" />
      </svg>
    </button>

    <div class="detail-scroll">
      <header class="detail-hero">
        <div class="detail-cover-frame">
          <slot name="cover">
            <div class="detail-cover-fallback">{{ title.slice(0, 1) }}</div>
          </slot>
        </div>
        <div class="detail-heading">
          <div class="detail-kicker">{{ source }} · {{ type }}</div>
          <h2>{{ title }}</h2>
          <p v-if="subtitle" class="detail-subtitle">{{ subtitle }}</p>
          <div class="detail-badges">
            <slot name="badges" />
          </div>
          <div class="detail-rating">
            <slot name="rating" />
          </div>
        </div>
      </header>

      <section v-if="hasMetadata" class="detail-section">
        <h3>条目信息</h3>
        <div class="detail-metadata">
          <slot name="metadata" />
        </div>
      </section>

      <section class="detail-section detail-summary-section">
        <h3>简介</h3>
        <p class="detail-summary">{{ summary || '暂无简介' }}</p>
      </section>
    </div>

    <footer class="detail-actions">
      <slot name="footer" />
    </footer>
  </article>
</template>

<style scoped>
.search-detail-card {
  position: relative;
  display: flex;
  flex-direction: column;
  width: 760px;
  max-width: 94vw;
  max-height: min(86vh, 760px);
  overflow: hidden;
  color: var(--text);
  background: var(--fluent-card);
  border: 1px solid var(--fluent-stroke);
  border-radius: 16px;
  box-shadow: var(--fluent-shadow);
  backdrop-filter: blur(32px) saturate(1.4);
}
.detail-close {
  position: absolute;
  top: 14px;
  right: 14px;
  z-index: 2;
  display: grid;
  width: 34px;
  height: 34px;
  place-items: center;
  border: 0;
  border-radius: 9px;
  color: var(--text-dim);
  background: color-mix(in srgb, var(--surface) 84%, transparent);
  cursor: pointer;
  transition:
    color var(--d1) var(--fluent-ease),
    background-color var(--d1) var(--fluent-ease),
    transform var(--d1) var(--fluent-ease);
}
.detail-close:hover {
  color: var(--text-strong);
  background: rgba(31, 35, 41, 0.07);
}
.detail-close:active { transform: scale(0.94); }
.detail-close svg {
  width: 17px;
  height: 17px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
}
.detail-scroll {
  min-height: 0;
  overflow-y: auto;
  padding: 28px 30px 24px;
}
.detail-hero {
  display: grid;
  grid-template-columns: 154px minmax(0, 1fr);
  gap: 24px;
  align-items: start;
}
.detail-cover-frame {
  width: 154px;
  aspect-ratio: 2 / 3;
  overflow: hidden;
  border: 1px solid var(--fluent-stroke);
  border-radius: 12px;
  background: #eef0f4;
  box-shadow: 0 8px 22px rgba(31, 35, 41, 0.09);
}
.detail-cover-frame :deep(img),
.detail-cover-frame :deep(.douban-image) {
  width: 100%;
  height: 100%;
  object-fit: cover;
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
.detail-heading {
  min-width: 0;
  padding: 5px 42px 0 0;
}
.detail-kicker {
  margin-bottom: 8px;
  color: var(--text-dim);
  font-size: 11px;
  font-weight: 650;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}
.detail-heading h2 {
  margin: 0;
  color: var(--text-strong);
  font-size: 25px;
  font-weight: 680;
  line-height: 1.3;
  letter-spacing: -0.02em;
}
.detail-subtitle {
  margin: 6px 0 0;
  color: #737984;
  font-size: 13px;
  line-height: 1.55;
}
.detail-badges {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 14px;
}
.detail-badges:empty,
.detail-rating:empty { display: none; }
.detail-rating {
  margin-top: 14px;
}
.detail-section {
  margin-top: 26px;
  padding-top: 20px;
  border-top: 1px solid var(--fluent-stroke);
}
.detail-section h3 {
  margin: 0 0 11px;
  color: var(--text-strong);
  font-size: 14px;
  font-weight: 650;
}
.detail-metadata {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 9px 28px;
}
.detail-metadata :deep(p) {
  min-width: 0;
  margin: 0;
  color: #4f555f;
  font-size: 13px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.detail-metadata :deep(label) {
  margin-right: 6px;
  color: var(--text-dim);
}
.detail-summary {
  margin: 0;
  color: #454a53;
  font-size: 14px;
  line-height: 1.8;
  white-space: pre-wrap;
  user-select: text;
}
.detail-actions {
  display: flex;
  min-height: 68px;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding: 14px 30px;
  border-top: 1px solid var(--fluent-stroke);
  background: color-mix(in srgb, var(--surface) 90%, transparent);
  backdrop-filter: blur(18px);
}
.detail-actions :deep(.action-content) {
  display: flex;
  width: 100%;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}
.detail-actions :deep(.action-note) {
  display: flex;
  align-items: center;
  gap: 7px;
  color: var(--text-dim);
  font-size: 12.5px;
}
.detail-actions :deep(.duplicate-dot) {
  width: 7px;
  height: 7px;
  flex: 0 0 auto;
  border-radius: 50%;
  background: #d08a20;
  box-shadow: 0 0 0 3px rgba(208, 138, 32, 0.12);
}
.detail-actions :deep(.action-buttons) {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  flex-wrap: wrap;
}
@media (max-width: 640px) {
  .detail-scroll { padding: 24px 22px 20px; }
  .detail-hero { grid-template-columns: 112px minmax(0, 1fr); gap: 16px; }
  .detail-cover-frame { width: 112px; }
  .detail-heading h2 { font-size: 21px; }
  .detail-metadata { grid-template-columns: 1fr; }
  .detail-actions { padding: 12px 22px; }
}
</style>
