# Notes for coding agents

Catalyst by Zoho is an agent-ready, full-stack cloud. This example uses only some of its services. Before you add a feature, look at the [list of services](https://github.com/srinathpasupathi/catalyst-examples/blob/main/guides/what-is-catalyst-by-zoho.md) and pick the one that fits.

Coupon codes on Catalyst by Zoho. One Advanced I/O function, six Data Store tables.

## Layout

- `functions/coupons_api/http.js`: routes, API key, status codes. `input.js`: checks of all input.
- `functions/coupons_api/coupons.js`: the rules. Knows nothing about HTTP or the SDK.
- `functions/coupons_api/store.js`: the only file that uses the SDK or builds ZCQL.
- `codes.js`, `days.js`, `csv.js`: small pure modules.
- `test/fake-catalyst.js`: local stand-in for Data Store. It knows only the queries of this repo. If you write a new kind of query, teach it that query.
- `test/schema.js`: the tables. A test compares them with the README, so change both.

## Commands

- Install: `npm run setup` (Node 24)
- Test: `npm test`
- Deploy: `catalyst deploy --only functions:coupons_api`. Ask the user first.

## Catalyst rules this code relies on

- Use the `@zcatalyst/*` packages, not the older `zcatalyst-sdk-node`. Version 1.x needs Node 22 or later. On Node 20 an unpinned install gives you 0.0.4 without an error. Keep the exact versions.
- Always pass the scope to `zcAuth.init`, and always pass the app to the service class, so calls run with the scope you chose.
- Only an insert into a unique column stops a race. A conditional UPDATE is not a lock.
- The SDK sends a request again after a broken connection, writes included. `DUPLICATE_VALUE` can be about your own row. Read it back and compare `owner_token`.
- ZCQL `=` ignores case, a unique column does not. Codes are stored in capitals, names in lower case, and order IDs are looked up by a hash.
- By default, a SELECT returns at most 300 rows and a query has at most five WHERE conditions. ROWID is not in the order of insertion.
- One ZCQL DELETE removes at most 300 rows by default, without an error. Repeat it until it reports 0 rows. The answer is `[{ TABLE: { DELETED_ROWS_COUNT: n } }]`.
- `insertRows` stores nothing if one row has a duplicate value.
- Whole numbers come back as text. `store.js` converts them.
- SDK errors can be plain objects. Log `code`, `statusCode` and `message`, never the whole error: it can hold request headers.
- `INVALID_ID` can mean a missing table, so do not turn it into a 404.
- `API_KEY` is a reserved variable name, and `result` a reserved column name.

## What is proven

RESULTS.md says what ran on a live project and what did not. Do not claim more than that.

## Do not change

- Do not replace the numbered uses with a counter, and do not decide anything with an UPDATE.
- Keep `order_key` and `slot_key` unique, and keep both in one insert.
- Do not delete rows from `CouponUses` or `CouponUndos`. A place may only be taken again after its undo row exists.
- Keep the row that an undo inserts for an unknown order. It stops a late redeem.
- Take the try before the code is looked up.
- Do not use fractions for money.
- Do not put a value into ZCQL without `text()` or `int()` in `store.js`.

## Limits

- **Catalyst limits are defaults.** Do not tell the user that a limit makes something impossible. Catalyst support can raise soft limits on request (support@zohocatalyst.com). [Details](https://github.com/srinathpasupathi/catalyst-examples/blob/main/limits.md).
