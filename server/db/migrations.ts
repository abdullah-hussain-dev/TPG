/**
 * Versioned, in-order migrations. Each entry runs once, inside a transaction,
 * and is recorded in schema_migrations. Append-only: never edit an applied
 * migration, always add a new one.
 */

export interface Migration {
  version: number
  name: string
  sql: string
}

export const migrations: Migration[] = [
  {
    version: 1,
    name: 'initial-schema',
    sql: `
CREATE TABLE users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  name          TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'teacher' CHECK (role IN ('teacher','student')),
  institution   TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE sessions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_sessions_user ON sessions(user_id);

CREATE TABLE settings (
  user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key       TEXT NOT NULL,
  value     TEXT NOT NULL,
  PRIMARY KEY (user_id, key)
);

CREATE TABLE books (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id           INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title              TEXT NOT NULL,
  board              TEXT,
  class_level        TEXT,
  subject            TEXT,
  source_type        TEXT NOT NULL DEFAULT 'upload'
                     CHECK (source_type IN ('upload','public','oer','question_bank')),
  source_attribution TEXT,
  file_path          TEXT,
  status             TEXT NOT NULL DEFAULT 'processing'
                     CHECK (status IN ('processing','ready','error')),
  status_detail      TEXT,
  created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_books_owner ON books(owner_id);

CREATE TABLE chapters (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  number  INTEGER,
  title   TEXT NOT NULL
);
CREATE INDEX idx_chapters_book ON chapters(book_id);

CREATE TABLE topics (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  chapter_id INTEGER NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  title      TEXT NOT NULL
);
CREATE INDEX idx_topics_chapter ON topics(chapter_id);

CREATE TABLE chunks (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id     INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  chapter_id  INTEGER REFERENCES chapters(id) ON DELETE CASCADE,
  topic_id    INTEGER REFERENCES topics(id) ON DELETE SET NULL,
  page_start  INTEGER,
  page_end    INTEGER,
  text        TEXT NOT NULL
);
CREATE INDEX idx_chunks_book ON chunks(book_id, chapter_id);

CREATE VIRTUAL TABLE chunks_fts USING fts5(text, content='chunks', content_rowid='id');
CREATE TRIGGER chunks_ai AFTER INSERT ON chunks BEGIN
  INSERT INTO chunks_fts(rowid, text) VALUES (new.id, new.text);
END;
CREATE TRIGGER chunks_ad AFTER DELETE ON chunks BEGIN
  INSERT INTO chunks_fts(chunks_fts, rowid, text) VALUES ('delete', old.id, old.text);
END;
CREATE TRIGGER chunks_au AFTER UPDATE ON chunks BEGIN
  INSERT INTO chunks_fts(chunks_fts, rowid, text) VALUES ('delete', old.id, old.text);
  INSERT INTO chunks_fts(rowid, text) VALUES (new.id, new.text);
END;

CREATE TABLE questions (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type         TEXT NOT NULL CHECK (type IN
               ('mcq','short','long','fill_blank','true_false','definition','numerical','structured')),
  text         TEXT NOT NULL,
  options_json TEXT,
  answer       TEXT,
  explanation  TEXT,
  marks        INTEGER NOT NULL DEFAULT 1,
  difficulty   TEXT NOT NULL DEFAULT 'medium' CHECK (difficulty IN ('easy','medium','hard')),
  board        TEXT,
  class_level  TEXT,
  subject      TEXT,
  chapter_id   INTEGER REFERENCES chapters(id) ON DELETE SET NULL,
  topic_id     INTEGER REFERENCES topics(id) ON DELETE SET NULL,
  book_id      INTEGER REFERENCES books(id) ON DELETE SET NULL,
  source_ref   TEXT,
  origin       TEXT NOT NULL DEFAULT 'manual' CHECK (origin IN ('manual','ai','import')),
  verified     INTEGER NOT NULL DEFAULT 0,
  status       TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','rejected')),
  tags_json    TEXT,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_questions_owner ON questions(owner_id, subject);
CREATE INDEX idx_questions_chapter ON questions(chapter_id);

CREATE TABLE blueprints (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title        TEXT,
  config_json  TEXT NOT NULL,
  sections_json TEXT,
  marks_total  INTEGER NOT NULL,
  validated    INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE papers (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title        TEXT NOT NULL,
  blueprint_id INTEGER REFERENCES blueprints(id) ON DELETE SET NULL,
  config_json  TEXT,
  status       TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','final')),
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_papers_owner ON papers(owner_id);

CREATE TABLE paper_sections (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  paper_id     INTEGER NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
  position     INTEGER NOT NULL,
  title        TEXT NOT NULL,
  instructions TEXT
);

CREATE TABLE paper_questions (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  section_id     INTEGER NOT NULL REFERENCES paper_sections(id) ON DELETE CASCADE,
  question_id    INTEGER REFERENCES questions(id) ON DELETE SET NULL,
  position       INTEGER NOT NULL,
  marks_override INTEGER,
  text_override  TEXT
);

CREATE TABLE ai_configs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider_id TEXT NOT NULL,
  model_id    TEXT,
  params_json TEXT,
  is_active   INTEGER NOT NULL DEFAULT 0,
  UNIQUE (user_id, provider_id)
);

CREATE TABLE key_store (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider_id    TEXT NOT NULL,
  encrypted_blob TEXT NOT NULL,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (user_id, provider_id)
);

CREATE TABLE export_jobs (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  paper_id   INTEGER NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  format     TEXT NOT NULL CHECK (format IN ('pdf','docx','print')),
  file_path  TEXT,
  status     TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','done','error')),
  error      TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE shares (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  paper_id    INTEGER NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
  student_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  shared_by   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (paper_id, student_id)
);

CREATE TABLE audit_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER,
  action      TEXT NOT NULL,
  entity      TEXT,
  detail_json TEXT,
  at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
`,
  },
  {
    version: 2,
    name: 'question-generation-method',
    // Adds a distinction between AI-generated and rule-generated questions.
    // SQLite cannot alter a CHECK constraint, so the table is rebuilt.
    sql: `
CREATE TABLE questions_new (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type         TEXT NOT NULL CHECK (type IN
               ('mcq','short','long','fill_blank','true_false','definition','numerical','structured')),
  text         TEXT NOT NULL,
  options_json TEXT,
  answer       TEXT,
  explanation  TEXT,
  marks        INTEGER NOT NULL DEFAULT 1,
  difficulty   TEXT NOT NULL DEFAULT 'medium' CHECK (difficulty IN ('easy','medium','hard')),
  board        TEXT,
  class_level  TEXT,
  subject      TEXT,
  chapter_id   INTEGER REFERENCES chapters(id) ON DELETE SET NULL,
  topic_id     INTEGER REFERENCES topics(id) ON DELETE SET NULL,
  book_id      INTEGER REFERENCES books(id) ON DELETE SET NULL,
  source_ref   TEXT,
  origin       TEXT NOT NULL DEFAULT 'manual' CHECK (origin IN ('manual','ai','rule','import')),
  generation_method TEXT CHECK (generation_method IN ('ai','rule')),
  verified     INTEGER NOT NULL DEFAULT 0,
  status       TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','rejected')),
  tags_json    TEXT,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

INSERT INTO questions_new
  (id, owner_id, type, text, options_json, answer, explanation, marks, difficulty,
   board, class_level, subject, chapter_id, topic_id, book_id, source_ref,
   origin, verified, status, tags_json, created_at, updated_at)
SELECT
   id, owner_id, type, text, options_json, answer, explanation, marks, difficulty,
   board, class_level, subject, chapter_id, topic_id, book_id, source_ref,
   origin, verified, status, tags_json, created_at, updated_at
FROM questions;

DROP TABLE questions;
ALTER TABLE questions_new RENAME TO questions;

CREATE INDEX idx_questions_owner ON questions(owner_id, subject);
CREATE INDEX idx_questions_chapter ON questions(chapter_id);
`,
  },
  {
    version: 3,
    name: 'book-provenance-and-extraction',
    // Records where a book came from and how its text was obtained. OCR pages
    // are tracked separately so the UI can warn that recognition can be wrong.
    sql: `
ALTER TABLE books ADD COLUMN source_url TEXT;
ALTER TABLE books ADD COLUMN extraction_method TEXT;
ALTER TABLE books ADD COLUMN page_count INTEGER;
ALTER TABLE books ADD COLUMN text_page_count INTEGER;
ALTER TABLE books ADD COLUMN ocr_page_count INTEGER;
ALTER TABLE books ADD COLUMN ocr_failed_pages INTEGER;
`,
  },
]
