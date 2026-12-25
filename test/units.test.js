'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { ALPHABET, LENGTH, randomCode, normalize, display } = require('../functions/coupons_api/codes');
const { startOfDay, dayAt, isDay, nextDay, localTime } = require('../functions/coupons_api/days');
const { discount, freePlaces } = require('../functions/coupons_api/coupons');

test('codes have no characters that look alike, and use the whole alphabet', () => {
  assert.doesNotMatch(ALPHABET, /[0OQ1IL2Z5S6G8BUAE]/);
  assert.equal(new Set(ALPHABET).size, ALPHABET.length);
  assert.ok(ALPHABET.length ** LENGTH > 2e15);
  const codes = Array.from({ length: 2000 }, randomCode);
  assert.equal(new Set(codes).size, 2000);
  assert.equal(new Set(codes.join('')).size, ALPHABET.length);
  for (const code of codes) assert.equal(normalize(display(code).toLowerCase()), code);
});

test('text that cannot be a code is refused before it reaches a query', () => {
  for (const typed of ['', 'CCCCDDDDFFF', 'CCCCDDDDFFFFF', 'CCCCDDDDFFF0', "CCCCDDDDFFF'", 'CCCCDDDDFFF\u212A', null, 5]) assert.equal(normalize(typed), null);
});

test('the day starts at the right moment in every zone, also when the clock changes', () => {
  for (const [day, zone, expected] of [
    ['2027-01-01', 'Asia/Kolkata', '2026-12-31T18:30:00.000Z'],
    ['2027-01-01', 'Pacific/Kiritimati', '2026-12-31T10:00:00.000Z'],
    ['2027-01-01', 'Pacific/Pago_Pago', '2027-01-01T11:00:00.000Z'],
    ['2026-03-08', 'America/New_York', '2026-03-08T05:00:00.000Z'],
    ['2026-03-09', 'America/New_York', '2026-03-09T04:00:00.000Z'], // the day before had 23 hours
    ['2026-11-02', 'America/New_York', '2026-11-02T05:00:00.000Z'], // the day before had 25 hours
    ['2024-09-08', 'America/Santiago', '2024-09-08T04:00:00.000Z'] // there was no midnight: 23:59 was followed by 01:00
  ]) {
    const start = startOfDay(day, zone);
    assert.equal(new Date(start).toISOString(), expected, `${day} ${zone}`);
    assert.equal(dayAt(start, zone), day);
    assert.ok(dayAt(start - 1, zone) < day);
  }
  assert.equal(nextDay('2028-02-28'), '2028-02-29');
  assert.equal(nextDay('2026-12-31'), '2027-01-01');
  assert.equal(isDay('2027-02-29'), false);
  assert.equal(localTime(Date.parse('2026-12-31T18:30:00Z'), 'Asia/Kolkata'), '2027-01-01 00:00:00');
});

test('discounts are whole cents and never more than the order', () => {
  assert.equal(discount({ kind: 'percent', value: 10 }, 1999), 199);
  assert.equal(discount({ kind: 'percent', value: 29 }, 100), 29); // 100 * 0.29 is 28.999... with fractions
  assert.equal(discount({ kind: 'percent', value: 100 }, 1999), 1999);
  assert.equal(discount({ kind: 'cents', value: 500 }, 1999), 500);
  assert.equal(discount({ kind: 'cents', value: 5000 }, 1999), 1999);
  assert.equal(discount({ kind: 'percent', value: 99 }, 1_000_000_000), 990_000_000);
});

test('a place is free when it was never taken, or when its last use was undone', () => {
  const places = (used, undone) => freePlaces('C', 3, used, undone).map((f) => `${f.place}:${f.round}`);
  assert.deepEqual(places([], []), ['1:1', '2:1', '3:1']);
  assert.deepEqual(places(['C:1:1', 'C:2:1'], ['C:2:1']), ['2:2', '3:1']);
  assert.deepEqual(places(['C:1:1', 'C:1:2', 'C:2:1', 'C:3:1'], ['C:1:1']), []);
  assert.deepEqual(places(['C:1:2', 'C:1:1'], ['C:1:1', 'C:1:2']), ['1:3', '2:1', '3:1']);
});
