'use strict';
// The rules. Data Store has no transactions, so everything that may happen only once is one insert into a unique column.
//
// A code with N uses has places 1 to N. Taking one inserts a row with the slot_key CODE:place:round. An undo does not
// delete that row. It adds a row to CouponUndos, and only then the same place can be taken again in the next round.
// So a place never has two valid uses, and a code never has more than N.

const { createHash, randomInt, randomUUID } = require('node:crypto');
const { AppError } = require('./errors');
const { randomCode, normalize, display } = require('./codes');
const { nextDay, startOfDay } = require('./days');

const ATTEMPTS = 25;
const CHUNK = 100;
const MAX_REPORT = 15000;
const TRY_LIMIT = 20;
const TRY_WINDOW_MS = 10 * 60 * 1000;
const NO_CAMPAIGN = ':none';

const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const busy = () => new AppError(503, 'BUSY', 'No clear answer right now. Send the same request again.');

// Whole cents only. A percentage is rounded down, and a discount is never more than the order.
function discount(campaign, orderCents) {
  if (campaign.kind === 'cents') return Math.min(campaign.value, orderCents);
  return Math.floor((orderCents * campaign.value) / 100);
}

// The places of a code that can be taken now, as { place, round }.
function freePlaces(code, max, used, undone) {
  const gone = new Set(undone);
  const last = new Map();
  for (const slotKey of used) {
    const [, place, round] = slotKey.split(':').map(Number);
    if (!last.has(place) || last.get(place) < round) last.set(place, round);
  }
  const free = [];
  for (let place = 1; place <= max; place += 1) {
    const round = last.get(place);
    if (round === undefined) free.push({ place, round: 1 });
    else if (gone.has(`${code}:${place}:${round}`)) free.push({ place, round: round + 1 });
  }
  return free;
}

function createCoupons(store, { timeZone, now = Date.now, sleep = defaultSleep } = {}) {
  const pause = (attempt) => (attempt ? sleep(Math.random() * Math.min(20 * 2 ** attempt, 400)) : undefined);

  async function mustGetCampaign(key) {
    const campaign = await store.getCampaign(key);
    if (!campaign) throw new AppError(404, 'NO_CAMPAIGN', 'There is no campaign with this name.');
    return campaign;
  }

  async function createCampaign(input) {
    const campaign = {
      ...input,
      startsAt: startOfDay(input.firstDay, timeZone),
      endsAt: startOfDay(nextDay(input.lastDay), timeZone)
    };
    const created = await store.insertCampaign(campaign);
    const saved = await mustGetCampaign(input.key);
    const same = Object.keys(campaign).every((name) => saved[name] === campaign[name]);
    if (!same) throw new AppError(409, 'CAMPAIGN_EXISTS', 'This campaign already exists with other settings.');
    return { created, campaign: saved };
  }

  async function stopCampaign(key) {
    const campaign = await mustGetCampaign(key);
    if (!campaign.stopped) await store.stopCampaign(campaign.rowId);
    return { ...campaign, stopped: true };
  }

  // Asking again for the same batch gives the same codes, and fills in what an interrupted request left out.
  async function createBatch({ campaign: campaignKey, batch, count }) {
    await mustGetCampaign(campaignKey);
    const batchKey = `${campaignKey}:${batch}`;
    await store.insertBatch({ key: batchKey, count });
    if ((await store.getBatchCount(batchKey)) !== count) {
      throw new AppError(409, 'BATCH_EXISTS', 'This batch already exists with another number of codes.');
    }
    let lastError;
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      await pause(attempt);
      const saved = await store.listCodes(batchKey);
      if (saved.length === count) return saved.sort((a, b) => a.position - b.position).map((c) => display(c.code));
      const have = new Set(saved.map((c) => c.position));
      const missing = Array.from({ length: count }, (_, i) => i + 1).filter((position) => !have.has(position));
      try {
        for (let i = 0; i < missing.length; i += CHUNK) {
          await store.insertCodes(missing.slice(i, i + CHUNK).map((position) => ({
            code: randomCode(), batchKey, position, campaign: campaignKey
          })));
        }
      } catch (err) {
        // The same batch is being made by another request, a code exists already, or the reply got lost.
        // The next pass reads what is there and adds only what is missing.
        lastError = err;
      }
    }
    if (lastError) console.error('batch gave up', lastError.code || '', lastError.statusCode || '');
    throw busy();
  }

  // Slows down guessing: one customer has 20 tries in 10 minutes, right or wrong. The try is taken before the code is
  // looked up, so many requests at the same moment do not get more.
  async function takeTry(customer) {
    const window = `${sha256(customer)}:${Math.floor(now() / TRY_WINDOW_MS)}`;
    const owner = randomUUID();
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      await pause(attempt);
      const tries = await store.listTries(window);
      if (tries.some((t) => t.owner === owner)) return; // our insert, sent twice
      const taken = new Set(tries.map((t) => t.n));
      const free = Array.from({ length: TRY_LIMIT }, (_, i) => i + 1).filter((n) => !taken.has(n));
      if (!free.length) throw new AppError(429, 'TOO_MANY_TRIES', 'Too many codes tried. Wait 10 minutes.');
      if (await store.insertTry({ window, n: free[randomInt(free.length)], owner, now: now() })) return;
    }
    throw busy();
  }

  async function findCode(typed) {
    const code = normalize(typed);
    const found = code && (await store.getCode(code));
    if (!found || found.code !== code) throw new AppError(404, 'UNKNOWN_CODE', 'This code does not exist.');
    return { code, campaign: await mustGetCampaign(found.campaign) };
  }

  function mustBeValid(campaign, { orderCents, currency }) {
    const refuse = (code, message) => { throw new AppError(409, code, message); };
    if (campaign.stopped) refuse('STOPPED', 'This campaign was stopped.');
    if (now() < campaign.startsAt) refuse('NOT_STARTED', `This code is valid from ${campaign.firstDay}.`);
    if (now() >= campaign.endsAt) refuse('EXPIRED', `This code was valid until ${campaign.lastDay}.`);
    if (currency !== campaign.currency) refuse('WRONG_CURRENCY', `This code is for orders in ${campaign.currency}.`);
    if (orderCents < campaign.minOrderCents) refuse('ORDER_TOO_SMALL', `This code needs an order of at least ${campaign.minOrderCents} cents.`);
  }

  async function findFree(code, max) {
    // Uses first, undos second. If something changes in between, the insert that follows fails or the code looks used up
    // for a moment. It cannot lead to one use too many.
    const used = await store.listUses(code);
    return freePlaces(code, max, used, await store.listUndos(code));
  }

  async function check({ code: typed, customer, orderCents, currency }) {
    await takeTry(customer);
    const { code, campaign } = await findCode(typed);
    mustBeValid(campaign, { orderCents, currency });
    const free = await findFree(code, campaign.usesPerCode);
    if (!free.length) throw new AppError(409, 'USED_UP', 'This code has no uses left.');
    return {
      code: display(code), campaign: campaign.key, discount_cents: discount(campaign, orderCents), currency,
      last_day: campaign.lastDay, uses_left: free.length
    };
  }

  // What an order that already has a row is told. Always the same, also after the code has expired.
  async function answerFor(use, { typed, orderCents, currency }) {
    if (use.campaign === NO_CAMPAIGN || (await store.getUndo(use.orderKey))) {
      throw new AppError(409, 'ORDER_CANCELLED', 'This order was cancelled and cannot use a code any more.');
    }
    if (use.code !== normalize(typed) || use.orderCents !== orderCents || use.currency !== currency) {
      throw new AppError(409, 'ORDER_HAS_CODE', 'This order already used a code, with another code, amount or currency.');
    }
    return use;
  }

  async function redeem({ orderId, code: typed, customer, orderCents, currency }) {
    const orderKey = sha256(orderId);
    const request = { typed, orderCents, currency };
    const earlier = await store.getUse(orderKey);
    if (earlier) return { created: false, use: await answerFor(earlier, request) };

    await takeTry(customer);
    const { code, campaign } = await findCode(typed);
    mustBeValid(campaign, { orderCents, currency });
    const use = {
      orderKey, orderId, code, campaign: campaign.key, owner: randomUUID(), orderCents, currency,
      discountCents: discount(campaign, orderCents), usedAt: now()
    };
    let lastError;
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      await pause(attempt);
      const free = await findFree(code, campaign.usesPerCode);
      if (free.length) {
        const { place, round } = free[randomInt(free.length)];
        try {
          if (await store.insertUse({ ...use, slotKey: `${code}:${place}:${round}` })) return { created: true, use };
        } catch (err) {
          lastError = err; // It may have been stored all the same. The read below finds out.
        }
      }
      // Nothing free, or a unique value was taken. Is the row in our way one for this order?
      const saved = await store.getUse(orderKey);
      if (saved) return { created: saved.owner === use.owner, use: await answerFor(saved, request) };
      if (!free.length) throw new AppError(409, 'USED_UP', 'This code has no uses left.');
    }
    if (lastError) console.error('redeem gave up', lastError.code || '', lastError.statusCode || '');
    throw busy();
  }

  // Gives the use of an order back. It also closes the order: a redeem that is still on its way cannot count afterwards.
  async function undo(orderId) {
    const orderKey = sha256(orderId);
    let use = await store.getUse(orderKey);
    if (!use) {
      // order_key is unique, so either this row or the row of a late redeem is stored, never both.
      await store.insertUse({
        orderKey, orderId, slotKey: `none:${orderKey}`, code: 'none', campaign: NO_CAMPAIGN, owner: randomUUID(),
        orderCents: 0, discountCents: 0, currency: 'none', usedAt: now()
      });
      use = await store.getUse(orderKey);
      if (!use) throw busy();
    }
    if (use.campaign === NO_CAMPAIGN) return { order_id: orderId, status: 'CANCELLED', code: null };
    await store.insertUndo({ orderKey, slotKey: use.slotKey, code: use.code, campaign: use.campaign, usedAt: use.usedAt, undoneAt: now() });
    return { order_id: orderId, status: 'CANCELLED', code: display(use.code) };
  }

  async function report({ campaign: key, from, to }) {
    const campaign = await mustGetCampaign(key);
    const start = from ? startOfDay(from, timeZone) : 0;
    const end = to ? startOfDay(nextDay(to), timeZone) : 9999999999999;
    const uses = await store.reportUses(campaign.key, start, end, MAX_REPORT);
    if (uses.length > MAX_REPORT) {
      throw new AppError(422, 'REPORT_TOO_LARGE', `More than ${MAX_REPORT} rows. Ask for fewer days with from and to.`);
    }
    const undone = new Map((await store.reportUndos(campaign.key, start, end)).map((u) => [u.orderKey, u.undoneAt]));
    return uses.sort((a, b) => a.usedAt - b.usedAt).map((u) => ({ ...u, undoneAt: undone.get(u.orderKey) }));
  }

  // Removes old tries. They hold a hash of the customer and are of no use after their window.
  async function cleanUp({ maxMs = 20000 } = {}) {
    const stopAt = now() + maxMs;
    const before = now() - 2 * TRY_WINDOW_MS;
    let deleted = 0;
    for (;;) {
      const count = await store.deleteTries(before);
      deleted += count;
      if (!count) return { deleted, finished: true };
      if (now() >= stopAt) return { deleted, finished: false };
    }
  }

  return { createCampaign, getCampaign: mustGetCampaign, stopCampaign, createBatch, check, redeem, undo, report, cleanUp };
}

module.exports = { createCoupons, discount, freePlaces, sha256, TRY_LIMIT, TRY_WINDOW_MS };
