const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase } = require('../app/src/database');
const { encodeCsvRow, parseCsv } = require('../app/src/csv');
const { LEDGER_HEADERS, RULE_HEADERS, migrateLegacy } = require('../app/src/legacy-migration');

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'finance-legacy-'));
  const ledgerPath = path.join(root, 'personal_ledger.csv');
  const rulesPath = path.join(root, 'category_rules.csv');
  const dbPath = path.join(root, 'app', 'data', 'finance.sqlite');
  const snapshots = path.join(root, 'app', 'data', 'migration-originals');
  const report = path.join(root, 'app', 'data', 'migration-report.json');
  const record = {
    transaction_id: 'legacy-1', date: '2025-01-02', time: '10:11:12', month: '2025-01', source: '微信', account: '零钱',
    direction: '支出', amount: '12.35', currency: 'CNY', category_l1: '餐饮', category_l2: '正餐', merchant: '测试,商户',
    description: '说明\n含有换行', transaction_type: '支付', is_refund: '否', is_transfer: '否', note: '保留"引用"', raw_source_file: 'fixture.csv',
  };
  const record2 = { ...record, transaction_id: 'legacy-2', date: '2025-01-03', direction: '收入', amount: '100.00', category_l1: '收入', category_l2: '工资收入', merchant: '测试单位', description: '', note: '' };
  const record3 = { ...record, transaction_id: 'legacy-3', date: '2025-01-04', amount: '20.00', category_l1: '不计入收支', category_l2: '账户转账', is_transfer: '是' };
  const records = [record, record2, record3];
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(ledgerPath, `\uFEFF${[LEDGER_HEADERS, ...records.map((row) => LEDGER_HEADERS.map((key) => row[key]))].map(encodeCsvRow).join('\r\n')}\r\n`, 'utf8');
  const rule = { merchant: '测试,商户', category_l1: '餐饮', category_l2: '正餐', count: '5', total_amount: '61.75', status: '生效' };
  fs.writeFileSync(rulesPath, [RULE_HEADERS, ...[rule].map((row) => RULE_HEADERS.map((key) => row[key]))].map(encodeCsvRow).join('\n'), 'utf8');
  return { root, ledgerPath, rulesPath, dbPath, snapshots, report, records, rule };
}

function runMigration(f) {
  return migrateLegacy({ databasePath: f.dbPath, ledgerPath: f.ledgerPath, rulesPath: f.rulesPath, snapshotDirectory: f.snapshots, reportPath: f.report });
}

test('CSV parser handles BOM, quotes, commas and embedded newlines', () => {
  const rows = parseCsv('\uFEFFa,b\r\n"x,y","say ""hi""\nthere"\r\n');
  assert.deepEqual(rows, [['a', 'b'], ['x,y', 'say "hi"\nthere']]);
});

test('legacy migration preserves fields, totals, category rules and source snapshots', () => {
  const f = fixture();
  try {
    const originalLedgerHash = require('node:crypto').createHash('sha256').update(fs.readFileSync(f.ledgerPath)).digest('hex');
    const result = runMigration(f);
    assert.equal(result.alreadyMigrated, false);
    assert.equal(result.summary.transactionCount, 3);
    assert.equal(result.summary.minDate, '2025-01-02');
    assert.equal(result.summary.maxDate, '2025-01-04');
    assert.equal(result.summary.includedCnyIncomeMinor, 10000);
    assert.equal(result.summary.includedCnyExpenseMinor, 1235);
    assert.equal(result.summary.categoryRuleCount, 1);
    assert.equal(fs.readFileSync(f.snapshots + path.sep + 'personal_ledger.csv').length, fs.statSync(f.ledgerPath).size);
    assert.equal(require('node:crypto').createHash('sha256').update(fs.readFileSync(f.ledgerPath)).digest('hex'), originalLedgerHash);
    assert.equal(JSON.parse(fs.readFileSync(f.report, 'utf8')).transactionCount, 3);

    const db = openDatabase(f.dbPath);
    try {
      const rows = db.prepare('SELECT * FROM transactions ORDER BY transaction_id').all();
      assert.equal(rows.length, 3);
      assert.equal(rows[0].amount_minor, 1235);
      assert.equal(rows[0].external_transaction_id, 'legacy-1');
      assert.equal(rows[0].merchant, '测试,商户');
      assert.equal(rows[0].note, '说明\n含有换行\n保留"引用"');
      assert.equal(rows[2].is_transfer, '是');
      assert.equal(db.prepare('SELECT COUNT(*) AS count FROM category_rules').get().count, 1);
      assert.equal(db.prepare('SELECT COUNT(*) AS count FROM categories').get().count, result.summary.categoryCount);
    } finally { db.close(); }
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});

test('migration is idempotent for same sources and refuses changed sources', () => {
  const f = fixture();
  try {
    assert.equal(runMigration(f).alreadyMigrated, false);
    assert.equal(runMigration(f).alreadyMigrated, true);
    fs.appendFileSync(f.ledgerPath, '\n');
    assert.throws(() => runMigration(f), /来源不同/);
    const db = openDatabase(f.dbPath);
    try { assert.equal(db.prepare('SELECT COUNT(*) AS count FROM transactions').get().count, 3); }
    finally { db.close(); }
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});

test('invalid source data is rejected before any transaction is imported', () => {
  const f = fixture();
  try {
    fs.writeFileSync(f.ledgerPath, fs.readFileSync(f.ledgerPath, 'utf8').replace('2025-01-02', '2025-02-30'), 'utf8');
    assert.throws(() => runMigration(f), /日期无效/);
    const db = openDatabase(f.dbPath);
    try { assert.equal(db.prepare('SELECT COUNT(*) AS count FROM transactions').get().count, 0); }
    finally { db.close(); }
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});

test('legacy migration refuses to merge into a non-empty ledger', () => {
  const f = fixture();
  try {
    const db = openDatabase(f.dbPath);
    db.prepare(`INSERT INTO transactions(transaction_id,date,direction,amount_minor) VALUES('manual','2025-01-01','支出',100)`).run();
    db.close();
    assert.throws(() => runMigration(f), /新账本已有交易数据/);
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});
