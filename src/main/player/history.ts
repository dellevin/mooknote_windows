import type { Database } from 'better-sqlite3'
import { getPlayerDb } from './db'
import type { PlayerVodHistory, PlayerWatchRecord } from '../../shared/types'

interface WatchRow {
  source_name: string
  episode_name: string
  position: number
  duration: number
  finished: number
  updated_at: string
}

interface SummaryRow {
  vod_id: string
  vod_title: string
  vod_cover: string
  episode_count: number
  finished_count: number
  last_episode: string
  last_position: number
  last_duration: number
  last_finished: number
  last_at: string
}

function db(): Database {
  return getPlayerDb()
}

export function listWatchByVod(vodId: string): PlayerWatchRecord[] {
  const rows = db()
    .prepare(
      `SELECT source_name, episode_name, position, duration, finished, updated_at
       FROM player_watch_history WHERE vod_id=?`
    )
    .all(vodId) as WatchRow[]
  return rows.map((r) => ({
    sourceName: r.source_name,
    episodeName: r.episode_name,
    position: r.position,
    duration: r.duration,
    finished: r.finished === 1,
    updatedAt: r.updated_at
  }))
}

export function upsertWatch(
  vodId: string,
  title: string,
  cover: string,
  sourceName: string,
  episodeName: string,
  position: number,
  duration: number,
  finished: boolean
): void {
  db()
    .prepare(
      `INSERT INTO player_watch_history
         (vod_id, vod_title, vod_cover, source_name, episode_name, position, duration, finished, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?)
       ON CONFLICT(vod_id, source_name, episode_name) DO UPDATE SET
         vod_title=excluded.vod_title,
         vod_cover=excluded.vod_cover,
         position=excluded.position,
         duration=excluded.duration,
         finished=MAX(player_watch_history.finished, excluded.finished),
         updated_at=excluded.updated_at`
    )
    .run(
      vodId,
      title,
      cover,
      sourceName,
      episodeName,
      Math.max(0, Math.round(position)),
      Math.max(0, Math.round(duration)),
      finished ? 1 : 0,
      new Date().toISOString()
    )
}

// 管理界面：按影视聚合，最近观看的排前面
export function listVodHistory(): PlayerVodHistory[] {
  const rows = db()
    .prepare(
      `SELECT h.vod_id,
              MAX(h.vod_title) AS vod_title,
              MAX(h.vod_cover) AS vod_cover,
              COUNT(*) AS episode_count,
              SUM(h.finished) AS finished_count,
              latest.episode_name AS last_episode,
              latest.position AS last_position,
              latest.duration AS last_duration,
              latest.finished AS last_finished,
              latest.updated_at AS last_at
       FROM player_watch_history h
       INNER JOIN (
         SELECT vod_id, episode_name, position, duration, finished, updated_at
         FROM player_watch_history t
         WHERE updated_at = (SELECT MAX(updated_at) FROM player_watch_history WHERE vod_id = t.vod_id)
       ) latest ON latest.vod_id = h.vod_id
       GROUP BY h.vod_id
       ORDER BY last_at DESC`
    )
    .all() as SummaryRow[]
  return rows.map((r) => ({
    vodId: r.vod_id,
    title: r.vod_title,
    cover: r.vod_cover,
    episodeCount: r.episode_count,
    finishedCount: r.finished_count,
    lastEpisodeName: r.last_episode,
    lastPosition: r.last_position,
    lastDuration: r.last_duration,
    lastFinished: r.last_finished === 1,
    lastAt: r.last_at
  }))
}

export function deleteVodHistory(vodId: string): void {
  db().prepare('DELETE FROM player_watch_history WHERE vod_id=?').run(vodId)
}

export function clearWatchHistory(): void {
  db().prepare('DELETE FROM player_watch_history').run()
}
