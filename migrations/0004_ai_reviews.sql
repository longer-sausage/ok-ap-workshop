-- Existing submissions stay manual unless an administrator explicitly queues them.
CREATE TABLE ai_reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  version_id INTEGER NOT NULL REFERENCES versions(id),
  sha256 TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'queued'
    CHECK(state IN ('queued','running','passed','high','uncertain','error','cancelled')),
  lease TEXT,
  expires INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0,
  model TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  files INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX ai_reviews_version ON ai_reviews(version_id,id DESC);
CREATE INDEX ai_reviews_queue ON ai_reviews(state,expires,id);
CREATE UNIQUE INDEX ai_reviews_active ON ai_reviews(version_id) WHERE state IN ('queued','running');
