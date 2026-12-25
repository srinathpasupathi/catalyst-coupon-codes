'use strict';

const http = require('node:http');
const { before, after, beforeEach } = require('node:test');
const { startFake } = require('./fake-catalyst');
const schema = require('./schema');
const { createHandler } = require('../functions/coupons_api/http');
const { connect } = require('../functions/coupons_api/store');

const KEY = 'not-a-real-key';
const NOON = Date.parse('2027-03-10T06:30:00Z'); // 12:00 in Kolkata

// Starts the function on localhost with the real SDK and the fake behind it.
function setup() {
  const app = { env: {}, clock: NOON, logged: [], fake: null, url: '' };
  let server;
  before(async () => {
    app.fake = await startFake(schema);
    const handler = createHandler({ connect, env: app.env, now: () => app.clock });
    server = http.createServer((req, res) => {
      Object.assign(req.headers, app.fake.catalystHeaders);
      handler(req, res);
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    app.url = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => { app.fake.stop(); server.closeAllConnections(); server.close(); });
  beforeEach((t) => {
    app.fake.reset();
    app.clock = NOON;
    Object.assign(app.env, { COUPON_API_KEY: KEY, SHOP_TIME_ZONE: 'Asia/Kolkata' });
    app.logged = [];
    t.mock.method(console, 'error', (...args) => app.logged.push(args.join(' ')));
  });

  app.get = async (path, headers = { 'x-api-key': KEY }) => {
    const res = await fetch(app.url + path, { headers });
    const text = await res.text();
    return { status: res.status, headers: res.headers, text, body: text.startsWith('{') ? JSON.parse(text) : null };
  };
  app.post = async (path, body = {}, headers = { 'x-api-key': KEY }) => {
    const res = await fetch(app.url + path, { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) });
    return { status: res.status, headers: res.headers, body: await res.json() };
  };
  app.campaign = (extra = {}) => app.post('/campaigns', {
    campaign: 'spring', percent_off: 10, currency: 'EUR', first_day: '2027-03-01', last_day: '2027-03-31', ...extra
  });
  // Makes a campaign with one code and returns the code.
  app.code = async (extra) => {
    await app.campaign(extra);
    return (await app.post('/campaigns/spring/codes', { batch: 'b1', count: 1 })).body.codes[0];
  };
  app.redeem = (code, order, extra = {}) =>
    app.post('/redeem', { order_id: order, code, customer: `c-${order}`, order_cents: 5000, currency: 'EUR', ...extra });
  app.undo = (order) => app.post('/undo', { order_id: order });
  // The rule everything serves: uses that were not undone.
  app.activeUses = (code) => {
    const { CouponUses, CouponUndos } = app.fake.tables;
    const undone = new Set(CouponUndos.map((u) => u.slot_key));
    return CouponUses.filter((u) => u.code === code.replace(/-/g, '') && !undone.has(u.slot_key));
  };
  return app;
}

const many = (n, start) => Promise.all(Array.from({ length: n }, (_, i) => start(i)));
const count = (answers, status) => answers.filter((a) => a.status === status).length;

module.exports = { setup, many, count, KEY, NOON };
