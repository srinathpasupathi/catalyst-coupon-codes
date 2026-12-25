# Coupon and voucher codes for a shop, on Catalyst by Zoho

A coupon service for the backend of a shop: it creates campaigns and batches of random codes, checks a code, redeems it for an order, and gives the use back when the order is cancelled. It runs as one function with Data Store on [Catalyst by Zoho](https://catalyst.zoho.com/).

I work on Catalyst at Zoho. This is my own example, not an official Zoho product.

**About Catalyst by Zoho:** it is an [agent-ready, full-stack cloud](https://catalyst.zoho.com/). One project brings front-end hosting, functions, app hosting, databases, file storage, sign-in, jobs, events and AI services. Coding agents can work with it through [agent skills](https://catalyst.zoho.com/catalyst-agent-skills.html), an [MCP server](https://docs.catalyst.zoho.com/en/ai-toolkit/catalyst-mcp-server/overview/) and a [CLI mode without prompts](https://docs.catalyst.zoho.com/en/ai-toolkit/ni-cli/motivation/).

The hard part of coupons is counting. Twenty orders can arrive with the same single-use code in the same second, a reply can get lost, and an order can be cancelled while its code is still being redeemed. Data Store has no transactions, so most of this code is about those cases.

## Status

Run live on 25 December 2026 in the Development environment, with made-up orders:

- 20 orders at the same moment for one code, 15 rounds: codes with 1 use, 5 uses and 10 uses left were redeemed 1, 5 and 10 times;
- the same order sent 20 times at once, 5 rounds: one use, and the same answer each time;
- undo and redeem of the same order at the same moment, 36 rounds: the order never kept a use;
- the last day ending at midnight in the shop's time zone, the limit of 20 tries, the CSV report and the clean-up.

[RESULTS.md](RESULTS.md) has the numbers. Of 20 calls at the same moment, Catalyst itself refused 2 to 5 with 429. Those did not reach the function, and your shop has to send them again.

**Not tested live:** a connection that breaks during a write, a code that very many people want for a longer time, a report close to 15,000 rows, and the Production environment.

Also tested locally with 42 automated tests on Node.js 24. They call the function over HTTP and use the real `@zcatalyst` packages against a small stand-in for Data Store on localhost. They include lost replies and outages.

## What is in it

```text
your shop's server
  |  x-api-key
  v
functions/coupons_api      Advanced I/O function, Node.js 24
  http.js                  routes, API key, answers
  input.js                 checks everything that comes in
  coupons.js               the rules: batches, tries, redeem, undo, report
  codes.js, days.js        random codes, days in the shop's time zone
  csv.js                   the report as CSV
  store.js                 the only file that calls Catalyst
  v
six tables in Data Store
```

## How it keeps the count right

1. **Uses are numbered rows.** A code with 5 uses has places 1 to 5. Redeeming inserts a row into `CouponUses`, and two of its columns are unique:

   | `slot_key` (unique) | `order_key` (unique) | Meaning |
   |---|---|---|
   | `CODE:1:1` | hash of order A | Order A has place 1 |
   | `CODE:2:1` | hash of order B | Order B has place 2 |

   If twenty orders want the last place, all of them insert the same `slot_key` and one gets through. There is no counter, and nothing is decided by an UPDATE. A conditional UPDATE is not a lock; use an insert into a unique column.

2. **An order uses one code, once.** `order_key` is unique, so an order that asks twice finds its own row and gets the same answer. That is still true after the code has expired.

3. **A lost reply is recognised.** The SDK sends a request again after a broken connection, writes included. The second insert then fails because the first one worked. Each request puts a random owner token in its row, reads the row back and compares.

4. **An undo adds a row and deletes nothing.** It inserts the order into `CouponUndos`, where `order_key` is unique too. Only after that can the place be taken again, in the next round: `CODE:1:2`. The report keeps the whole history.

5. **An undo also closes the order.** If the undo arrives first, it inserts a row for the order without a code. A redeem that is still on its way then fails on `order_key`. So a cancelled order never keeps a use, whichever comes first.

## Set it up

The quickest way is to open the folder in a coding agent and paste the prompt from [PROMPT.md](PROMPT.md). To do it yourself, you need Node.js 22 or later, a Catalyst project and the CLI (`npm install -g zcatalyst-cli`, then `catalyst login`).

### 1. Create the tables

In the console, open **Data Store** and create these tables. The names have to match exactly. Make every column mandatory. Set **Is Unique** when you create the column, because [it cannot be changed later](https://docs.catalyst.zoho.com/en/cloud-scale/help/data-store/columns/).

**CouponCampaigns**

| Column | Type | Unique |
|---|---|---|
| `campaign_key` | Var Char (40) | Yes |
| `discount_kind` | Var Char (10) | |
| `discount_value` | BigInt | |
| `currency` | Var Char (3) | |
| `min_order_cents` | BigInt | |
| `uses_per_code` | BigInt | |
| `first_day` | Var Char (10) | |
| `last_day` | Var Char (10) | |
| `starts_at` | BigInt | |
| `ends_at` | BigInt | |
| `stopped` | Var Char (3) | |

**CouponBatches**

| Column | Type | Unique |
|---|---|---|
| `batch_key` | Var Char (90) | Yes |
| `code_count` | BigInt | |

**CouponCodes**

| Column | Type | Unique |
|---|---|---|
| `code` | Var Char (12) | Yes |
| `place_key` | Var Char (100) | Yes |
| `batch_key` | Var Char (90) | |
| `batch_position` | BigInt | |
| `campaign_key` | Var Char (40) | |

**CouponUses**

| Column | Type | Unique |
|---|---|---|
| `order_key` | Var Char (64) | Yes |
| `slot_key` | Var Char (80) | Yes |
| `order_id` | Var Char (100) | |
| `code` | Var Char (12) | |
| `campaign_key` | Var Char (40) | |
| `owner_token` | Var Char (36) | |
| `order_cents` | BigInt | |
| `discount_cents` | BigInt | |
| `currency` | Var Char (4) | |
| `used_at` | BigInt | |

**CouponUndos**

| Column | Type | Unique |
|---|---|---|
| `order_key` | Var Char (64) | Yes |
| `slot_key` | Var Char (80) | |
| `code` | Var Char (12) | |
| `campaign_key` | Var Char (40) | |
| `used_at` | BigInt | |
| `undone_at` | BigInt | |

**CouponTries**

| Column | Type | Unique |
|---|---|---|
| `try_key` | Var Char (100) | Yes |
| `window_key` | Var Char (90) | |
| `try_number` | BigInt | |
| `owner_token` | Var Char (36) | |
| `tried_at` | BigInt | |

The unique columns are not optional. Without them a code can be used too often.

Only the function needs these tables. Open [Scopes & Permissions](https://docs.catalyst.zoho.com/en/cloud-scale/help/data-store/scopes-and-permissions/) for each one and clear every permission of **App User**. Otherwise a signed-in user of your project may be able to read all codes.

### 2. Set the key and the time zone

```bash
cp functions/coupons_api/catalyst-config.example.json functions/coupons_api/catalyst-config.json
```

| Variable | Meaning |
|---|---|
| `COUPON_API_KEY` | A long random value, for example from `openssl rand -hex 32`. The function refuses to work until you change it |
| `SHOP_TIME_ZONE` | A name such as `Asia/Kolkata` or `Europe/Berlin`. It decides when a day starts and ends |

Git ignores this copy.

### 3. Deploy

The project ID is in the [General settings](https://docs.catalyst.zoho.com/en/getting-started/set-up-a-catalyst-project/general-settings/) of your project, and the org ID is part of the [console URL](https://docs.catalyst.zoho.com/en/getting-started/catalyst-organizations/).

```bash
catalyst init --org YOUR_ORG_ID -p YOUR_PROJECT_ID -ni
npm run setup
npm test
catalyst deploy --only functions:coupons_api
```

Check afterwards that the content of `catalyst.json` is unchanged.

## The API

```bash
URL=https://YOUR_PROJECT_DOMAIN/server/coupons_api
KEY=your-api-key
```

Create a campaign, then codes for it. One batch has up to 500 codes. Sending the same batch again returns the same codes, so a lost reply does no harm.

```bash
curl -X POST "$URL/campaigns" -H "x-api-key: $KEY" -H "Content-Type: application/json" \
  -d '{"campaign":"spring","percent_off":10,"currency":"EUR","min_order_cents":2000,"uses_per_code":1,"first_day":"2027-03-01","last_day":"2027-03-31"}'
curl -X POST "$URL/campaigns/spring/codes" -H "x-api-key: $KEY" -H "Content-Type: application/json" \
  -d '{"batch":"newsletter-1","count":100}'
```

Use `cents_off` instead of `percent_off` for a fixed amount. `uses_per_code` goes from 1 to 300.

Show the discount in the basket. This takes no use.

```bash
curl -X POST "$URL/check" -H "x-api-key: $KEY" -H "Content-Type: application/json" \
  -d '{"code":"cdfh-jkmn-prtv","customer":"customer-17","order_cents":4999,"currency":"EUR"}'
```

```json
{"code":"CDFH-JKMN-PRTV","campaign":"spring","discount_cents":499,"currency":"EUR","last_day":"2027-03-31","uses_left":1}
```

Redeem when the order is placed, and undo when it is cancelled.

```bash
curl -X POST "$URL/redeem" -H "x-api-key: $KEY" -H "Content-Type: application/json" \
  -d '{"order_id":"A-1001","code":"CDFH-JKMN-PRTV","customer":"customer-17","order_cents":4999,"currency":"EUR"}'
curl -X POST "$URL/undo" -H "x-api-key: $KEY" -H "Content-Type: application/json" -d '{"order_id":"A-1001"}'
```

The other routes:

| Route | What it does |
|---|---|
| `GET /campaigns/spring` | Shows the campaign |
| `POST /campaigns/spring/stop` | Stops it for good. An order that is being redeemed at that moment can still get through |
| `GET /campaigns/spring/report.csv?from=2027-03-01&to=2027-03-31` | All uses and undos as CSV. The days are optional and mean the day of the use |
| `POST /cleanup` | Deletes old rows from `CouponTries`. Call it once a day. Repeat it if the answer says `"finished":false` |

| Status | Meaning | What to do |
|---|---|---|
| 201 | Created or redeemed now | |
| 200 | Done, or already done by an earlier request | |
| 400 | Bad input | Fix it |
| 401 | Missing or wrong API key | |
| 404 `UNKNOWN_CODE`, `NO_CAMPAIGN` | It does not exist | |
| 409 `USED_UP`, `EXPIRED`, `NOT_STARTED`, `STOPPED`, `ORDER_TOO_SMALL`, `WRONG_CURRENCY` | The code cannot be used for this order | Tell the customer |
| 409 `ORDER_HAS_CODE`, `ORDER_CANCELLED` | The order already used a code, or was cancelled | Read the message |
| 409 `CAMPAIGN_EXISTS`, `BATCH_EXISTS` | The name is taken, with other settings | Use another name |
| 422 `REPORT_TOO_LARGE` | More than 15,000 rows | Ask for fewer days |
| 429 | Too many tries of this customer (`TOO_MANY_TRIES`), or Catalyst refused the request before it reached the function | Wait, then send it again |
| 500, 503 | No clear answer. The code may or may not have been redeemed | Send the same request again. The answer tells you |

## What slows down guessing, and what does not

- **The length of the code is the real protection.** A code has 12 random characters out of 19, which is about 2 × 10^15 possible codes. With 100,000 codes in use, about one guess in 22 billion finds one.
- **One `customer` gets 20 tries in 10 minutes,** for checks and new redemptions together, right or wrong. The try is taken before the code is looked up, so sending many at once does not help. The windows are fixed, so up to 40 tries can fall around the border of two.
- **It does not stop someone who gets a new `customer` value for every try.** The function only knows what your server sends. Capital letters count too: `Ann@example.com` and `ann@example.com` are two customers. Send an account ID if you have one. For guests, an IP address is better than a session ID that anyone can renew. If you read the IP address from `x-forwarded-for`, take the entry that your own proxy added, because the caller can write the others.
- **It does not help against codes that leak.** If somebody posts a code on the web, everyone can use it until its uses are gone. Stop the campaign, or make codes with one use.

Only a hash of the `customer` value is stored. That hides it from a quick look, but short numbers can be found again by trying them all.

## Things that can catch you out

- **The API key is for your server.** Do not put it in a web page or an app. Whoever has it can create codes and read all orders in the report.
- **Send the same request again after a 500, 503, timeout or a 429 from Catalyst.** Do not send a new order ID, or the customer uses two codes.
- **Redeem when the order is placed, not when the code is typed.** An order can use one code once. After an undo the same order ID cannot use a code again.
- **Undo accepts order IDs it does not know.** It closes them, because the redeem may still be on its way. A typing mistake in the order ID therefore gives a 200 with `"code":null`.
- **Amounts are whole cents.** `10.50` and `"1050"` are refused. A percentage is rounded down to a whole cent. For a currency without cents, such as JPY, send the smallest unit.
- **The last day counts in full, in the time zone of the shop.** `ends_at` is stored when the campaign is created. If you change `SHOP_TIME_ZONE` later, old campaigns keep their moment.
- **Codes are stored in one form:** capital letters without hyphens. In Data Store, `=` ignores case, but a unique column does not. If you write to the tables yourself, use the same form.
- **A code with many uses gets slow when everyone wants it at once.** Requests that hit the same place try again with another one, up to 25 times. After that the answer is 503. For a public code with thousands of uses, use another design.
- **The report is not a snapshot.** Uses that arrive while it is being read can be missing.
- **Use Node.js 22 or later on your own machine too.** On Node.js 20, `npm install @zcatalyst/auth` without a version installs 0.0.4 instead of 1.0.1, with no error. The versions here are pinned for that reason.
- **A deploy replaces the environment variables** with those in `catalyst-config.json`. Keep the file complete.
- **An Advanced I/O function has [30 seconds](https://docs.catalyst.zoho.com/en/serverless/help/functions/advanced-io/) by default.** That is why a batch has at most 500 codes and the report at most 15,000 rows.

## When not to use this

- Your shop system already has coupons. Use those.
- You need gift cards with a balance, or several codes for one order. Both need other rules.
- You already have a database with transactions. Then one transaction is simpler than all of this.

## Limits

Limits of Catalyst itself that this repo mentions are defaults or what one test project showed, not fixed ceilings. Catalyst support can raise soft limits on request: write to support@zohocatalyst.com with your project, the limit and the number you need. See [Catalyst limits and how to raise them](https://github.com/srinathpasupathi/catalyst-examples/blob/main/limits.md).

## Related examples

- [catalyst-api-keys](https://github.com/srinathpasupathi/catalyst-api-keys): add API keys and rate limits to an API
- [catalyst-audit-log](https://github.com/srinathpasupathi/catalyst-audit-log): record who did what, and notice later changes
- [catalyst-calendar-feed](https://github.com/srinathpasupathi/catalyst-calendar-feed): publish events that people subscribe to in their calendar
- [catalyst-cron-heartbeat](https://github.com/srinathpasupathi/catalyst-cron-heartbeat): get an alert when a scheduled job did not run

All examples, sorted by what you want to build: [catalyst-examples](https://github.com/srinathpasupathi/catalyst-examples).

## License

[MIT](LICENSE)
