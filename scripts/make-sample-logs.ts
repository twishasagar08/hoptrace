// Builds the sample log file: public/sample-logs.csv
//
//   npm run sample
//
// Every order here is invented. Each one is written to act out one known problem,
// so the tests can check that the SQL names the right culprit for it.
// The random numbers are seeded, so the file comes out the same every time.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { writeLogFile } from "../src/csv.ts";
import type { LogRow } from "../src/types.ts";

// ---------- seeded random ----------
let seed = 5112026;
function random(): number {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const between = (min: number, max: number) => Math.round(min + random() * (max - min));
const oneOf = <T>(items: T[]): T => items[Math.floor(random() * items.length)];

// ---------- the cast (all fictional) ----------
const MERCHANTS = [
  { prefix: "DD", hook: "https://hooks.dosadash.example/payments" },
  { prefix: "KK", hook: "https://hooks.kiranakart.example/payments" },
  { prefix: "AA", hook: "https://hooks.autoanna.example/payments" },
];
const GATEWAYS = { cascade: "api.cascadepg.example", meridian: "api.meridianpay.example", kestrel: "api.kestrel.example" };
type Gateway = keyof typeof GATEWAYS;

const DAY = Date.UTC(2026, 10, 5); // 5 Nov 2026
const SECOND = 1000, MINUTE = 60 * SECOND, HOUR = 60 * MINUTE;
const clock = (ms: number) => new Date(ms).toISOString().replace("T", " ").slice(0, 23);

// When we ask the gateway for the status: 1, 2, 4, 8 and 15 minutes after the payment starts.
const STATUS_CHECK_AT = [1, 2, 4, 8, 15].map(m => m * MINUTE);

// ---------- one order being written ----------
class Order {
  id: string;
  rows: LogRow[] = [];
  hook: string;
  gatewayHost: string;
  paymentId = `PAY_${between(100000, 999999)}`;
  paymentStart = 0;
  createdAt: number;
  gateway: Gateway;

  constructor(createdAt: number, gateway: Gateway, merchant = oneOf(MERCHANTS)) {
    this.createdAt = createdAt;
    this.gateway = gateway;
    this.id = `${merchant.prefix}261105-${String(between(0, 999999)).padStart(6, "0")}`;
    this.hook = merchant.hook;
    this.gatewayHost = GATEWAYS[gateway];
  }

  private add(at: number, action: string, counterparty: string, method: string, url: string, code: number, latency: number, req: object | null, res: object | null) {
    this.rows.push({
      timestamp: clock(at), order_id: this.id, action, counterparty, method, url, res_code: code, latency_ms: latency,
      req_body: req ? JSON.stringify(req) : null, res_body: res ? JSON.stringify(res) : null,
    });
  }

  // Hop 1: the merchant calls us
  merchantCreatesOrder(code = 200, res: object = { status: "NEW" }) {
    this.add(this.createdAt, "INCOMING_REQUEST", "merchant", "POST", "/orders", code, between(35, 120), { amount: between(99, 2400) }, res);
  }
  merchantStartsPayment(code = 200, res: object = { status: "PENDING" }) {
    this.paymentStart = this.createdAt + between(2, 9) * SECOND;
    this.add(this.paymentStart, "INCOMING_REQUEST", "merchant", "POST", "/txns", code, between(250, 900), { payment_method: oneOf(["UPI", "CARD", "NETBANKING"]) }, res);
  }
  // Hop 2: we call the gateway to start the payment
  paymentCall(code = 200) {
    const ok = code < 300;
    this.add(this.paymentStart + 40, "OUTGOING_REQUEST", "gateway", "POST", `https://${this.gatewayHost}/v1/payments`, code,
      ok ? between(180, 900) : between(29800, 30400), null, ok ? { payment_id: this.paymentId, status: "PENDING" } : { error: "GATEWAY_TIMEOUT" });
  }
  // Hop 4: we ask the gateway for the status
  statusCheck(after: number, status: string, errorCode?: string) {
    const slow = status === "PENDING" && after >= 4 * MINUTE;
    this.add(this.paymentStart + after, "OUTGOING_REQUEST", "gateway", "GET", `https://${this.gatewayHost}/v1/payments/${this.paymentId}/status`, 200,
      slow ? between(900, 3800) : between(120, 600), null, errorCode ? { status, error_code: errorCode } : { status });
  }
  statusChecksUntil(resultAfter: number) {
    STATUS_CHECK_AT.filter(after => after < resultAfter).forEach(after => this.statusCheck(after, "PENDING"));
  }
  // Hop 4: the gateway calls us with the result
  gatewayWebhook(after: number, status: string, errorCode?: string, ourAnswer = 200) {
    this.add(this.paymentStart + after, "INCOMING_REQUEST", "gateway", "POST", `/webhooks/${this.gateway}`, ourAnswer, between(20, 90),
      errorCode ? { payment_id: this.paymentId, status, error_code: errorCode } : { payment_id: this.paymentId, status },
      ourAnswer < 300 ? { ack: true } : { error: "internal error" });
  }
  // Hop 5: we tell the merchant
  merchantWebhook(after: number, event: string, code = 200) {
    const ok = code < 300;
    this.add(this.paymentStart + after, "OUTGOING_REQUEST", "merchant", "POST", this.hook, code, ok ? between(80, 400) : between(5000, 10000),
      { event }, ok ? { received: true } : { error: "upstream unavailable" });
  }
  merchantReadsOrder(after: number, status: string) {
    this.add(this.paymentStart + after, "INCOMING_REQUEST", "merchant", "GET", `/orders/${this.id}`, 200, between(25, 90), null, { status });
  }
}

// ---------- the scenarios: one function per rule in sql/1_tables.sql ----------
const approvedAfter = () => between(15, 150) * SECOND; // how long the customer takes to approve

const scenarios: Record<string, (o: Order) => void> = {
  HEALTHY(o) {
    const done = approvedAfter();
    o.merchantCreatesOrder(); o.merchantStartsPayment(); o.paymentCall();
    o.statusChecksUntil(done);
    o.gatewayWebhook(done, "SUCCESS");
    o.merchantWebhook(done + 250, "ORDER_SUCCEEDED");
    if (random() < 0.6) o.merchantReadsOrder(done + between(900, 3000), "SUCCESS");
  },
  MERCHANT_BAD_REQUEST(o) {
    if (random() < 0.5) {
      o.merchantCreatesOrder(401, { error: "INVALID_SIGNATURE", message: "signature does not match the request body" });
    } else {
      o.merchantCreatesOrder();
      o.merchantStartsPayment(400, { error: "BAD_REQUEST", message: "payment_method is not enabled for this merchant" });
    }
  },
  ORCHESTRATOR_API_ERROR(o) {
    o.merchantCreatesOrder();
    o.merchantStartsPayment(500, { error: "INTERNAL_ERROR" });
  },
  CUSTOMER_LEFT_EARLY(o) {
    o.merchantCreatesOrder();
  },
  GATEWAY_TIMEOUT(o) {
    o.merchantCreatesOrder(); o.merchantStartsPayment(); o.paymentCall(504);
    o.merchantWebhook(31 * SECOND, "ORDER_FAILED");
  },
  CUSTOMER_FAILED(o) {
    o.merchantCreatesOrder(); o.merchantStartsPayment(); o.paymentCall();
    if (random() < 0.4) {
      // the customer closed the page: the gateway says PENDING, then expires the payment at 15 minutes
      STATUS_CHECK_AT.slice(0, 4).forEach(after => o.statusCheck(after, "PENDING"));
      o.statusCheck(15 * MINUTE, "FAILED", "USER_DROPPED");
      o.merchantWebhook(15 * MINUTE + 400, "ORDER_FAILED");
    } else {
      const done = approvedAfter();
      o.statusChecksUntil(done);
      o.gatewayWebhook(done, "FAILED", oneOf(["INVALID_UPI_PIN", "INSUFFICIENT_FUNDS", "AUTHENTICATION_FAILED"]));
      o.merchantWebhook(done + 250, "ORDER_FAILED");
    }
  },
  BANK_DECLINED(o) {
    const done = approvedAfter();
    o.merchantCreatesOrder(); o.merchantStartsPayment(); o.paymentCall();
    o.statusChecksUntil(done);
    o.gatewayWebhook(done, "FAILED", oneOf(["BANK_DECLINED", "ISSUER_UNAVAILABLE"]));
    o.merchantWebhook(done + 250, "ORDER_FAILED");
  },
  ORCHESTRATOR_DROPPED_WEBHOOK(o) {
    const done = approvedAfter();
    o.merchantCreatesOrder(); o.merchantStartsPayment(); o.paymentCall();
    o.statusChecksUntil(done);
    // the gateway tries three times; our server fails each time
    [0, 30 * SECOND, 2 * MINUTE].forEach(retry => o.gatewayWebhook(done + retry, "SUCCESS", undefined, 500));
  },
  ORCHESTRATOR_NEVER_CHECKED(o) {
    o.merchantCreatesOrder(); o.merchantStartsPayment(); o.paymentCall();
  },
  GATEWAY_STATUS_STUCK(o) {
    o.merchantCreatesOrder(); o.merchantStartsPayment(); o.paymentCall();
    STATUS_CHECK_AT.forEach(after => o.statusCheck(after, "PENDING"));
  },
  GATEWAY_STATUS_LATE(o) {
    const late = between(18, 40) * HOUR;
    o.merchantCreatesOrder(); o.merchantStartsPayment(); o.paymentCall();
    STATUS_CHECK_AT.forEach(after => o.statusCheck(after, "PENDING"));
    o.gatewayWebhook(late, "SUCCESS");
    o.merchantWebhook(late + 250, "ORDER_SUCCEEDED");
  },
  ORCHESTRATOR_DID_NOT_NOTIFY(o) {
    const done = approvedAfter();
    o.merchantCreatesOrder(); o.merchantStartsPayment(); o.paymentCall();
    o.statusChecksUntil(done);
    o.gatewayWebhook(done, "SUCCESS");
  },
  MERCHANT_ENDPOINT_DOWN(o) {
    const done = approvedAfter();
    o.merchantCreatesOrder(); o.merchantStartsPayment(); o.paymentCall();
    o.statusChecksUntil(done);
    o.gatewayWebhook(done, "SUCCESS");
    // we retry after 1, 5 and 30 minutes; their server fails every time
    [0, 1 * MINUTE, 5 * MINUTE, 30 * MINUTE].forEach(retry => o.merchantWebhook(done + 250 + retry, "ORDER_SUCCEEDED", oneOf([503, 503, 504])));
  },
  MERCHANT_ENDPOINT_FLAKY(o) {
    const done = approvedAfter();
    o.merchantCreatesOrder(); o.merchantStartsPayment(); o.paymentCall();
    o.statusChecksUntil(done);
    o.gatewayWebhook(done, "SUCCESS");
    o.merchantWebhook(done + 250, "ORDER_SUCCEEDED", 503);
    o.merchantWebhook(done + 250 + 1 * MINUTE, "ORDER_SUCCEEDED", 503);
    o.merchantWebhook(done + 250 + 5 * MINUTE, "ORDER_SUCCEEDED", 200);
  },
};

// ---------- the day: which problem happens when ----------
// [rule, how many orders, gateway, from hour, to hour, merchant (optional)]
type Slot = [rule: string, count: number, gateway: Gateway, fromHour: number, toHour: number, merchant?: number];
const PLAN: Slot[] = [
  ["HEALTHY", 22, "kestrel", 9, 21],
  ["CUSTOMER_FAILED", 6, "kestrel", 9, 21],
  ["BANK_DECLINED", 3, "kestrel", 11, 20],
  ["CUSTOMER_LEFT_EARLY", 2, "kestrel", 12, 18],
  ["MERCHANT_ENDPOINT_DOWN", 5, "kestrel", 10.15, 10.85, 1],   // Kirana Kart's server is down around 10:10-10:50
  ["MERCHANT_ENDPOINT_FLAKY", 2, "kestrel", 10.9, 11.1, 1],
  ["GATEWAY_STATUS_STUCK", 6, "cascade", 13.05, 13.9, 0],      // Cascade PG stops reporting results around 13:00-14:00
  ["GATEWAY_STATUS_LATE", 4, "cascade", 13.1, 13.95, 0],
  ["GATEWAY_TIMEOUT", 4, "meridian", 19.15, 19.7, 2],          // Meridian Pay times out around 19:10-19:40
  ["MERCHANT_BAD_REQUEST", 2, "kestrel", 9.5, 16],
  ["ORCHESTRATOR_DROPPED_WEBHOOK", 2, "meridian", 15.2, 15.4],
  ["ORCHESTRATOR_DID_NOT_NOTIFY", 1, "kestrel", 16.3, 16.4],
  ["ORCHESTRATOR_API_ERROR", 1, "kestrel", 17.2, 17.3],
  ["ORCHESTRATOR_NEVER_CHECKED", 1, "cascade", 18.4, 18.5],
];

/** Builds the sample: the log lines, plus the rule each order was written to trigger. */
export function buildSample(): { rows: LogRow[]; expected: Record<string, string> } {
  seed = 5112026;
  const rows: LogRow[] = [];
  const expected: Record<string, string> = {};
  for (const [rule, count, gateway, fromHour, toHour, merchant] of PLAN) {
    for (let i = 0; i < count; i++) {
      const createdAt = DAY + between(fromHour * HOUR, toHour * HOUR);
      const order = new Order(createdAt, gateway, merchant === undefined ? undefined : MERCHANTS[merchant]);
      scenarios[rule](order);
      rows.push(...order.rows);
      expected[order.id] = rule;
    }
  }
  rows.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  return { rows, expected };
}

// Run directly (npm run sample): write the CSV.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { rows, expected } = buildSample();
  const out = path.join(path.dirname(fileURLToPath(import.meta.url)), "../public/sample-logs.csv");
  fs.writeFileSync(out, writeLogFile(rows));
  console.log(`${rows.length} log lines for ${Object.keys(expected).length} orders written to public/sample-logs.csv`);
}
