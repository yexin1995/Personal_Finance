ALTER TABLE transactions ADD COLUMN classification_origin TEXT NOT NULL DEFAULT 'legacy'
  CHECK (classification_origin IN ('legacy','manual','merchant_rule','memo_rule','history','ai','unclassified'));
