import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";

const databasePath = process.env.DATABASE_PATH ?? "./data/neural-nexus.sqlite";
fs.mkdirSync(path.dirname(path.resolve(databasePath)), { recursive: true });

export const db = new Database(databasePath);
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

db.exec(`
  CREATE TABLE IF NOT EXISTS memories (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL DEFAULT 'memory',
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    tags_json TEXT NOT NULL DEFAULT '[]',
    source TEXT NOT NULL,
    agent_id TEXT NOT NULL,
    external_id TEXT,
    confidence REAL,
    metadata_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(agent_id, external_id)
  );

  CREATE TABLE IF NOT EXISTS relationships (
    id TEXT PRIMARY KEY,
    source_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
    target_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
    relationship TEXT NOT NULL,
    created_by TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'suggested',
    created_at TEXT NOT NULL,
    CHECK(source_id <> target_id)
  );

  CREATE INDEX IF NOT EXISTS memories_updated_idx ON memories(updated_at DESC);
  CREATE INDEX IF NOT EXISTS memories_agent_idx ON memories(agent_id);
  CREATE INDEX IF NOT EXISTS relationships_source_idx ON relationships(source_id);
  CREATE INDEX IF NOT EXISTS relationships_target_idx ON relationships(target_id);
`);

export function closeDatabase() {
  db.close();
}
