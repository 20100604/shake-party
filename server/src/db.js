import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  openid TEXT NOT NULL UNIQUE,
  nickname TEXT NOT NULL,
  avatar_url TEXT,
  can_host INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS rooms (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  host_user_id TEXT NOT NULL REFERENCES users(id),
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','open','ended')),
  allow_join INTEGER NOT NULL DEFAULT 1,
  settings_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  opened_at INTEGER,
  ended_at INTEGER,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS room_members (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id),
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('host','member')),
  display_name TEXT NOT NULL,
  avatar_url TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','removed')),
  joined_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (room_id, user_id)
);

CREATE TABLE IF NOT EXISTS prizes (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  total_qty INTEGER NOT NULL,
  remaining_qty INTEGER NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS draws (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id),
  prize_id TEXT NOT NULL REFERENCES prizes(id),
  round_no INTEGER NOT NULL,
  rule_type TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('spinning','settled','voided')),
  candidate_count INTEGER NOT NULL,
  random_value INTEGER NOT NULL,
  algorithm_version TEXT NOT NULL DEFAULT 'draw-v1',
  winner_member_id TEXT NOT NULL REFERENCES room_members(id),
  winning_group_index INTEGER,
  payload_json TEXT NOT NULL,
  started_by TEXT NOT NULL REFERENCES users(id),
  started_at INTEGER NOT NULL,
  settle_due_at INTEGER NOT NULL,
  settled_at INTEGER,
  voided_at INTEGER,
  voided_by TEXT,
  void_reason TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS uniq_active_draw_per_room
  ON draws(room_id) WHERE status = 'spinning';
CREATE INDEX IF NOT EXISTS idx_draws_room ON draws(room_id, started_at);

CREATE TABLE IF NOT EXISTS draw_candidates (
  draw_id TEXT NOT NULL REFERENCES draws(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL REFERENCES room_members(id),
  display_name TEXT NOT NULL,
  avatar_url TEXT,
  join_order INTEGER NOT NULL,
  PRIMARY KEY (draw_id, member_id)
);

CREATE TABLE IF NOT EXISTS games (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id),
  type TEXT NOT NULL CHECK (type IN ('horse','tree')),
  status TEXT NOT NULL CHECK (status IN ('lobby','countdown','running','finished','cancelled')),
  max_players INTEGER NOT NULL DEFAULT 8,
  config_json TEXT NOT NULL DEFAULT '{}',
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  starts_at INTEGER,
  ends_at INTEGER,
  ended_at INTEGER
);

CREATE UNIQUE INDEX IF NOT EXISTS uniq_active_game_per_room
  ON games(room_id) WHERE status IN ('lobby','countdown','running');
CREATE INDEX IF NOT EXISTS idx_games_room ON games(room_id, created_at);

CREATE TABLE IF NOT EXISTS game_participants (
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL REFERENCES room_members(id),
  slot_no INTEGER NOT NULL,
  progress REAL NOT NULL DEFAULT 0,
  finish_ms INTEGER,
  final_rank INTEGER,
  accepted_shakes INTEGER NOT NULL DEFAULT 0,
  anomaly_flags INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (game_id, member_id),
  UNIQUE (game_id, slot_no)
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  room_id TEXT,
  actor_type TEXT NOT NULL,
  actor_id TEXT,
  action TEXT NOT NULL,
  target_type TEXT,
  target_id TEXT,
  payload_json TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS idempotency_keys (
  key TEXT NOT NULL,
  scope TEXT NOT NULL,
  user_id TEXT NOT NULL,
  response_json TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (key, scope, user_id)
);
`;

export function openDatabase(config) {
  if (config.dbPath !== ":memory:") {
    fs.mkdirSync(path.dirname(config.dbPath), { recursive: true });
  }
  fs.mkdirSync(path.join(config.dataDir, "uploads", "avatars"), { recursive: true });
  fs.mkdirSync(path.join(config.dataDir, "qr"), { recursive: true });

  const db = new DatabaseSync(config.dbPath);
  if (config.dbPath !== ":memory:") {
    db.exec("PRAGMA journal_mode = WAL;");
  }
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA busy_timeout = 3000;");
  db.exec(SCHEMA);
  return db;
}

export function tx(db, fn) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // ignore rollback errors
    }
    throw err;
  }
}

export function parseJson(value, fallback = null) {
  if (value === null || value === undefined || value === "") return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

export function plain(row) {
  return row ? { ...row } : row;
}
