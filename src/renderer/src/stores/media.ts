import { defineStore } from 'pinia'
import { ref } from 'vue'

type MediaKind = 'movie' | 'book' | 'game'

const PAGE_SIZE = 60

// 三类媒体的列表状态结构一致，用工厂生成独立 store。
export function createMediaStore(kind: MediaKind) {
  const sortKey = `sort${kind.charAt(0).toUpperCase()}${kind.slice(1)}`
  const initialSort = (): number => {
    const v = Number(localStorage.getItem(sortKey))
    return Number.isFinite(v) && v > 0 ? v : 0
  }
  return defineStore(`media-${kind}`, () => {
    const items = ref<unknown[]>([])
    const loading = ref(false)
    const loadingMore = ref(false)
    const hasMore = ref(false)
    const status = ref<string>('')
    const category = ref('')
    const keyword = ref('')
    const sortMode = ref(initialSort())
    const counts = ref<Record<string, number>>({})

    function query(limit: number, offset: number) {
      return window.mook[kind].list({
        status: status.value || undefined,
        category: category.value || undefined,
        keyword: keyword.value.trim() || undefined,
        sortMode: sortMode.value,
        limit,
        offset
      })
    }

    async function refresh(): Promise<void> {
      // 已有数据时静默刷新：不触发 NSpin 遮罩，且一次拉回当前已加载的全部条数，
      // 避免编辑/删除保存后列表被重置为第一页导致后页条目“消失”、视图闪跳
      const hadItems = items.value.length > 0
      if (!hadItems) loading.value = true
      try {
        const limit = Math.max(PAGE_SIZE, items.value.length)
        const rows = await query(limit, 0)
        items.value = rows
        hasMore.value = rows.length === limit
      } finally {
        loading.value = false
      }
    }

    async function loadMore(): Promise<void> {
      if (loadingMore.value || !hasMore.value) return
      loadingMore.value = true
      try {
        const rows = await query(PAGE_SIZE, items.value.length)
        items.value = [...items.value, ...rows]
        hasMore.value = rows.length === PAGE_SIZE
      } finally {
        loadingMore.value = false
      }
    }

    async function refreshCounts(): Promise<void> {
      // 统计口径跟随当前分类/搜索筛选（不含 status，顶部各状态 tab 本身要显示分组数量）
      counts.value = await window.mook[kind].counts({
        category: category.value || undefined,
        keyword: keyword.value.trim() || undefined
      })
    }

    function setStatus(s: string): void {
      status.value = s
      void refresh()
    }
    function setCategory(c: string): void {
      category.value = c
      void refresh()
      void refreshCounts()
    }
    function setSort(m: number): void {
      sortMode.value = m
      localStorage.setItem(sortKey, String(m))
      void refresh()
    }
    function search(kw: string): void {
      keyword.value = kw
      void refresh()
      void refreshCounts()
    }

    return {
      items,
      loading,
      loadingMore,
      hasMore,
      status,
      category,
      keyword,
      sortMode,
      counts,
      refresh,
      loadMore,
      refreshCounts,
      setStatus,
      setCategory,
      setSort,
      search
    }
  })
}
