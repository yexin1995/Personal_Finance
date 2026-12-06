const { mergeTransactionNote } = require('./transaction-notes');
const path = require('node:path');
const { createRequire } = require('node:module');
const { createImportCategoryMatcher } = require('./import-category-memory');
const { amountToMinor } = require('./legacy-migration');

const projectRequire = createRequire(path.resolve(__dirname, '../../bookkeeping/package.json'));
const XLSX = projectRequire('xlsx');
const iconv = projectRequire('iconv-lite');

function parseImportFile({ buffer, filename, db }) {
  const extension = path.extname(String(filename)).toLowerCase();
  const name = path.basename(String(filename)).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 180) || '账单文件';
  if (!['.csv', '.xlsx'].includes(extension)) throw new Error('暂不支持此文件格式。');
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw new Error('账单文件为空。');
  if (buffer.length > 15 * 1024 * 1024) throw new Error('账单文件不能超过 15 MB。');
  let rows;
  if (extension === '.xlsx') {
    let workbook;
    try { workbook = XLSX.read(buffer, { type: 'buffer', cellDates: true }); }
    catch { throw new Error('无法读取 XLSX 文件，请确认文件未损坏。'); }
    rows = workbook.SheetNames.flatMap((sheet) => XLSX.utils.sheet_to_json(workbook.Sheets[sheet], { header: 1, raw: true, defval: '' }));
  } else {
    const decoded = decodeCsv(buffer);
    rows = parseCsvRows(decoded);
  }
  const found = findHeader(rows, extension);
  if (!found) throw new Error('未识别账单表头。请上传微信账单 CSV/XLSX 或支付宝账单 CSV。');
  const { headerIndex, headers, provider } = found;
  const source = provider === 'wechat' ? '微信' : '支付宝';
  const parsed = [];
  const matchCategory = createImportCategoryMatcher(db);
  for (let index = headerIndex + 1; index < rows.length; index += 1) {
    const values = rows[index] || [];
    if (!values.some((value) => String(value ?? '').trim())) continue;
    const getRaw = (...aliases) => cell(values, headers, aliases);
    const get = (...aliases) => String(getRaw(...aliases) ?? '').trim();
    const rowNumber = index + 1;
    try {
      const dateTime = parseDateTime(getRaw('交易时间', '记录时间', '交易创建时间', '付款时间'));
      const directionRaw = get('收/支', '收支类型', '收支', '交易方向');
      const type = get('交易类型', '交易分类', '商品说明', '业务类型');
      let direction = normalizeDirection(directionRaw);
      if (!direction) throw new Error('无法识别收支方向');
      const amountText = get('金额(元)', '金额', '金额（元）', '交易金额');
      const { amountMinor, currency } = parseAmount(amountText);
      const merchant = get('交易对方', '商家名称', '对方', '商户名称', '商户');
      const description = get('商品', '商品说明', '商品名称', '交易说明', '说明');
      const status = get('当前状态', '交易状态', '状态');
      if (/已关闭|已撤销|交易关闭|交易失败|已取消/.test(status)) throw new Error(`交易状态为${status}`);
      const transactionId = get('交易单号', '交易订单号', '订单号', '交易号');
      const account = get('支付方式', '收/付款方式', '资金渠道', '付款方式');
      const originalCategory = get('交易类型', '交易分类', '收支类型');
      const sourceCategory = get('分类', '交易分类', '原分类');
      const note = get('备注', '交易备注');
      const isRefund = /退款|退货|refund/i.test(`${type} ${originalCategory} ${directionRaw} ${description}`) ? '是' : '否';
      const isTransfer = /转账|充值|提现/.test(`${type} ${originalCategory}`) || direction === '不计入收支' ? '是' : '否';
      if (/退款|退货/.test(`${type} ${originalCategory}`) && direction === '支出') direction = '收入';
      const category = matchCategory({ ...dateTime, merchant, note, description, sourceCategory, direction, isRefund: isRefund === '是', isTransfer: isTransfer === '是' });
      const importCategoryMatch = category ? {
        categoryLabel: [category.category_l1,category.category_l2].filter(Boolean).join(' / '),
        reason: category.reason, basis: category.basis,
      } : null;
      parsed.push({ rowNumber, status: 'ready', duplicate_reason: '', is_selected: 1, validation_error: '', source_transaction_id: transactionId,
        transaction: { date: dateTime.date, time: dateTime.time, source, account, direction, amount: (amountMinor / 100).toFixed(2), currency,
          categoryId: category?.category_id ?? '', category_l1: category?.category_l1 ?? '', category_l2: category?.category_l2 ?? '',
          merchant, sourceCategory, importCategoryMatch, classificationOrigin: category?.origin ?? 'unclassified',
          classificationText: description, transaction_type: type, is_refund: isRefund, is_transfer: isTransfer, note: mergeTransactionNote(description, note),
          external_transaction_id: transactionId, raw_source_file: name } });
    } catch (error) {
      parsed.push({ rowNumber, status: 'invalid', duplicate_reason: '', is_selected: 0, validation_error: error.message, source_transaction_id: '', transaction: null });
    }
  }
  return { source, fileName: name, format: extension.slice(1), rows: parsed };
}

function decodeCsv(buffer) {
  if (buffer.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))) return buffer.toString('utf8');
  const utf8 = buffer.toString('utf8');
  if (!utf8.includes('\uFFFD')) return utf8;
  for (const encoding of ['gb18030', 'gbk']) if (iconv.encodingExists(encoding)) return iconv.decode(buffer, encoding);
  return utf8;
}

function parseCsvRows(input) {
  const rows = [];
  let row = [], value = '', quoted = false;
  const text = String(input).replace(/^\uFEFF/, '');
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') { value += '"'; index += 1; }
      else if (char === '"') quoted = false;
      else value += char;
    } else if (char === '"') quoted = true;
    else if (char === ',') { row.push(value); value = ''; }
    else if (char === '\n' || char === '\r') {
      row.push(value); value = '';
      if (row.some((cellValue) => cellValue !== '')) rows.push(row);
      row = [];
      if (char === '\r' && text[index + 1] === '\n') index += 1;
    } else value += char;
  }
  if (value || row.length) { row.push(value); rows.push(row); }
  return rows;
}

function normalizeHeader(value) { return String(value ?? '').replace(/[\s\u3000]/g, '').trim(); }
function findHeader(rows, extension) {
  for (let headerIndex = 0; headerIndex < Math.min(rows.length, 80); headerIndex += 1) {
    const headers = rows[headerIndex].map(normalizeHeader);
    if (headers.includes('金额(元)') && headers.includes('收/支') && headers.includes('交易时间')) return { headerIndex, headers, provider: 'wechat' };
    if ((headers.includes('收支类型') || headers.includes('收/支')) && (headers.includes('记录时间') || headers.includes('交易时间')) && (headers.includes('金额') || headers.includes('金额(元)'))) return { headerIndex, headers, provider: 'alipay' };
  }
  return null;
}
function cell(values, headers, aliases) {
  const index = headers.findIndex((header) => aliases.map(normalizeHeader).includes(header));
  return index < 0 ? '' : values[index] ?? '';
}
function parseDateTime(value) {
  let date;
  if (value instanceof Date) date = value;
  else if (typeof value === 'number') date = new Date(Date.UTC(1899, 11, 30) + Math.round(value * 86400000));
  else {
    const text = String(value ?? '').trim().replace(/[年月]/g, '-').replace(/日/g, '').replace(/\//g, '-');
    if (/^\d{4,5}(?:\.\d+)?$/.test(text)) date = new Date(Date.UTC(1899, 11, 30) + Math.round(Number(text) * 86400000));
    if (date) return { date: date.toISOString().slice(0, 10), time: date.toISOString().slice(11, 19) === '00:00:00' ? '' : date.toISOString().slice(11, 19) };
    const match = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
    if (!match) throw new Error('无法识别交易日期');
    const [, year, month, day, hour = '00', minute = '00', second = '00'] = match;
    date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second)));
    if (date.getUTCFullYear() !== Number(year) || date.getUTCMonth() !== Number(month) - 1 || date.getUTCDate() !== Number(day)) throw new Error('交易日期无效');
  }
  if (!Number.isFinite(date.getTime())) throw new Error('无法识别交易日期');
  return { date: date.toISOString().slice(0, 10), time: date.toISOString().slice(11, 19) === '00:00:00' ? '' : date.toISOString().slice(11, 19) };
}
function normalizeDirection(value) {
  const direction = String(value ?? '').trim();
  if (/^(收入|收|入)$/.test(direction)) return '收入';
  if (/^(支出|支|出)$/.test(direction)) return '支出';
  if (/不计收支|不计入收支/.test(direction)) return '不计入收支';
  return '';
}
function parseAmount(value) {
  let text = String(value ?? '').trim().replace(/[￥¥,，\s]/g, '');
  let currency = 'CNY';
  const currencyMatch = text.match(/^([A-Z]{3})/i);
  if (currencyMatch) { currency = currencyMatch[1].toUpperCase(); text = text.slice(currencyMatch[0].length); }
  const minor = amountToMinor(text, '金额');
  if (minor < 0) throw new Error('金额不能为负数');
  return { amountMinor: minor, currency };
}

module.exports = { decodeCsv, findHeader, normalizeDirection, parseAmount, parseCsvRows, parseDateTime, parseImportFile };
