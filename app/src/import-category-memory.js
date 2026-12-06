const { matchCategoryRule } = require('./category-service');
const { createImportCategoryHistory, merchantName } = require('./import-category-history');

function categoryFromMemo(note, description) {
  const text = [note, description].filter(Boolean).join('\n').normalize('NFKC');
  if (!text || /退款|退票|改签|报销|转账/.test(text)) return null;
  const daily = /日用品|收纳盒|收纳架|置物架|抽纸|纸巾|湿巾|牙膏|牙刷|洗衣液|垃圾袋|保鲜袋|保鲜膜|洗洁精|洗手液|沐浴露|洗发水|一次性手套|棉签/.test(text);
  const productAboutTrains = /玩具|模型|积木|模拟器/.test(text);
  const expressTrain = !productAboutTrains && /(?:^|[\r\n])(?:高铁|动车)(?:$|[\r\n])|高铁(?:车票|票|出行|往返|行程)|动车(?:组)?(?:车票|票)|(?:乘坐|购买|预订|买了?)\s*(?:高铁|动车)|(?:高铁|动车)[\s·：:]*[GDC]\d{1,5}(?!\d)|(?:^|[^A-Z0-9])[GD]\d{1,5}(?!\d)\s*(?:次|车票|号车)/i.test(text);
  const railTicket = !productAboutTrains && /火车票|铁路客票|铁路车票|12306.*(?:车票|客票)/.test(text);
  if (daily && (expressTrain || railTicket)) return null;
  if (expressTrain) return ['交通','高铁','备注有明确的高铁或动车乘车信息。'];
  if (railTicket) return ['交通','','备注写明铁路客票，未注明车种。'];
  if (daily) return ['购物','日用品','备注写明购买收纳用品或常用日用品。'];
  return null;
}

function createImportCategoryMatcher(db) {
  const rules = new Map();
  let history;
  let categories;

  function getMemoMatch(note, description) {
    const match = categoryFromMemo(note, description);
    if (!match) return null;
    categories ??= db.prepare(`
      SELECT c.id AS category_id,COALESCE(p.name,c.name) AS category_l1,
        CASE WHEN p.id IS NOT NULL THEN c.name ELSE '' END AS category_l2
      FROM categories c LEFT JOIN categories p ON c.parent_id=p.id
      WHERE c.domain='cashflow' AND c.is_active=1 AND (c.parent_id IS NULL OR p.is_active=1)
    `).all();
    const [parent, child, reason] = match;
    const category = categories.find(row => row.category_l1 === parent && row.category_l2 === child);
    return category ? { ...category, basis: '备注匹配', origin: 'memo_rule', reason } : null;
  }

  function getRule(name) {
    if (!rules.has(name)) rules.set(name, matchCategoryRule(db, name));
    return rules.get(name);
  }

  return ({ date, time, merchant, note, description, sourceCategory, direction, isRefund, isTransfer }) => {
    // Refunds and transfers need their own context, even for a known merchant.
    if (isRefund || isTransfer || !['收入','支出'].includes(direction) || /退款|退回|转账/.test(sourceCategory || '')) return null;
    const actualMerchant = String(merchant ?? '').trim();
    const merchantRule = actualMerchant && getRule(actualMerchant);
    if (merchantRule) return { ...merchantRule, basis: '商户规则', origin: 'merchant_rule', reason: '已匹配商户「' + actualMerchant + '」的分类规则。' };

    const noteName = merchantName(note);
    const noteRule = noteName && getRule(String(note).trim());
    if (noteRule) return { ...noteRule, basis: '商户规则', origin: 'merchant_rule', reason: '备注与商户「' + noteName + '」的规则名称完全一致。' };
    if (direction === '支出') {
      const memoMatch = getMemoMatch(note, description);
      if (memoMatch) return memoMatch;
    }
    history ??= createImportCategoryHistory(db);
    return history.suggestExact({ date, time, merchant, note, classificationText: description, direction });
  };
}

module.exports = { createImportCategoryMatcher };
