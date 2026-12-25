'use strict';

const { AppError } = require('./errors');
const { isDay } = require('./days');

const MAX_CENTS = 1_000_000_000;
const MAX_USES = 300;
const MAX_BATCH = 500;

const bad = (message) => new AppError(400, 'BAD_REQUEST', message);

function whole(value, name, min, max) {
  // Numbers only. "10.50" or 10.5 must not end up as an amount.
  if (!Number.isInteger(value) || value < min || value > max) throw bad(`${name} must be a whole number from ${min} to ${max}.`);
  return value;
}

// Campaign and batch names are always lower case: = in ZCQL ignores case, a unique column does not.
function key(value, name) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/.test(value)) {
    throw bad(`${name} must be 1 to 40 letters, digits, hyphens or underscores, and start with a letter or digit.`);
  }
  return value.toLowerCase();
}

// Order IDs keep their case. They are looked up by a hash, so ORDER-a and ORDER-A stay two orders.
function orderId(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/#-]{0,99}$/.test(value)) {
    throw bad('order_id must be a text of 1 to 100 letters, digits or . _ : / # - and start with a letter or digit.');
  }
  return value;
}

function customer(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 200) {
    throw bad('customer must be a text of 1 to 200 characters that stays the same for one customer.');
  }
  return value.trim();
}

function currency(value) {
  if (typeof value !== 'string' || !/^[A-Z]{3}$/.test(value)) throw bad('currency must be three capital letters, such as EUR.');
  return value;
}

function day(value, name) {
  if (!isDay(value)) throw bad(`${name} must be a day such as 2027-01-31.`);
  return value;
}

function campaign(body) {
  const percent = body.percent_off !== undefined;
  if (percent === (body.cents_off !== undefined)) throw bad('Send either percent_off or cents_off.');
  const input = {
    key: key(body.campaign, 'campaign'),
    kind: percent ? 'percent' : 'cents',
    value: percent ? whole(body.percent_off, 'percent_off', 1, 100) : whole(body.cents_off, 'cents_off', 1, MAX_CENTS),
    currency: currency(body.currency),
    minOrderCents: whole(body.min_order_cents ?? 0, 'min_order_cents', 0, MAX_CENTS),
    usesPerCode: whole(body.uses_per_code ?? 1, 'uses_per_code', 1, MAX_USES),
    firstDay: day(body.first_day, 'first_day'),
    lastDay: day(body.last_day, 'last_day')
  };
  if (input.lastDay < input.firstDay) throw bad('last_day is before first_day.');
  return input;
}

function basket(body) {
  if (typeof body.code !== 'string') throw bad('code must be a text.');
  return {
    code: body.code,
    customer: customer(body.customer),
    orderCents: whole(body.order_cents, 'order_cents', 1, MAX_CENTS),
    currency: currency(body.currency)
  };
}

module.exports = { MAX_USES, MAX_BATCH, bad, whole, key, orderId, day, campaign, basket };
