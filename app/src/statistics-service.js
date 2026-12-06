const { listCategories } = require('./category-service');

const PERIODS = new Set(['week', 'month', 'quarter', 'year', 'custom']);

function resolveRange({ period = 'month', dateFrom, dateTo, anchorDate } = {}) {
  if (!PERIODS.has(period)) throw new Error('Statistics period is invalid.');
  if (dateFrom && dateTo) {
    validateDate(dateFrom); validateDate(dateTo);
    if (dateFrom > dateTo) throw new Error('End date must not be earlier than start date.');
    return { dateFrom, dateTo };
  }
  const anchor = anchorDate || new Date().toISOString().slice(0, 10);
  validateDate(anchor);
  if (period === 'custom') {
    validateDate(dateFrom); validateDate(dateTo);
    if (dateFrom > dateTo) throw new Error('End date must not be earlier than start date.');
    return { dateFrom, dateTo };
  }
  const [year, month, day] = anchor.split('-').map(Number);
  if (period === 'year') return { dateFrom: `${year}-01-01`, dateTo: `${year}-12-31` };
  if (period === 'quarter') {
    const firstMonth = Math.floor((month - 1) / 3) * 3 + 1;
    const endMonth = firstMonth + 2;
    return { dateFrom: `${year}-${pad(firstMonth)}-01`, dateTo: `${year}-${pad(endMonth)}-${pad(new Date(Date.UTC(year, endMonth, 0)).getUTCDate())}` };
  }
  if (period === 'week') {
    const date = new Date(Date.UTC(year, month - 1, day));
    const weekday = (date.getUTCDay() + 6) % 7;
    date.setUTCDate(date.getUTCDate() - weekday);
    const start = date.toISOString().slice(0, 10);
    date.setUTCDate(date.getUTCDate() + 6);
    return { dateFrom: start, dateTo: date.toISOString().slice(0, 10) };
  }
  return { dateFrom: `${year}-${pad(month)}-01`, dateTo: `${year}-${pad(month)}-${pad(new Date(Date.UTC(year, month, 0)).getUTCDate())}` };
}

function getStatistics(db, options = {}) {
  const range = resolveRange(options);
  const selectedIds = Array.isArray(options.categoryIds) ? [...new Set(options.categoryIds.map(Number).filter(Number.isSafeInteger))] : [];
  let expandedIds = selectedIds;
  if (selectedIds.length) {
    const children = db.prepare(`SELECT id,parent_id FROM categories WHERE domain='cashflow'`).all();
    const childMap = new Map();
    for (const category of children) if (category.parent_id !== null) childMap.set(Number(category.parent_id), [...(childMap.get(Number(category.parent_id)) || []), Number(category.id)]);
    expandedIds = [...new Set(selectedIds.flatMap((id) => [id, ...(childMap.get(id) || [])]))];
  }
  const conditions = ["t.date>=?", "t.date<=?", "t.is_deleted=0", "t.direction IN ('收入','支出')", "t.is_refund='否'", "t.is_transfer='否'", "t.currency='CNY'"];
  const params = [range.dateFrom, range.dateTo];
  if (expandedIds.length) { conditions.push(`t.category_id IN (${expandedIds.map(() => '?').join(',')})`); params.push(...expandedIds); }
  const where = `WHERE ${conditions.join(' AND ')}`;
  const totals = db.prepare(`SELECT COUNT(*) AS transaction_count,
    COALESCE(SUM(CASE WHEN t.direction='收入' THEN t.amount_minor ELSE 0 END),0) AS income_minor,
    COALESCE(SUM(CASE WHEN t.direction='支出' THEN t.amount_minor ELSE 0 END),0) AS expense_minor
    FROM transactions t ${where}`).get(...params);
  const categoryRows = db.prepare(`SELECT t.category_id,COALESCE(parent.name,category.name,t.category_l1_snapshot,'未分类') AS category_l1,
      CASE WHEN category.parent_id IS NOT NULL THEN category.name ELSE t.category_l2_snapshot END AS category_l2,
      COUNT(*) AS transaction_count,
      COALESCE(SUM(CASE WHEN t.direction='收入' THEN t.amount_minor ELSE 0 END),0) AS income_minor,
      COALESCE(SUM(CASE WHEN t.direction='支出' THEN t.amount_minor ELSE 0 END),0) AS expense_minor
    FROM transactions t LEFT JOIN categories category ON category.id=t.category_id LEFT JOIN categories parent ON parent.id=category.parent_id
    ${where} GROUP BY t.category_id,category_l1,category_l2 ORDER BY expense_minor DESC,income_minor DESC,category_l1,category_l2`).all(...params);
  const period = options.period || 'month';
  let bucket;
  if (period === 'week') bucket = "date(t.date, '-' || ((CAST(strftime('%w', t.date) AS INTEGER) + 6) % 7) || ' days')";
  else if (period === 'quarter') bucket = "substr(t.date,1,4) || '-Q' || ((CAST(substr(t.date,6,2) AS INTEGER) + 2) / 3)";
  else if (period === 'year') bucket = "substr(t.date,1,4)";
  else bucket = "substr(t.date,1,7)";
  const trendRows = db.prepare(`SELECT ${bucket} AS period,
      COALESCE(SUM(CASE WHEN t.direction='收入' THEN t.amount_minor ELSE 0 END),0) AS income_minor,
      COALESCE(SUM(CASE WHEN t.direction='支出' THEN t.amount_minor ELSE 0 END),0) AS expense_minor
    FROM transactions t ${where} GROUP BY period ORDER BY period`).all(...params);
  const nonCnyConditions = conditions.filter((condition) => condition !== "t.currency='CNY'");
  const nonCnyParams = params.slice(0, 2);
  if (expandedIds.length) nonCnyParams.push(...expandedIds);
  const nonCny = db.prepare(`SELECT t.currency,COUNT(*) AS transaction_count,
      COALESCE(SUM(CASE WHEN t.direction='收入' THEN t.amount_minor ELSE 0 END),0) AS income_minor,
      COALESCE(SUM(CASE WHEN t.direction='支出' THEN t.amount_minor ELSE 0 END),0) AS expense_minor
    FROM transactions t WHERE ${nonCnyConditions.join(' AND ')} AND t.currency<>'CNY'
    GROUP BY t.currency ORDER BY t.currency`).all(...nonCnyParams);
  return {
    range, period: options.period || 'month', transactionCount: Number(totals.transaction_count),
    incomeMinor: Number(totals.income_minor), expenseMinor: Number(totals.expense_minor), netMinor: Number(totals.income_minor) - Number(totals.expense_minor),
    categories: categoryRows.map((row) => ({ categoryId: row.category_id, categoryL1: row.category_l1, categoryL2: row.category_l2,
      transactionCount: Number(row.transaction_count), incomeMinor: Number(row.income_minor), expenseMinor: Number(row.expense_minor) })),
    trend: trendRows.map((row) => ({ period: row.period, incomeMinor: Number(row.income_minor), expenseMinor: Number(row.expense_minor) })),
    nonCny: nonCny.map((row) => ({ currency: row.currency, transactionCount: Number(row.transaction_count), incomeMinor: Number(row.income_minor), expenseMinor: Number(row.expense_minor) })),
    categoryOptions: listCategories(db, { includeInactive: false }),
  };
}

function validateDate(value) {
  let normalized = '';
  try { normalized = new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10); } catch { /* invalid calendar date */ }
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || normalized !== value) throw new Error('统计日期无效。');
}
function daySpan(from, to) { return (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000; }
function pad(value) { return String(value).padStart(2, '0'); }

module.exports = { PERIODS, getStatistics, resolveRange };
