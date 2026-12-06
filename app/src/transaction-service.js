const { mergeTransactionNote } = require('./transaction-notes');
const crypto = require('node:crypto');
const { amountToMinor } = require('./legacy-migration');

const PAGE_SIZES = new Set([10, 20, 30, 50, 100]);
const DIRECTIONS = new Set(['收入', '支出', '不计入收支']);

function normalizeLedgerDirection(direction) {
  return direction === '不计收支' ? '不计入收支' : direction;
}

function transactionViewSql() {
  return `SELECT t.transaction_id,t.date,t.time,t.month,t.source,t.account,t.direction,t.amount_minor,t.currency,
    t.external_transaction_id,t.category_id,COALESCE(parent.name,category.name,t.category_l1_snapshot,'') AS category_l1,
    CASE WHEN category.parent_id IS NOT NULL THEN category.name ELSE t.category_l2_snapshot END AS category_l2,
    t.merchant,t.transaction_type,t.is_refund,t.is_transfer,t.note,t.raw_source_file,t.is_deleted,t.deleted_at,
    t.classification_origin,t.created_at,t.updated_at
    FROM transactions t
    LEFT JOIN categories category ON category.id=t.category_id
    LEFT JOIN categories parent ON parent.id=category.parent_id`;
}

function listTransactions(db, filters = {}) {
  const page = Math.max(1, Number.parseInt(filters.page, 10) || 1);
  const pageSize = Number.parseInt(filters.pageSize, 10) || 20;
  if (!PAGE_SIZES.has(pageSize)) throw new Error('每页条数只支持 10、20、30、50 或 100。');
  const conditions = ['t.is_deleted = ?'];
  const parameters = [filters.includeDeleted ? 1 : 0];
  const addCondition = (sql, value) => { conditions.push(sql); parameters.push(value); };
  if (filters.dateFrom) addCondition('t.date >= ?', filters.dateFrom);
  if (filters.dateTo) addCondition('t.date <= ?', filters.dateTo);
  if (filters.direction) {
    if (!DIRECTIONS.has(filters.direction)) throw new Error('收支方向无效。');
    addCondition('t.direction = ?', filters.direction);
  }
  if (filters.currency) addCondition('t.currency = ?', filters.currency);
  if (filters.source) addCondition('t.source LIKE ?', `%${filters.source}%`);
  if (filters.merchant) addCondition('t.merchant LIKE ?', `%${filters.merchant}%`);
  const noteQuery = String(filters.noteQuery ?? '').trim();
  if (noteQuery) addCondition('instr(lower(t.note), lower(?)) > 0', noteQuery);
  if (filters.query) {
    conditions.push('(t.merchant LIKE ? OR t.note LIKE ?)');
    const query = `%${filters.query}%`;
    parameters.push(query, query);
  }
  if (filters.categoryL1Snapshot) addCondition('t.category_l1_snapshot = ?', filters.categoryL1Snapshot);
  if (filters.categoryL2Snapshot) addCondition('t.category_l2_snapshot = ?', filters.categoryL2Snapshot);
  const categoryIds = Array.isArray(filters.categoryIds) ? filters.categoryIds.map(Number).filter(Number.isSafeInteger) : [];
  if (categoryIds.length) {
    conditions.push(`t.category_id IN (${categoryIds.map(() => '?').join(',')})`);
    parameters.push(...categoryIds);
  }
  const where = `WHERE ${conditions.join(' AND ')}`;
  const total = Number(db.prepare(`SELECT COUNT(*) AS total FROM transactions t ${where}`).get(...parameters).total);
  const rows = db.prepare(`${transactionViewSql()} ${where} ORDER BY t.date DESC,t.time DESC,t.transaction_id DESC LIMIT ? OFFSET ?`)
    .all(...parameters, pageSize, (page - 1) * pageSize);
  return { items: rows, page, pageSize, total, totalPages: Math.ceil(total / pageSize) };
}

function getTransaction(db, transactionId) {
  return db.prepare(`${transactionViewSql()} WHERE t.transaction_id=?`).get(String(transactionId)) || null;
}

function validateDate(date) {
  let normalized = '';
  try { normalized = new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10); } catch { /* invalid calendar date */ }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || normalized !== date) {
    throw new Error('交易日期无效。');
  }
}

function normalizePayload(db, payload, current = null) {
  const date = String(payload.date ?? current?.date ?? '').trim();
  validateDate(date);
  const direction = normalizeLedgerDirection(String(payload.direction ?? current?.direction ?? '支出'));
  if (!DIRECTIONS.has(direction)) throw new Error('收支方向无效。');
  const rawAmount = payload.amount ?? (current ? (current.amount_minor / 100).toFixed(2) : undefined);
  const amount_minor = amountToMinor(rawAmount, '交易');
  if (amount_minor < 0) throw new Error('金额需大于或等于 0。');
  const is_refund = String(payload.is_refund ?? current?.is_refund ?? '否');
  const is_transfer = String(payload.is_transfer ?? current?.is_transfer ?? '否');
  if (!['是', '否'].includes(is_refund) || !['是', '否'].includes(is_transfer)) throw new Error('退款或转账标记无效。');

  let categoryId = payload.categoryId === undefined ? current?.category_id ?? null : payload.categoryId === '' ? null : Number(payload.categoryId);
  let categoryL1 = payload.category_l1 === undefined ? current?.category_l1 ?? '' : String(payload.category_l1 ?? '').trim();
  let categoryL2 = payload.category_l2 === undefined ? current?.category_l2 ?? '' : String(payload.category_l2 ?? '').trim();
  if (payload.categoryId === '') { categoryL1 = ''; categoryL2 = ''; }
  if (categoryId !== null) {
    if (!Number.isSafeInteger(categoryId)) throw new Error('分类无效。');
    const category = db.prepare(`SELECT child.id,child.name,child.parent_id,child.is_active,parent.name AS parent_name,parent.is_active AS parent_active
      FROM categories child LEFT JOIN categories parent ON parent.id=child.parent_id WHERE child.id=? AND child.domain='cashflow'`).get(categoryId);
    const unchangedInactiveCategory = current && Number(categoryId) === Number(current.category_id);
    if (!category || ((!category.is_active || (category.parent_id !== null && !category.parent_active)) && !unchangedInactiveCategory)) throw new Error('请选择有效且已启用的分类。');
    if (category.parent_id !== null) { categoryL1 = category.parent_name; categoryL2 = category.name; }
    else { categoryL1 = category.name; categoryL2 = ''; }
  }
  const time = String(payload.time ?? current?.time ?? '').trim();
  if (time && !/^\d{2}:\d{2}(?::\d{2})?$/.test(time)) throw new Error('交易时间格式应为 HH:mm 或 HH:mm:ss。');
  const currency = String(payload.currency ?? current?.currency ?? 'CNY').trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error('币种请填写 3 位英文代码，例如 CNY。');
  return {
    date, time, month: date.slice(0, 7), source: String(payload.source ?? current?.source ?? '手动记账').trim(),
    account: String(payload.account ?? current?.account ?? '').trim(), direction, amount_minor, currency, category_id: categoryId,
    category_l1_snapshot: categoryL1, category_l2_snapshot: categoryL2,
    merchant: String(payload.merchant ?? current?.merchant ?? '').trim(),
    transaction_type: String(payload.transaction_type ?? current?.transaction_type ?? '').trim(),
    is_refund, is_transfer, note: mergeTransactionNote(payload.description, payload.note ?? current?.note),
  };
}

function createTransaction(db, payload, { classificationOrigin = 'manual' } = {}) {
  const tx = normalizePayload(db, payload);
  const externalId = String(payload.external_transaction_id || '').trim();
  const suggestedId = externalId && !db.prepare('SELECT 1 FROM transactions WHERE transaction_id=?').get(externalId) ? externalId : crypto.randomUUID();
  const id = String(payload.transaction_id || suggestedId);
  db.prepare(`INSERT INTO transactions (
    transaction_id,external_transaction_id,date,time,month,source,account,direction,amount_minor,currency,category_id,category_l1_snapshot,category_l2_snapshot,
    merchant,transaction_type,is_refund,is_transfer,note,classification_origin
  ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, externalId, tx.date, tx.time, tx.month, tx.source || '手动记账', tx.account, tx.direction, tx.amount_minor, tx.currency,
    tx.category_id, tx.category_l1_snapshot, tx.category_l2_snapshot, tx.merchant, tx.transaction_type, tx.is_refund, tx.is_transfer, tx.note,
    tx.category_id === null ? 'unclassified' : classificationOrigin);
  return getTransaction(db, id);
}

function updateTransaction(db, transactionId, payload) {
  const current = getTransaction(db, transactionId);
  if (!current) throw new Error('找不到这条交易记录。');
  if (current.is_deleted) throw new Error('已删除交易需先恢复后才能修改。');
  const tx = normalizePayload(db, payload, current);
  const origin = tx.category_id === current.category_id ? current.classification_origin : tx.category_id === null ? 'unclassified' : 'manual';
  db.prepare(`UPDATE transactions SET date=?,time=?,month=?,source=?,account=?,direction=?,amount_minor=?,currency=?,category_id=?,
    category_l1_snapshot=?,category_l2_snapshot=?,merchant=?,transaction_type=?,is_refund=?,is_transfer=?,note=?,classification_origin=?,updated_at=CURRENT_TIMESTAMP
    WHERE transaction_id=?`).run(tx.date, tx.time, tx.month, tx.source, tx.account, tx.direction, tx.amount_minor, tx.currency, tx.category_id,
    tx.category_l1_snapshot, tx.category_l2_snapshot, tx.merchant, tx.transaction_type, tx.is_refund, tx.is_transfer, tx.note, origin, String(transactionId));
  return getTransaction(db, transactionId);
}

function setTransactionDeleted(db, transactionId, deleted) {
  const current = getTransaction(db, transactionId);
  if (!current) throw new Error('找不到这条交易记录。');
  if (Boolean(current.is_deleted) === Boolean(deleted)) return current;
  db.prepare('UPDATE transactions SET is_deleted=?,deleted_at=?,updated_at=CURRENT_TIMESTAMP WHERE transaction_id=?')
    .run(deleted ? 1 : 0, deleted ? new Date().toISOString() : null, String(transactionId));
  return getTransaction(db, transactionId);
}

module.exports = { PAGE_SIZES, createTransaction, getTransaction, listTransactions, normalizeLedgerDirection, setTransactionDeleted, updateTransaction };
