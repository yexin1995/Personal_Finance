const { mergeTransactionNote } = require('./transaction-notes');
const crypto = require('node:crypto');
const { parseImportFile } = require('./import-parser');
const { createTransaction, normalizeLedgerDirection } = require('./transaction-service');

function createImportPreview(db, { buffer, filename, batchId = crypto.randomUUID() }) {
  if (typeof batchId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(batchId)) {
    throw new Error('导入批次编号无效。');
  }
  const parsed = parseImportFile({ buffer, filename, db });
  const exactIds = new Set();
  const signatures = new Set();
  for (const row of parsed.rows) {
    if (row.status !== 'ready') continue;
    const tx = row.transaction;
    const externalId = row.source_transaction_id;
    const internalExact = externalId && db.prepare('SELECT transaction_id FROM transactions WHERE external_transaction_id=? OR transaction_id=? LIMIT 1').get(externalId, externalId);
    const batchExact = externalId && exactIds.has(externalId);
    if (internalExact || batchExact) {
      row.status = 'duplicate_exact'; row.is_selected = 0;
      row.duplicate_reason = '交易单号已存在';
    } else {
      const signature = duplicateSignature(tx);
      const internalSuspect = db.prepare(`SELECT transaction_id FROM transactions WHERE source=? AND date=? AND amount_minor=? AND currency=? AND merchant=? AND is_deleted=0 LIMIT 1`)
        .get(tx.source, tx.date, Math.round(Number(tx.amount) * 100), tx.currency, tx.merchant);
      const batchSuspect = signatures.has(signature);
      if (internalSuspect || batchSuspect) {
        row.status = 'duplicate_suspected'; row.is_selected = 0;
        row.duplicate_reason = '来源、日期、金额和商户与已有记录一致';
      }
      signatures.add(signature);
    }
    if (externalId) exactIds.add(externalId);
  }
  const id = batchId;
  const insertBatch = db.prepare(`INSERT INTO import_batches(id,source,file_name,format,status,rows_total,rows_created,rows_skipped,rows_invalid)
    VALUES(?,?,?,?, 'preview', ?,0,0,?)`);
  const insertItem = db.prepare(`INSERT INTO import_batch_items(batch_id,row_number,source_transaction_id,status,duplicate_reason,is_selected,transaction_json,validation_error)
    VALUES(?,?,?,?,?,?,?,?)`);
  db.exec('BEGIN IMMEDIATE');
  try {
    insertBatch.run(id, parsed.source, parsed.fileName, parsed.format, parsed.rows.length, parsed.rows.filter((row) => row.status === 'invalid').length);
    for (const row of parsed.rows) insertItem.run(id, row.rowNumber, row.source_transaction_id, row.status, row.duplicate_reason, row.is_selected, JSON.stringify(row.transaction), row.validation_error);
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  return getImportBatch(db, id);
}

function duplicateSignature(tx) { return [tx.source, tx.date, Math.round(Number(tx.amount) * 100), tx.currency, tx.merchant].join('\0'); }

function getImportBatch(db, id) {
  const batch = db.prepare('SELECT * FROM import_batches WHERE id=?').get(String(id));
  if (!batch) return null;
  const items = db.prepare('SELECT * FROM import_batch_items WHERE batch_id=? ORDER BY row_number').all(batch.id).map((item) => {
    const transaction = JSON.parse(item.transaction_json);
    if (transaction) transaction.direction = normalizeLedgerDirection(transaction.direction);
    return {
      rowNumber: item.row_number, sourceTransactionId: item.source_transaction_id, status: item.status,
      duplicateReason: item.duplicate_reason, isSelected: Boolean(item.is_selected), transaction,
      validationError: item.validation_error, createdTransactionId: item.created_transaction_id,
    };
  });
  return { id: batch.id, source: batch.source, fileName: batch.file_name, format: batch.format, status: batch.status,
    rowsTotal: batch.rows_total, rowsCreated: batch.rows_created, rowsSkipped: batch.rows_skipped, rowsInvalid: batch.rows_invalid,
    createdAt: batch.created_at, completedAt: batch.completed_at, items };
}

function updateImportItem(db, batchId, rowNumber, changes, { source = 'manual' } = {}) {
  const item = db.prepare('SELECT * FROM import_batch_items WHERE batch_id=? AND row_number=?').get(String(batchId), Number(rowNumber));
  if (!item) throw new Error('找不到这条导入预览记录。');
  const batch = db.prepare('SELECT status FROM import_batches WHERE id=?').get(String(batchId));
  if (batch.status !== 'preview') throw new Error('该导入批次已完成，不能再修改。');
  let transaction = JSON.parse(item.transaction_json);
  if (changes.transaction) {
    const previousId = transaction?.categoryId;
    const { classificationOrigin, aiCategorySuggestion, importCategoryMatch, ...fields } = changes.transaction;
    transaction = { ...transaction, ...fields };
    if (source === 'ai') transaction.aiCategorySuggestion = aiCategorySuggestion;
    if (Object.hasOwn(changes.transaction, 'categoryId')) {
      const id = transaction.categoryId === '' || transaction.categoryId == null ? null : Number(transaction.categoryId);
      if (id !== null && !Number.isSafeInteger(id)) throw new Error('分类无效。');
      const category = id === null ? null : db.prepare(`
        SELECT child.id,child.name,parent.name AS parent_name
        FROM categories child LEFT JOIN categories parent ON parent.id=child.parent_id
        WHERE child.id=? AND child.domain='cashflow' AND child.is_active=1
          AND (child.parent_id IS NULL OR parent.is_active=1)
      `).get(id);
      if (id !== null && !category) throw new Error('请选择已启用的现有分类。');
      transaction.categoryId = category?.id ?? '';
      transaction.category_l1 = category?.parent_name || category?.name || '';
      transaction.category_l2 = category?.parent_name ? category.name : '';
      if (String(previousId || '') !== String(transaction.categoryId)) {
        transaction.classificationOrigin = category ? source : 'unclassified';
      }
    }
    if (Object.hasOwn(transaction, 'description')) {
      transaction.note = mergeTransactionNote(transaction.description, transaction.note);
      delete transaction.description;
    }
  }
  let status = item.status;
  let selected = item.is_selected;
  if (changes.isSelected !== undefined) {
    selected = changes.isSelected ? 1 : 0;
    if (status === 'duplicate_exact' || status === 'duplicate_suspected') status = changes.isSelected ? 'ready' : item.status;
  }
  db.prepare('UPDATE import_batch_items SET status=?,is_selected=?,transaction_json=? WHERE batch_id=? AND row_number=?')
    .run(status, selected, JSON.stringify(transaction), String(batchId), Number(rowNumber));
  return getImportBatch(db, batchId).items.find((candidate) => candidate.rowNumber === Number(rowNumber));
}

function confirmImportBatch(db, batchId) {
  const batch = db.prepare('SELECT * FROM import_batches WHERE id=?').get(String(batchId));
  if (!batch) throw new Error('找不到导入批次。');
  if (batch.status === 'completed') return getImportBatch(db, batchId);
  if (batch.status !== 'preview') throw new Error('导入批次状态无效。');
  const items = db.prepare('SELECT * FROM import_batch_items WHERE batch_id=? ORDER BY row_number').all(String(batchId));
  let created = 0, skipped = 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const item of items) {
      if (item.status === 'invalid' || !item.is_selected) {
        db.prepare('UPDATE import_batch_items SET status=? WHERE id=?').run('skipped', item.id);
        skipped += 1; continue;
      }
      const transaction = JSON.parse(item.transaction_json);
      const classificationOrigin = transaction.classificationOrigin || (transaction.aiCategorySuggestion?.categoryId ? 'ai' : 'legacy');
      const saved = createTransaction(db, transaction, { classificationOrigin });
      db.prepare("UPDATE import_batch_items SET status='imported',created_transaction_id=? WHERE id=?").run(saved.transaction_id, item.id);
      created += 1;
    }
    db.prepare(`UPDATE import_batches SET status='completed',rows_created=?,rows_skipped=?,completed_at=CURRENT_TIMESTAMP WHERE id=?`).run(created, skipped, String(batchId));
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  return getImportBatch(db, batchId);
}

function discardImportPreview(db, id) {
  const { changes } = db.prepare("DELETE FROM import_batches WHERE id=? AND status='preview'").run(String(id));
  return { discarded: changes > 0 };
}

module.exports = { confirmImportBatch, createImportPreview, discardImportPreview, getImportBatch, updateImportItem };
