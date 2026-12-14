-- versions.object_key is a unique submission reference, including legacy R2 paths.
-- Multiple versions may share a single physical B2 object via their SHA-256.
CREATE INDEX versions_by_digest ON versions(sha256);
CREATE TABLE b2_objects (
  sha256 TEXT PRIMARY KEY,
  file_size INTEGER NOT NULL,
  cover_range TEXT CHECK (cover_range IS NULL OR json_valid(cover_range)),
  state TEXT NOT NULL CHECK (state IN ('writing','ready','collecting')),
  owner TEXT NOT NULL,
  lease_until INTEGER NOT NULL
);
CREATE INDEX b2_cleanup ON b2_objects(lease_until);
CREATE TRIGGER require_stored_package BEFORE INSERT ON versions
WHEN NEW.object_key LIKE 'b2/%' AND NOT EXISTS (
  SELECT 1 FROM b2_objects WHERE sha256=NEW.sha256 AND file_size=NEW.file_size AND state='ready'
)
BEGIN SELECT RAISE(ABORT,'package unavailable'); END;
