UPDATE transactions SET note=merge_transaction_note(description,note) WHERE description<>'';

-- Keep the source product text as classification input for existing previews.
UPDATE import_batch_items
SET transaction_json=json_remove(
  json_set(transaction_json,
    '$.note',merge_transaction_note(json_extract(transaction_json,'$.description'),json_extract(transaction_json,'$.note')),
    '$.classificationText',COALESCE(json_extract(transaction_json,'$.description'),'')
  ), '$.description'
)
WHERE json_type(transaction_json)='object' AND json_type(transaction_json,'$.description') IS NOT NULL;

ALTER TABLE transactions DROP COLUMN description;
