# HopTrace

**Find the hop that broke a payment.**

Live: https://hoptrace-olive.vercel.app/

A payment passes through five parties. When it goes wrong, the merchant only sees "pending" or "failed" and asks the payment company's support team what happened. HopTrace reads the API logs of the payment, walks the path hop by hop, and names who broke it (customer, merchant, orchestrator, gateway or bank), with the log lines that prove it.

All merchants, gateways, orders and logs in this repo are invented.

## The idea in one picture 

```
Customer ··· Merchant ──1──▶ Orchestrator ──2──▶ Gateway ──3──▶ Bank
                      ◀──5──              ◀──4──
```

| Hop | Between | The question |
|---|---|---|
| 1 | Merchant → Orchestrator | Did we accept the merchant's request? |
| 2 | Orchestrator → Gateway | Did the gateway start the payment? |
| 3 | Gateway → Bank | Did the customer and both banks approve it? |
| 4 | Gateway → Orchestrator | Did the result reach us on time? |
| 5 | Orchestrator → Merchant | Did the merchant get the result? |

The orchestrator is the payment company in the middle. It is "us": the logs are the orchestrator's logs.

**The rule: walk the hops in order. The first hop that broke is the root cause.** Everything after it is only a consequence. If the gateway reported the result 23 hours late (hop 4), the merchant also got the news late (hop 5), but the merchant's server is not the problem.

## How it decides: three SQL steps

There is no machine learning. The decision is made by three small SQL views, each built on the one before.

| Step | File | What it does |
|---|---|---|
| Label | `sql/2_log_steps.sql` | A raw log line only says "incoming POST" or "outgoing GET". This view names what each line means: merchant request, payment call, status check, gateway webhook or merchant webhook. |
| Count | `sql/3_order_facts.sql` | One row per order. Counts plain facts: status checks sent, how many came back PENDING, the final status, minutes until the final status arrived, webhook attempts to the merchant and how many were accepted. |
| Decide | `sql/4_order_verdicts.sql` | One `CASE` that checks the hops from 1 to 5 and stops at the first problem. It gives a rule name, which is joined to the rule book for the culprit and the explanation. `REPLACE` fills the `{gaps}` in the explanation with the order's own numbers, so the view returns finished sentences. |

The rule book is a table in `sql/1_tables.sql`: one row per known problem, with the hop, the culprit, a title, a "why" sentence and a next step.

### The rules

| Hop | If the facts say | Culprit | Rule |
|---|---|---|---|
| 1 | we answered the merchant's request with 4xx | Merchant | `MERCHANT_BAD_REQUEST` |
| 1 | we answered the merchant's request with 5xx | Orchestrator | `ORCHESTRATOR_API_ERROR` |
| 2 | no payment call was ever made | Customer | `CUSTOMER_LEFT_EARLY` |
| 2 | the payment call to the gateway got 5xx | Gateway | `GATEWAY_TIMEOUT` |
| 3 | final status FAILED with a customer reason (wrong PIN, no balance, failed OTP, closed the page) | Customer | `CUSTOMER_FAILED` |
| 3 | final status FAILED with a receiver's-bank reason (`RECEIVER_BANK_DECLINED`, `RECEIVER_BANK_UNAVAILABLE`) | Bank (the merchant's) | `RECEIVER_BANK_DECLINED` |
| 3 | final status FAILED with any other reason | Bank (the customer's) | `SENDER_BANK_DECLINED` |
| 4 | still PENDING, and we answered the gateway's webhook with 5xx | Orchestrator | `ORCHESTRATOR_DROPPED_WEBHOOK` |
| 4 | still PENDING, and we never sent a status check | Orchestrator | `ORCHESTRATOR_NEVER_CHECKED` |
| 4 | still PENDING, status checks all answered PENDING, no webhook | Gateway | `GATEWAY_STATUS_STUCK` |
| 4 | final status arrived more than 15 minutes after the order was created | Gateway | `GATEWAY_STATUS_LATE` |
| 5 | we never sent a webhook to the merchant | Orchestrator | `ORCHESTRATOR_DID_NOT_NOTIFY` |
| 5 | every webhook to the merchant failed | Merchant | `MERCHANT_ENDPOINT_DOWN` |
| 5 | the webhook was accepted only after failed attempts | Merchant | `MERCHANT_ENDPOINT_FLAKY` |
| | none of the above | No one | `HEALTHY` |

### One order, by hand

`public/samples/GATEWAY_STATUS_STUCK.csv` holds order `DD261105-551641`, 8 log lines:

1. `POST /orders` from the merchant, answered 200. Hop 1 is fine.
2. `POST /txns` from the merchant, answered 200. Hop 1 is fine.
3. `POST .../v1/payments` to the gateway, answered 200. Hop 2 is fine.
4. Five `GET .../status` calls to the gateway at 1, 2, 4, 8 and 15 minutes. Every answer is `PENDING`.
5. No webhook from the gateway. No final status.

Facts: `status_checks = 5`, `pending_answers = 5`, `final_status = PENDING`.
The `CASE` passes hops 1 and 2, skips hop 3 (not FAILED), and stops at `final_status = 'PENDING'` → `GATEWAY_STATUS_STUCK` → culprit: Gateway.

## Why rules and not a trained model

- **It has to be explained.** A merchant will ask "how do you know it was the gateway?". A rule points at the exact log lines. A model gives a score.
- **There is no training data.** A model needs thousands of logs already labelled with the true culprit. Payment failures follow a small number of known patterns that can be written down.
- **It must not change its mind.** The same logs must give the same verdict every time. A new pattern is one more row in the rule book and one more `WHEN` line.

The only AI comes after the verdict: it rewrites the finished case note as a reply to the merchant. It never chooses the culprit.

The replies are written ahead of time, not live. `npm run replies` sends each sample's case note to OpenAI (`gpt-5.4-mini`) with the instructions in `src/ai.ts`, and saves the answers in `public/replies.json`. The website only reads that file, so no API key is ever sent to a browser or stored in the repo. A test fails if a case note or the instructions change without the replies being rewritten.

## The sample files

`public/samples/` has one CSV per rule, 15 in total, named after the rule (for example `GATEWAY_STATUS_STUCK.csv`). Each file holds the logs of **one order with one problem**, so each file has exactly one culprit. Pick one on the page, or open it in Excel and check the verdict by hand.

The page can also read a file with many orders (upload it). Then it shows a summary of culprits and a list of orders to pick from.

## The log file

A CSV with these columns:

| Column | Meaning |
|---|---|
| `timestamp` | when the call happened |
| `order_id` | the merchant's order |
| `action` | `INCOMING_REQUEST` (someone called us) or `OUTGOING_REQUEST` (we called someone) |
| `counterparty` | who was on the other side: `merchant` or `gateway` |
| `method` | `GET` or `POST` |
| `url` | the address called |
| `res_code` | HTTP answer: 2xx fine, 4xx the caller's request was wrong, 5xx the server failed |
| `latency_ms` | how long the answer took |
| `req_body`, `res_body` | what was sent and what came back (JSON) |

If a file has many orders, filter `order_id` in Excel to see one order's lines.

## What is in the repo

```
sql/
  1_tables.sql          the api_logs table, the five hops, the rule book
  2_log_steps.sql       STEP 1: label each log line
  3_order_facts.sql     STEP 2: count facts per order
  4_order_verdicts.sql  STEP 3: decide the culprit
  queries/              the four questions the page asks (orders, timeline, summary, problems)
src/
  csv.ts      reads the CSV file
  db.ts       puts the rows into SQLite and runs queries
  setup.ts    starts SQLite in the browser, loads the SQL files
  text.ts     small text helpers: labels, times, the case note
  path.ts     draws the five-party diagram
  view.ts     builds the HTML
  main.ts     wires buttons to queries
  ai.ts       the AI instructions and the OpenAI call (used only by the replies script)
  types.ts    the shapes of the rows
public/samples/               one log file per rule: one order, one problem
scripts/make-sample-logs.ts   writes the sample files (one scenario per rule)
scripts/write-replies.ts      writes the AI replies into public/replies.json
scripts/case-notes.ts         builds each sample's case note (shared by the replies script and the tests)
public/replies.json           the saved AI replies, one per sample
tests/diagnose.test.ts        checks every sample file has one order and gets the right culprit
```

All the deciding is in `sql/`. The TypeScript only loads the file, runs the SQL and shows the result. SQLite runs inside the browser (sql.js), so there is no server and no log file ever leaves the user's machine.

## Run it

```bash
npm install
npm run dev      # open the printed link
npm test         # 21 tests
npm run build    # checks the types and builds the site into dist/
npm run sample   # rebuilds the files in public/samples/
OPENAI_API_KEY=... npm run replies   # rewrites public/replies.json (only replies whose case note or instructions changed)
```

To query the data outside the page, open a terminal with `sqlite3` and run the four files in `sql/` in order, then import the CSV into `api_logs`.

## Add a new rule

1. Add a row to `rule_book` in `sql/1_tables.sql` (rule name, hop, culprit, title, why, next step).
2. If it needs a new fact, add one `COUNT(CASE WHEN ...)` column in `sql/3_order_facts.sql`.
3. Add one `WHEN ... THEN 'RULE_NAME'` line in `sql/4_order_verdicts.sql`, under the right hop.
4. Add a scenario with the same name to `SCENARIOS` in `scripts/make-sample-logs.ts`, run `npm run sample`, then `npm test`. A test fails if a rule has no sample file.

## What it does not do

- It reads only the orchestrator's logs. It cannot see inside the gateway or the bank. For a stuck payment it says "the gateway never gave a final status"; whether money was really debited has to be confirmed on the gateway's dashboard.
- It names one root cause per order: the first hop that broke.
- The limits are fixed numbers: a result is "late" after 15 minutes, a webhook has "failed" if the answer is not 2xx.
- A payment involves two banks: the customer's bank sends the money and the merchant's bank receives it. A failure is put on the merchant's bank only when the gateway's reason code says so; any other bank failure is put on the customer's bank, because that is where most refusals happen.
- It knows 14 problems. Anything else comes out as `HEALTHY`, so new patterns have to be added as rules.
- The sample data is simulated. It has not been run on real production logs.

## Publish

The site is the `dist/` folder. Vercel builds and deploys it from the `main` branch on every push (build command `npm run build`, output folder `dist`).
