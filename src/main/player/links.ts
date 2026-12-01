import type { Database } from 'better-sqlite3'
import { getPlayerDb } from './db'
import type { PlayerEpisodeLink } from '../../shared/types'

interface LinkRow {
  vod_id: string
  source_name: string
  episode_name: string
  movie_id: string
  episode_id: string
  updated_at: string
}

function db(): Database {
  return getPlayerDb()
}

export function listLinksByVod(vodId: string): PlayerEpisodeLink[] {
  const rows = db()
    .prepare(
      `SELECT vod_id, source_name, episode_name, movie_id, episode_id, updated_at
       FROM player_episode_links WHERE vod_id=?`
    )
    .all(vodId) as LinkRow[]
  return rows.map((r) => ({
    vodId: r.vod_id,
    sourceName: r.source_name,
    episodeName: r.episode_name,
    movieId: r.movie_id,
    episodeId: r.episode_id,
    updatedAt: r.updated_at
  }))
}

export function saveLink(
  vodId: string,
  sourceName: string,
  episodeName: string,
  movieId: string,
  episodeId: string
): void {
  db()
    .prepare(
      `INSERT INTO player_episode_links
         (vod_id, source_name, episode_name, movie_id, episode_id, updated_at)
       VALUES (?,?,?,?,?,?)
       ON CONFLICT(vod_id, source_name, episode_name) DO UPDATE SET
         movie_id=excluded.movie_id,
         episode_id=excluded.episode_id,
         updated_at=excluded.updated_at`
    )
    .run(vodId, sourceName, episodeName, movieId, episodeId, new Date().toISOString())
}

export function removeLink(vodId: string, sourceName: string, episodeName: string): void {
  db()
    .prepare(
      `DELETE FROM player_episode_links
       WHERE vod_id=? AND source_name=? AND episode_name=?`
    )
    .run(vodId, sourceName, episodeName)
}

// 取某条在线单集的关联，找不到返回 null
export function findLink(
  vodId: string,
  sourceName: string,
  episodeName: string
): PlayerEpisodeLink | null {
  const row = db()
    .prepare(
      `SELECT vod_id, source_name, episode_name, movie_id, episode_id, updated_at
       FROM player_episode_links
       WHERE vod_id=? AND source_name=? AND episode_name=?`
    )
    .get(vodId, sourceName, episodeName) as LinkRow | undefined
  if (!row) return null
  return {
    vodId: row.vod_id,
    sourceName: row.source_name,
    episodeName: row.episode_name,
    movieId: row.movie_id,
    episodeId: row.episode_id,
    updatedAt: row.updated_at
  }
}
