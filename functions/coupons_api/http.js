'use strict';

const { createHash, timingSafeEqual } = require('node:crypto');
const { AppError } = require('./errors');
const { createCoupons } = require('./coupons');
const { display } = require('./codes');
const { toCsv } = require('./csv');
const input = require('./input');

const MAX_BODY = 16 * 1024;

function send(res, status, body, headers = {}) {
  const isText = typeof body === 'string';
  res.writeHead(status, { 'Content-Type': isText ? 'text/csv; charset=utf-8' : 'application/json', 'Cache-Control': 'no-store', ...headers });
  res.end(isText ? body : JSON.stringify(body));
}

function checkApiKey(req, expected) {
  if (!expected || expected === 'replace-me') throw new Error('COUPON_API_KEY is not set');
  const given = req.headers['x-api-key'];
  const digest = (value) => createHash('sha256').update(value).digest();
  if (typeof given !== 'string' || !timingSafeEqual(digest(given), digest(expected))) {
    throw new AppError(401, 'UNAUTHORIZED', 'Send a valid x-api-key header.');
  }
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= MAX_BODY) chunks.push(chunk);
  }
  if (size > MAX_BODY) throw new AppError(413, 'TOO_LARGE', 'The request body is too large.');
  let body;
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* The next line answers. */ }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw input.bad('Send a JSON object.');
  return body;
}

const showCampaign = (c) => ({
  campaign: c.key,
  ...(c.kind === 'percent' ? { percent_off: c.value } : { cents_off: c.value }),
  currency: c.currency, min_order_cents: c.minOrderCents, uses_per_code: c.usesPerCode,
  first_day: c.firstDay, last_day: c.lastDay,
  starts_at: new Date(c.startsAt).toISOString(), ends_at: new Date(c.endsAt).toISOString(), stopped: c.stopped
});
const showUse = (u) => ({
  order_id: u.orderId, status: 'USED', code: display(u.code), campaign: u.campaign, order_cents: u.orderCents,
  discount_cents: u.discountCents, currency: u.currency, used_at: new Date(u.usedAt).toISOString()
});

function createHandler({ connect, env = process.env, now, sleep }) {
  return async (req, res) => {
    try {
      checkApiKey(req, env.COUPON_API_KEY);
      const timeZone = env.SHOP_TIME_ZONE;
      if (!timeZone) throw new Error('SHOP_TIME_ZONE is not set');
      const open = async () => createCoupons(await connect(req), { timeZone, now, sleep });
      const url = new URL(req.url, 'http://localhost');
      const [root, name, action, ...rest] = url.pathname.split('/').filter(Boolean);
      const route = rest.length ? 'none' : `${req.method} ${root ?? ''}${name ? '/:name' : ''}${action ? `/${action}` : ''}`;

      switch (route) {
        case 'POST campaigns': {
          const wanted = input.campaign(await readJson(req));
          const { created, campaign } = await (await open()).createCampaign(wanted);
          return send(res, created ? 201 : 200, showCampaign(campaign));
        }
        case 'GET campaigns/:name': {
          const key = input.key(name, 'campaign');
          return send(res, 200, showCampaign(await (await open()).getCampaign(key)));
        }
        case 'POST campaigns/:name/stop': {
          const key = input.key(name, 'campaign');
          return send(res, 200, showCampaign(await (await open()).stopCampaign(key)));
        }
        case 'POST campaigns/:name/codes': {
          const body = await readJson(req);
          const wanted = {
            campaign: input.key(name, 'campaign'), batch: input.key(body.batch, 'batch'),
            count: input.whole(body.count, 'count', 1, input.MAX_BATCH)
          };
          const codes = await (await open()).createBatch(wanted);
          return send(res, 200, { campaign: wanted.campaign, batch: wanted.batch, codes });
        }
        case 'GET campaigns/:name/report.csv': {
          const day = (param) => (url.searchParams.has(param) ? input.day(url.searchParams.get(param), param) : null);
          const wanted = { campaign: input.key(name, 'campaign'), from: day('from'), to: day('to') };
          const uses = await (await open()).report(wanted);
          return send(res, 200, toCsv(uses, timeZone), { 'Content-Disposition': `attachment; filename="${wanted.campaign}.csv"` });
        }
        case 'POST check': {
          const wanted = input.basket(await readJson(req));
          return send(res, 200, await (await open()).check(wanted));
        }
        case 'POST redeem': {
          const body = await readJson(req);
          const wanted = { orderId: input.orderId(body.order_id), ...input.basket(body) };
          const { created, use } = await (await open()).redeem(wanted);
          return send(res, created ? 201 : 200, showUse(use));
        }
        case 'POST undo': {
          const orderId = input.orderId((await readJson(req)).order_id);
          return send(res, 200, await (await open()).undo(orderId));
        }
        case 'POST cleanup':
          return send(res, 200, await (await open()).cleanUp());
        default:
          throw new AppError(404, 'NO_ROUTE', 'There is nothing at this address.');
      }
    } catch (err) {
      const answer = (status, code, message, headers) => send(res, status, { error: { code, message } }, headers);
      if (err instanceof AppError) {
        const wait = { 429: '600', 503: '2' }[err.status];
        return answer(err.status, err.code, err.message, wait ? { 'Retry-After': wait } : {});
      }
      // SDK errors can be plain objects and can carry request headers. Log chosen fields only.
      console.error('request failed', err?.code || '', err?.statusCode || '', err?.message || '');
      // Data Store refused a call because too many run at once.
      if (Number(err?.statusCode) === 429) return answer(503, 'BUSY', 'Too busy right now. Send the same request again.', { 'Retry-After': '2' });
      return answer(500, 'INTERNAL', 'Something went wrong. You can send the same request again.');
    }
  };
}

module.exports = { createHandler };
