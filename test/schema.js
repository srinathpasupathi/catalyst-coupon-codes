'use strict';

// The six tables from the README. A test compares this with the README.
const char = (max, unique = false) => ({ type: 'Var Char', max, unique });
const big = { type: 'BigInt' };
const mandatory = (table) => Object.fromEntries(Object.entries(table).map(([k, v]) => [k, { ...v, mandatory: true }]));

module.exports = Object.fromEntries(Object.entries({
  CouponCampaigns: {
    campaign_key: char(40, true), discount_kind: char(10), discount_value: big, currency: char(3), min_order_cents: big,
    uses_per_code: big, first_day: char(10), last_day: char(10), starts_at: big, ends_at: big, stopped: char(3)
  },
  CouponBatches: { batch_key: char(90, true), code_count: big },
  CouponCodes: { code: char(12, true), place_key: char(100, true), batch_key: char(90), batch_position: big, campaign_key: char(40) },
  CouponUses: {
    order_key: char(64, true), slot_key: char(80, true), order_id: char(100), code: char(12), campaign_key: char(40),
    owner_token: char(36), order_cents: big, discount_cents: big, currency: char(4), used_at: big
  },
  CouponUndos: { order_key: char(64, true), slot_key: char(80), code: char(12), campaign_key: char(40), used_at: big, undone_at: big },
  CouponTries: { try_key: char(100, true), window_key: char(90), try_number: big, owner_token: char(36), tried_at: big }
}).map(([name, table]) => [name, mandatory(table)]));
