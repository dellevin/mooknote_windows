<script setup lang="ts">
import { NPopover, NSlider, NSwitch } from 'naive-ui'

defineProps<{
  autoAdapt: boolean
  columns: number
  posterWidth: number
}>()

const emit = defineEmits<{
  (event: 'update:autoAdapt', value: boolean): void
  (event: 'update:columns', value: number): void
  (event: 'update:posterWidth', value: number): void
  (event: 'restore'): void
}>()

function formatColumns(value: number): string {
  return `${value} 个`
}

function formatPosterWidth(value: number): string {
  return `${value} px`
}

function updateAutoAdapt(value: boolean): void {
  emit('update:autoAdapt', value)
}

function updateColumns(value: number | [number, number]): void {
  if (typeof value === 'number') emit('update:columns', value)
}

function updatePosterWidth(value: number | [number, number]): void {
  if (typeof value === 'number') emit('update:posterWidth', value)
}
</script>

<template>
  <NPopover trigger="click" placement="bottom-end" :width="280">
    <template #trigger>
      <button type="button" class="display-settings-btn">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="3" />
          <path d="M19.4 15a1.7 1.7 0 0 0 .34 1.88l.06.06-2.83 2.83-.06-.06A1.7 1.7 0 0 0 15 19.4a1.7 1.7 0 0 0-1 .6 1.7 1.7 0 0 0-.4 1.1V21h-4v-.1A1.7 1.7 0 0 0 8.6 19.4a1.7 1.7 0 0 0-1.88.34l-.06.06-2.83-2.83.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-.6-1 1.7 1.7 0 0 0-1.1-.4H3v-4h.1A1.7 1.7 0 0 0 4.6 8.6a1.7 1.7 0 0 0-.34-1.88l-.06-.06 2.83-2.83.06.06A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1-.6 1.7 1.7 0 0 0 .4-1.1V3h4v.1A1.7 1.7 0 0 0 15.4 4.6a1.7 1.7 0 0 0 1.88-.34l.06-.06 2.83 2.83-.06.06A1.7 1.7 0 0 0 19.4 9c.1.38.31.73.6 1 .3.28.68.42 1.1.4h.1v4h-.1a1.7 1.7 0 0 0-1.7.6Z" />
        </svg>
        <span>显示设置</span>
      </button>
    </template>

    <div class="display-settings-panel">
      <div class="settings-head">
        <strong>当前模块显示</strong>
        <span>设置会自动保存</span>
      </div>

      <div class="auto-setting-row">
        <span>
          <strong>自动适配</strong>
          <small>跟随窗口宽度调整排列</small>
        </span>
        <NSwitch :value="autoAdapt" @update:value="updateAutoAdapt" />
      </div>

      <Transition name="manual-settings">
        <div v-if="!autoAdapt" class="manual-settings">
          <label class="setting-row">
            <span class="setting-label">
              <span>每行数量</span>
              <output>{{ columns }} 个</output>
            </span>
            <NSlider
              :value="columns"
              :min="2"
              :max="10"
              :step="1"
              :format-tooltip="formatColumns"
              @update:value="updateColumns"
            />
          </label>

          <label class="setting-row">
            <span class="setting-label">
              <span>海报大小</span>
              <output>{{ posterWidth }} px</output>
            </span>
            <NSlider
              :value="posterWidth"
              :min="100"
              :max="260"
              :step="10"
              :format-tooltip="formatPosterWidth"
              @update:value="updatePosterWidth"
            />
          </label>

          <p class="settings-hint">窗口空间不足时，海报会自动缩小以保持每行数量。</p>

          <button type="button" class="restore-btn" @click="emit('restore')">
            恢复默认配置
          </button>
        </div>
      </Transition>

      <p v-if="autoAdapt" class="auto-adapt-hint">
        已根据窗口宽度自动调整每行数量和海报大小。
      </p>
    </div>
  </NPopover>
</template>

<style scoped>
.display-settings-btn {
  width: 100%;
  height: 32px;
  padding: 0 14px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  border: 1px solid rgba(17, 17, 17, 0.08);
  border-radius: 999px;
  background: color-mix(in srgb, var(--surface) 92%, #eef0f3);
  color: #5b616c;
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  line-height: 1;
  cursor: pointer;
  transition:
    background 0.14s cubic-bezier(0.2, 0, 0, 1),
    color 0.14s cubic-bezier(0.2, 0, 0, 1),
    box-shadow 0.14s cubic-bezier(0.2, 0, 0, 1);
}
.display-settings-btn:hover {
  background: #f5f6f8;
  color: var(--text-strong);
  box-shadow: 0 2px 8px rgba(17, 17, 17, 0.08);
}
.display-settings-btn:active {
  background: #eceef1;
}
.display-settings-btn svg {
  width: 14px;
  height: 14px;
}
.display-settings-panel {
  padding: 3px 2px 1px;
}
.settings-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  margin-bottom: 18px;
}
.settings-head strong {
  font-size: 14px;
  color: var(--text-strong);
}
.settings-head span,
.settings-hint,
.auto-setting-row small,
.auto-adapt-hint {
  color: #9aa0ac;
  font-size: 11px;
}
.auto-setting-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 10px 12px;
  border-radius: 10px;
  background: color-mix(in srgb, var(--surface) 88%, #eef0f3);
}
.auto-setting-row > span {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.auto-setting-row strong {
  color: var(--text-strong);
  font-size: 12.5px;
}
.auto-setting-row small {
  line-height: 1.35;
}
.manual-settings {
  margin-top: 18px;
}
.setting-row {
  display: block;
  margin-bottom: 18px;
}
.setting-label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 9px;
  color: #5b616c;
  font-size: 12px;
}
.setting-label output {
  min-width: 48px;
  color: var(--text-strong);
  font-variant-numeric: tabular-nums;
  text-align: right;
}
.settings-hint {
  margin: -3px 0 0;
  line-height: 1.5;
}
.auto-adapt-hint {
  margin: 14px 3px 0;
  line-height: 1.5;
}
.restore-btn {
  width: 100%;
  margin-top: 16px;
  padding: 8px 12px;
  border: 1px solid rgba(17, 17, 17, 0.08);
  border-radius: 9px;
  background: transparent;
  color: #5b616c;
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
  transition:
    background 0.14s cubic-bezier(0.2, 0, 0, 1),
    color 0.14s cubic-bezier(0.2, 0, 0, 1);
}
.restore-btn:hover {
  background: rgba(17, 17, 17, 0.05);
  color: var(--text-strong);
}
.manual-settings-enter-active {
  transition:
    opacity 0.24s cubic-bezier(0.16, 1, 0.3, 1),
    transform 0.24s cubic-bezier(0.16, 1, 0.3, 1);
}
.manual-settings-leave-active {
  transition:
    opacity 0.16s cubic-bezier(0.4, 0, 1, 1),
    transform 0.16s cubic-bezier(0.4, 0, 1, 1);
}
.manual-settings-enter-from,
.manual-settings-leave-to {
  opacity: 0;
  transform: translateY(-5px);
}
</style>
