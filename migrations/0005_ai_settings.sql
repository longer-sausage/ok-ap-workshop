CREATE TABLE ai_settings (
  id INTEGER PRIMARY KEY CHECK(id=1),
  revision INTEGER NOT NULL DEFAULT 0,
  provider TEXT NOT NULL DEFAULT 'gemini' CHECK(provider IN ('gemini','claude','openai','responses')),
  base_url TEXT NOT NULL DEFAULT 'https://generativelanguage.googleapis.com/v1beta',
  model TEXT NOT NULL DEFAULT 'gemini-3.8-flash',
  prompt TEXT NOT NULL DEFAULT '',
  encrypted_key TEXT,
  updated_at TEXT
);
INSERT INTO ai_settings(id) VALUES(1);
ALTER TABLE ai_reviews ADD COLUMN settings_revision INTEGER;

-- A saved policy invalidates the old leases in the same transaction. A delayed
-- response from an earlier model must never publish under the new policy.
CREATE TRIGGER refresh_review_leases AFTER UPDATE ON ai_settings
BEGIN
  UPDATE ai_reviews SET state='queued',lease=NULL,expires=NULL,attempts=0,
    settings_revision=NULL,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE state='running';
END;
