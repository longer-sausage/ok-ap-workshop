CREATE TABLE users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  github_id TEXT UNIQUE NOT NULL,
  login TEXT NOT NULL,
  avatar_url TEXT NOT NULL,
  banned INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE sessions (
  hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  expires INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);
CREATE TABLE devices (
  hash TEXT PRIMARY KEY,
  code TEXT UNIQUE NOT NULL,
  user_id INTEGER REFERENCES users(id),
  expires INTEGER NOT NULL
);
CREATE TABLE oauth (
  state TEXT PRIMARY KEY,
  next TEXT NOT NULL,
  expires INTEGER NOT NULL
);
CREATE TABLE works (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  author_id INTEGER NOT NULL REFERENCES users(id),
  type TEXT NOT NULL CHECK(type IN ('route','combat')),
  disabled INTEGER NOT NULL DEFAULT 0,
  downloads INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX works_author ON works(author_id);
CREATE INDEX works_type ON works(disabled,type);
CREATE TABLE versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  work_id INTEGER NOT NULL REFERENCES works(id),
  version TEXT NOT NULL,
  major INTEGER NOT NULL, minor INTEGER NOT NULL, patch INTEGER NOT NULL,
  name TEXT NOT NULL,
  manifest TEXT NOT NULL CHECK(json_valid(manifest)),
  object_key TEXT UNIQUE NOT NULL,
  submission_key TEXT UNIQUE NOT NULL,
  cover TEXT,
  sha256 TEXT NOT NULL,
  file_size INTEGER NOT NULL,
  signature TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','publishing','published','rejected','revoked')),
  reason TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  published_at TEXT,
  UNIQUE(work_id,version)
);
CREATE INDEX versions_by_work ON versions(work_id,status,id DESC);
CREATE INDEX versions_by_status ON versions(status,id DESC);
CREATE TRIGGER increasing_version BEFORE INSERT ON versions
WHEN EXISTS (SELECT 1 FROM versions WHERE work_id=NEW.work_id AND (major,minor,patch)>=(NEW.major,NEW.minor,NEW.patch))
BEGIN SELECT RAISE(ABORT,'version must increase'); END;
CREATE TABLE reactions (
  work_id INTEGER NOT NULL REFERENCES works(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  liked INTEGER NOT NULL DEFAULT 0,
  favorited INTEGER NOT NULL DEFAULT 0,
  subscribed INTEGER NOT NULL DEFAULT 0,
  rating INTEGER NOT NULL DEFAULT 0 CHECK(rating BETWEEN 0 AND 5),
  PRIMARY KEY(work_id,user_id)
);
CREATE INDEX reactions_user ON reactions(user_id);
CREATE TABLE comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  work_id INTEGER NOT NULL REFERENCES works(id),
  author_id INTEGER NOT NULL REFERENCES users(id),
  body TEXT NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX comments_work ON comments(work_id,id DESC);
CREATE TABLE reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  work_id INTEGER NOT NULL REFERENCES works(id),
  comment_id INTEGER REFERENCES comments(id),
  author_id INTEGER NOT NULL REFERENCES users(id),
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id INTEGER NOT NULL REFERENCES users(id),
  action TEXT NOT NULL, target TEXT NOT NULL, reason TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE quotas (
  bucket TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  expires INTEGER NOT NULL
);
