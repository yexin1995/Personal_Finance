const genericText = /^(?:其他|未分类|微信(?:支付|转账)?|支付宝(?:转账)?|财付通|消费|购物|支出|收入|收款|付款|转账|二维码收款|扫码(?:收款|付款|支付)|先乘车后付款|交易成功|美团|淘宝|京东)[\s。！!]*$/u;

function referenceText(value) {
  return String(value ?? '').normalize('NFKC')
    .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, '')
    .replace(/(?:\+?86[\s-]*)?1[3-9](?:[\s-]*\d){9}(?!\d)/g, '')
    .replace(/[a-z]*\d{6,}[a-z\d-]*/gi, '')
    .replace(/\s+/g, ' ').trim().slice(0, 160);
}

function meaningfulText(value) {
  const normalized = referenceText(value).toLowerCase();
  return genericText.test(normalized) ? '' : normalized;
}

function merchantName(value) {
  const name = String(value ?? '').trim().normalize('NFKC');
  return /^[\p{L}\p{N}][\p{L}\p{N} .·()&-]{1,49}$/u.test(name)
    && /\p{L}/u.test(name) && meaningfulText(name) ? name : '';
}

function comparableText(value) {
  return meaningfulText(value)
    .replace(/置物盒|整理盒/g, '收纳盒')
    .replace(/(?:微信支付|支付宝|扫码付款|扫码支付|交易成功)/g, '')
    .trim();
}

function textTerms(value) {
  const terms = new Set();
  for (const part of value.match(/[\p{Script=Han}]+|[a-z][a-z0-9]+/gu) || []) {
    if (/[a-z]/.test(part)) terms.add(part);
    else for (let index = 0; index < part.length - 1; index += 1) terms.add(part.slice(index, index + 2));
  }
  return terms;
}

function usableCategory(row) {
  return row.active && !['其他', '退款', '未分类'].includes(row.category_l1) && row.category_l2 !== '其他';
}

function isEarlier(row, transaction) {
  return row.date < transaction.date || (row.date === transaction.date && row.time && transaction.time
    && row.time.padEnd(8, ':00') < transaction.time.padEnd(8, ':00'));
}

function createImportCategoryHistory(db) {
  const rows = db.prepare(`
    SELECT t.date,t.time,t.direction,t.merchant,t.note,t.classification_origin,
      c.id AS category_id,COALESCE(p.name,c.name) AS category_l1,
      CASE WHEN p.id IS NOT NULL THEN c.name ELSE '' END AS category_l2,
      (c.is_active=1 AND (c.parent_id IS NULL OR p.is_active=1)) AS active
    FROM transactions t JOIN categories c ON t.category_id=c.id
    LEFT JOIN categories p ON c.parent_id=p.id
    WHERE t.is_deleted=0 AND t.is_refund='否' AND t.is_transfer='否'
      AND t.direction IN ('收入','支出') AND c.domain='cashflow'
    ORDER BY t.date DESC,t.time DESC,t.transaction_id DESC
  `).all().map(row => {
    const identity = merchantName(row.merchant) || merchantName(row.note);
    const memo = comparableText(row.note);
    return { ...row, identity, memo, terms: textTerms(memo) };
  });

  function suggestExact(transaction) {
    const identity = merchantName(transaction.merchant) || merchantName(transaction.note);
    if (!identity) return null;
    // A note with a specific purchase can change the category for the same merchant.
    const detail = comparableText([transaction.note, transaction.classificationText].filter(Boolean).join(' '));
    if (detail && detail !== comparableText(identity)) return null;
    const sameMerchant = rows.filter(row => row.direction === transaction.direction
      && row.identity === identity && isEarlier(row, transaction));
    const counts = new Map();
    for (const row of sameMerchant) {
      const group = counts.get(row.category_id) || { row, confirmed: 0, total: 0 };
      group.total += 1;
      if (!['ai', 'history'].includes(row.classification_origin)) group.confirmed += 1;
      counts.set(row.category_id, group);
    }
    const best = [...counts.values()].find(({ row, confirmed, total }) => usableCategory(row)
      && confirmed >= 3 && total / sameMerchant.length >= 0.9
      && !sameMerchant.some(candidate => candidate.classification_origin === 'manual' && candidate.category_id !== row.category_id));
    return best ? { ...best.row, basis: '历史记录', origin: 'history',
      reason: `同名且同收支方向的历史记录中，${best.total}/${sameMerchant.length} 笔归到此分类。` } : null;
  }

  function findExamples(transaction) {
    if (!transaction.date || transaction.is_refund === '是' || transaction.is_transfer === '是') return [];
    const identity = merchantName(transaction.merchant) || merchantName(transaction.note);
    const memo = comparableText(transaction.note || transaction.classificationText);
    const terms = textTerms(memo);
    const matches = [];
    for (const row of rows) {
      if (row.direction !== transaction.direction || !usableCategory(row) || !isEarlier(row, transaction)) continue;
      const sameMerchant = Boolean(identity && identity === row.identity);
      let shared = 0;
      for (const term of terms) if (row.terms.has(term)) shared += 1;
      const similarity = shared ? (2 * shared) / (terms.size + row.terms.size) : 0;
      const sameMemo = Boolean(memo && memo === row.memo && terms.size);
      if (!sameMerchant && !sameMemo && (shared < 2 || similarity < 0.25)) continue;
      const weight = row.classification_origin === 'manual' ? 0.18 : ['ai', 'history'].includes(row.classification_origin) ? -0.15 : 0;
      const description = meaningfulText(row.note) ? referenceText(row.note) : referenceText(row.identity);
      if (description) matches.push({ row, description, score: similarity + (sameMerchant ? 0.4 : 0) + (sameMemo ? 0.25 : 0) + weight });
    }
    matches.sort((left, right) => right.score - left.score);
    const examples = [];
    const seen = new Set();
    for (const { row, description } of matches) {
      const key = description + '\0' + row.category_id;
      if (seen.has(key)) continue;
      seen.add(key);
      examples.push({ description, categoryId: row.category_id,
        source: row.classification_origin === 'manual' ? '用户手动分类' : ['ai', 'history'].includes(row.classification_origin) ? '系统预填后入账' : '历史记录' });
      if (examples.length === 3) break;
    }
    return examples;
  }

  return { findExamples, suggestExact };
}

module.exports = { createImportCategoryHistory, merchantName };
