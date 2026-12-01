import type { Database } from 'better-sqlite3'
import { getPlayerDb } from './db'
import type { PlayerFavorite } from '../../shared/types'

interface FavoriteRow {
  vod_id: string
  vod_title: string
  vod_cover: string
  created_at: string
}

function db(): Database {
  return getPlayerDb()
}

export function listFavorites(): PlayerFavorite[] {
  const rows = db()
    .prepare(
      `SELECT vod_id, vod_title, vod_cover, created_at
       FROM player_favorites ORDER BY created_at DESC`
    )
    .all() as FavoriteRow[]
  return rows.map((r) => ({
    vodId: r.vod_id,
    title: r.vod_title,
    cover: r.vod_cover,
    createdAt: r.created_at
  }))
}

// 已存在时刷新标题/封面，保留首次收藏时间
export function addFavorite(vodId: string, title: string, cover: string): void {
  db()
    .prepare(
      `INSERT INTO player_favorites (vod_id, vod_title, vod_cover, created_at)
       VALUES (?,?,?,?)
       ON CONFLICT(vod_id) DO UPDATE SET
         vod_title=excluded.vod_title,
         vod_cover=excluded.vod_cover`
    )
    .run(vodId, title, cover, new Date().toISOString())
}

export function removeFavorite(vodId: string): void {
  db().prepare('DELETE FROM player_favorites WHERE vod_id=?').run(vodId)
}
