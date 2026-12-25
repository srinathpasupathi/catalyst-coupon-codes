'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setup, KEY } = require('./helpers');
const schema = require('./schema');
const { cell } = require('../functions/coupons_api/csv');

const app = setup();
const errorOf = (answer) => answer.body.error.code;
const check = (code, extra = {}) => app.post('/check', { code, customer: 'c1', order_cents: 5000, currency: 'EUR', ...extra });

test('no answer without the API key, and nothing reaches the database', async () => {
  for (const headers of [{}, { 'x-api-key': '' }, { 'x-api-key': 'wrong' }]) {
    for (const route of ['/campaigns', '/check', '/redeem', '/undo', '/cleanup', '/campaigns/spring/codes', '/nothing']) {
      assert.equal((await app.post(route, {}, headers)).status, 401);
    }
    assert.equal((await app.get('/campaigns/spring/report.csv', headers)).status, 401);
  }
  assert.equal(app.fake.calls.length, 0);
});

test('refuses to run with the example key or without a time zone', async () => {
  app.env.COUPON_API_KEY = 'replace-me';
  assert.equal((await app.post('/check', {}, { 'x-api-key': 'replace-me' })).status, 500);
  Object.assign(app.env, { COUPON_API_KEY: KEY, SHOP_TIME_ZONE: '' });
  assert.equal((await app.post('/check')).status, 500);
});

test('creates a campaign, and tells a repeat from a conflict', async () => {
  const first = await app.campaign({ campaign: 'Spring' });
  assert.equal(first.status, 201);
  assert.deepEqual(first.body, {
    campaign: 'spring', percent_off: 10, currency: 'EUR', min_order_cents: 0, uses_per_code: 1,
    first_day: '2027-03-01', last_day: '2027-03-31',
    starts_at: '2027-02-28T18:30:00.000Z', ends_at: '2027-03-31T18:30:00.000Z', stopped: false
  });
  assert.equal((await app.campaign()).status, 200);
  assert.equal(errorOf(await app.campaign({ percent_off: 20 })), 'CAMPAIGN_EXISTS');
  assert.equal((await app.get('/campaigns/SPRING')).body.percent_off, 10);
  assert.equal(errorOf(await app.get('/campaigns/other')), 'NO_CAMPAIGN');
  assert.equal(app.fake.tables.CouponCampaigns.length, 1);
});

test('refuses bad campaigns', async () => {
  for (const extra of [
    { campaign: '' }, { campaign: "x' OR '1'='1" }, { campaign: 'x'.repeat(41) }, { percent_off: 101 }, { percent_off: 0 },
    { percent_off: 12.5 }, { percent_off: '10' }, { cents_off: 500 }, { percent_off: undefined }, { currency: 'eur' },
    { first_day: '2027-02-30' }, { last_day: '2027-02-01' }, { last_day: '31.03.2027' }, { uses_per_code: 0 }, { uses_per_code: 301 },
    { min_order_cents: -1 }, { min_order_cents: 10.5 }
  ]) assert.equal((await app.campaign(extra)).status, 400, JSON.stringify(extra));
  assert.equal(app.fake.calls.length, 0);
});

test('makes a batch once, returns it again, and refuses another size', async () => {
  await app.campaign();
  const batch = (count, name = 'b1') => app.post('/campaigns/spring/codes', { batch: name, count });
  const first = await batch(500);
  assert.equal(first.status, 200);
  assert.equal(new Set(first.body.codes).size, 500);
  assert.match(first.body.codes[0], /^[A-Z0-9]{4}(-[A-Z0-9]{4}){2}$/);
  assert.deepEqual((await batch(500, 'B1')).body.codes, first.body.codes);
  assert.equal(errorOf(await batch(10)), 'BATCH_EXISTS');
  assert.equal((await batch(2, 'b2')).body.codes.length, 2);
  for (const count of [0, 501, 1.5, '5', undefined]) assert.equal((await batch(count, 'b3')).status, 400);
  assert.equal((await app.post('/campaigns/other/codes', { batch: 'b1', count: 1 })).status, 404);
});

test('a batch that stopped halfway is completed and keeps its codes', async () => {
  await app.campaign();
  const ask = () => app.post('/campaigns/spring/codes', { batch: 'b1', count: 250 });
  const { codes } = (await ask()).body;
  app.fake.tables.CouponCodes = app.fake.tables.CouponCodes.filter((row) => Number(row.batch_position) <= 120);
  const again = (await ask()).body.codes;
  assert.equal(again.length, 250);
  assert.deepEqual(again.slice(0, 120), codes.slice(0, 120));
});

test('accepts a code in any case, with spaces or without hyphens', async () => {
  const code = await app.code({ uses_per_code: 9 });
  for (const typed of [code, code.toLowerCase(), code.replace(/-/g, ''), ` ${code.replace(/-/g, ' ')} `]) {
    const answer = await check(typed);
    assert.equal(answer.status, 200, typed);
    assert.equal(answer.body.code, code);
  }
  assert.equal((await app.redeem(code.toLowerCase(), 'o1')).status, 201);
  assert.equal(app.fake.tables.CouponUses[0].code, code.replace(/-/g, ''));
});

test('a check answers with the discount and takes nothing', async () => {
  const code = await app.code({ uses_per_code: 2 });
  const answer = await check(code, { order_cents: 1999 });
  assert.deepEqual(answer.body, { code, campaign: 'spring', discount_cents: 199, currency: 'EUR', last_day: '2027-03-31', uses_left: 2 });
  assert.equal(app.fake.tables.CouponUses.length, 0);
  await app.redeem(code, 'o1');
  assert.equal((await check(code)).body.uses_left, 1);
  await app.redeem(code, 'o2');
  assert.equal(errorOf(await check(code)), 'USED_UP');
});

test('unknown codes, wrong currency and small orders', async () => {
  const code = await app.code({ min_order_cents: 5000 });
  for (const typed of ['CCCC-DDDD-FFFF', '', 'hello', "' OR '1'='1", 'x'.repeat(5000)]) {
    assert.equal(errorOf(await check(typed, { customer: typed.slice(0, 9) || 'none' })), 'UNKNOWN_CODE');
  }
  assert.equal(errorOf(await check(code, { currency: 'USD' })), 'WRONG_CURRENCY');
  assert.equal(errorOf(await check(code, { order_cents: 4999 })), 'ORDER_TOO_SMALL');
  assert.equal((await check(code)).status, 200);
});

test('refuses amounts that are not whole cents, and other bad input', async () => {
  const code = await app.code();
  for (const extra of [
    { order_cents: 10.5 }, { order_cents: '5000' }, { order_cents: 0 }, { order_cents: 1e12 }, { currency: 'euro' },
    { customer: '' }, { customer: 7 }, { customer: 'x'.repeat(201) }, { order_id: 'x'.repeat(101) }, { order_id: '' },
    { order_id: '=1+1' }, { order_id: "o'1" }, { order_id: 17 }, { code: 5 }
  ]) assert.equal((await app.redeem(code, 'o1', extra)).status, 400, JSON.stringify(extra));
  for (const body of ['', '[]', 'null', '{']) assert.equal((await app.post('/redeem', body)).status, 400);
  assert.equal((await app.post('/redeem', 'x'.repeat(16 * 1024 + 1))).status, 413);
  assert.equal(app.fake.tables.CouponUses.length, 0);
});

test('valid to the last moment of the last day in the time zone of the shop', async () => {
  const code = await app.code({ uses_per_code: 9 });
  const end = Date.parse('2027-04-01T00:00:00+05:30');
  const start = Date.parse('2027-03-01T00:00:00+05:30');
  for (const [clock, expected] of [[start - 1, 'NOT_STARTED'], [start, 200], [end - 1, 200], [end, 'EXPIRED']]) {
    app.clock = clock;
    const answer = await check(code);
    assert.equal(answer.status === 200 ? 200 : errorOf(answer), expected);
  }
});

test('the same order gets its first answer again, also after the code expired', async () => {
  const code = await app.code();
  const first = await app.redeem(code, 'o1');
  assert.equal(first.status, 201);
  assert.equal(first.body.discount_cents, 500);
  app.clock += 90 * 24 * 60 * 60 * 1000;
  const again = await app.redeem(code, 'o1');
  assert.equal(again.status, 200);
  assert.deepEqual(again.body, first.body);
  assert.equal(errorOf(await app.redeem(code, 'o2')), 'EXPIRED');
});

test('an order that comes back with another code or amount is refused', async () => {
  const code = await app.code({ uses_per_code: 5 });
  const [other] = (await app.post('/campaigns/spring/codes', { batch: 'b2', count: 1 })).body.codes;
  await app.redeem(code, 'o1');
  assert.equal(errorOf(await app.redeem(other, 'o1')), 'ORDER_HAS_CODE');
  assert.equal(errorOf(await app.redeem(code, 'o1', { order_cents: 9999 })), 'ORDER_HAS_CODE');
  assert.equal(app.fake.tables.CouponUses.length, 1);
});

test('an undo before the redeem closes the order', async () => {
  const code = await app.code();
  assert.deepEqual((await app.undo('o1')).body, { order_id: 'o1', status: 'CANCELLED', code: null });
  assert.equal((await app.undo('o1')).status, 200);
  assert.equal(errorOf(await app.redeem(code, 'o1')), 'ORDER_CANCELLED');
  assert.equal((await app.redeem(code, 'o2')).status, 201);
});

test('a stopped campaign refuses new orders and still allows undo', async () => {
  const code = await app.code({ uses_per_code: 5 });
  await app.redeem(code, 'o1');
  assert.equal((await app.post('/campaigns/spring/stop')).body.stopped, true);
  assert.equal(errorOf(await app.redeem(code, 'o2')), 'STOPPED');
  assert.equal((await app.redeem(code, 'o1')).status, 200);
  assert.equal((await app.undo('o1')).status, 200);
});

test('20 tries in 10 minutes for one customer, right or wrong', async () => {
  const code = await app.code({ uses_per_code: 9 });
  for (let i = 0; i < 20; i += 1) assert.equal((await check(i % 2 ? code : 'CCCC-DDDD-FFFF')).status, i % 2 ? 200 : 404);
  const refused = await check(code);
  assert.equal(errorOf(refused), 'TOO_MANY_TRIES');
  assert.equal(refused.headers.get('retry-after'), '600');
  assert.equal(errorOf(await app.redeem(code, 'o1', { customer: 'c1' })), 'TOO_MANY_TRIES');
  assert.equal((await check(code, { customer: 'c2' })).status, 200);
  app.clock += 10 * 60 * 1000;
  assert.equal((await check(code)).status, 200);
  // The table holds a hash, not the customer.
  assert.ok(app.fake.tables.CouponTries.every((row) => /^[0-9a-f]{64}:\d+$/.test(row.window_key)));
});

test('the clean-up removes all old tries, also more than one DELETE removes', async () => {
  const row = (i, triedAt) => ({ ROWID: String(i), try_key: `k${i}`, window_key: 'w', try_number: '1', owner_token: 'o', tried_at: String(triedAt) });
  app.fake.tables.CouponTries = Array.from({ length: 700 }, (_, i) => row(i, app.clock - 3600000));
  app.fake.tables.CouponTries.push(row(900, app.clock));
  assert.deepEqual((await app.post('/cleanup')).body, { deleted: 700, finished: true });
  assert.equal(app.fake.tables.CouponTries.length, 1);
});

test('the report lists every use with shop times, over several pages', async () => {
  const code = await app.code({ uses_per_code: 9 });
  await app.redeem(code, 'o1');
  app.clock += 60000;
  await app.redeem(code, 'o2');
  await app.undo('o1');
  await app.undo('never-redeemed');
  const report = await app.get('/campaigns/spring/report.csv');
  assert.equal(report.headers.get('content-type'), 'text/csv; charset=utf-8');
  assert.equal(report.text, [
    'order_id,code,status,order_cents,discount_cents,currency,used_at,undone_at,time_zone',
    `o1,${code},UNDONE,5000,500,EUR,2027-03-10 12:00:00,2027-03-10 12:01:00,Asia/Kolkata`,
    `o2,${code},USED,5000,500,EUR,2027-03-10 12:01:00,,Asia/Kolkata`, ''
  ].join('\r\n'));

  const [sample] = app.fake.tables.CouponUses;
  for (let i = 0; i < 700; i += 1) {
    app.fake.tables.CouponUses.push({ ...sample, ROWID: String(18000000000000000n + BigInt(i)), order_id: `x${i}`, order_key: `k${i}` });
  }
  assert.equal((await app.get('/campaigns/spring/report.csv')).text.trim().split('\r\n').length, 703);
  assert.equal((await app.get('/campaigns/spring/report.csv?from=2027-03-11')).text.trim().split('\r\n').length, 1);
  assert.equal((await app.get('/campaigns/spring/report.csv?from=2027-03-10&to=2027-03-10')).text.trim().split('\r\n').length, 703);
  assert.equal((await app.get('/campaigns/spring/report.csv?from=yesterday')).status, 400);
});

test('CSV cells are quoted, and formulas are switched off', () => {
  assert.equal(cell('a,"b"'), '"a,""b"""');
  for (const text of ['=1+1', '+1', '-1', '@x']) assert.equal(cell(text), `'${text}`);
  assert.equal(cell(-5 + 10), '5');
});

test('Data Store refuses with 429: the caller gets 503 and can repeat', async () => {
  const code = await app.code();
  app.fake.before = () => [429, 'Too many', 'TOO_MANY_REQUESTS'];
  const answer = await app.redeem(code, 'o1');
  assert.equal(answer.status, 503);
  assert.equal(answer.headers.get('retry-after'), '2');
  app.fake.before = null;
  assert.equal((await app.redeem(code, 'o1')).status, 201);
});

test('an outage or a missing table is a 500, and the log holds no secrets', async () => {
  const code = await app.code();
  app.fake.before = () => 'drop';
  assert.equal((await app.redeem(code, 'o1')).status, 500);
  app.fake.before = (call) => (call.path.startsWith('/table/') ? [404, 'No such table', 'INVALID_ID'] : null);
  const missing = await check(code);
  assert.equal(missing.status, 500);
  assert.ok(app.logged.length > 0);
  assert.doesNotMatch(app.logged.join('\n'), new RegExp(`fake-admin-token|x-zc-|${KEY}`));
});

test('the function uses admin scope with its own app', async () => {
  await app.campaign();
  assert.ok(app.fake.calls.length > 0);
  assert.ok(app.fake.calls.every((call) => call.headers.authorization?.includes('fake-admin-token')));
  assert.match(fs.readFileSync(path.join(__dirname, '../functions/coupons_api/store.js'), 'utf8'), /new Datastore\(app\)/);
});

test('the tables in the README match the ones used in the tests', () => {
  const readme = fs.readFileSync(path.join(__dirname, '../README.md'), 'utf8');
  for (const [table, columns] of Object.entries(schema)) {
    const section = readme.split(`**${table}**`)[1].split('\n\n')[1];
    const rows = section.split('\n').slice(2).map((line) => line.split('|').slice(1, 4).map((c) => c.trim().replace(/[`*]/g, '')));
    assert.deepEqual(rows, Object.entries(columns).map(([name, c]) => [name, c.max ? `${c.type} (${c.max})` : c.type, c.unique ? 'Yes' : '']), table);
  }
});

test('unknown addresses and methods', async () => {
  assert.equal((await app.get('/')).status, 404);
  assert.equal((await app.get('/redeem')).status, 404);
  assert.equal((await app.post('/campaigns/spring/codes/x')).status, 404);
});
