# Test results

What happened when this service ran on a live Catalyst project, with made-up campaigns and orders.

I work on Catalyst at Zoho. This is my own example, not an official Zoho product.

## Setup

| | |
|---|---|
| Test date | 25 December 2026 |
| Catalyst environment | Development, shared with other tests |
| Data centre | India (`.in`) |
| Function | Advanced I/O, stack `node24`, 256 MB |
| `SHOP_TIME_ZONE` | `America/Chicago`, so that a day ended during the test |
| Tables | Columns as in the README. All permissions of `App User` were cleared on the six tables, with an API call and not in the console |

These are observations from one morning, not guarantees.

## Many requests at the same moment

Sent over the internet with `Promise.all`, with another `customer` for each order. "Refused by Catalyst" means a 429 that did not come from this code: the request never reached the function. The rows were counted in the CSV report afterwards.

| Test | Rounds | Redeemed | `USED_UP` | Refused by Catalyst |
|---|---|---|---|---|
| 20 orders, code with 1 use | 6 | 1 in each round | 14 or 15 | 4 or 5 |
| 20 orders, code with 5 uses | 6 | 5 in each round | 10 to 12 | 3 to 5 |
| 20 orders, code with 300 uses, 290 of them taken before | 3 | 10 in each round | 5 or 6 | 4 or 5 |

| Test | Rounds | Result |
|---|---|---|
| The same order 20 times | 5 | One 201, 14 to 17 times 200 with the same text, 2 to 5 refused by Catalyst. One use |
| Redeem of an order, and its undo 0 to 575 ms later | 24 | The undo came first 5 times and the redeem 19 times. The order never kept a use, and the next order got the code each time |
| Code with 5 uses, all taken: 5 undos and 10 new orders at once | 5 | Never more than 5 valid uses. In one round Catalyst refused an undo, and 4 new orders got through instead of 5 |
| The same batch of 250 codes requested 5 times | 1 | Five times the same 250 codes |

A temporary function called the same code directly, so that no request was refused on the way in. That function is not part of this repo.

| Test | Rounds | Result |
|---|---|---|
| 20 orders, code with 1 use | 3 | 1 redeemed, 19 `USED_UP` |
| 20 orders, code with 5 uses | 3 | 5 redeemed, 15 `USED_UP` |
| Undo and redeem of one order at once | 12 | The order never kept a use |

## The last day

A campaign with `last_day` 2026-12-24 and one with `first_day` 2026-12-25 were tried once a second around midnight in Chicago, which is 06:00 UTC:

```text
sent (UTC)      last_day 24      first_day 25
05:59:56.442    201              409 NOT_STARTED
05:59:57.805    201              409 NOT_STARTED
06:00:01.497    409 EXPIRED      201
06:00:03.027    409 EXPIRED      201
```

Catalyst refused some calls with 429 in between, so those seconds are left out. The clock of the function was 0.7 to 0.9 seconds behind the clock of the sending computer.

With a set clock, in the zones `Asia/Kolkata`, `Europe/Berlin`, `America/Chicago` and `Pacific/Kiritimati`: one millisecond before the first day `NOT_STARTED`, at its first millisecond accepted, at the last millisecond of the last day accepted, one millisecond later `EXPIRED`.

## Guessing

| Test | Result |
|---|---|
| 25 checks by one customer, half with a right code | 20 answered, then `TOO_MANY_TRIES`, also for the right code |
| 40 checks by one customer in two bursts of 20, 3 rounds | 20 looked up in each round. The others got `TOO_MANY_TRIES` or were refused by Catalyst |
| 25 checks just before the border of two windows and 25 just after | 20 answered before and 20 after, so 40 within half a minute, as the README says |
| The same customer with spaces around the value | Still refused |
| The same customer in capital letters | Counts as a new customer |
| A new customer value for every check | All answered. The limit does not stop this |

## Data Store

| What the code relies on | Result |
|---|---|
| Columns named `code`, `currency` and `stopped` | Accepted, and usable in ZCQL |
| `insertRows` with 100 rows, one of them a duplicate (first, middle, last, or twice in the same call) | `DUPLICATE_VALUE`, and none of the 100 rows was stored |
| Reading a row back straight after the insert | Found 100 of 100 times, 60 of them with 10 at once |
| One `DELETE` that matches 700 rows | 300 deleted. The answer was `[{"CouponTries":{"DELETED_ROWS_COUNT":300}}]` |
| `POST /cleanup` with 500 old tries | `{"deleted":500,"finished":true}`, then `{"deleted":0,"finished":true}` |

A batch of 500 codes took 0.7 seconds, and asking again gave the same 500 codes.

## CSV

A report of 3,000 uses came back in 0.8 seconds with every use once.

Rows with hostile order IDs were written straight into the table, because the API refuses them with 400. `=1+1`, `+cmd`, `-2`, `@SUM(A1)` and a cell that starts with a tab came back with an apostrophe in front. A comma, quotes and a line break were quoted. An emoji and accents survived.

## Other answers

| Request | Result |
|---|---|
| Any route without a key or with a wrong key | 401 |
| The same campaign again, or with other settings | 200, or 409 `CAMPAIGN_EXISTS` |
| The same batch with another number of codes | 409 `BATCH_EXISTS` |
| The same order with another amount | 409 `ORDER_HAS_CODE` |
| An order again after its undo | 409 `ORDER_CANCELLED` |
| Undo of an unknown order | 200 with `"code":null` |
| Wrong currency, order too small, stopped campaign | 409 with its own code |
| Fractions, amounts as text, broken JSON, quotes in a campaign name | 400 |
| A body of 20 kB | 413 |

## Not tested

- A connection that breaks during a write (only locally)
- A code with hundreds of free uses that many people want for a longer time
- A report close to the limit of 15,000 rows
- Restoring service after an outage of Data Store (only locally)
- The Production environment and other data centres
