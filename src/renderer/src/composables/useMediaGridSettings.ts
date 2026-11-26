import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'

type MediaGridKind = 'movie' | 'book' | 'game'

type MediaGridPreference = {
  autoAdapt: boolean
  columns: number
  posterWidth: number
}

const DEFAULT_AUTO_ADAPT = true
const DEFAULT_COLUMNS = 6
const DEFAULT_POSTER_WIDTH = 160

function clampInteger(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.round(value)))
}

export function useMediaGridSettings(kind: MediaGridKind) {
  const autoAdapt = ref(DEFAULT_AUTO_ADAPT)
  const columns = ref(DEFAULT_COLUMNS)
  const posterWidth = ref(DEFAULT_POSTER_WIDTH)
  const loaded = ref(false)
  let saveTimer: ReturnType<typeof setTimeout> | null = null

  const preferenceKey = `mediaGridDisplay.${kind}`
  const gridStyle = computed(() => ({
    '--media-grid-columns': String(columns.value),
    '--media-poster-width': `${posterWidth.value}px`
  }))

  function save(): void {
    void window.mook.prefs.set(preferenceKey, {
      autoAdapt: autoAdapt.value,
      columns: columns.value,
      posterWidth: posterWidth.value
    } satisfies MediaGridPreference)
  }

  function reset(): void {
    autoAdapt.value = DEFAULT_AUTO_ADAPT
    columns.value = DEFAULT_COLUMNS
    posterWidth.value = DEFAULT_POSTER_WIDTH
  }

  onMounted(async () => {
    try {
      const saved = await window.mook.prefs.get<Partial<MediaGridPreference>>(preferenceKey, {})
      const hasSavedManualSettings =
        typeof saved?.columns === 'number' || typeof saved?.posterWidth === 'number'
      autoAdapt.value =
        typeof saved?.autoAdapt === 'boolean'
          ? saved.autoAdapt
          : !hasSavedManualSettings
      columns.value = clampInteger(saved?.columns, 2, 10, DEFAULT_COLUMNS)
      posterWidth.value = clampInteger(saved?.posterWidth, 100, 260, DEFAULT_POSTER_WIDTH)
    } finally {
      loaded.value = true
    }
  })

  watch([autoAdapt, columns, posterWidth], () => {
    if (!loaded.value) return
    if (saveTimer) clearTimeout(saveTimer)
    saveTimer = setTimeout(() => {
      saveTimer = null
      save()
    }, 250)
  })

  onBeforeUnmount(() => {
    if (!saveTimer) return
    clearTimeout(saveTimer)
    saveTimer = null
    save()
  })

  return { autoAdapt, columns, posterWidth, gridStyle, reset }
}
