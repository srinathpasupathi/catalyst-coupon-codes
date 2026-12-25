'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setup, many, count } = require('./helpers');

const app = setup();
const uses = () => app.fake.tables.CouponUses;

test('a single-use code is redeemed once by 20 orders at the same moment', async () => {
  for (let round = 0; round < 5; round += 1) {
    app.fake.reset();
    const code = await app.code();
    app.fake.jitterMs = 5;
    const answers = await many(20, (i) => app.redeem(code, `order-${i}`));
    assert.equal(count(answers, 201), 1);
    assert.equal(count(answers, 409), 19);
    assert.ok(answers.filter((a) => a.status === 409).every((a) => a.body.error.code === 'USED_UP'));
    assert.equal(app.activeUses(code).length, 1);
  }
});

test('all 20 see the single use as free, and still only one gets it', async () => {
  const code = await app.code();
  // Hold every reader until all of them have read.
  let readers = 0;
  let open;
  const gate = new Promise((resolve) => { open = resolve; });
  app.fake.after = async (call) => {
    if (!call.raw.includes('FROM CouponUndos WHERE code') || readers >= 20) return;
    if (++readers === 20) open();
    await gate;
  };
  const answers = await many(20, (i) => app.redeem(code, `order-${i}`));
  assert.equal(readers, 20);
  assert.equal(count(answers, 201), 1);
  assert.equal(uses().length, 1);
});

test('a code with 5 uses gives exactly 5, to 20 orders at once', async () => {
  for (let round = 0; round < 5; round += 1) {
    app.fake.reset();
    const code = await app.code({ uses_per_code: 5 });
    app.fake.jitterMs = 5;
    const answers = await many(20, (i) => app.redeem(code, `order-${i}`));
    assert.equal(count(answers, 201), 5);
    assert.equal(count(answers, 409), 15);
    assert.equal(app.activeUses(code).length, 5);
    assert.deepEqual(uses().map((u) => u.slot_key.split(':')[1]).sort(), ['1', '2', '3', '4', '5']);
  }
});

test('the same order sent 20 times at once uses the code once and gets one answer', async () => {
  const code = await app.code({ uses_per_code: 5 });
  app.fake.jitterMs = 5;
  const answers = await many(20, () => app.redeem(code, 'order-1'));
  assert.equal(count(answers, 201), 1);
  assert.equal(count(answers, 200), 19);
  assert.equal(new Set(answers.map((a) => JSON.stringify(a.body))).size, 1);
  assert.equal(uses().length, 1);
});

test('order IDs that differ only in upper and lower case are two orders', async () => {
  const code = await app.code({ uses_per_code: 5 });
  assert.equal((await app.redeem(code, 'order-a')).status, 201);
  assert.equal((await app.redeem(code, 'order-A')).status, 201);
  assert.equal(app.activeUses(code).length, 2);
});

test('a lost reply is recognised by the owner token and counts as this request', async () => {
  const code = await app.code();
  let drops = 1;
  app.fake.after = (call) => (call.path === '/table/CouponUses/row' && drops-- > 0 ? 'drop' : null);
  const answer = await app.redeem(code, 'order-1'); // the SDK sends the insert again and gets a duplicate error
  assert.equal(answer.status, 201);
  assert.equal(uses().length, 1);
  assert.ok(app.fake.calls.filter((c) => c.path === '/table/CouponUses/row').length > 1);
});

test('every reply of the insert lost: the row is read back', async () => {
  const code = await app.code();
  app.fake.after = (call) => (call.path === '/table/CouponUses/row' ? 'drop' : null);
  assert.equal((await app.redeem(code, 'order-1')).status, 201);
  assert.equal(uses().length, 1);
});

test('an undo gives the use back, once, however often it is sent', async () => {
  const code = await app.code();
  await app.redeem(code, 'order-1');
  assert.equal((await app.redeem(code, 'order-2')).body.error.code, 'USED_UP');
  const undos = await many(20, () => app.undo('order-1'));
  assert.equal(count(undos, 200), 20);
  assert.equal(app.fake.tables.CouponUndos.length, 1);
  const again = await many(20, (i) => app.redeem(code, `next-${i}`));
  assert.equal(count(again, 201), 1);
  assert.equal(app.activeUses(code).length, 1);
  assert.equal((await app.redeem(code, 'order-1')).body.error.code, 'ORDER_CANCELLED');
});

test('undo and redeem of the same order at the same moment: the order ends without a use', async () => {
  const seen = new Set();
  for (let round = 0; round < 60; round += 1) {
    app.fake.reset();
    const code = await app.code();
    app.fake.jitterMs = 4;
    const later = (ms, start) => new Promise((resolve) => { setTimeout(() => resolve(start()), ms); });
    const [redeemed, undone] = await Promise.all([app.redeem(code, 'order-1'), later((round % 12) * 4, () => app.undo('order-1'))]);
    assert.equal(undone.status, 200);
    seen.add(redeemed.status);
    if (redeemed.status === 409) assert.equal(redeemed.body.error.code, 'ORDER_CANCELLED');
    assert.equal(app.activeUses(code).length, 0);
    app.fake.jitterMs = 0;
    assert.equal((await app.redeem(code, 'order-1')).body.error.code, 'ORDER_CANCELLED');
    assert.equal((await app.redeem(code, 'order-2')).status, 201); // the use is free again
  }
  assert.deepEqual([...seen].sort(), [201, 409]);
});

test('undo of some orders while others redeem: never more than the limit', async () => {
  for (let round = 0; round < 10; round += 1) {
    app.fake.reset();
    const code = await app.code({ uses_per_code: 3 });
    await many(3, (i) => app.redeem(code, `old-${i}`));
    app.fake.jitterMs = 5;
    let most = 0;
    app.fake.after = () => { most = Math.max(most, app.activeUses(code).length); };
    await Promise.all([
      many(3, (i) => app.undo(`old-${i}`)),
      many(15, (i) => app.redeem(code, `new-${i}`))
    ]);
    app.fake.jitterMs = 0;
    await many(5, (i) => app.redeem(code, `late-${i}`));
    assert.equal(most, 3);
    assert.equal(app.activeUses(code).length, 3);
  }
});

test('the same batch requested 5 times at once makes one set of codes', async () => {
  await app.campaign();
  app.fake.jitterMs = 5;
  const answers = await many(5, () => app.post('/campaigns/spring/codes', { batch: 'b1', count: 250 }));
  assert.equal(count(answers, 200), 5);
  assert.equal(new Set(answers.map((a) => JSON.stringify(a.body.codes))).size, 1);
  assert.equal(new Set(answers[0].body.codes).size, 250);
  assert.equal(app.fake.tables.CouponCodes.length, 250);
});

test('a customer who sends 40 guesses at once gets 20 looked up', async () => {
  await app.campaign();
  app.fake.jitterMs = 3;
  const answers = await many(40, () => app.post('/check', { code: 'CCCC-DDDD-FFFF', customer: 'c1', order_cents: 5000, currency: 'EUR' }));
  assert.ok(count(answers, 404) <= 20);
  assert.equal(count(answers, 404) + count(answers, 429) + count(answers, 503), 40);
  assert.equal(app.fake.tables.CouponTries.length, count(answers, 404));
});

test('the fake does not treat a conditional UPDATE as a lock', async () => {
  await app.campaign();
  const update = () => fetch(`${process.env.X_ZOHO_CATALYST_CONSOLE_URL}/baas/v1/project/1/query`, {
    method: 'POST', body: JSON.stringify({ query: "UPDATE CouponCampaigns SET stopped = 'yes' WHERE stopped = 'no'" })
  }).then((res) => res.json());
  assert.ok((await many(20, update)).filter((r) => r.data.length === 1).length > 1);
});
