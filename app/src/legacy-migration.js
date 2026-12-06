const { mergeTransactionNote } = require('./transaction-notes');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { openDatabase } = require('./database');
const { parseCsv } = require('./csv');

const LEDGER_HEADERS = [
  'transaction_id', 'date', 'time', 'month', 'source', 'account', 'direction', 'amount', 'currency',
  'category_l1', 'category_l2', 'merchant', 'description', 'transaction_type', 'is_refund', 'is_transfer', 'note', 'raw_source_file',
];
const RULE_HEADERS = ['merchant', 'category_l1', 'category_l2', 'count', 'total_amount', 'status'];
const EXCLUDED_CATEGORIES = new Set(['不计入收支', '退款']);

function sha256(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function amountToMinor(raw, context) {
  const text = String(raw ?? '').trim().replaceAll(',', '');
  if (!/^-?\d+(?:\.\d{1,2})?$/.test(text)) throw new Error(`${context} 金额格式无效。`);
  const negative = text.startsWith('-');
  const unsigned = negative ? text.slice(1) : text;
  const [whole, fraction = ''] = unsigned.split('.');
  const minor = Number(whole) * 100 + Number((fraction + '00').slice(0, 2));
  if (!Number.isSafeInteger(minor)) throw new Error(`${context} 金额超出安全范围。`);
  return negative ? -minor : minor;
}

function parseTable(filePath, expectedHeaders) {
  if (!fs.existsSync(filePath)) throw new Error(`找不到历史数据文件：${path.basename(filePath)}`);
  const rows = parseCsv(fs.readFileSync(filePath, 'utf8'));
  if (!rows.length) throw new Error(`${path.basename(filePath)} 是空文件。`);
  const headers = rows[0].map((value) => value.trim());
  if (headers.length !== expectedHeaders.length || expectedHeaders.some((header) => !headers.includes(header))) {
    throw new Error(`${path.basename(filePath)} 表头与预期不一致。`);
  }
  const indexes = Object.fromEntries(expectedHeaders.map((header) => [header, headers.indexOf(header)]));
  return rows.slice(1).map((values, index) => {
    const rowNumber = index + 2;
    if (values.length !== headers.length) throw new Error(`${path.basename(filePath)} 第 ${rowNumber} 行列数不正确。`);
    return Object.fromEntries(expectedHeaders.map((header) => [header, values[indexes[header]] ?? '']));
  });
}

function validateDate(date, rowNumber) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date) {
    throw new Error(`主账本第 ${rowNumber} 行日期无效。`);
  }
}

function summarize(transactions) {
  const summary = {
    transactionCount: transactions.length,
    minDate: null,
    maxDate: null,
    directionCounts: {},
    currencyCounts: {},
    includedCnyIncomeMinor: 0,
    includedCnyExpenseMinor: 0,
    categoryCount: 0,
    categoryRuleCount: 0,
  };
  for (const tx of transactions) {
    summary.minDate = summary.minDate === null || tx.date < summary.minDate ? tx.date : summary.minDate;
    summary.maxDate = summary.maxDate === null || tx.date > summary.maxDate ? tx.date : summary.maxDate;
    summary.directionCounts[tx.direction] = (summary.directionCounts[tx.direction] || 0) + 1;
    summary.currencyCounts[tx.currency] = (summary.currencyCounts[tx.currency] || 0) + 1;
    if (tx.currency === 'CNY' && tx.is_refund !== '是' && tx.is_transfer !== '是' && !EXCLUDED_CATEGORIES.has(tx.category_l1)) {
      if (tx.direction === '收入') summary.includedCnyIncomeMinor += tx.amount_minor;
      if (tx.direction === '支出') summary.includedCnyExpenseMinor += tx.amount_minor;
    }
  }
  return summary;
}

function migrateLegacy({ databasePath, ledgerPath, rulesPath, snapshotDirectory, reportPath }) {
  const hashes = { ledger: sha256(ledgerPath), rules: sha256(rulesPath) };
  const transactions = parseTable(ledgerPath, LEDGER_HEADERS).map((row, index) => {
    const rowNumber = index + 2;
    validateDate(row.date, rowNumber);
    const amount_minor = amountToMinor(row.amount, `主账本第 ${rowNumber} 行`);
    if (amount_minor < 0) throw new Error(`主账本第 ${rowNumber} 行金额不能为负数，请核对源账本方向和值。`);
    if (!row.transaction_id.trim()) throw new Error(`主账本第 ${rowNumber} 行缺少交易 ID。`);
    if (!['收入', '支出', '不计入收支'].includes(row.direction)) throw new Error(`主账本第 ${rowNumber} 行收支方向无效。`);
    if (!['是', '否'].includes(row.is_refund) || !['是', '否'].includes(row.is_transfer)) throw new Error(`主账本第 ${rowNumber} 行退款/转账标记无效。`);
    return { ...row, amount_minor };
  });
  const ids = new Set();
  for (const tx of transactions) {
    if (ids.has(tx.transaction_id)) throw new Error(`主账本存在重复交易 ID：${tx.transaction_id}`);
    ids.add(tx.transaction_id);
  }
  const rules = parseTable(rulesPath, RULE_HEADERS).map((row, index) => ({
    ...row,
    count: Number(row.count),
    total_amount_minor: amountToMinor(row.total_amount, `分类规则第 ${index + 2} 行`),
  }));
  if (rules.some((row) => !Number.isSafeInteger(row.count) || row.count < 0)) throw new Error('分类规则中存在无效的匹配次数。');

  const summary = summarize(transactions);
  const categoryPairs = new Map();
  for (const row of [...transactions, ...rules]) {
    if (!row.category_l1) continue;
    categoryPairs.set(`${row.category_l1}\0`, { l1: row.category_l1, l2: '' });
    if (row.category_l2) categoryPairs.set(`${row.category_l1}\0${row.category_l2}`, { l1: row.category_l1, l2: row.category_l2 });
  }
  summary.categoryCount = categoryPairs.size;
  summary.categoryRuleCount = rules.length;

  const db = openDatabase(databasePath);
  try {
    const existing = db.prepare("SELECT value FROM app_meta WHERE key='legacy_migration_hashes'").get();
    if (existing) {
      if (existing.value === JSON.stringify(hashes)) return { alreadyMigrated: true, hashes, summary: JSON.parse(db.prepare("SELECT value FROM app_meta WHERE key='legacy_migration_report'").get().value) };
      throw new Error('检测到历史账本与上次迁移来源不同。为避免重复或覆盖，不会自动重新迁移。');
    }
    if (db.prepare('SELECT COUNT(*) AS count FROM transactions').get().count > 0) {
      throw new Error('新账本已有交易数据，不能直接执行首次历史迁移。');
    }

    fs.mkdirSync(snapshotDirectory, { recursive: true });
    for (const sourcePath of [ledgerPath, rulesPath]) {
      const targetPath = path.join(snapshotDirectory, path.basename(sourcePath));
      if (!fs.existsSync(targetPath)) fs.copyFileSync(sourcePath, targetPath, fs.constants.COPYFILE_EXCL);
    }

    db.exec('BEGIN IMMEDIATE;');
    try {
      const insertCategory = db.prepare('INSERT INTO categories(domain,parent_id,name,is_active,sort_order) VALUES(\'cashflow\',?,?,1,?)');
      const roots = new Map();
      const categories = new Map();
      for (const pair of categoryPairs.values()) {
        if (!roots.has(pair.l1)) roots.set(pair.l1, insertCategory.run(null, pair.l1, roots.size).lastInsertRowid);
      }
      for (const pair of categoryPairs.values()) {
        if (pair.l2) {
          categories.set(`${pair.l1}\0${pair.l2}`, insertCategory.run(Number(roots.get(pair.l1)), pair.l2, categories.size).lastInsertRowid);
        } else {
          categories.set(`${pair.l1}\0`, roots.get(pair.l1));
        }
      }

      const insertTransaction = db.prepare(`INSERT INTO transactions (
        transaction_id,date,time,month,source,account,direction,amount_minor,currency,category_id,
        category_l1_snapshot,category_l2_snapshot,merchant,transaction_type,is_refund,is_transfer,note,raw_source_file,external_transaction_id
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
      for (const tx of transactions) {
        const category_id = tx.category_l1 ? categories.get(`${tx.category_l1}\0${tx.category_l2}`) ?? null : null;
        insertTransaction.run(tx.transaction_id, tx.date, tx.time, tx.month, tx.source, tx.account, tx.direction, tx.amount_minor, tx.currency, category_id,
          tx.category_l1, tx.category_l2, tx.merchant, tx.transaction_type, tx.is_refund, tx.is_transfer, mergeTransactionNote(tx.description, tx.note), tx.raw_source_file, tx.transaction_id);
      }

      const insertRule = db.prepare('INSERT INTO category_rules(merchant,category_id,count,total_amount_minor,status) VALUES(?,?,?,?,?)');
      for (const rule of rules) {
        const category_id = categories.get(`${rule.category_l1}\0${rule.category_l2}`);
        if (!category_id) throw new Error('分类规则引用了不存在的分类。');
        insertRule.run(rule.merchant, Number(category_id), rule.count, rule.total_amount_minor, rule.status);
      }
      db.prepare('INSERT INTO app_meta(key,value) VALUES(?,?)').run('legacy_migration_hashes', JSON.stringify(hashes));
      db.prepare('INSERT INTO app_meta(key,value) VALUES(?,?)').run('legacy_migration_report', JSON.stringify(summary));
      db.exec('COMMIT;');
    } catch (error) {
      db.exec('ROLLBACK;');
      throw error;
    }
    fs.mkdirSync(path.dirname(reportPath), { recursive: true });
    fs.writeFileSync(reportPath, `${JSON.stringify({ ...summary, hashes }, null, 2)}\n`, 'utf8');
    return { alreadyMigrated: false, hashes, summary };
  } finally {
    db.close();
  }
}

module.exports = { LEDGER_HEADERS, RULE_HEADERS, amountToMinor, migrateLegacy, parseTable, summarize };
