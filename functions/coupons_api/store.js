'use strict';
// The only file that talks to Catalyst. Every ZCQL string in the project is built here.

const { zcAuth } = require('@zcatalyst/auth');
const { Datastore } = require('@zcatalyst/datastore');

const CAMPAIGNS = 'CouponCampaigns';
const BATCHES = 'CouponBatches';
const CODES = 'CouponCodes';
const USES = 'CouponUses';
const UNDOS = 'CouponUndos';
const TRIES = 'CouponTries';

// ZCQL returns at most 300 rows for one SELECT.
const PAGE = 300;

// Keys, codes, hashes and numbers reach ZCQL. Nothing else gets through.
function text(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_:-]{1,150}$/.test(value)) throw new Error('Unsafe value for ZCQL');
  return `'${value}'`;
}
function int(value) {
  if (!/^\d{1,20}$/.test(String(value))) throw new Error('Unsafe number for ZCQL');
  return String(value);
}

const isDuplicate = (err) => Boolean(err) && err.code === 'DUPLICATE_VALUE';

// Data Store returns whole numbers as text, so they are converted here and nowhere else.
const toCampaign = (r) => ({
  rowId: r.ROWID, key: r.campaign_key, kind: r.discount_kind, value: Number(r.discount_value), currency: r.currency,
  minOrderCents: Number(r.min_order_cents), usesPerCode: Number(r.uses_per_code), firstDay: r.first_day, lastDay: r.last_day,
  startsAt: Number(r.starts_at), endsAt: Number(r.ends_at), stopped: r.stopped === 'yes'
});
const toCode = (r) => ({ code: r.code, campaign: r.campaign_key, position: Number(r.batch_position) });
const toUse = (r) => ({
  rowId: r.ROWID, orderKey: r.order_key, orderId: r.order_id, slotKey: r.slot_key, code: r.code, campaign: r.campaign_key,
  owner: r.owner_token, orderCents: Number(r.order_cents), discountCents: Number(r.discount_cents), currency: r.currency,
  usedAt: Number(r.used_at)
});
const toUndo = (r) => ({ rowId: r.ROWID, orderKey: r.order_key, slotKey: r.slot_key, undoneAt: Number(r.undone_at) });

const CAMPAIGN_COLUMNS = 'ROWID, campaign_key, discount_kind, discount_value, currency, min_order_cents, uses_per_code, ' +
  'first_day, last_day, starts_at, ends_at, stopped';
const USE_COLUMNS = 'ROWID, order_key, order_id, slot_key, code, campaign_key, owner_token, order_cents, discount_cents, currency, used_at';
const UNDO_COLUMNS = 'ROWID, order_key, slot_key, undone_at';

function createStore(datastore) {
  const query = async (table, zcql) => ((await datastore.executeZCQLQuery(zcql)) || []).map((row) => row[table]);

  // Reads all rows, page by page. The order of ROWID is not the order of insertion, so a row that is added meanwhile
  // can be missed. Nothing here relies on seeing it: the insert into a unique column decides.
  async function all(table, columns, where, limit = Infinity) {
    const rows = [];
    for (let last = '0'; ;) {
      const page = await query(table, `SELECT ${columns} FROM ${table} WHERE ${where} AND ROWID > ${int(last)} ORDER BY ROWID ASC LIMIT ${PAGE}`);
      rows.push(...page);
      if (page.length < PAGE || rows.length > limit) return rows;
      last = page.at(-1).ROWID;
    }
  }
  const one = async (table, columns, where) => (await query(table, `SELECT ${columns} FROM ${table} WHERE ${where} LIMIT 1`))[0];

  // true if this call inserted the row, false if a unique value was already there. The SDK sends a request again after a
  // broken connection, so false can be about our own row. Callers read the row back and compare the owner token.
  async function insertUnique(table, row) {
    try {
      await datastore.table(table).insertRow(row);
      return true;
    } catch (err) {
      if (isDuplicate(err)) return false;
      throw err;
    }
  }

  return {
    insertCampaign: (c) => insertUnique(CAMPAIGNS, {
      campaign_key: c.key, discount_kind: c.kind, discount_value: c.value, currency: c.currency, min_order_cents: c.minOrderCents,
      uses_per_code: c.usesPerCode, first_day: c.firstDay, last_day: c.lastDay, starts_at: c.startsAt, ends_at: c.endsAt, stopped: 'no'
    }),
    async getCampaign(key) {
      const row = await one(CAMPAIGNS, CAMPAIGN_COLUMNS, `campaign_key = ${text(key)}`);
      return row ? toCampaign(row) : null;
    },
    // This only ever goes from no to yes, so it does no harm if two callers do it.
    stopCampaign: (rowId) => datastore.table(CAMPAIGNS).updateRow({ ROWID: rowId, stopped: 'yes' }),

    insertBatch: (b) => insertUnique(BATCHES, { batch_key: b.key, code_count: b.count }),
    async getBatchCount(batchKey) {
      const row = await one(BATCHES, 'code_count', `batch_key = ${text(batchKey)}`);
      return row ? Number(row.code_count) : null;
    },
    insertCodes: (codes) => datastore.table(CODES).insertRows(codes.map((c) => ({
      code: c.code, place_key: `${c.batchKey}:${c.position}`, batch_key: c.batchKey, batch_position: c.position, campaign_key: c.campaign
    }))),
    listCodes: async (batchKey) => (await all(CODES, 'ROWID, code, campaign_key, batch_position', `batch_key = ${text(batchKey)}`)).map(toCode),
    async getCode(code) {
      const row = await one(CODES, 'code, campaign_key, batch_position', `code = ${text(code)}`);
      return row ? toCode(row) : null;
    },

    // order_key and slot_key are both unique, so this one insert decides two things: an order gets one use, and a
    // numbered use of a code goes to one order.
    insertUse: (u) => insertUnique(USES, {
      order_key: u.orderKey, order_id: u.orderId, slot_key: u.slotKey, code: u.code, campaign_key: u.campaign, owner_token: u.owner,
      order_cents: u.orderCents, discount_cents: u.discountCents, currency: u.currency, used_at: u.usedAt
    }),
    async getUse(orderKey) {
      const row = await one(USES, USE_COLUMNS, `order_key = ${text(orderKey)}`);
      return row ? toUse(row) : null;
    },
    listUses: async (code) => (await all(USES, 'ROWID, slot_key', `code = ${text(code)}`)).map((r) => r.slot_key),

    insertUndo: (u) => insertUnique(UNDOS, {
      order_key: u.orderKey, slot_key: u.slotKey, code: u.code, campaign_key: u.campaign, used_at: u.usedAt, undone_at: u.undoneAt
    }),
    async getUndo(orderKey) {
      const row = await one(UNDOS, UNDO_COLUMNS, `order_key = ${text(orderKey)}`);
      return row ? toUndo(row) : null;
    },
    listUndos: async (code) => (await all(UNDOS, 'ROWID, slot_key', `code = ${text(code)}`)).map((r) => r.slot_key),

    // For the report. used_at is copied to the undo row, so both queries cover the same uses.
    reportUses: async (campaign, from, to, limit) => (await all(USES, USE_COLUMNS,
      `campaign_key = ${text(campaign)} AND used_at >= ${int(from)} AND used_at < ${int(to)}`, limit)).map(toUse),
    reportUndos: async (campaign, from, to) => (await all(UNDOS, UNDO_COLUMNS,
      `campaign_key = ${text(campaign)} AND used_at >= ${int(from)} AND used_at < ${int(to)}`)).map(toUndo),

    // Numbered tries of one customer in one time window. try_key is unique.
    insertTry: (t) => insertUnique(TRIES, { try_key: `${t.window}:${t.n}`, window_key: t.window, try_number: t.n, owner_token: t.owner, tried_at: t.now }),
    listTries: async (window) => (await query(TRIES, `SELECT try_number, owner_token FROM ${TRIES} WHERE window_key = ${text(window)} LIMIT ${PAGE}`))
      .map((r) => ({ n: Number(r.try_number), owner: r.owner_token })),
    // One DELETE does not have to remove everything that matches. The caller repeats it until this returns 0.
    async deleteTries(before) {
      const [row] = await query(TRIES, `DELETE FROM ${TRIES} WHERE tried_at < ${int(before)}`);
      return Number(row ? row.DELETED_ROWS_COUNT : 0);
    }
  };
}

// Admin scope: the caller is the shop's server, not a signed-in Catalyst user. http.js checks the API key before this.
// Always pass the app to the service class, so calls run with the scope you chose.
async function connect(req) {
  const app = await zcAuth.init(req, { scope: 'admin' });
  return createStore(new Datastore(app));
}

module.exports = { connect, createStore };
