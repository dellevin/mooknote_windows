<script setup lang="ts">
import { ref, watch } from 'vue'

const props = defineProps<{
  url: string
  alt?: string
}>()

const cache = imageCache
const dataUrl = ref<string | null>(null)
let loadSeq = 0

watch(
  () => props.url,
  async (url) => {
    const seq = ++loadSeq
    dataUrl.value = url ? (cache.get(url) ?? null) : null
    if (!url || dataUrl.value) return
    const value = await window.mook.search.doubanImage(url)
    if (seq !== loadSeq || !value) return
    cache.set(url, value)
    dataUrl.value = value
  },
  { immediate: true }
)
</script>

<script lang="ts">
const imageCache = new Map<string, string>()
</script>

<template>
  <img v-if="dataUrl" :src="dataUrl" :alt="alt ?? ''" draggable="false" />
  <slot v-else />
</template>

<style scoped>
img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
</style>
