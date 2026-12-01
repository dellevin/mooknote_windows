import BetterSqlite3 from 'better-sqlite3'
import type { Database } from 'better-sqlite3'
import { playerDbPath } from '../paths'

// 播放器独立数据库：与主库 mooknote.db 完全分离，存放在线影视观看历史与收藏。
let db: Database | null = null

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS player_watch_history (
     vod_id TEXT NOT NULL,
     vod_title TEXT DEFAULT '',
     vod_cover TEXT DEFAULT '',
     source_name TEXT NOT NULL,
     episode_name TEXT NOT NULL,
     position INTEGER NOT NULL DEFAULT 0,
     duration INTEGER NOT NULL DEFAULT 0,
     finished INTEGER NOT NULL DEFAULT 0,
     updated_at TEXT NOT NULL,
     PRIMARY KEY (vod_id, source_name, episode_name)
   )`,
  `CREATE INDEX IF NOT EXISTS idx_player_history_vod ON player_watch_history(vod_id)`,
  `CREATE TABLE IF NOT EXISTS player_favorites (
     vod_id TEXT PRIMARY KEY,
     vod_title TEXT DEFAULT '',
     vod_cover TEXT DEFAULT '',
     created_at TEXT NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS player_episode_links (
     vod_id TEXT NOT NULL,
     source_name TEXT NOT NULL,
     episode_name TEXT NOT NULL,
     movie_id TEXT NOT NULL,
     episode_id TEXT NOT NULL,
     updated_at TEXT NOT NULL,
     PRIMARY KEY (vod_id, source_name, episode_name)
   )`,
  `CREATE INDEX IF NOT EXISTS idx_player_links_movie ON player_episode_links(movie_id)`
]

export function openPlayerDatabase(): Database {
  if (db) return db
  db = new BetterSqlite3(playerDbPath())
  db.pragma('journal_mode = WAL')
  const tx = db.transaction(() => {
    for (const stmt of SCHEMA) db!.exec(stmt)
  })
  tx()
  return db
}

export function getPlayerDb(): Database {
  if (!db) throw new Error('Player database not opened')
  return db
}

// 备份/恢复前关闭连接、释放文件锁；下次访问会重新打开
export function closePlayerDatabase(): void {
  if (db) {
    db.close()
    db = null
  }
}
