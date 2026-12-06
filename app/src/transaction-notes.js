const separator = /[；;\r\n]+/;
function comparisonText(value) {
  return value.normalize('NFKC').toLowerCase().replace(/[\s\u3000]+/gu, ' ').trim().replace(/[，。！？,.!?；;：:]+$/u, '');
}

function mergeTransactionNote(description, note) {
  const detail = String(description ?? '').trim();
  const remark = String(note ?? '').trim();
  const usable = value => value && !/^[/\\\-—]+$/.test(value);
  if (!usable(detail)) return usable(remark) ? remark : '';
  if (!usable(remark)) return detail;
  if (comparisonText(detail) === comparisonText(remark)) return remark;
  const details = detail.split(separator).map(part => part.trim()).filter(Boolean);
  const remarks = remark.split(separator).map(part => part.trim()).filter(Boolean);
  const remarkKeys = new Set(remarks.map(comparisonText));
  const detailKeys = new Set(details.map(comparisonText));
  if (details.every(part => remarkKeys.has(comparisonText(part)))) return remark;
  if (remarks.every(part => detailKeys.has(comparisonText(part)))) return detail;
  const additions = details.filter(part => !remarkKeys.has(comparisonText(part)));
  return (additions.length === details.length ? detail : additions.join('\n')) + '\n' + remark;
}

module.exports = { mergeTransactionNote };
