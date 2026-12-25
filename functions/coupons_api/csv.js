'use strict';

const { display } = require('./codes');
const { localTime } = require('./days');

// Quotes where needed. A leading = + - or @ would be read as a formula by spreadsheet programs, so those get an apostrophe.
function cell(value) {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

const HEAD = ['order_id', 'code', 'status', 'order_cents', 'discount_cents', 'currency', 'used_at', 'undone_at', 'time_zone'];

function toCsv(uses, timeZone) {
  const rows = uses.map((u) => [
    u.orderId, display(u.code), u.undoneAt ? 'UNDONE' : 'USED', u.orderCents, u.discountCents, u.currency,
    localTime(u.usedAt, timeZone), u.undoneAt ? localTime(u.undoneAt, timeZone) : '', timeZone
  ]);
  return [HEAD, ...rows].map((row) => row.map(cell).join(',')).join('\r\n') + '\r\n';
}

module.exports = { cell, toCsv };
