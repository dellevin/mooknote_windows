import { contextBridge, ipcRenderer } from 'electron'
import { randomUUID } from 'node:crypto'
import type {
  Movie,
  MovieInput,
  Book,
  BookInput,
  Game,
  GameInput,
  Review,
  ReviewInput,
  ReviewKind,
  MediaImage,
  BookExcerpt,
  ProgressEntry,
  ProgressKind,
  GameCompletion,
  Person,
  PersonInput,
  PersonLink,
  PersonLinkWithPerson,
  PersonWork,
  MediaKind,
  Character,
  CharacterInput,
  CharacterKind,
  Playlist,
  PlaylistInput,
  PlaylistItemView,
  PlaylistType,
  Note,
  NoteInput,
  CustomModule,
  CustomModuleInput,
  CustomModuleDesign,
  CustomModuleDesignInput,
  CustomModuleItem,
  CustomModuleItemInput,
  StatsOverview,
  CalendarEntry,
  GalleryImage,
  HomeStats,
  HomeTimelineItem,
  HomeTimelineKind,
  HomeTimelinePage,
  TmdbSearchItem,
  TmdbDetail,
  TmdbCastEntry,
  TmdbPersonSearchItem,
  TmdbPersonInfo,
  BgmSearchItem,
  BgmDetail,
  DoubanSearchItem,
  DoubanDetail,
  DoubanMediaType,
  WebDavConfig,
  RestoreOutcome,
  SyncOutcome,
  Tag,
  TagType,
  TagDeleteMode,
  IncSyncResult,
  IncSyncProgress,
  OcrLine,
  EngineScanResult,
  PickedColor,
  ReaderBook,
  ReaderFont,
  ReaderAnnotation,
  ReaderCategory,
  LanSyncStatus,
  LanSyncOutcome,
  PlayerBatchLinkResult,
  PlayerEpisodeLink,
  PlayerFavorite,
  PlayerLibraryInput,
  PlayerMediaItem,
  PlayerOnlineDetail,
  PlayerVodHistory,
  PlayerWatchRecord
} from '../shared/types'

interface MediaQuery {
  status?: string
  category?: string
  keyword?: string
  sortMode?: number
  limit?: number
  offset?: number
  includeDeleted?: boolean
}

function crud<T, I>(prefix: string) {
  return {
    list: (q: MediaQuery = {}): Promise<T[]> => ipcRenderer.invoke(`${prefix}:list`, q),
    get: (id: string): Promise<T | null> => ipcRenderer.invoke(`${prefix}:get`, id),
    counts: (filters?: Pick<MediaQuery, 'category' | 'keyword'>): Promise<Record<string, number>> =>
      ipcRenderer.invoke(`${prefix}:counts`, filters),
    create: (input: I): Promise<T> => ipcRenderer.invoke(`${prefix}:create`, input),
    update: (input: I): Promise<T> => ipcRenderer.invoke(`${prefix}:update`, input),
    softDelete: (id: string): Promise<boolean> =>
      ipcRenderer.invoke(`${prefix}:delete`, id),
    restore: (id: string): Promise<boolean> =>
      ipcRenderer.invoke(`${prefix}:restore`, id),
    purge: (id: string): Promise<boolean> => ipcRenderer.invoke(`${prefix}:purge`, id),
    newId: (): Promise<string> => ipcRenderer.invoke(`${prefix}:new-id`)
  }
}

const api = {
  appInfo: () => ipcRenderer.invoke('app:info'),
  db: {
    tables: (): Promise<string[]> => ipcRenderer.invoke('db:tables'),
    count: (table: string): Promise<number> => ipcRenderer.invoke('db:count', table),
    rows: (
      table: string,
      limit?: number,
      offset?: number,
      search?: { column: string; keyword: string }
    ): Promise<{
      columns: string[]
      primaryKeys: string[]
      columnInfo: {
        name: string
        type: string
        notNull: boolean
        defaultValue: string | null
        pk: number
      }[]
      rows: Record<string, unknown>[]
      total: number
    }> => ipcRenderer.invoke('db:rows', table, limit, offset, search),
    insert: (
      table: string,
      values: Record<string, string | null>
    ): Promise<number> => ipcRenderer.invoke('db:insert', table, values),
    deleteRow: (
      table: string,
      pk: { name: string; value: unknown }[]
    ): Promise<number> => ipcRenderer.invoke('db:delete-row', table, pk),
    updateCell: (
      table: string,
      column: string,
      value: unknown,
      pk: { name: string; value: unknown }[]
    ): Promise<number> => ipcRenderer.invoke('db:update-cell', table, column, value, pk),
    exec: (
      sql: string
    ): Promise<{ columns: string[]; rows: Record<string, unknown>[]; changes: number }> =>
      ipcRenderer.invoke('db:exec', sql)
  },
  prefs: {
    all: (): Promise<Record<string, unknown>> => ipcRenderer.invoke('prefs:all'),
    get: <T>(key: string, fallback?: T): Promise<T> =>
      ipcRenderer.invoke('prefs:get', key, fallback),
    set: (key: string, value: unknown): Promise<boolean> =>
      ipcRenderer.invoke('prefs:set', key, value),
    onUiChanged: (cb: (key: string, value: unknown) => void): (() => void) => {
      const listener = (_e: unknown, key: unknown, value: unknown): void =>
        cb(String(key), value)
      ipcRenderer.on('ui:changed', listener)
      return () => ipcRenderer.removeListener('ui:changed', listener)
    }
  },
  movie: {
    ...crud<Movie, MovieInput>('movie'),
    metadata: (): Promise<{
      directors: string[]
      writers: string[]
      actors: string[]
      genres: string[]
    }> => ipcRenderer.invoke('movie:metadata'),
    pickCover: (entityId: string, sub?: string): Promise<string | null> =>
      ipcRenderer.invoke('movie:pick-poster', entityId, sub)
  },
  book: {
    ...crud<Book, BookInput>('book'),
    metadata: (): Promise<{
      authors: string[]
      translators: string[]
      genres: string[]
      publishers: string[]
    }> => ipcRenderer.invoke('book:metadata'),
    pickCover: (entityId: string, sub?: string): Promise<string | null> =>
      ipcRenderer.invoke('book:pick-cover', entityId, sub)
  },
  game: {
    ...crud<Game, GameInput>('game'),
    metadata: (): Promise<{
      platforms: string[]
      genres: string[]
      developer: string[]
    }> => ipcRenderer.invoke('game:metadata'),
    pickCover: (entityId: string, sub?: string): Promise<string | null> =>
      ipcRenderer.invoke('game:pick-cover', entityId, sub)
  },
  // 子模块
  review: {
    list: (kind: ReviewKind, parentId: string): Promise<Review[]> =>
      ipcRenderer.invoke('review:list', kind, parentId),
    save: (kind: ReviewKind, input: ReviewInput, isNew: boolean): Promise<boolean> =>
      ipcRenderer.invoke('review:save', kind, input, isNew),
    remove: (kind: ReviewKind, id: string): Promise<boolean> =>
      ipcRenderer.invoke('review:delete', kind, id),
    newId: (): Promise<string> => ipcRenderer.invoke('review:new-id'),
    pickImages: (reviewId: string): Promise<string[]> =>
      ipcRenderer.invoke('review:pick-images', reviewId)
  },
  imageCollection: {
    list: (kind: 'poster' | 'screenshot', parentId: string): Promise<MediaImage[]> =>
      ipcRenderer.invoke('image-collection:list', kind, parentId),
    add: (
      kind: 'poster' | 'screenshot',
      parentId: string,
      sub?: string
    ): Promise<MediaImage[]> =>
      ipcRenderer.invoke('image-collection:add', kind, parentId, sub),
    remove: (kind: 'poster' | 'screenshot', id: string): Promise<boolean> =>
      ipcRenderer.invoke('image-collection:remove', kind, id)
  },
  excerpt: {
    list: (bookId: string): Promise<BookExcerpt[]> =>
      ipcRenderer.invoke('excerpt:list', bookId),
    save: (e: BookExcerpt & { isNew: boolean }): Promise<boolean> =>
      ipcRenderer.invoke('excerpt:save', e),
    remove: (id: string): Promise<boolean> => ipcRenderer.invoke('excerpt:delete', id)
  },
  progress: {
    list: (kind: ProgressKind, parentId: string): Promise<ProgressEntry[]> =>
      ipcRenderer.invoke('progress:list', kind, parentId),
    save: (kind: ProgressKind, e: ProgressEntry, isNew: boolean): Promise<boolean> =>
      ipcRenderer.invoke('progress:save', kind, e, isNew),
    toggle: (kind: ProgressKind, id: string, done: boolean): Promise<boolean> =>
      ipcRenderer.invoke('progress:toggle', kind, id, done),
    remove: (kind: ProgressKind, id: string): Promise<boolean> =>
      ipcRenderer.invoke('progress:delete', kind, id),
    batchGenerate: (
      kind: ProgressKind,
      parentId: string,
      startNo: number,
      count: number
    ): Promise<number> =>
      ipcRenderer.invoke('progress:batch-generate', kind, parentId, startNo, count),
    newId: (): Promise<string> => ipcRenderer.invoke('progress:new-id'),
    pickImages: (kind: ProgressKind, parentId: string): Promise<string[]> =>
      ipcRenderer.invoke('progress:pick-images', kind, parentId)
  },
  completion: {
    list: (gameId: string): Promise<GameCompletion[]> =>
      ipcRenderer.invoke('completion:list', gameId),
    add: (c: GameCompletion): Promise<boolean> =>
      ipcRenderer.invoke('completion:add', c),
    remove: (id: string): Promise<boolean> =>
      ipcRenderer.invoke('completion:delete', id)
  },
  // 人物
  person: {
    list: (
      keyword?: string,
      includeDeleted?: boolean,
      sort?: 'updated' | 'created' | 'name' | 'birth'
    ): Promise<Person[]> => ipcRenderer.invoke('person:list', keyword, includeDeleted, sort),
    get: (id: string): Promise<Person | null> => ipcRenderer.invoke('person:get', id),
    names: (): Promise<string[]> => ipcRenderer.invoke('person:names'),
    create: (input: PersonInput): Promise<Person> =>
      ipcRenderer.invoke('person:create', input),
    update: (input: PersonInput): Promise<Person> =>
      ipcRenderer.invoke('person:update', input),
    softDelete: (id: string): Promise<boolean> => ipcRenderer.invoke('person:delete', id),
    restore: (id: string): Promise<boolean> => ipcRenderer.invoke('person:restore', id),
    purge: (id: string): Promise<boolean> => ipcRenderer.invoke('person:purge', id),
    newId: (): Promise<string> => ipcRenderer.invoke('person:new-id'),
    pickPhoto: (personId: string): Promise<string | null> =>
      ipcRenderer.invoke('person:pick-photo', personId),
    tmdbCastPreview: (
      tmdbId: number,
      mediaType: 'movie' | 'tv'
    ): Promise<TmdbCastEntry[]> =>
      ipcRenderer.invoke('person:tmdb-cast-preview', tmdbId, mediaType),
    importTmdbCast: (
      movieId: string,
      entries: TmdbCastEntry[],
      picks: Record<string, string>
    ): Promise<{ created: number; linked: number; skipped: number }> =>
      ipcRenderer.invoke('person:import-tmdb-cast', movieId, entries, picks),
    tmdbSearchPeople: (query: string): Promise<TmdbPersonSearchItem[]> =>
      ipcRenderer.invoke('person:tmdb-search-people', query),
    tmdbFetchPerson: (tmdbId: number, localPersonId: string): Promise<TmdbPersonInfo> =>
      ipcRenderer.invoke('person:tmdb-fetch-person', tmdbId, localPersonId)
  },
  personLink: {
    byWork: (kind: MediaKind, workId: string): Promise<PersonLinkWithPerson[]> =>
      ipcRenderer.invoke('person-link:by-work', kind, workId),
    works: (personId: string): Promise<PersonWork[]> =>
      ipcRenderer.invoke('person-link:works', personId),
    replace: (kind: MediaKind, workId: string, links: PersonLink[]): Promise<boolean> =>
      ipcRenderer.invoke('person-link:replace', kind, workId, links)
  },
  character: {
    list: (kind: CharacterKind, parentId: string): Promise<Character[]> =>
      ipcRenderer.invoke('character:list', kind, parentId),
    save: (kind: CharacterKind, input: CharacterInput, isNew: boolean): Promise<boolean> =>
      ipcRenderer.invoke('character:save', kind, input, isNew),
    remove: (kind: CharacterKind, id: string): Promise<boolean> =>
      ipcRenderer.invoke('character:delete', kind, id),
    newId: (): Promise<string> => ipcRenderer.invoke('character:new-id'),
    pickImage: (characterId: string): Promise<string | null> =>
      ipcRenderer.invoke('character:pick-image', characterId),
    importTmdb: (
      movieId: string,
      tmdbId: number,
      mediaType: 'movie' | 'tv'
    ): Promise<{ created: number; skipped: number }> =>
      ipcRenderer.invoke('character:import-tmdb', movieId, tmdbId, mediaType)
  },
  // 片单
  playlist: {
    list: (includeDeleted?: boolean): Promise<Playlist[]> =>
      ipcRenderer.invoke('playlist:list', includeDeleted),
    get: (id: string): Promise<Playlist | null> => ipcRenderer.invoke('playlist:get', id),
    create: (input: PlaylistInput): Promise<Playlist> =>
      ipcRenderer.invoke('playlist:create', input),
    update: (input: PlaylistInput): Promise<Playlist> =>
      ipcRenderer.invoke('playlist:update', input),
    softDelete: (id: string): Promise<boolean> => ipcRenderer.invoke('playlist:delete', id),
    restore: (id: string): Promise<boolean> => ipcRenderer.invoke('playlist:restore', id),
    purge: (id: string): Promise<boolean> => ipcRenderer.invoke('playlist:purge', id),
    newId: (): Promise<string> => ipcRenderer.invoke('playlist:new-id'),
    items: (id: string): Promise<PlaylistItemView[]> =>
      ipcRenderer.invoke('playlist:items', id),
    addItem: (playlistId: string, itemId: string): Promise<boolean> =>
      ipcRenderer.invoke('playlist:add-item', playlistId, itemId),
    removeItem: (playlistId: string, itemRowId: string): Promise<boolean> =>
      ipcRenderer.invoke('playlist:remove-item', playlistId, itemRowId)
  },
  // 笔记
  note: {
    list: (q?: {
      keyword?: string
      tag?: string
      sortMode?: number
      includeDeleted?: boolean
      limit?: number
      offset?: number
    }): Promise<Note[]> => ipcRenderer.invoke('note:list', q),
    get: (id: string): Promise<Note | null> => ipcRenderer.invoke('note:get', id),
    tags: (): Promise<string[]> => ipcRenderer.invoke('note:tags'),
    create: (input: NoteInput): Promise<Note> => ipcRenderer.invoke('note:create', input),
    update: (input: NoteInput): Promise<Note> => ipcRenderer.invoke('note:update', input),
    softDelete: (id: string): Promise<boolean> => ipcRenderer.invoke('note:delete', id),
    restore: (id: string): Promise<boolean> => ipcRenderer.invoke('note:restore', id),
    purge: (id: string): Promise<boolean> => ipcRenderer.invoke('note:purge', id),
    togglePin: (id: string, pinned: boolean): Promise<boolean> =>
      ipcRenderer.invoke('note:toggle-pin', id, pinned),
    newId: (): Promise<string> => ipcRenderer.invoke('note:new-id'),
    pickImages: (noteId: string): Promise<string[]> =>
      ipcRenderer.invoke('note:pick-images', noteId)
  },
  // 自定义模块
  customModule: {
    list: (includeDeleted?: boolean): Promise<CustomModule[]> =>
      ipcRenderer.invoke('cm:list', includeDeleted),
    get: (id: string): Promise<CustomModule | null> => ipcRenderer.invoke('cm:get', id),
    create: (input: CustomModuleInput): Promise<CustomModule> =>
      ipcRenderer.invoke('cm:create', input),
    update: (input: CustomModuleInput): Promise<CustomModule> =>
      ipcRenderer.invoke('cm:update', input),
    setEnabled: (id: string, enabled: boolean): Promise<boolean> =>
      ipcRenderer.invoke('cm:set-enabled', id, enabled),
    softDelete: (id: string): Promise<boolean> => ipcRenderer.invoke('cm:delete', id),
    newId: (): Promise<string> => ipcRenderer.invoke('cm:new-id'),
    nextSort: (): Promise<number> => ipcRenderer.invoke('cm:next-sort')
  },
  customDesign: {
    list: (moduleId: string): Promise<CustomModuleDesign[]> =>
      ipcRenderer.invoke('cm-design:list', moduleId),
    get: (id: string): Promise<CustomModuleDesign | null> =>
      ipcRenderer.invoke('cm-design:get', id),
    active: (moduleId: string): Promise<CustomModuleDesign | null> =>
      ipcRenderer.invoke('cm-design:active', moduleId),
    save: (input: CustomModuleDesignInput, isNew: boolean): Promise<CustomModuleDesign> =>
      ipcRenderer.invoke('cm-design:save', input, isNew),
    setActive: (moduleId: string, designId: string): Promise<boolean> =>
      ipcRenderer.invoke('cm-design:set-active', moduleId, designId),
    softDelete: (moduleId: string, designId: string): Promise<boolean> =>
      ipcRenderer.invoke('cm-design:delete', moduleId, designId),
    newId: (): Promise<string> => ipcRenderer.invoke('cm-design:new-id')
  },
  customItem: {
    list: (moduleId: string): Promise<CustomModuleItem[]> =>
      ipcRenderer.invoke('cm-item:list', moduleId),
    deleted: (): Promise<CustomModuleItem[]> => ipcRenderer.invoke('cm-item:deleted'),
    get: (id: string): Promise<CustomModuleItem | null> => ipcRenderer.invoke('cm-item:get', id),
    count: (moduleId: string): Promise<number> => ipcRenderer.invoke('cm-item:count', moduleId),
    search: (moduleId: string, keyword: string): Promise<CustomModuleItem[]> =>
      ipcRenderer.invoke('cm-item:search', moduleId, keyword),
    create: (input: CustomModuleItemInput): Promise<CustomModuleItem> =>
      ipcRenderer.invoke('cm-item:create', input),
    update: (input: CustomModuleItemInput): Promise<CustomModuleItem> =>
      ipcRenderer.invoke('cm-item:update', input),
    softDelete: (id: string): Promise<boolean> => ipcRenderer.invoke('cm-item:delete', id),
    restore: (id: string): Promise<boolean> => ipcRenderer.invoke('cm-item:restore', id),
    purge: (id: string): Promise<boolean> => ipcRenderer.invoke('cm-item:purge', id),
    newId: (): Promise<string> => ipcRenderer.invoke('cm-item:new-id'),
    pickPoster: (moduleId: string, itemId: string): Promise<string | null> =>
      ipcRenderer.invoke('cm-item:pick-poster', moduleId, itemId),
    pickImages: (moduleId: string, itemId: string): Promise<string[]> =>
      ipcRenderer.invoke('cm-item:pick-images', moduleId, itemId)
  },
  stats: {
    overview: (): Promise<StatsOverview> => ipcRenderer.invoke('stats:overview'),
    calendar: (mode: 0 | 1): Promise<CalendarEntry[]> =>
      ipcRenderer.invoke('stats:calendar', mode),
    gallery: (): Promise<GalleryImage[]> => ipcRenderer.invoke('stats:gallery'),
    home: (): Promise<HomeStats> => ipcRenderer.invoke('stats:home'),
    randomMedia: (): Promise<HomeTimelineItem | null> =>
      ipcRenderer.invoke('stats:random-media'),
    timeline: (
      offset = 0,
      limit = 50,
      kinds?: HomeTimelineKind[]
    ): Promise<HomeTimelinePage> => ipcRenderer.invoke('stats:timeline', offset, limit, kinds),
    dayItems: (
      day: string
    ): Promise<{ kind: string; id: string; title: string; cover: string | null }[]> =>
      ipcRenderer.invoke('stats:day-items', day)
  },
  excel: {
    export: (kind: 'movie' | 'book' | 'game'): Promise<string | null> =>
      ipcRenderer.invoke('export:excel', kind)
  },
  shell: {
    openPath: (p: string): Promise<boolean> => ipcRenderer.invoke('shell:open-path', p)
  },
  image: {
    saveAs: (src: string, suggestedName?: string): Promise<boolean> =>
      ipcRenderer.invoke('image:save-as', src, suggestedName)
  },
  profile: {
    pickAvatar: (): Promise<string | null> =>
      ipcRenderer.invoke('profile:pick-avatar')
  },
  search: {
    tmdbTest: (token: string, authType: string, proxy: string): Promise<string> =>
      ipcRenderer.invoke('search:tmdb-test', token, authType, proxy),
    bgmTest: (token: string, proxy: string): Promise<boolean> =>
      ipcRenderer.invoke('search:bgm-test', token, proxy),
    doubanLogin: (): Promise<string | null> =>
      ipcRenderer.invoke('search:douban-login'),
    doubanClearSession: (): Promise<void> =>
      ipcRenderer.invoke('search:douban-clear-session'),
    doubanTest: (cookies: string, proxy: string): Promise<boolean> =>
      ipcRenderer.invoke('search:douban-test', cookies, proxy),
    doubanSearch: (
      segment: 'mix' | 'book' | 'movie',
      query: string,
      start: number
    ): Promise<{ results: DoubanSearchItem[]; total: number; start: number }> =>
      ipcRenderer.invoke('search:douban-search', segment, query, start),
    doubanDetail: (type: DoubanMediaType, id: string): Promise<DoubanDetail> =>
      ipcRenderer.invoke('search:douban-detail', type, id),
    doubanImage: (url: string): Promise<string | null> =>
      ipcRenderer.invoke('search:douban-image', url),
    tmdbSearch: (
      query: string,
      page: number
    ): Promise<{ results: TmdbSearchItem[]; page: number; totalPages: number }> =>
      ipcRenderer.invoke('search:tmdb-search', query, page),
    tmdbDetail: (id: number, mediaType: 'movie' | 'tv'): Promise<TmdbDetail> =>
      ipcRenderer.invoke('search:tmdb-detail', id, mediaType),
    bgmSearch: (
      query: string,
      offset: number
    ): Promise<{ results: BgmSearchItem[]; total: number }> =>
      ipcRenderer.invoke('search:bgm-search', query, offset),
    bgmDetail: (id: number): Promise<BgmDetail> =>
      ipcRenderer.invoke('search:bgm-detail', id),
    downloadImage: (
      url: string,
      source: 'tmdb' | 'bgm' | 'vip' | 'douban',
      category: 'movies' | 'books' | 'games',
      entityId: string
    ): Promise<string | null> =>
      ipcRenderer.invoke('search:download-image', url, source, category, entityId),
    vipTokenCheck: (
      token: string,
      type: 'movie' | 'book'
    ): Promise<{ valid: boolean; message: string }> =>
      ipcRenderer.invoke('search:vip-token-check', token, type),
    vipSearch: (
      kind: 'movie' | 'book',
      query: string,
      page: number
    ): Promise<{
      results: {
        id: string
        title: string
        cover: string
        subtitle: string
        extra: string
        raw: Record<string, unknown>
      }[]
      page: number
      totalPages: number
    }> => ipcRenderer.invoke('search:vip-search', kind, query, page),
    tokenDoc: (): Promise<string> => ipcRenderer.invoke('search:token-doc')
  },
  backup: {
    export: (): Promise<{ path: string; imageCount: number } | null> =>
      ipcRenderer.invoke('backup:export'),
    import: (): Promise<RestoreOutcome | null> => ipcRenderer.invoke('backup:import')
  },
  lanSync: {
    status: (): Promise<LanSyncStatus> => ipcRenderer.invoke('lan-sync:status'),
    setEnabled: (enabled: boolean): Promise<LanSyncStatus> =>
      ipcRenderer.invoke('lan-sync:set-enabled', enabled),
    pair: (peerId: string): Promise<{ success: boolean; message: string }> =>
      ipcRenderer.invoke('lan-sync:pair', peerId),
    forget: (peerId: string): Promise<LanSyncStatus> =>
      ipcRenderer.invoke('lan-sync:forget', peerId),
    sync: (peerId: string): Promise<LanSyncOutcome> =>
      ipcRenderer.invoke('lan-sync:sync', peerId),
    useLocal: (peerId: string): Promise<LanSyncOutcome> =>
      ipcRenderer.invoke('lan-sync:use-local', peerId),
    usePeer: (peerId: string): Promise<LanSyncOutcome> =>
      ipcRenderer.invoke('lan-sync:use-peer', peerId),
    onStatus: (cb: (status: LanSyncStatus) => void): (() => void) => {
      const listener = (_e: unknown, status: LanSyncStatus): void => cb(status)
      ipcRenderer.on('lan-sync:status', listener)
      return () => ipcRenderer.removeListener('lan-sync:status', listener)
    },
    onDataChanged: (cb: () => void): (() => void) => {
      const listener = (): void => cb()
      ipcRenderer.on('lan-sync:data-changed', listener)
      return () => ipcRenderer.removeListener('lan-sync:data-changed', listener)
    }
  },
  webdav: {
    getConfig: (): Promise<WebDavConfig | null> => ipcRenderer.invoke('webdav:get-config'),
    saveConfig: (cfg: WebDavConfig): Promise<boolean> =>
      ipcRenderer.invoke('webdav:save-config', cfg),
    clearConfig: (): Promise<boolean> => ipcRenderer.invoke('webdav:clear-config'),
    test: (cfg: WebDavConfig): Promise<{ success: boolean; message: string }> =>
      ipcRenderer.invoke('webdav:test', cfg),
    upload: (): Promise<SyncOutcome> => ipcRenderer.invoke('webdav:upload'),
    download: (): Promise<SyncOutcome> => ipcRenderer.invoke('webdav:download'),
    onDownloadProgress: (
      cb: (p: { received: number; total: number; percent: number }) => void
    ): (() => void) => {
      const listener = (
        _e: unknown,
        p: { received: number; total: number; percent: number }
      ): void => cb(p)
      ipcRenderer.on('webdav:download-progress', listener)
      return () => ipcRenderer.removeListener('webdav:download-progress', listener)
    },
    onUploadProgress: (
      cb: (p: { received: number; total: number; percent: number; stage: string }) => void
    ): (() => void) => {
      const listener = (
        _e: unknown,
        p: { received: number; total: number; percent: number; stage: string }
      ): void => cb(p)
      ipcRenderer.on('webdav:upload-progress', listener)
      return () => ipcRenderer.removeListener('webdav:upload-progress', listener)
    },
    lastSync: (): Promise<string> => ipcRenderer.invoke('webdav:last-sync')
  },
  incSync: {
    upload: (): Promise<IncSyncResult> => ipcRenderer.invoke('inc-sync:upload'),
    download: (): Promise<IncSyncResult> => ipcRenderer.invoke('inc-sync:download'),
    restore: (): Promise<IncSyncResult> => ipcRenderer.invoke('inc-sync:restore'),
    forcePush: (): Promise<IncSyncResult> => ipcRenderer.invoke('inc-sync:force-push'),
    info: (
      fetchRemoteVersion?: boolean
    ): Promise<{ lastSync: string; manifestVersion: number | null }> =>
      ipcRenderer.invoke('inc-sync:info', fetchRemoteVersion),
    onProgress: (cb: (p: IncSyncProgress) => void): (() => void) => {
      const listener = (_e: unknown, p: IncSyncProgress): void => cb(p)
      ipcRenderer.on('inc-sync:progress', listener)
      return () => ipcRenderer.removeListener('inc-sync:progress', listener)
    }
  },
  tag: {
    list: (type?: TagType): Promise<Tag[]> => ipcRenderer.invoke('tag:list', type),
    add: (type: TagType, name: string): Promise<Tag> =>
      ipcRenderer.invoke('tag:add', type, name),
    rename: (id: string, name: string): Promise<boolean> =>
      ipcRenderer.invoke('tag:rename', id, name),
    toggleHidden: (id: string): Promise<boolean> =>
      ipcRenderer.invoke('tag:toggle-hidden', id),
    move: (id: string, parentId: string, beforeId: string | null): Promise<boolean> =>
      ipcRenderer.invoke('tag:move', id, parentId, beforeId),
    setOrder: (id: string, order: number): Promise<boolean> =>
      ipcRenderer.invoke('tag:set-order', id, order),
    remove: (id: string, mode: TagDeleteMode, replacementName?: string): Promise<boolean> =>
      ipcRenderer.invoke('tag:remove', id, mode, replacementName),
    sync: (): Promise<number> => ipcRenderer.invoke('tag:sync'),
    usage: (type: TagType): Promise<Record<string, number>> =>
      ipcRenderer.invoke('tag:usage', type)
  },
  // 桌面悬浮球（独立置顶窗口）
  float: {
    dragStart: (): void => ipcRenderer.send('float:drag-start'),
    dragMove: (): void => ipcRenderer.send('float:drag-move'),
    dragEnd: (): void => ipcRenderer.send('float:drag-end'),
    toggleMenu: (): Promise<void> => ipcRenderer.invoke('float:toggle-menu'),
    toggleMain: (): Promise<{ ok: boolean }> =>
      ipcRenderer.invoke('float:toggle-main'),
    setMode: (mode: 'menu' | 'result' | 'color'): Promise<void> =>
      ipcRenderer.invoke('float:set-mode', mode),
    hide: (): void => ipcRenderer.send('float:hide'),
    getEnabled: (): Promise<boolean> => ipcRenderer.invoke('float:get-enabled'),
    setEnabled: (enabled: boolean): Promise<{ ok: boolean }> =>
      ipcRenderer.invoke('float:set-enabled', enabled),
    onBusy: (cb: (busy: boolean) => void): (() => void) => {
      const listener = (_e: unknown, busy: boolean): void => cb(busy)
      ipcRenderer.on('float:busy', listener)
      return () => ipcRenderer.removeListener('float:busy', listener)
    },
    onMode: (cb: (mode: 'menu' | 'result' | 'color') => void): (() => void) => {
      const listener = (_e: unknown, mode: 'menu' | 'result' | 'color'): void => cb(mode)
      ipcRenderer.on('float:mode', listener)
      return () => ipcRenderer.removeListener('float:mode', listener)
    },
    onHidden: (cb: () => void): (() => void) => {
      const listener = (): void => cb()
      ipcRenderer.on('float:hidden', listener)
      return () => ipcRenderer.removeListener('float:hidden', listener)
    },
    presented: (menuHeight?: number): void =>
      ipcRenderer.send('float:panel-presented', menuHeight)
  },
  // OCR：悬浮球发起截屏选区识别
  ocr: {
    capture: (): Promise<OcrLine[] | null> => ipcRenderer.invoke('ocr:capture'),
    cloudConfig: (): Promise<{
      configured: boolean
      model: string
      provider: 'xf' | 'baidu' | 'local'
    }> => ipcRenderer.invoke('ocr:cloud-config'),
    cloudTest: (): Promise<{ ok: boolean; message: string }> =>
      ipcRenderer.invoke('ocr:cloud-test'),
    enginesScan: (force?: boolean): Promise<EngineScanResult> =>
      ipcRenderer.invoke('ocr:engines-scan', force),
    engineOpenDir: (): Promise<{ ok: boolean; error: string }> =>
      ipcRenderer.invoke('ocr:engine-open-dir'),
    overlayInit: (
      displayId: string
    ): Promise<{
      dataUrl: string
      scaleFactor: number
      pixels: { width: number; height: number } | null
    } | null> => ipcRenderer.invoke('ocr:overlay-init', displayId),
    overlayRecognize: (png: ArrayBuffer): Promise<{ ok: boolean }> =>
      ipcRenderer.invoke('ocr:overlay-result', png),
    overlayCancel: (): Promise<{ ok: boolean }> =>
      ipcRenderer.invoke('ocr:overlay-cancel'),
    copyText: (text: string): Promise<{ ok: boolean }> =>
      ipcRenderer.invoke('ocr:copy-text', text)
  },
  // 截屏标注：独立于 OCR 的微信式截图工具
  shot: {
    capture: (): Promise<{ canceled: boolean; lines: OcrLine[] | null }> =>
      ipcRenderer.invoke('shot:capture'),
    overlayInit: (
      displayId: string
    ): Promise<{
      dataUrl: string
      scaleFactor: number
      pixels: { width: number; height: number } | null
    } | null> => ipcRenderer.invoke('shot:overlay-init', displayId),
    overlayOcr: (png: ArrayBuffer): Promise<{ ok: boolean }> =>
      ipcRenderer.invoke('shot:overlay-ocr', png),
    overlayCancel: (): Promise<{ ok: boolean }> =>
      ipcRenderer.invoke('shot:overlay-cancel'),
    overlaySave: (png: ArrayBuffer): Promise<{ ok: boolean; canceled?: boolean }> =>
      ipcRenderer.invoke('shot:overlay-save', png),
    overlayPin: (payload: {
      dataUrl: string
      width: number
      height: number
      x?: number
      y?: number
    }): Promise<{ ok: boolean }> => ipcRenderer.invoke('shot:overlay-pin', payload),
    pinInit: (id: string): Promise<string | null> =>
      ipcRenderer.invoke('shot:pin-init', id),
    pinClose: (): void => ipcRenderer.send('shot:pin-close'),
    pinZoom: (factor: number): void => ipcRenderer.send('shot:pin-zoom', factor),
    pinDragStart: (): void => ipcRenderer.send('shot:pin-drag-start'),
    pinDragMove: (): void => ipcRenderer.send('shot:pin-drag-move')
  },
  // 屏幕取色：全屏放大镜取单个像素颜色
  color: {
    capture: (): Promise<{ canceled: boolean; color: PickedColor | null }> =>
      ipcRenderer.invoke('color:capture'),
    overlayInit: (
      displayId: string
    ): Promise<{ dataUrl: string; pixels: { width: number; height: number } | null } | null> =>
      ipcRenderer.invoke('color:overlay-init', displayId),
    overlayPick: (color: PickedColor): Promise<{ ok: boolean }> =>
      ipcRenderer.invoke('color:overlay-pick', color),
    overlayCancel: (): Promise<{ ok: boolean }> =>
      ipcRenderer.invoke('color:overlay-cancel')
  },
  player: {
    open: (): Promise<boolean> => ipcRenderer.invoke('player:open'),
    focus: (): Promise<boolean> => ipcRenderer.invoke('player:focus'),
    isOpen: (): Promise<boolean> => ipcRenderer.invoke('player:is-open'),
    closeWindow: (): Promise<boolean> => ipcRenderer.invoke('player:close-window'),
    pickLocal: (): Promise<PlayerMediaItem[]> => ipcRenderer.invoke('player:pick-local'),
    pickFolder: (): Promise<PlayerMediaItem[]> => ipcRenderer.invoke('player:pick-folder'),
    onlineReady: (): Promise<boolean> => ipcRenderer.invoke('player:online-ready'),
    onlineSearch: (keyword: string, page: number) =>
      ipcRenderer.invoke('player:online-search', keyword, page),
    onlineDetail: (vodId: string): Promise<PlayerOnlineDetail> =>
      ipcRenderer.invoke('player:online-detail', vodId),
    watchList: (vodId: string): Promise<PlayerWatchRecord[]> =>
      ipcRenderer.invoke('player:watch-list', vodId),
    watchSave: (
      vodId: string,
      title: string,
      cover: string,
      sourceName: string,
      episodeName: string,
      position: number,
      duration: number,
      finished: boolean
    ): Promise<void> =>
      ipcRenderer.invoke(
        'player:watch-save',
        vodId,
        title,
        cover,
        sourceName,
        episodeName,
        position,
        duration,
        finished
      ),
    watchHistory: (): Promise<PlayerVodHistory[]> =>
      ipcRenderer.invoke('player:watch-history'),
    watchDeleteVod: (vodId: string): Promise<void> =>
      ipcRenderer.invoke('player:watch-delete-vod', vodId),
    watchClear: (): Promise<void> => ipcRenderer.invoke('player:watch-clear'),
    favoriteList: (): Promise<PlayerFavorite[]> =>
      ipcRenderer.invoke('player:favorite-list'),
    favoriteAdd: (vodId: string, title: string, cover: string): Promise<void> =>
      ipcRenderer.invoke('player:favorite-add', vodId, title, cover),
    favoriteRemove: (vodId: string): Promise<void> =>
      ipcRenderer.invoke('player:favorite-remove', vodId),
    libAddMovie: (
      input: PlayerLibraryInput,
      mode: 'create' | 'overwrite',
      targetId?: string
    ) => ipcRenderer.invoke('player:lib-add-movie', input, mode, targetId),
    libSearchMovies: (keyword: string) =>
      ipcRenderer.invoke('player:lib-search-movies', keyword),
    libEpisodes: (movieId: string): Promise<ProgressEntry[]> =>
      ipcRenderer.invoke('player:lib-episodes', movieId),
    libCreateEpisode: (movieId: string, title: string): Promise<ProgressEntry> =>
      ipcRenderer.invoke('player:lib-create-episode', movieId, title),
    linkBatch: (
      vodId: string,
      sourceName: string,
      movieId: string,
      episodeNames: string[]
    ): Promise<PlayerBatchLinkResult> =>
      ipcRenderer.invoke(
        'player:link-batch',
        vodId,
        sourceName,
        movieId,
        episodeNames
      ),
    linkList: (vodId: string): Promise<PlayerEpisodeLink[]> =>
      ipcRenderer.invoke('player:link-list', vodId),
    linkSave: (
      vodId: string,
      sourceName: string,
      episodeName: string,
      movieId: string,
      episodeId: string
    ): Promise<void> =>
      ipcRenderer.invoke(
        'player:link-save',
        vodId,
        sourceName,
        episodeName,
        movieId,
        episodeId
      ),
    linkRemove: (vodId: string, sourceName: string, episodeName: string): Promise<void> =>
      ipcRenderer.invoke('player:link-remove', vodId, sourceName, episodeName),
    linkMarkWatched: (
      vodId: string,
      sourceName: string,
      episodeName: string
    ): Promise<boolean> =>
      ipcRenderer.invoke('player:link-mark-watched', vodId, sourceName, episodeName),
    onStateChanged: (cb: (open: boolean) => void): (() => void) => {
      const listener = (_e: unknown, open: boolean): void => cb(open)
      ipcRenderer.on('player:state-changed', listener)
      return () => ipcRenderer.removeListener('player:state-changed', listener)
    }
  },
  // mpv 原生内核（双内核并存；--wid 嵌入宿主子窗口）
  mpv: {
    available: (): Promise<{ available: boolean; hint: string }> =>
      ipcRenderer.invoke('mpv:available'),
    start: (file: string, rect: { x: number; y: number; width: number; height: number }): Promise<boolean> =>
      ipcRenderer.invoke('mpv:start', file, rect),
    hostExitFullscreen: (rect: { x: number; y: number; width: number; height: number }): Promise<void> =>
      ipcRenderer.invoke('mpv:host-exit-fullscreen', rect),
    quit: (): Promise<void> => ipcRenderer.invoke('mpv:quit'),
    load: (file: string): Promise<void> => ipcRenderer.invoke('mpv:load', file),
    play: (): Promise<void> => ipcRenderer.invoke('mpv:play'),
    pause: (): Promise<void> => ipcRenderer.invoke('mpv:pause'),
    toggle: (): Promise<void> => ipcRenderer.invoke('mpv:toggle'),
    stop: (): Promise<void> => ipcRenderer.invoke('mpv:stop'),
    seek: (seconds: number, mode?: 'absolute' | 'relative'): Promise<void> =>
      ipcRenderer.invoke('mpv:seek', seconds, mode),
    setVolume: (v01: number): Promise<void> =>
      ipcRenderer.invoke('mpv:volume', v01),
    setSpeed: (rate: number): Promise<void> => ipcRenderer.invoke('mpv:speed', rate),
    setMute: (mute: boolean): Promise<void> => ipcRenderer.invoke('mpv:mute', mute),
    osd: (text: string, durationMs?: number): Promise<void> =>
      ipcRenderer.invoke('mpv:osd', text, durationMs),
    // 原生控制窗：全屏 + 窗口模式（本地 mpv 嵌入态）共用
    controlAttach: (rect: { x: number; y: number; width: number; height: number }): Promise<void> =>
      ipcRenderer.invoke('mpv:control-attach', rect),
    controlDetach: (): Promise<void> => ipcRenderer.invoke('mpv:control-detach'),
    controlRelocate: (rect: {
      x: number
      y: number
      width: number
      height: number
    }): Promise<void> => ipcRenderer.invoke('mpv:control-relocate', rect),
    controlEnter: (rect: { x: number; y: number; width: number; height: number }): Promise<void> =>
      ipcRenderer.invoke('mpv:control-enter', rect),
    controlExit: (rect: { x: number; y: number; width: number; height: number }): Promise<void> =>
      ipcRenderer.invoke('mpv:control-exit', rect),
    controlVisibility: (hidden: boolean): Promise<void> =>
      ipcRenderer.invoke('mpv:control-visibility', hidden),
    controlMouseMove: (): Promise<void> => ipcRenderer.invoke('mpv:control-mousemove'),
    controlPrev: (): Promise<void> => ipcRenderer.invoke('mpv:control-prev'),
    controlNext: (): Promise<void> => ipcRenderer.invoke('mpv:control-next'),
    controlExitFullscreen: (): Promise<void> =>
      ipcRenderer.invoke('mpv:control-exit-fullscreen'),
    // DOM 弹窗期间隐藏/恢复原生视频宿主与控制窗，避免置顶窗盖住确认对话框
    overlayBegin: (): Promise<void> => ipcRenderer.invoke('mpv:overlay-begin'),
    overlayEnd: (): Promise<void> => ipcRenderer.invoke('mpv:overlay-end'),
    screenshot: (filePath: string): Promise<void> =>
      ipcRenderer.invoke('mpv:screenshot', filePath),
    status: () => ipcRenderer.invoke('mpv:status'),
    recentLog: (): Promise<string> => ipcRenderer.invoke('mpv:recent-log'),
    getProp: (name: string): Promise<unknown> => ipcRenderer.invoke('mpv:prop', name),
    onStatus: (cb: (status: unknown) => void): (() => void) => {
      const listener = (_e: unknown, status: unknown): void => cb(status)
      ipcRenderer.on('mpv:status', listener)
      return () => ipcRenderer.removeListener('mpv:status', listener)
    },
    onEnded: (cb: () => void): (() => void) => {
      const listener = (): void => cb()
      ipcRenderer.on('mpv:ended', listener)
      return () => ipcRenderer.removeListener('mpv:ended', listener)
    },
    onError: (cb: (message: string) => void): (() => void) => {
      const listener = (_e: unknown, message: string): void => cb(message)
      ipcRenderer.on('mpv:error', listener)
      return () => ipcRenderer.removeListener('mpv:error', listener)
    },
    onLog: (cb: (line: string) => void): (() => void) => {
      const listener = (_e: unknown, line: string): void => cb(line)
      ipcRenderer.on('mpv:log', listener)
      return () => ipcRenderer.removeListener('mpv:log', listener)
    },
    // 全屏原生控制窗回传到播放器主窗口的事件
    onControlMouseMove: (cb: () => void): (() => void) => {
      const listener = (): void => cb()
      ipcRenderer.on('mpv:control-mousemove', listener)
      return () => ipcRenderer.removeListener('mpv:control-mousemove', listener)
    },
    onControlPrev: (cb: () => void): (() => void) => {
      const listener = (): void => cb()
      ipcRenderer.on('mpv:control-prev', listener)
      return () => ipcRenderer.removeListener('mpv:control-prev', listener)
    },
    onControlNext: (cb: () => void): (() => void) => {
      const listener = (): void => cb()
      ipcRenderer.on('mpv:control-next', listener)
      return () => ipcRenderer.removeListener('mpv:control-next', listener)
    },
    onControlExitFullscreen: (cb: () => void): (() => void) => {
      const listener = (): void => cb()
      ipcRenderer.on('mpv:control-exit-fullscreen', listener)
      return () => ipcRenderer.removeListener('mpv:control-exit-fullscreen', listener)
    },
    // 控制窗模式切换（fullscreen=含退出全屏按钮，windowed=隐藏该按钮）
    onControlMode: (cb: (mode: 'fullscreen' | 'windowed') => void): (() => void) => {
      const listener = (_e: unknown, mode: 'fullscreen' | 'windowed'): void => cb(mode)
      ipcRenderer.on('mpv:control-mode', listener)
      return () => ipcRenderer.removeListener('mpv:control-mode', listener)
    }
  },
  // 播放器通用辅助（文件位置/剪贴板/截图保存）
  playerUtil: {
    showItem: (filePath: string): Promise<void> =>
      ipcRenderer.invoke('player-util:show-item', filePath),
    copyText: (text: string): Promise<void> =>
      ipcRenderer.invoke('player-util:copy-text', text),
    saveScreenshot: (dataUrl: string, defaultName: string): Promise<string | null> =>
      ipcRenderer.invoke('player-util:save-screenshot', dataUrl, defaultName),
    pickScreenshotPath: (defaultName: string): Promise<string | null> =>
      ipcRenderer.invoke('player-util:pick-screenshot-path', defaultName),
    openMpvConfig: (): Promise<boolean> =>
      ipcRenderer.invoke('player-util:open-mpv-config')
  },
  // 电子书阅读器（独立窗口 + 独立 reader.db）
  reader: {
    open: (): Promise<boolean> => ipcRenderer.invoke('reader:open'),
    focus: (): Promise<boolean> => ipcRenderer.invoke('reader:focus'),
    isOpen: (): Promise<boolean> => ipcRenderer.invoke('reader:is-open'),
    closeWindow: (): Promise<boolean> =>
      ipcRenderer.invoke('reader:close-window'),
    onStateChanged: (cb: (open: boolean) => void): void => {
      const listener = (_e: unknown, open: boolean): void => cb(open)
      ipcRenderer.on('reader:state-changed', listener)
    },
    list: (): Promise<ReaderBook[]> => ipcRenderer.invoke('reader:list'),
    import: (): Promise<{ imported: number; failed: string[] }> =>
      ipcRenderer.invoke('reader:import'),
    delete: (id: string): Promise<boolean> => ipcRenderer.invoke('reader:delete', id),
    rename: (
      id: string,
      title: string,
      author: string
    ): Promise<ReaderBook | null> =>
      ipcRenderer.invoke('reader:rename', id, { title, author }),
    openBook: (id: string, targetCfi?: string): Promise<boolean> =>
      ipcRenderer.invoke('reader:open-book', id, targetCfi),
    bookUrl: (id: string, targetCfi?: string): Promise<string | null> =>
      ipcRenderer.invoke('reader:book-url', id, targetCfi),
    backShelf: (): Promise<boolean> => ipcRenderer.invoke('reader:back-shelf'),
    pickCover: (id: string): Promise<ReaderBook | null> =>
      ipcRenderer.invoke('reader:pick-cover', id),
    fonts: (): Promise<ReaderFont[]> => ipcRenderer.invoke('reader:font-list'),
    importFont: (): Promise<{ ok: boolean; font?: ReaderFont; error?: string }> =>
      ipcRenderer.invoke('reader:font-import'),
    deleteFont: (id: string): Promise<{ ok: boolean; error?: string }> =>
      ipcRenderer.invoke('reader:font-delete', id),
    // 阅读过程
    saveProgress: (payload: {
      bookId: string
      cfi: string
      percentage: number
      chapterTitle: string | null
    }): Promise<boolean> => ipcRenderer.invoke('reader:save-progress', payload),
    annotations: (bookId: string): Promise<ReaderAnnotation[]> =>
      ipcRenderer.invoke('reader:annotations', bookId),
    toggleBookmark: (
      bookId: string,
      payload: {
        remove: boolean
        detail: { cfi: string; content: string; percentage: number }
        chapterTitle: string | null
      }
    ): Promise<{ id: string; action: 'added' | 'removed' }> =>
      ipcRenderer.invoke('reader:bookmark-toggle', { bookId, ...payload }),
    removeBookmark: (bookId: string, cfi: string): Promise<boolean> =>
      ipcRenderer.invoke('reader:bookmark-remove', bookId, cfi),
    // 高亮 / 摘抄
    saveAnnotation: (payload: {
      bookId: string
      type: 'highlight' | 'excerpt'
      value: string
      color: string
      note?: string | null
      chapter?: string | null
      text?: string | null
    }): Promise<ReaderAnnotation> => ipcRenderer.invoke('reader:annotation-save', payload),
    updateAnnotation: (
      id: string,
      patch: { type?: string; color?: string | null; note?: string | null }
    ): Promise<boolean> => ipcRenderer.invoke('reader:annotation-update', id, patch),
    removeAnnotation: (id: string): Promise<boolean> =>
      ipcRenderer.invoke('reader:annotation-remove', id),
    getAnnotation: (id: string): Promise<ReaderAnnotation | null> =>
      ipcRenderer.invoke('reader:annotation-get', id),
    listCategories: (): Promise<ReaderCategory[]> =>
      ipcRenderer.invoke('reader:cat-list'),
    addCategory: (
      name: string
    ): Promise<{ ok: boolean; category?: ReaderCategory; error?: string }> =>
      ipcRenderer.invoke('reader:cat-add', name),
    renameCategory: (id: string, name: string): Promise<boolean> =>
      ipcRenderer.invoke('reader:cat-rename', id, name),
    deleteCategory: (id: string): Promise<boolean> =>
      ipcRenderer.invoke('reader:cat-delete', id),
    setCategoryHidden: (id: string, hidden: boolean): Promise<boolean> =>
      ipcRenderer.invoke('reader:cat-set-hidden', id, hidden),
    reorderCategories: (orderedIds: string[]): Promise<boolean> =>
      ipcRenderer.invoke('reader:cat-reorder', orderedIds),
    exportBackup: (): Promise<{ ok: boolean; path?: string; error?: string }> =>
      ipcRenderer.invoke('reader:backup-export'),
    importBackup: (): Promise<{ ok: boolean; books?: number; error?: string }> =>
      ipcRenderer.invoke('reader:backup-import'),
    setBookCategories: (bookId: string, categoryIds: string[]): Promise<boolean> =>
      ipcRenderer.invoke('reader:cat-set-book', bookId, categoryIds),
    onHostEvent: (cb: (name: string, data: unknown) => void): (() => void) => {
      const listener = (_e: unknown, name: unknown, data: unknown): void =>
        cb(String(name), data)
      ipcRenderer.on('reader:host-event', listener)
      return () => ipcRenderer.removeListener('reader:host-event', listener)
    }
  },
  // foliate-js 宿主桥：book.js 通过 window.flutter_inappwebview.callHandler 调到这里
  readerHost: {
    event: (name: string, data: unknown): void =>
      ipcRenderer.send('reader:event', name, data)
  },
  util: {
    uuid: (): string => randomUUID()
  },
  maintenance: {
    clearCache: (): Promise<{ bytes: number; orphanImages: number; emptyDirs: number }> =>
      ipcRenderer.invoke('maintenance:clear-cache'),
    cleanEmptyDirs: (): Promise<{ removed: number }> =>
      ipcRenderer.invoke('maintenance:clean-empty-dirs'),
    purgeDeleted: (): Promise<{ rows: number; tables: number }> =>
      ipcRenderer.invoke('maintenance:purge-deleted')
  },
  // 无边框窗口控制
  window: {
    minimize: (): void => ipcRenderer.send('win:minimize'),
    toggleMaximize: (): void => ipcRenderer.send('win:toggle-max'),
    close: (): void => ipcRenderer.send('win:close'),
    onMaximizedChange: (cb: (maximized: boolean) => void): void => {
      const listener = (_e: unknown, v: boolean): void => cb(v)
      ipcRenderer.on('win:max-changed', listener)
    },
    onCloseQuery: (cb: () => void): void => {
      ipcRenderer.on('win:close-query', () => cb())
    },
    closeDecision: (quit: boolean, remember: boolean): void => {
      ipcRenderer.send('win:close-decision', { quit, remember })
    },
    closeCancel: (): void => ipcRenderer.send('win:close-cancel'),
    toggleDevTools: (): void => ipcRenderer.send('win:toggle-devtools'),
    setIcon: (src: string | null): Promise<boolean> =>
      ipcRenderer.invoke('win:set-icon', src),
    shellInfo: (): Promise<{
      material: 'mica' | 'solid'
      accent: string
      dark: boolean
    }> => ipcRenderer.invoke('win:shell-info')
  }
}

export type MookApi = typeof api

// 主窗口内嵌阅读器时，foliate reader.html 跑在本地 iframe 子 frame 里。
// 子 frame 只暴露阅读页所需的最小桥（读偏好、进度/书签、宿主事件），
// 不暴露笔记/数据库/窗口控制等完整 API，避免注入到其它第三方 iframe。
function exposeReaderFrame(): void {
  const reader = {
    saveProgress: api.reader.saveProgress,
    annotations: api.reader.annotations,
    toggleBookmark: api.reader.toggleBookmark,
    removeBookmark: api.reader.removeBookmark,
    saveAnnotation: api.reader.saveAnnotation,
    updateAnnotation: api.reader.updateAnnotation,
    removeAnnotation: api.reader.removeAnnotation,
    getAnnotation: api.reader.getAnnotation,
    fonts: api.reader.fonts,
    onHostEvent: api.reader.onHostEvent
  }
  contextBridge.exposeInMainWorld('mook', {
    prefs: {
      get: api.prefs.get,
      set: api.prefs.set
    },
    reader,
    readerHost: api.readerHost
  })
}

if (process.isMainFrame) {
  contextBridge.exposeInMainWorld('mook', api)
} else if (/^https?:\/\/127\.0\.0\.1:\d+\/reader\.html(\?|$)/.test(window.location.href)) {
  exposeReaderFrame()
}
