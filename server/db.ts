import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";

const file = process.env.DATABASE_PATH ?? "./data/neural-nexus.sqlite";
fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
export const db = new Database(file);
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");
db.exec(`
CREATE TABLE IF NOT EXISTS memories (
 id TEXT PRIMARY KEY, type TEXT NOT NULL DEFAULT 'memory', title TEXT NOT NULL, content TEXT NOT NULL,
 tags_json TEXT NOT NULL DEFAULT '[]', source TEXT NOT NULL, agent_id TEXT NOT NULL, external_id TEXT,
 confidence REAL, metadata_json TEXT NOT NULL DEFAULT '{}', status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS memories_agent_external_idx ON memories(agent_id,external_id) WHERE external_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS relationships (
 id TEXT PRIMARY KEY, source_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
 target_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE, relationship TEXT NOT NULL,
 created_by TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'suggested', confidence REAL NOT NULL DEFAULT 0.5,
 created_at TEXT NOT NULL, CHECK(source_id <> target_id), UNIQUE(source_id,target_id,relationship)
);
CREATE TABLE IF NOT EXISTS embedding_cache (
 memory_id TEXT PRIMARY KEY REFERENCES memories(id) ON DELETE CASCADE,
 provider TEXT NOT NULL, model TEXT NOT NULL, vector_json TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS extraction_jobs (
 id TEXT PRIMARY KEY, source_agent TEXT NOT NULL, source_ref TEXT, input_text TEXT NOT NULL,
 status TEXT NOT NULL, result_json TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS memory_versions (
 id TEXT PRIMARY KEY, memory_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
 version INTEGER NOT NULL, snapshot_json TEXT NOT NULL, changes_json TEXT NOT NULL DEFAULT '{}', changed_by TEXT NOT NULL,
 actor_type TEXT NOT NULL, change_type TEXT NOT NULL DEFAULT 'edit', change_note TEXT,
 created_at TEXT NOT NULL, UNIQUE(memory_id,version)
);
CREATE TABLE IF NOT EXISTS memory_amendments (
 id TEXT PRIMARY KEY, memory_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
 proposed_by TEXT NOT NULL, actor_type TEXT NOT NULL, proposal_json TEXT NOT NULL,
 base_updated_at TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
 change_note TEXT, created_at TEXT NOT NULL, reviewed_at TEXT, reviewed_by TEXT
);
CREATE TABLE IF NOT EXISTS memory_conflicts (
 id TEXT PRIMARY KEY, memory_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
 amendment_ids_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open',
 created_at TEXT NOT NULL, resolved_at TEXT, resolution_note TEXT
);
CREATE TABLE IF NOT EXISTS memory_sources (
 id TEXT PRIMARY KEY, memory_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
 source_memory_id TEXT, source_agent TEXT NOT NULL, source_label TEXT NOT NULL,
 source_snapshot_json TEXT NOT NULL, added_by TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS memories_updated_idx ON memories(updated_at DESC);
CREATE INDEX IF NOT EXISTS memories_agent_idx ON memories(agent_id);
CREATE INDEX IF NOT EXISTS relationships_source_idx ON relationships(source_id);
CREATE INDEX IF NOT EXISTS relationships_target_idx ON relationships(target_id);
CREATE INDEX IF NOT EXISTS memory_versions_memory_idx ON memory_versions(memory_id,version DESC);
CREATE INDEX IF NOT EXISTS memory_amendments_memory_idx ON memory_amendments(memory_id,status,created_at DESC);
CREATE INDEX IF NOT EXISTS memory_conflicts_memory_idx ON memory_conflicts(memory_id,status);
CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(title,content,tags_json,content='memories',content_rowid='rowid');
CREATE TRIGGER IF NOT EXISTS memories_fts_insert AFTER INSERT ON memories BEGIN
 INSERT INTO memories_fts(rowid,title,content,tags_json) VALUES(new.rowid,new.title,new.content,new.tags_json);
END;
CREATE TRIGGER IF NOT EXISTS memories_fts_delete AFTER DELETE ON memories BEGIN
 INSERT INTO memories_fts(memories_fts,rowid,title,content,tags_json) VALUES('delete',old.rowid,old.title,old.content,old.tags_json);
END;
CREATE TRIGGER IF NOT EXISTS memories_fts_update AFTER UPDATE OF title,content,tags_json ON memories BEGIN
 INSERT INTO memories_fts(memories_fts,rowid,title,content,tags_json) VALUES('delete',old.rowid,old.title,old.content,old.tags_json);
 INSERT INTO memories_fts(rowid,title,content,tags_json) VALUES(new.rowid,new.title,new.content,new.tags_json);
END;
INSERT INTO memories_fts(memories_fts) VALUES('rebuild');
`);
try {
  db.exec("ALTER TABLE memory_versions ADD COLUMN changes_json TEXT NOT NULL DEFAULT '{}'");
} catch {
  /* already migrated */
}

db.exec(`
CREATE TABLE IF NOT EXISTS entities (
 id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, entity_type TEXT NOT NULL,
 canonical_name TEXT NOT NULL, normalized_name TEXT NOT NULL,
 description TEXT, properties_json TEXT NOT NULL DEFAULT '{}',
 confidence REAL NOT NULL DEFAULT 0.8, status TEXT NOT NULL DEFAULT 'active',
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
 UNIQUE(agent_id,entity_type,normalized_name)
);
CREATE TABLE IF NOT EXISTS entity_aliases (
 id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, entity_type TEXT NOT NULL,
 entity_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
 alias TEXT NOT NULL, normalized_alias TEXT NOT NULL, created_at TEXT NOT NULL,
 UNIQUE(agent_id,entity_type,normalized_alias)
);
CREATE TABLE IF NOT EXISTS memory_entities (
 id TEXT PRIMARY KEY, memory_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
 entity_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
 mention_text TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'mentioned',
 confidence REAL NOT NULL DEFAULT 0.8, extraction_job_id TEXT,
 created_at TEXT NOT NULL, UNIQUE(memory_id,entity_id,mention_text)
);
CREATE INDEX IF NOT EXISTS entities_agent_idx ON entities(agent_id,entity_type,canonical_name);
CREATE INDEX IF NOT EXISTS entity_alias_lookup_idx ON entity_aliases(agent_id,entity_type,normalized_alias);
CREATE INDEX IF NOT EXISTS memory_entities_entity_idx ON memory_entities(entity_id,memory_id);
CREATE INDEX IF NOT EXISTS memory_entities_memory_idx ON memory_entities(memory_id,entity_id);
`);
export function closeDatabase() {
  db.close();
}
