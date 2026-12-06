const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { openDatabase } = require('../app/src/database');
const { createCategory } = require('../app/src/category-service');
const { createTransaction, getTransaction, listTransactions, setTransactionDeleted, updateTransaction } = require('../app/src/transaction-service');
const { createRequestHandler } = require('../app/src/server');

function withDb(run) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'finance-transactions-'));
  const db = openDatabase(path.join(root, 'finance.sqlite'));
  try { run(db, root); }
  finally { db.close(); fs.rmSync(root, { recursive: true, force: true }); }
}

function transactionPayload(index, overrides = {}) {
  return { date: `2025-01-${String(index).padStart(2, '0')}`, time: '10:20', direction: '支出', amount: `${index}.25`, currency: 'CNY',
    source: '手动记账', account: '现金', merchant: `商户${index}`, description: `说明${index}`, transaction_type: '消费', is_refund: '否', is_transfer: '否', note: '', ...overrides };
}

test('manual transactions preserve merchant and the unified note and exact cents', () => {
  withDb((db) => {
    const root = createCategory(db, { name: '餐饮' });
    const child = createCategory(db, { name: '正餐', parentId: root.id });
    const tx = createTransaction(db, { ...transactionPayload(1), categoryId: String(child.id) });
    assert.match(tx.transaction_id, /^[0-9a-f-]{36}$/i);
    assert.equal(tx.month, '2025-01');
    assert.equal(tx.amount_minor, 125);
    assert.equal(tx.merchant, '商户1');
    assert.equal(tx.note, '说明1');
    assert.equal(tx.category_l1, '餐饮');
    assert.equal(tx.category_l2, '正餐');
    assert.throws(() => createTransaction(db, transactionPayload(2, { date: '2025-02-30' })), /交易日期无效/);
    assert.throws(() => createTransaction(db, transactionPayload(2, { amount: '-1.00' })), /大于或等于 0/);
    assert.throws(() => createTransaction(db, transactionPayload(2, { currency: 'CN' })), /3 位英文代码/);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM transactions').get().n, 1);
  });
});

test('transaction pagination supports each required page size and accurate totals', () => {
  withDb((db) => {
    for (let index = 1; index <= 25; index += 1) createTransaction(db, transactionPayload(index));
    const defaultPage = listTransactions(db);
    assert.equal(defaultPage.pageSize, 20);
    assert.equal(defaultPage.items.length, 20);
    assert.equal(defaultPage.total, 25);
    assert.equal(defaultPage.totalPages, 2);
    assert.equal(listTransactions(db, { page: 2, pageSize: 20 }).items.length, 5);
    for (const pageSize of [10, 20, 30, 50, 100]) assert.equal(listTransactions(db, { pageSize }).pageSize, pageSize);
    assert.throws(() => listTransactions(db, { pageSize: 15 }), /只支持 10/);
  });
});

test('transaction filters can combine dates, multiple categories, currency and text', () => {
  withDb((db) => {
    const food = createCategory(db, { name: '餐饮' });
    const transport = createCategory(db, { name: '交通' });
    const tx1 = createTransaction(db, transactionPayload(1, { merchant: '咖啡店', categoryId: food.id }));
    createTransaction(db, transactionPayload(2, { date: '2025-01-02', merchant: '地铁', categoryId: transport.id }));
    createTransaction(db, transactionPayload(3, { date: '2025-02-01', merchant: '咖啡店', currency: 'USD', categoryId: food.id }));
    const result = listTransactions(db, { dateFrom: '2025-01-01', dateTo: '2025-01-31', categoryIds: [food.id, transport.id], currency: 'CNY', query: '咖啡' });
    assert.equal(result.total, 1);
    assert.equal(result.items[0].transaction_id, tx1.transaction_id);
  });
});

test('classification snapshot filters locate uncategorized legacy rows', () => {
  withDb((db) => {
    const oldRow = createTransaction(db, transactionPayload(1, { category_l1: '其他', category_l2: '未分类' }));
    createTransaction(db, transactionPayload(2, { category_l1: '餐饮', category_l2: '早餐' }));
    const result = listTransactions(db, { categoryL1Snapshot: '其他', categoryL2Snapshot: '未分类' });
    assert.equal(result.total, 1);
    assert.equal(result.items[0].transaction_id, oldRow.transaction_id);
  });
});

test('soft-deleted transactions disappear by default and can be restored', () => {
  withDb((db) => {
    const tx = createTransaction(db, transactionPayload(1));
    setTransactionDeleted(db, tx.transaction_id, true);
    assert.equal(listTransactions(db).total, 0);
    const deleted = listTransactions(db, { includeDeleted: true });
    assert.equal(deleted.total, 1);
    assert.equal(deleted.items[0].is_deleted, 1);
    assert.throws(() => updateTransaction(db, tx.transaction_id, { merchant: '修改' }), /先恢复/);
    setTransactionDeleted(db, tx.transaction_id, false);
    assert.equal(listTransactions(db).total, 1);
    assert.equal(getTransaction(db, tx.transaction_id).deleted_at, null);
  });
});

test('updates keep transaction id, permit category changes, and support clearing category', () => {
  withDb((db) => {
    const food = createCategory(db, { name: '餐饮' });
    const tx = createTransaction(db, { ...transactionPayload(1), categoryId: food.id });
    const updated = updateTransaction(db, tx.transaction_id, { merchant: '新商户', note: '新说明', categoryId: '' });
    assert.equal(updated.transaction_id, tx.transaction_id);
    assert.equal(updated.merchant, '新商户');
    assert.equal(updated.note, '新说明');
    assert.equal(updated.category_id, null);
    assert.equal(updated.category_l1, '');
  });
});

test('transaction API supports create, list, update, soft delete, restore and validation', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'finance-transaction-api-'));
  fs.mkdirSync(path.join(root, 'public'), { recursive: true });
  const db = openDatabase(path.join(root, 'finance.sqlite'));
  const handler = createRequestHandler({ publicRoot: path.join(root, 'public'), db });
  async function request(method, url, body) {
    const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
    req.method = method;
    req.url = url;
    const result = { status: 200, body: '' };
    await handler(req, { writeHead(status) { result.status = status; }, end(value = '') { result.body = String(value); } });
    return result;
  }
  try {
    const created = await request('POST', '/api/transactions', transactionPayload(1));
    assert.equal(created.status, 201);
    const tx = JSON.parse(created.body);
    const listed = JSON.parse((await request('GET', '/api/transactions?pageSize=10')).body);
    assert.equal(listed.total, 1);
    const detail = JSON.parse((await request('GET', `/api/transactions/${tx.transaction_id}`)).body);
    assert.equal(detail.transaction_id, tx.transaction_id);
    assert.equal((await request('PATCH', `/api/transactions/${tx.transaction_id}`, { merchant: '已修改' })).status, 200);
    assert.equal((await request('POST', `/api/transactions/${tx.transaction_id}/delete`)).status, 200);
    assert.equal(JSON.parse((await request('GET', '/api/transactions')).body).total, 0);
    assert.equal((await request('POST', `/api/transactions/${tx.transaction_id}/restore`)).status, 200);
    assert.equal(JSON.parse((await request('GET', '/api/transactions')).body).items[0].merchant, '已修改');
    assert.equal((await request('POST', '/api/transactions', transactionPayload(2, { date: 'not-a-date' }))).status, 400);
  } finally { db.close(); fs.rmSync(root, { recursive: true, force: true }); }
});

