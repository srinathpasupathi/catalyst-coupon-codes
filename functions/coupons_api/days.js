'use strict';

const HOUR = 60 * 60 * 1000;
const formatters = new Map();

function parts(ms, timeZone) {
  if (!formatters.has(timeZone)) {
    formatters.set(timeZone, new Intl.DateTimeFormat('en-US', {
      timeZone, calendar: 'gregory', numberingSystem: 'latn', hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit'
    }));
  }
  return Object.fromEntries(formatters.get(timeZone).formatToParts(ms).map((p) => [p.type, p.value]));
}

// The calendar day at this moment in the shop, as YYYY-MM-DD.
function dayAt(ms, timeZone) {
  const p = parts(ms, timeZone);
  return `${p.year}-${p.month}-${p.day}`;
}

function localTime(ms, timeZone) {
  const p = parts(ms, timeZone);
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
}

function isDay(value) {
  if (typeof value !== 'string' || !/^20\d\d-\d\d-\d\d$/.test(value)) return false;
  const ms = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(ms) && new Date(ms).toISOString().startsWith(value);
}

function nextDay(day) {
  return new Date(Date.parse(`${day}T00:00:00Z`) + 24 * HOUR).toISOString().slice(0, 10);
}

// The first moment of a day in the shop's time zone, in milliseconds since 1970. This looks for the moment when the
// date changes instead of adding an offset, because in some zones the clock jumps over midnight.
function startOfDay(day, timeZone) {
  const utc = Date.parse(`${day}T00:00:00Z`);
  let before = utc - 16 * HOUR;
  let from = utc + 16 * HOUR;
  while (from - before > 1) {
    const middle = Math.floor((before + from) / 2);
    if (dayAt(middle, timeZone) >= day) from = middle; else before = middle;
  }
  return from;
}

module.exports = { dayAt, localTime, isDay, nextDay, startOfDay };
