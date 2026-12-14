-- Replace only the constrained column. Keep work IDs, child foreign keys and review triggers live.
ALTER TABLE works ADD COLUMN work_kind TEXT NOT NULL DEFAULT 'route'
  CHECK(work_kind IN ('route','combat','patrol'));
UPDATE works SET work_kind=type;
DROP INDEX works_type;
ALTER TABLE works DROP COLUMN type;
ALTER TABLE works RENAME COLUMN work_kind TO type;
CREATE INDEX works_type ON works(disabled,type);
