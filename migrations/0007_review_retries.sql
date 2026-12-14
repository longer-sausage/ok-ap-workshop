-- A queued job with a future retry_at keeps its place without blocking other jobs.
ALTER TABLE ai_reviews ADD COLUMN retry_at INTEGER;

-- A new policy also supersedes failures waiting for another attempt.
DROP TRIGGER refresh_review_leases;
CREATE TRIGGER refresh_review_leases AFTER UPDATE ON ai_settings
BEGIN
  UPDATE ai_reviews SET state='queued',lease=NULL,expires=NULL,retry_at=NULL,attempts=0,
    model='',summary='',files=0,settings_revision=NULL,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE state='running' OR (state='queued' AND retry_at IS NOT NULL);
END;
