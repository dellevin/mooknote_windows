import { setGlobalDispatcher, ProxyAgent, Agent } from 'undici'
import { prefs } from '../prefs'
import type {
  BgmDetail,
  BgmInfoboxItem,
  BgmSearchItem,
  DoubanDetail,
  DoubanMediaType,
  DoubanSearchItem,
  PlayerOnlineInfo,
  TmdbCastPerson,
  TmdbCredits,
  TmdbDetail,
  TmdbPersonInfo,
  TmdbPersonSearchItem,
  TmdbSearchItem
} from '../../shared/types'

const TIMEOUT_MS = 15000
const UA =
  'dellevin/mooknote (Windows) (https://github.com/DelLevin-Home/mooknote)'
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
const DOUBAN_IMAGE_HEADERS = {
  Referer: 'https://www.douban.com/',
  'User-Agent': BROWSER_UA
}

function isDoubanImageUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase()
    return host === 'doubanio.com' || host.endsWith('.doubanio.com')
  } catch {
    return false
  }
}

export class SearchAuthError extends Error {}
export class SearchNetworkError extends Error {}

function parseDoubanCookies(raw: string): Record<string, string> {
  if (!raw) return {}
  try {
    const data = JSON.parse(raw) as Record<string, unknown>
    return Object.fromEntries(
      Object.entries(data).map(([key, value]) => [key, String(value ?? '')])
    )
  } catch {
    return {}
  }
}

export async function doubanTest(cookiesJson: string, proxy: string): Promise<boolean> {
  const cookies = parseDoubanCookies(cookiesJson)
  if (!cookies.dbcl2) return false
  applyProxy(proxy)
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 10000)
  const query = encodeURIComponent('a')
  try {
    const resp = await fetch(`https://www.douban.com/j/search?q=${query}&cat=1002&start=0`, {
      headers: {
        accept: 'application/json, text/plain, */*',
        referer: `https://www.douban.com/search?cat=1002&q=${query}`,
        'x-requested-with': 'XMLHttpRequest',
        'sec-fetch-mode': 'cors',
        'sec-fetch-site': 'same-origin',
        'user-agent': BROWSER_UA,
        Cookie: Object.entries(cookies)
          .map(([key, value]) => `${key}=${value}`)
          .join('; ')
      },
      signal: ctrl.signal
    })
    return resp.status === 200
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

const DOUBAN_MIX_URL = 'https://m.douban.com/rexxar/api/v2/search'
const DOUBAN_CATEGORY_URL = 'https://www.douban.com/j/search'
const DOUBAN_DETAIL_URL = 'https://m.douban.com/rexxar/api/v2'
let anonymousDoubanBid = ''

function doubanCookieHeader(): string {
  const cookies = parseDoubanCookies(prefs.get('doubanCookies', ''))
  if (!cookies.bid && anonymousDoubanBid) cookies.bid = anonymousDoubanBid
  return Object.entries(cookies)
    .map(([key, value]) => `${key}=${value}`)
    .join('; ')
}

function doubanBaseHeaders(): Record<string, string> {
  const cookie = doubanCookieHeader()
  return {
    accept: 'application/json, text/plain, */*',
    'accept-language': 'zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7',
    origin: 'https://www.douban.com',
    'user-agent': BROWSER_UA,
    ...(cookie ? { Cookie: cookie } : {})
  }
}

async function ensureDoubanBid(): Promise<void> {
  const saved = parseDoubanCookies(prefs.get('doubanCookies', ''))
  if (saved.bid || anonymousDoubanBid) return
  try {
    const resp = await fetch('https://www.douban.com/', {
      headers: {
        accept: 'text/html,application/xhtml+xml',
        'user-agent': BROWSER_UA
      }
    })
    const match = /(?:^|[,;]\s*)bid=([^;,]+)/.exec(resp.headers.get('set-cookie') ?? '')
    if (match) anonymousDoubanBid = match[1]
  } catch {
    // bid 缺失时 rexxar 仍可能放行，失败不阻塞搜索
  }
}

function decodeHtml(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#(\d+);/g, (_m, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([\da-f]+);/gi, (_m, code: string) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim()
}

function htmlCapture(html: string, pattern: RegExp): string {
  return decodeHtml(pattern.exec(html)?.[1] ?? '')
}

function htmlAttribute(tag: string, name: string): string {
  const pattern = new RegExp(
    `${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`,
    'i'
  )
  const match = pattern.exec(tag)
  return decodeHtml(match?.[1] ?? match?.[2] ?? match?.[3] ?? '')
}

function normalizeDoubanCoverUrl(raw: unknown): string {
  const value = String(raw ?? '').trim()
  if (!value) return ''
  try {
    const url = new URL(value)
    if (url.hostname.endsWith('doubanio.com') && url.protocol === 'http:') {
      url.protocol = 'https:'
    }
    return url.toString()
  } catch {
    return value
  }
}

function stableDoubanImageUrl(raw: string): string | null {
  try {
    const url = new URL(raw)
    const signedHost = /^qnmob(\d+)?-sign\.doubanio\.com$/i.exec(url.hostname)
    if (!signedHost) return null
    url.protocol = 'https:'
    url.hostname = `img${signedHost[1] ?? '3'}.doubanio.com`
    url.search = ''
    url.hash = ''
    return url.toString()
  } catch {
    return null
  }
}

function parseDoubanCategoryItems(
  rawItems: unknown,
  fallbackType: DoubanMediaType
): DoubanSearchItem[] {
  const html = Array.isArray(rawItems) ? rawItems.map(String).join('') : ''
  const blockPattern =
    /<div\b[^>]*class=["'][^"']*\bresult\b[^"']*["'][^>]*>([\s\S]*?)(?=<div\b[^>]*class=["'][^"']*\bresult\b|$)/gi
  const blocks = Array.from(html.matchAll(blockPattern), (match) => match[1])
  const items: DoubanSearchItem[] = []
  for (const chunk of blocks) {
    const id = /sid:\s*(\d+)/i.exec(chunk)?.[1] ?? ''
    const title = htmlCapture(chunk, /<h3[^>]*>[\s\S]*?<a[^>]*>([\s\S]*?)<\/a>/i)
    if (!id || !title) continue
    const label = htmlCapture(chunk, /<h3[^>]*>[\s\S]*?<span[^>]*>([\s\S]*?)<\/span>/i)
      .replace(/[\[\]]/g, '')
    const picBlock =
      /<div\b[^>]*class=["'][^"']*\bpic\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i.exec(chunk)?.[1] ?? ''
    const imageTag =
      /<img\b[^>]*>/i.exec(picBlock)?.[0] ?? /<img\b[^>]*>/i.exec(chunk)?.[0] ?? ''
    const dataSrc = htmlAttribute(imageTag, 'data-src')
    const src = htmlAttribute(imageTag, 'src')
    const usable = (url: string): boolean => !/blank|loading|pixel|\/icon\/|\.gif/i.test(url)
    const type: DoubanMediaType = label === '书籍' ? 'book' : label === '电视剧' ? 'tv' : fallbackType
    items.push({
      id,
      type,
      typeName: label || (fallbackType === 'book' ? '书籍' : '电影'),
      title,
      subtitle: htmlCapture(chunk, /class=["'][^"']*subject-cast[^"']*["'][^>]*>([\s\S]*?)<\//i),
      coverUrl: normalizeDoubanCoverUrl(usable(dataSrc) ? dataSrc : usable(src) ? src : ''),
      rating: htmlCapture(chunk, /class=["'][^"']*rating_nums[^"']*["'][^>]*>([\s\S]*?)<\//i),
      year: ''
    })
  }
  return items
}

async function fetchDoubanCoverMap(keyword: string, start: number): Promise<Record<string, string>> {
  await ensureDoubanBid()
  const params = new URLSearchParams({
    q: keyword,
    type: '',
    loc_id: '',
    start: String(start),
    count: '20',
    sort: 'relevance'
  })
  const data = (await fetchJson(`${DOUBAN_MIX_URL}?${params.toString()}`, {
    headers: {
      ...doubanBaseHeaders(),
      referer: `https://www.douban.com/search?q=${encodeURIComponent(keyword)}`
    }
  })) as any
  const map: Record<string, string> = {}
  for (const raw of Array.isArray(data?.subjects?.items) ? data.subjects.items : []) {
    const target = raw?.target ?? {}
    const id = String(raw?.target_id ?? target.id ?? '')
    const cover = normalizeDoubanCoverUrl(target.cover_url)
    if (id && cover) map[id] = cover
  }
  return map
}

async function fillMissingDoubanCovers(items: DoubanSearchItem[]): Promise<void> {
  const pending = items.filter((item) => !item.coverUrl)
  let cursor = 0
  async function worker(): Promise<void> {
    while (cursor < pending.length) {
      const item = pending[cursor++]
      try {
        const detail = await doubanDetail(item.type, item.id)
        if (detail.coverUrl) item.coverUrl = detail.coverUrl
      } catch {
        // 单条详情失败时保留占位图，不阻塞整页搜索结果
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, pending.length) }, () => worker()))
}

export async function doubanSearch(
  segment: 'mix' | 'book' | 'movie',
  keyword: string,
  start: number
): Promise<{ results: DoubanSearchItem[]; total: number; start: number }> {
  applyProxy(prefs.get('doubanProxy', ''))
  const q = keyword.trim()
  if (!q) return { results: [], total: 0, start: 0 }

  if (segment === 'mix') {
    await ensureDoubanBid()
    const params = new URLSearchParams({
      q,
      type: '',
      loc_id: '',
      start: '0',
      count: '20',
      sort: 'relevance'
    })
    const data = (await fetchJson(`${DOUBAN_MIX_URL}?${params.toString()}`, {
      headers: {
        ...doubanBaseHeaders(),
        referer: `https://www.douban.com/search?q=${encodeURIComponent(q)}`
      }
    })) as any
    const rawItems = Array.isArray(data?.subjects?.items) ? data.subjects.items : []
    const results: DoubanSearchItem[] = rawItems
      .filter((raw: any) => ['movie', 'tv', 'book'].includes(String(raw?.target_type ?? '')))
      .map((raw: any) => {
        const target = raw?.target ?? {}
        return {
          id: String(raw?.target_id ?? target.id ?? ''),
          type: String(raw?.target_type) as DoubanMediaType,
          typeName: String(raw?.type_name ?? raw?.target_type ?? ''),
          title: String(target.title ?? ''),
          subtitle: String(target.card_subtitle ?? ''),
          coverUrl: normalizeDoubanCoverUrl(target.cover_url),
          rating: String(target.rating?.value ?? ''),
          year: String(target.year ?? '')
        }
      })
    return { results, total: results.length, start: 0 }
  }

  const cookies = parseDoubanCookies(prefs.get('doubanCookies', ''))
  if (!cookies.dbcl2) throw new SearchAuthError('分类翻页搜索需要先登录豆瓣')
  const cat = segment === 'book' ? '1001' : '1002'
  const params = new URLSearchParams({ q, cat, start: String(start) })
  const data = (await fetchJson(`${DOUBAN_CATEGORY_URL}?${params.toString()}`, {
    headers: {
      accept: 'application/json, text/plain, */*',
      referer: `https://www.douban.com/search?cat=${cat}&q=${encodeURIComponent(q)}`,
      'x-requested-with': 'XMLHttpRequest',
      'sec-fetch-mode': 'cors',
      'sec-fetch-site': 'same-origin',
      'user-agent': BROWSER_UA,
      Cookie: Object.entries(cookies)
        .map(([key, value]) => `${key}=${value}`)
        .join('; ')
    }
  })) as any
  const results = parseDoubanCategoryItems(data?.items, segment === 'book' ? 'book' : 'movie')
  const coverMap = await fetchDoubanCoverMap(q, start)
  for (const item of results) {
    const cover = coverMap[item.id]
    if (cover) item.coverUrl = cover
  }
  await fillMissingDoubanCovers(results)
  return { results, total: Number(data?.total) || 0, start }
}

function stringList(raw: unknown): string[] {
  return Array.isArray(raw) ? raw.map(String).map((s) => s.trim()).filter(Boolean) : []
}

function namedList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  return raw
    .map((item) =>
      item && typeof item === 'object' && 'name' in item
        ? String((item as { name?: unknown }).name ?? '')
        : String(item ?? '')
    )
    .map((s) => s.trim())
    .filter(Boolean)
}

function scalar(raw: unknown): string {
  return Array.isArray(raw) ? raw.map(String).join(' / ') : raw == null ? '' : String(raw)
}

export async function doubanDetail(type: DoubanMediaType, id: string): Promise<DoubanDetail> {
  applyProxy(prefs.get('doubanProxy', ''))
  await ensureDoubanBid()
  const data = (await fetchJson(`${DOUBAN_DETAIL_URL}/${type}/${encodeURIComponent(id)}`, {
    headers: {
      ...doubanBaseHeaders(),
      referer: type === 'book' ? 'https://book.douban.com/' : 'https://movie.douban.com/'
    }
  })) as any
  const pic = data?.pic && typeof data.pic === 'object' ? data.pic : {}
  const rating = Number(data?.rating?.value)
  const count = Number(data?.rating?.count)
  return {
    type,
    title: String(data?.title ?? ''),
    originalTitle: String(data?.original_title ?? ''),
    year: String(data?.year ?? ''),
    rating: Number.isFinite(rating) ? rating : null,
    ratingCount: Number.isFinite(count) ? count : 0,
    coverUrl: normalizeDoubanCoverUrl(data?.cover_url ?? pic.large ?? pic.normal ?? ''),
    intro: String(data?.intro ?? '').trim(),
    genres: stringList(data?.genres),
    directors: namedList(data?.directors),
    actors: namedList(data?.actors),
    alternateTitles: stringList(data?.aka),
    countries: stringList(data?.countries),
    durations: stringList(data?.durations),
    episodesCount: Number.isFinite(Number(data?.episodes_count)) ? Number(data.episodes_count) : null,
    authors: stringList(data?.author),
    translators: stringList(data?.translator),
    publisher: scalar(data?.press).trim(),
    isbn: String(data?.isbn ?? ''),
    publishDate: scalar(data?.pubdate).trim()
  }
}

let currentProxy = ''
function applyProxy(proxy: string): void {
  const p = proxy.trim()
  if (p === currentProxy) return
  currentProxy = p
  setGlobalDispatcher(p ? new ProxyAgent(p) : new Agent())
}

interface FetchOpts {
  method?: string
  headers?: Record<string, string>
  body?: unknown
}

async function fetchJson(url: string, opts: FetchOpts = {}): Promise<unknown> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS)
  let resp: Response
  try {
    resp = await fetch(url, {
      method: opts.method ?? 'GET',
      headers: opts.headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: ctrl.signal
    })
  } catch (e) {
    throw new SearchNetworkError(String(e))
  } finally {
    clearTimeout(timer)
  }
  if (resp.status === 401) {
    let detail = ''
    try {
      const body = (await resp.json()) as { status_message?: string }
      detail = body.status_message ?? ''
    } catch {
      /* 忽略非 JSON 错误体 */
    }
    throw new SearchAuthError(detail ? `401 凭证无效：${detail}` : '401 凭证无效')
  }
  if (!resp.ok) throw new SearchNetworkError(`HTTP ${resp.status}`)
  return (await resp.json()) as unknown
}

async function fetchBytes(url: string, headers?: Record<string, string>): Promise<Buffer> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS)
  try {
    const resp = await fetch(url, { headers, signal: ctrl.signal })
    if (!resp.ok) throw new SearchNetworkError(`HTTP ${resp.status}`)
    const ab = await resp.arrayBuffer()
    return Buffer.from(ab)
  } catch (e) {
    throw new SearchNetworkError(String(e))
  } finally {
    clearTimeout(timer)
  }
}

// ================= TMDB =================

const TMDB = 'https://api.themoviedb.org/3'
const TMDB_IMG = 'https://image.tmdb.org/t/p/w500'

function tmdbCfg(): { token: string; authType: string } {
  return {
    token: prefs.get('tmdbApiToken', ''),
    authType: prefs.get('tmdbAuthType', 'bearer')
  }
}

async function tmdbGet(path: string, query: Record<string, string> = {}): Promise<any> {
  const { token, authType } = tmdbCfg()
  if (!token) throw new SearchAuthError('未配置 TMDB Token')
  const params = new URLSearchParams({ language: 'zh-CN', ...query })
  if (authType === 'apikey') params.set('api_key', token)
  const headers: Record<string, string> = { accept: 'application/json' }
  if (authType !== 'apikey') headers['Authorization'] = `Bearer ${token}`
  return fetchJson(`${TMDB}${path}?${params.toString()}`, { headers })
}

export async function tmdbTest(token: string, authType: string, proxy: string): Promise<string> {
  void authType
  const t = token.trim()
  applyProxy(proxy)
  // 与 App 端一致：无视选择，固定先 Bearer（v4 Read Access Token），401 再试 api_key（v3 Key）
  try {
    const p1 = new URLSearchParams({ language: 'zh-CN' })
    await fetchJson(`${TMDB}/authentication?${p1.toString()}`, {
      headers: { accept: 'application/json', Authorization: `Bearer ${t}` }
    })
    return 'bearer'
  } catch (e) {
    if (!(e instanceof SearchAuthError)) throw e
    const p2 = new URLSearchParams({ language: 'zh-CN', api_key: t })
    await fetchJson(`${TMDB}/authentication?${p2.toString()}`, {
      headers: { accept: 'application/json' }
    })
    return 'apikey'
  }
}

function mapTmdbItem(e: any): TmdbSearchItem {
  const isTv = (e.media_type ?? e._mediaType) === 'tv'
  return {
    id: e.id,
    mediaType: isTv ? 'tv' : 'movie',
    title: (isTv ? e.name : e.title) ?? '',
    originalTitle: (isTv ? e.original_name : e.original_title) ?? '',
    date: (isTv ? e.first_air_date : e.release_date) ?? null,
    overview: e.overview ?? '',
    posterUrl: e.poster_path ? TMDB_IMG + e.poster_path : null,
    rating: typeof e.vote_average === 'number' ? Math.round(e.vote_average * 10) / 10 : null
  }
}

export async function tmdbSearch(query: string, page: number): Promise<{
  results: TmdbSearchItem[]
  page: number
  totalPages: number
}> {
  applyProxy(prefs.get('tmdbProxy', ''))
  const data = await tmdbGet('/search/multi', {
    query,
    page: String(page),
    include_adult: 'false'
  })
  const results = (data.results ?? [])
    .filter((e: any) => e.media_type === 'movie' || e.media_type === 'tv')
    .map((e: any) => mapTmdbItem(e))
  return { results, page: data.page ?? page, totalPages: data.total_pages ?? 1 }
}

export async function tmdbDetail(id: number, mediaType: 'movie' | 'tv'): Promise<TmdbDetail> {
  applyProxy(prefs.get('tmdbProxy', ''))
  const data = await tmdbGet(`/${mediaType}/${id}`, {
    append_to_response: 'credits'
  })
  data._mediaType = mediaType
  const base = mapTmdbItem({ ...data, media_type: mediaType })
  const credits = data.credits ?? {}
  const directors =
    mediaType === 'movie'
      ? (credits.crew ?? [])
          .filter((c: any) => c.job === 'Director')
          .map((c: any) => c.name as string)
      : (data.created_by ?? []).map((c: any) => c.name as string)
  const actors = (credits.cast ?? []).slice(0, 10).map((c: any) => c.name as string)
  const genres = (data.genres ?? []).map((g: any) => g.name as string)
  const runtime =
    mediaType === 'movie'
      ? (data.runtime ?? 0)
      : Array.isArray(data.episode_run_time) && data.episode_run_time.length
        ? data.episode_run_time[0]
        : 0
  return {
    ...base,
    genres,
    directors,
    actors,
    runtime,
    tagline: data.tagline ?? '',
    status: data.status ?? ''
  }
}

// 拉取演职人员：cast=演员（含角色名），crew=主创（导演/编剧等）
export async function tmdbCredits(
  id: number,
  mediaType: 'movie' | 'tv'
): Promise<TmdbCredits> {
  applyProxy(prefs.get('tmdbProxy', ''))
  const data = await tmdbGet(`/${mediaType}/${id}/credits`)
  const cast: TmdbCastPerson[] = (data.cast ?? []).map((c: any) => ({
    tmdbId: c.id,
    name: c.name ?? '',
    character: c.character ? String(c.character) : null,
    job: null,
    profileUrl: c.profile_path ? TMDB_IMG + c.profile_path : null,
    order: typeof c.order === 'number' ? c.order : 9999
  }))
  const crew: TmdbCastPerson[] = (data.crew ?? [])
    .filter((c: any) => c.job === 'Director' || c.job === 'Screenplay' || c.job === 'Writer')
    .map((c: any) => ({
      tmdbId: c.id,
      name: c.name ?? '',
      character: null,
      job: c.job ?? null,
      profileUrl: c.profile_path ? TMDB_IMG + c.profile_path : null,
      order: typeof c.order === 'number' ? c.order : 9999
    }))
  return { cast, crew }
}

// 搜索人物（/search/person）
export async function tmdbPersonSearch(query: string): Promise<TmdbPersonSearchItem[]> {
  applyProxy(prefs.get('tmdbProxy', ''))
  const data = await tmdbGet('/search/person', { query, include_adult: 'false' })
  return (data.results ?? []).map((p: any) => {
    const knownFor = Array.isArray(p.known_for)
      ? p.known_for
          .map((w: any) => (w.media_type === 'tv' ? w.name : w.title) ?? '')
          .filter(Boolean)
          .slice(0, 3)
          .join('、')
      : ''
    return {
      id: p.id,
      name: p.name ?? '',
      profileUrl: p.profile_path ? TMDB_IMG + p.profile_path : null,
      knownFor
    }
  })
}

// 人物详情（/person/{id}），仅拉取并映射字段，头像由调用方下载
export async function tmdbPersonDetail(tmdbId: number): Promise<TmdbPersonInfo> {
  applyProxy(prefs.get('tmdbProxy', ''))
  const data = await tmdbGet(`/person/${tmdbId}`)
  const DEP: Record<string, string> = {
    Acting: '演员',
    Directing: '导演',
    Writing: '编剧',
    Production: '制片'
  }
  return {
    name: data.name ?? '',
    gender: data.gender === 1 ? 'female' : data.gender === 2 ? 'male' : data.gender === 3 ? 'other' : null,
    birthDate: data.birthday ?? null,
    birthPlace: data.place_of_birth ?? null,
    alternateNames: Array.isArray(data.also_known_as)
      ? data.also_known_as.map((s: unknown) => String(s).trim()).filter(Boolean)
      : [],
    occupation: data.known_for_department && DEP[data.known_for_department]
      ? [DEP[data.known_for_department]]
      : [],
    summary: data.biography ? String(data.biography) : null,
    photoPath: data.profile_path ? TMDB_IMG + data.profile_path : null
  }
}

// ================= Bangumi =================

const BGM = 'https://api.bgm.tv'

function bgmHeaders(): Record<string, string> {
  const token = prefs.get('bangumiAccessToken', '')
  return {
    accept: 'application/json',
    'User-Agent': UA,
    ...(token ? { Authorization: `Bearer ${token}` } : {})
  }
}

function flattenInfoboxValue(v: unknown): string {
  if (typeof v === 'string') return v.trim()
  if (Array.isArray(v)) {
    return v
      .map((x) => (x && typeof x === 'object' ? String((x as any).v ?? (x as any).k ?? '') : String(x)))
      .filter((t) => t.trim())
      .join('、')
  }
  return v == null ? '' : String(v)
}

function mapBgmItem(e: any): BgmSearchItem {
  return {
    id: e.id,
    type: e.type,
    title: e.name_cn || e.name || '',
    name: e.name ?? '',
    date: e.date ?? null,
    image: e.images?.common ?? e.images?.large ?? null,
    rating: e.rating?.score ? Number(e.rating.score) : null,
    summary: e.summary ?? '',
    tags: (e.tags ?? []).slice(0, 8).map((t: any) => t.name).filter(Boolean)
  }
}

export async function bgmTest(token: string, proxy: string): Promise<boolean> {
  applyProxy(proxy)
  await fetchJson(`${BGM}/v0/me`, {
    headers: { accept: 'application/json', 'User-Agent': UA, Authorization: `Bearer ${token}` }
  })
  return true
}

export async function bgmSearch(
  query: string,
  offset: number
): Promise<{ results: BgmSearchItem[]; total: number }> {
  applyProxy(prefs.get('bangumiProxy', ''))
  const params = new URLSearchParams({ limit: '30', offset: String(offset) })
  const data: any = await fetchJson(`${BGM}/v0/search/subjects?${params.toString()}`, {
    method: 'POST',
    headers: { ...bgmHeaders(), 'Content-Type': 'application/json' },
    body: { keyword: query, filter: { type: [1, 2, 4, 6] } }
  })
  return {
    results: (data.data ?? []).map(mapBgmItem),
    total: data.total ?? 0
  }
}

export async function bgmDetail(id: number): Promise<BgmDetail> {
  applyProxy(prefs.get('bangumiProxy', ''))
  const data: any = await fetchJson(`${BGM}/v0/subjects/${id}`, { headers: bgmHeaders() })
  const base = mapBgmItem(data)
  const infobox: BgmInfoboxItem[] = (data.infobox ?? []).map((e: any) => ({
    key: String(e.key ?? ''),
    value: flattenInfoboxValue(e.value)
  }))
  return {
    ...base,
    infobox,
    totalEps: data.total_episodes ?? data.eps ?? 0
  }
}

// ================= 远程图片下载 =================

export async function downloadRemoteImage(
  url: string,
  kind: 'tmdb' | 'bgm' | 'vip' | 'douban'
): Promise<Buffer> {
  const proxy =
    kind === 'tmdb'
      ? prefs.get('tmdbProxy', '')
      : kind === 'bgm'
        ? prefs.get('bangumiProxy', '')
        : kind === 'douban'
          ? prefs.get('doubanProxy', '')
          : ''
  applyProxy(proxy)
  const headers = isDoubanImageUrl(url)
    ? DOUBAN_IMAGE_HEADERS
    : { 'User-Agent': kind === 'bgm' ? UA : BROWSER_UA }
  let buf: Buffer
  try {
    buf = await fetchBytes(url, headers)
  } catch (error) {
    const stableUrl = isDoubanImageUrl(url) ? stableDoubanImageUrl(url) : null
    if (!stableUrl) throw error
    buf = await fetchBytes(stableUrl, DOUBAN_IMAGE_HEADERS)
  }
  if (buf.length > 10 * 1024 * 1024) throw new SearchNetworkError('图片过大')
  return buf
}

// ================= 增强搜索 Token（VIP 服务，与 Flutter ServerConfig 对齐） =================
const VIP_BASE_URL = 'http://vipapi.mooknote.iletter.top'
const APP_BASE_URL = 'http://api.mooknote.iletter.top'

// 获取 Token 说明文档（Markdown），与 Flutter LegalPage(slug: token_doc) 对齐
export async function fetchTokenDoc(): Promise<string> {
  applyProxy('')
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 15000)
  try {
    const resp = await fetch(`${APP_BASE_URL}/api/pages/token_doc`, {
      signal: ctrl.signal
    })
    if (!resp.ok) throw new Error(`服务返回 ${resp.status}`)
    const data = (await resp.json()) as { content?: string }
    return data.content ?? ''
  } finally {
    clearTimeout(timer)
  }
}

export interface VipTokenResult {
  valid: boolean
  message: string
}

export interface VipSearchItem {
  id: string
  title: string
  cover: string
  subtitle: string
  extra: string
  remark?: string
  blurb?: string
  raw: Record<string, unknown>
}

export interface VipSearchResult {
  results: VipSearchItem[]
  page: number
  totalPages: number
}

export interface VipPlaySource {
  name: string
  episodes: Array<{ name: string; url: string }>
}

export async function vipMoviePlayInfo(vodId: string): Promise<{
  title: string
  info: PlayerOnlineInfo
  sources: VipPlaySource[]
}> {
  applyProxy('')
  const token = prefs.get('movieSearchToken', '')
  if (!token) throw new SearchAuthError('未配置增强搜索 Token')
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 15000)
  try {
    const resp = await fetch(
      `${VIP_BASE_URL}/api/movie/detail/plus?vodId=${encodeURIComponent(vodId)}&token=${encodeURIComponent(token)}`,
      { signal: ctrl.signal }
    )
    const payload = (await resp.json()) as { code?: number; msg?: string; data?: Record<string, unknown> }
    if (payload.code !== 0 || !payload.data) {
      throw new SearchNetworkError(payload.msg || '无法获取播放信息')
    }
    const data = payload.data
    const str = (k: string): string =>
      typeof data[k] === 'string' ? (data[k] as string) : ''
    const names = String(data['vod_play_from'] ?? '').split('$$$')
    const groups = String(data['vod_play_url'] ?? '').split('$$$')
    const sources: VipPlaySource[] = names.map((name, index) => ({
      name: name.trim() || `线路 ${index + 1}`,
      episodes: (groups[index] ?? '')
        .split('#')
        .map((item) => {
          const split = item.indexOf('$')
          return split < 0
            ? { name: '', url: '' }
            : { name: item.slice(0, split).trim(), url: item.slice(split + 1).trim() }
        })
        .filter((item) => item.name && /^https?:\/\//i.test(item.url))
    })).filter((source) => source.episodes.length > 0)
    return {
      title: String(data['vod_name'] ?? ''),
      info: {
        cover: normalizeVipCover(data['vod_pic']),
        year: str('vod_year'),
        area: str('vod_area'),
        className: str('vod_class'),
        director: str('vod_director'),
        actor: str('vod_actor'),
        remark: str('vod_remarks'),
        pubdate: str('vod_pubdate'),
        duration: str('vod_duration'),
        rating: str('vod_score'),
        intro: (str('vod_content') || str('vod_blurb')).replace(/<[^>]*>/g, '').trim()
      },
      sources
    }
  } finally {
    clearTimeout(timer)
  }
}

function normalizeVipCover(p: unknown): string {
  const s = typeof p === 'string' ? p.trim() : ''
  if (!s) return ''
  if (/^https?:\/\//i.test(s)) return s
  // 书籍封面可能是相对路径，拼接 mk_book 前缀（与 Flutter 一致）
  return `${VIP_BASE_URL}/mk_book/${s.replace(/^\/+/, '')}`
}

// 增强搜索：kind=movie 影视 / book 书籍，直连（与 token 校验一致，不走代理）
export async function vipSearch(
  kind: 'movie' | 'book',
  keyword: string,
  page: number
): Promise<VipSearchResult> {
  applyProxy('')
  const token = prefs.get(kind === 'movie' ? 'movieSearchToken' : 'bookSearchToken', '')
  if (!token) throw new SearchAuthError('未配置增强搜索 Token')
  const q = encodeURIComponent(keyword)
  const url =
    kind === 'movie'
      ? `${VIP_BASE_URL}/api/movie/list?movieName=${q}&token=${encodeURIComponent(
          token
        )}&page=${page}`
      : `${VIP_BASE_URL}/api/book/search?keyword=${q}&token=${encodeURIComponent(token)}`

  const ctrl = new AbortController()
  // 书籍后端逐源请求并最多重试两次，最坏约 24 秒；与 App 端一致留 30 秒
  const timer = setTimeout(() => ctrl.abort(), kind === 'book' ? 30000 : 20000)
  let payload: { code?: number; msg?: string; data?: any }
  try {
    const resp = await fetch(url, { signal: ctrl.signal })
    payload = (await resp.json()) as typeof payload
  } catch (e) {
    throw new SearchNetworkError(String(e))
  } finally {
    clearTimeout(timer)
  }

  if (payload.code !== 0) {
    const msg = payload.msg || `服务返回 code=${payload.code ?? '?'}`
    if (/token|过期|401|403/i.test(msg)) throw new SearchAuthError(msg)
    throw new SearchNetworkError(msg)
  }

  const data = payload.data ?? {}
  const rawList = kind === 'movie' ? data.list : data.items
  const list: unknown[] = Array.isArray(rawList) ? rawList : []
  const results: VipSearchItem[] = list.map((it) => {
    const o = (it ?? {}) as Record<string, unknown>
    if (kind === 'movie') {
      const str = (k: string) => (typeof o[k] === 'string' ? (o[k] as string) : '')
      return {
        id: String(o['vod_id'] ?? ''),
        title: str('vod_name'),
        cover: normalizeVipCover(o['vod_pic']),
        subtitle: [str('vod_year'), str('vod_area'), str('type_name')].filter(Boolean).join(' · '),
        extra: str('vod_director') || str('vod_class'),
        remark: str('vod_remarks'),
        blurb: str('vod_blurb'),
        raw: o
      }
    }
    const str = (k: string) => (typeof o[k] === 'string' ? (o[k] as string) : '')
    return {
      id: String(o['id'] ?? ''),
      title: str('title'),
      cover: normalizeVipCover(o['cover']),
      subtitle: str('author'),
      extra: str('source'),
      raw: o
    }
  })

  const resultPage = kind === 'movie' ? Number(data.page) || page : 1
  const totalPages = kind === 'movie' ? Math.max(1, Number(data.pagecount) || 1) : 1
  return { results, page: resultPage, totalPages }
}

// 校验增强搜索 Token；type 为影视 movie / 书籍 book。网络失败或 code 非 0 均视为无效
export async function vipTokenCheck(token: string, type: 'movie' | 'book'): Promise<VipTokenResult> {
  applyProxy('')
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 8000)
  try {
    const resp = await fetch(
      `${VIP_BASE_URL}/api/token/check?token=${encodeURIComponent(token)}&type=${type}`,
      { signal: ctrl.signal }
    )
    if (!resp.ok) return { valid: false, message: `服务返回 ${resp.status}` }
    const data = (await resp.json()) as {
      code?: number
      data?: { valid?: boolean; messageString?: string }
    }
    if (data.code === 0 && data.data?.valid === true) {
      return { valid: true, message: data.data.messageString ?? 'Token 有效' }
    }
    return { valid: false, message: data.data?.messageString ?? 'Token 无效' }
  } catch {
    return { valid: false, message: '验证失败（网络错误）' }
  } finally {
    clearTimeout(timer)
  }
}
