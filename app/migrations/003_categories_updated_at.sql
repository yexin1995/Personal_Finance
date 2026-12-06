ALTER TABLE categories ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';
UPDATE categories SET updated_at = CURRENT_TIMESTAMP WHERE updated_at = '';
