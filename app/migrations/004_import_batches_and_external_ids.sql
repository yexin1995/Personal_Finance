ALTER TABLE transactions ADD COLUMN external_transaction_id TEXT NOT NULL DEFAULT '';
UPDATE transactions SET external_transaction_id = transaction_id WHERE external_transaction_id = '';
ALTER TABLE import_batches ADD COLUMN completed_at TEXT;

CREATE TABLE IF NOT EXISTS import_batch_items (
  id INTEGER PRIMARY KEY,
  batch_id TEXT NOT NULL REFERENCES import_batches(id) ON DELETE CASCADE,
  row_number INTEGER NOT NULL,
  source_transaction_id TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('ready', 'duplicate_exact', 'duplicate_suspected', 'invalid', 'imported', 'skipped')),
  duplicate_reason TEXT NOT NULL DEFAULT '',
  is_selected INTEGER NOT NULL DEFAULT 1 CHECK (is_selected IN (0, 1)),
  transaction_json TEXT NOT NULL,
  validation_error TEXT NOT NULL DEFAULT '',
  created_transaction_id TEXT,
  UNIQUE(batch_id,row_number)
);
CREATE INDEX IF NOT EXISTS idx_import_batch_items_batch_status ON import_batch_items(batch_id,status);
CREATE INDEX IF NOT EXISTS idx_transactions_external_id ON transactions(external_transaction_id);
