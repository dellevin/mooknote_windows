<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue'
import { NButton, NModal } from 'naive-ui'

export type DuplicateAction = 'add' | 'overwrite'

const show = ref(false)
const mediaLabel = ref('影视')
const title = ref('')
let resolvePending: ((action: DuplicateAction | null) => void) | null = null

function confirm(label: string, existingTitle: string): Promise<DuplicateAction | null> {
  if (resolvePending) resolvePending(null)
  mediaLabel.value = label
  title.value = existingTitle
  show.value = true
  return new Promise((resolve) => {
    resolvePending = resolve
  })
}

function finish(action: DuplicateAction | null): void {
  show.value = false
  const resolve = resolvePending
  resolvePending = null
  resolve?.(action)
}

function updateShow(value: boolean): void {
  if (!value) finish(null)
}

onBeforeUnmount(() => finish(null))
defineExpose({ confirm })
</script>

<template>
  <NModal :show="show" :auto-focus="false" :mask-closable="false" @update:show="updateShow">
    <section class="duplicate-dialog" role="alertdialog" aria-modal="true">
      <div class="dialog-icon" aria-hidden="true">
        <svg viewBox="0 0 24 24">
          <path d="M12 8v5M12 17h.01" />
          <path d="M10.3 3.7 2.8 17a2 2 0 0 0 1.75 3h14.9a2 2 0 0 0 1.75-3L13.7 3.7a2 2 0 0 0-3.4 0Z" />
        </svg>
      </div>
      <div class="dialog-copy">
        <h3>检测到已有同名{{ mediaLabel }}</h3>
        <p>本地库中已存在“{{ title }}”。你可以覆盖旧数据，也可以保留原记录并继续新增。</p>
      </div>
      <div class="dialog-actions">
        <NButton @click="finish(null)">取消</NButton>
        <NButton @click="finish('add')">继续新增</NButton>
        <NButton type="primary" @click="finish('overwrite')">覆盖旧数据</NButton>
      </div>
    </section>
  </NModal>
</template>

<style scoped>
.duplicate-dialog {
  display: grid;
  grid-template-columns: 42px 1fr;
  gap: 2px 14px;
  width: 470px;
  max-width: 92vw;
  padding: 24px;
  color: var(--text);
  background: var(--fluent-card);
  border: 1px solid var(--fluent-stroke);
  border-radius: 14px;
  box-shadow: var(--fluent-shadow);
  backdrop-filter: blur(32px) saturate(1.4);
}
.dialog-icon {
  display: grid;
  width: 38px;
  height: 38px;
  place-items: center;
  border-radius: 11px;
  color: #9c6817;
  background: rgba(208, 138, 32, 0.12);
}
.dialog-icon svg {
  width: 21px;
  height: 21px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.7;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.dialog-copy h3 {
  margin: 1px 0 7px;
  color: var(--text-strong);
  font-size: 17px;
  font-weight: 650;
}
.dialog-copy p {
  margin: 0;
  color: #666c76;
  font-size: 13.5px;
  line-height: 1.65;
}
.dialog-actions {
  grid-column: 1 / -1;
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 20px;
}
</style>
