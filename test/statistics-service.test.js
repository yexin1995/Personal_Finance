const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { openDatabase } = require('../app/src/database');
const { createCategory } = require('../app/src/category-service');
const { createTransaction } = require('../app/src/transaction-service');
const { getStatistics, resolveRange } = require('../app/src/statistics-service');
const { createRequestHandler } = require('../app/src/server');

function withDb(run) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'finance-stats-'));
  const db = openDatabase(path.join(root, 'finance.sqlite'));
  try { run(db); } finally { db.close(); fs.rmSync(root, { recursive: true, force: true }); }
}
function add(db, date, amount, overrides = {}) {
  return createTransaction(db, { date, time: '12:00', direction: '支出', amount, currency: 'CNY', source: '微信', account: '零钱',
    categoryId: '', merchant: 'Shop', description: '', transaction_type: '消费', is_refund: '否', is_transfer: '否', ...overrides });
}

test('week starts Monday and preset ranges use natural calendar boundaries', () => {
  assert.deepEqual(resolveRange({ period: 'week', anchorDate: '2025-01-01' }), { dateFrom: '2024-12-30', dateTo: '2025-01-05' });
  assert.deepEqual(resolveRange({ period: 'month', anchorDate: '2024-02-10' }), { dateFrom: '2024-02-01', dateTo: '2024-02-29' });
  assert.deepEqual(resolveRange({ period: 'quarter', anchorDate: '2025-08-12' }), { dateFrom: '2025-07-01', dateTo: '2025-09-30' });
  assert.deepEqual(resolveRange({ period: 'year', anchorDate: '2025-08-12' }), { dateFrom: '2025-01-01', dateTo: '2025-12-31' });
  assert.deepEqual(resolveRange({ period: 'custom', dateFrom: '2025-04-03', dateTo: '2025-04-05' }), { dateFrom: '2025-04-03', dateTo: '2025-04-05' });
  assert.throws(() => resolveRange({ period: 'custom', dateFrom: '2025-04-05', dateTo: '2025-04-03' }), /End date/);
});

test('month-only date range is summarized using the selected week, month, quarter, or year dimension', () => withDb((db) => {
  const food = createCategory(db, { name: 'Food' });
  add(db, '2025-01-02', '10.00', { categoryId: food.id });
  add(db, '2025-01-08', '20.00', { categoryId: food.id });
  add(db, '2025-02-03', '30.00', { categoryId: food.id });
  const range = { dateFrom: '2025-01-01', dateTo: '2025-02-28' };
  const weekly = getStatistics(db, { ...range, period: 'week' });
  assert.deepEqual(weekly.range, range);
  assert.deepEqual(weekly.trend.map((row) => row.period), ['2024-12-30', '2025-01-06', '2025-02-03']);
  assert.equal(getStatistics(db, { ...range, period: 'month' }).trend.length, 2);
  assert.deepEqual(getStatistics(db, { ...range, period: 'quarter' }).trend.map((row) => row.period), ['2025-Q1']);
  assert.deepEqual(getStatistics(db, { ...range, period: 'year' }).trend.map((row) => row.period), ['2025']);
}));

test('summary excludes refunds, transfers and non-CNY from totals and returns them separately', () => withDb((db) => {
  const root = createCategory(db, { name: 'Food' });
  const dining = createCategory(db, { name: 'Dining', parentId: root.id });
  const groceries = createCategory(db, { name: 'Groceries', parentId: root.id });
  add(db, '2025-03-01', '12.34', { categoryId: dining.id });
  add(db, '2025-03-02', '20.00', { categoryId: groceries.id, direction: '收入' });
  add(db, '2025-03-03', '8.00', { categoryId: dining.id, currency: 'USD' });
  add(db, '2025-03-04', '5.00', { categoryId: dining.id, is_refund: '是' });
  add(db, '2025-03-05', '100.00', { categoryId: dining.id, direction: '不计入收支', is_transfer: '是' });
  const stats = getStatistics(db, { period: 'custom', dateFrom: '2025-03-01', dateTo: '2025-03-31' });
  assert.equal(stats.incomeMinor, 2000);
  assert.equal(stats.expenseMinor, 1234);
  assert.equal(stats.netMinor, 766);
  assert.equal(stats.transactionCount, 2);
  assert.equal(stats.categories.length, 2);
  assert.deepEqual(stats.nonCny.map((row) => [row.currency, row.expenseMinor]), [['USD', 800]]);
}));

test('multiple category filters include descendants and constrain totals and chart data', () => withDb((db) => {
  const food = createCategory(db, { name: 'Food' });
  const dining = createCategory(db, { name: 'Dining', parentId: food.id });
  const transport = createCategory(db, { name: 'Transport' });
  const taxi = createCategory(db, { name: 'Taxi', parentId: transport.id });
  add(db, '2025-01-10', '10.00', { categoryId: dining.id });
  add(db, '2025-01-11', '20.00', { categoryId: taxi.id });
  add(db, '2025-01-12', '30.00', { categoryId: taxi.id });
  const stats = getStatistics(db, { period: 'custom', dateFrom: '2025-01-01', dateTo: '2025-01-31', categoryIds: [String(food.id), String(taxi.id)] });
  assert.equal(stats.expenseMinor, 6000);
  assert.equal(stats.transactionCount, 3);
  assert.deepEqual(stats.categories.map((row) => row.expenseMinor).sort((a,b) => a-b), [1000, 5000]);
}));

test('statistics HTTP API returns selected period, category filter results and validation errors', async () => withDb(async (db) => {
  const category = createCategory(db, { name: 'Food' });
  add(db, '2025-03-04', '9.50', { categoryId: category.id });
  const handler = createRequestHandler({ publicRoot: path.join(__dirname, '..', 'app', 'public'), db });
  async function get(url) {
    const result = { status: 200, body: '' };
    const req = Readable.from([]); req.method = 'GET'; req.url = url;
    await handler(req, { writeHead(status) { result.status = status; }, end(body = '') { result.body = String(body); } });
    return { status: result.status, payload: JSON.parse(result.body || '{}') };
  }
  const result = await get(`/api/stats?period=week&anchorDate=2025-03-05&categoryIds=${category.id}`);
  assert.equal(result.status, 200);
  assert.equal(result.payload.range.dateFrom, '2025-03-03');
  assert.equal(result.payload.range.dateTo, '2025-03-09');
  assert.equal(result.payload.expenseMinor, 950);
  assert.equal((await get('/api/stats?period=unknown')).status, 400);
}));

