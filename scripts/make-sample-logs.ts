// Builds the sample log files: public/samples/<RULE>.csv
//
//   npm run sample
//
// One file per rule in the rule book (sql/1_tables.sql).
// Each file holds the logs of ONE order that has ONE problem, so it has exactly one culprit.
// Everything is invented. The numbers are seeded, so the files come out the same every time.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { writeLogFile } from "../src/csv.ts";
import type { LogRow } from "../src/types.ts";

// ---------- seeded random (only for small details like latencies and IDs) ----------
let seed = 0;
function random(): number {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const between = (min: number, max: number) => Math.round(min + random() * (max - min));
const seedFrom = (text: string) => [...text].reduce((hash, ch) => (Math.imul(hash, 31) + ch.charCodeAt(0)) | 0, 7);

// ---------- the cast (all fictional) ----------
const MERCHANTS = {
  dosadash: { prefix: "DD", hook: "https://hooks.dosadash.example/payments" },
  kiranakart: { prefix: "KK", hook: "https://hooks.kiranakart.example/payments" },
  autoanna: { prefix: "AA", hook: "https://hooks.autoanna.example/payments" },
};
const GATEWAYS = { cascade: "api.cascadepg.example", meridian: "api.meridianpay.example", kestrel: "api.kestrel.example" };
type Merchant = keyof typeof MERCHANTS;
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
  gateway: Gateway;
  gatewayHost: string;
  paymentId = `PAY_${between(100000, 999999)}`;
  createdAt: number;
  paymentStart: number;

  constructor(merchant: Merchant, gateway: Gateway, hour: number) {
    this.id = `${MERCHANTS[merchant].prefix}261105-${String(between(0, 999999)).padStart(6, "0")}`;
    this.hook = MERCHANTS[merchant].hook;
    this.gateway = gateway;
    this.gatewayHost = GATEWAYS[gateway];
    this.createdAt = DAY + hour * HOUR + between(0, 59) * SECOND;
    this.paymentStart = this.createdAt + between(2, 9) * SECOND;
  }

  private add(at: number, action: string, counterparty: string, method: string, url: string, code: number, latency: number, req: object | null, res: object | null) {
    this.rows.push({
      timestamp: clock(at), order_id: this.id, action, counterparty, method, url, res_code: code, latency_ms: latency,
      req_body: req ? JSON.stringify(req) : null, res_body: res ? JSON.stringify(res) : null,
    });
  }

  // Hop 1: the merchant calls us
  merchantCreatesOrder() {
    this.add(this.createdAt, "INCOMING_REQUEST", "merchant", "POST", "/orders", 200, between(35, 120), { amount: between(99, 2400) }, { status: "NEW" });
  }
  merchantStartsPayment(code = 200, res: object = { status: "PENDING" }) {
    this.add(this.paymentStart, "INCOMING_REQUEST", "merchant", "POST", "/txns", code, between(250, 900), { payment_method: "UPI" }, res);
  }
  // Hop 2: we call the gateway to start the payment
  paymentCall(code = 200) {
    const ok = code < 300;
    this.add(this.paymentStart + 40, "OUTGOING_REQUEST", "gateway", "POST", `https://${this.gatewayHost}/v1/payments`, code,
      ok ? between(180, 900) : between(29800, 30400), null, ok ? { payment_id: this.paymentId, status: "PENDING" } : { error: "GATEWAY_TIMEOUT" });
  }
  // Hop 4: we ask the gateway for the status
  statusCheck(after: number, status: string, errorCode?: string) {
    this.add(this.paymentStart + after, "OUTGOING_REQUEST", "gateway", "GET", `https://${this.gatewayHost}/v1/payments/${this.paymentId}/status`, 200,
      between(120, 600), null, errorCode ? { status, error_code: errorCode } : { status });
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

// ---------- the scenarios: one per rule, each with its merchant, gateway and hour of the day ----------
const APPROVED = 48 * SECOND; // how long the customer takes to approve the payment in their UPI app

interface Scenario { merchant: Merchant; gateway: Gateway; hour: number; write: (o: Order) => void }

export const SCENARIOS: Record<string, Scenario> = {
  HEALTHY: { merchant: "autoanna", gateway: "kestrel", hour: 9.5, write(o) {
    o.merchantCreatesOrder(); o.merchantStartsPayment(); o.paymentCall();
    o.statusChecksUntil(APPROVED);
    o.gatewayWebhook(APPROVED, "SUCCESS");
    o.merchantWebhook(APPROVED + 250, "ORDER_SUCCEEDED");
    o.merchantReadsOrder(APPROVED + 2 * SECOND, "SUCCESS");
  } },
  MERCHANT_BAD_REQUEST: { merchant: "dosadash", gateway: "kestrel", hour: 10.8, write(o) {
    o.merchantCreatesOrder();
    o.merchantStartsPayment(400, { error: "BAD_REQUEST", message: "payment_method UPI is not enabled for this merchant" });
  } },
  ORCHESTRATOR_API_ERROR: { merchant: "kiranakart", gateway: "kestrel", hour: 17.2, write(o) {
    o.merchantCreatesOrder();
    o.merchantStartsPayment(500, { error: "INTERNAL_ERROR" });
  } },
  CUSTOMER_LEFT_EARLY: { merchant: "dosadash", gateway: "kestrel", hour: 14.4, write(o) {
    o.merchantCreatesOrder();
  } },
  GATEWAY_TIMEOUT: { merchant: "autoanna", gateway: "meridian", hour: 19.3, write(o) {
    o.merchantCreatesOrder(); o.merchantStartsPayment(); o.paymentCall(504);
    o.merchantWebhook(31 * SECOND, "ORDER_FAILED");
  } },
  CUSTOMER_FAILED: { merchant: "kiranakart", gateway: "kestrel", hour: 12, write(o) {
    o.merchantCreatesOrder(); o.merchantStartsPayment(); o.paymentCall();
    o.statusChecksUntil(APPROVED);
    o.gatewayWebhook(APPROVED, "FAILED", "INVALID_UPI_PIN");
    o.merchantWebhook(APPROVED + 250, "ORDER_FAILED");
  } },
  SENDER_BANK_DECLINED: { merchant: "kiranakart", gateway: "kestrel", hour: 15.5, write(o) {
    o.merchantCreatesOrder(); o.merchantStartsPayment(); o.paymentCall();
    o.statusChecksUntil(APPROVED);
    o.gatewayWebhook(APPROVED, "FAILED", "SENDER_BANK_DECLINED");
    o.merchantWebhook(APPROVED + 250, "ORDER_FAILED");
  } },
  RECEIVER_BANK_DECLINED: { merchant: "autoanna", gateway: "kestrel", hour: 16.7, write(o) {
    o.merchantCreatesOrder(); o.merchantStartsPayment(); o.paymentCall();
    o.statusChecksUntil(APPROVED);
    o.gatewayWebhook(APPROVED, "FAILED", "RECEIVER_BANK_DECLINED");
    o.merchantWebhook(APPROVED + 250, "ORDER_FAILED");
  } },
  ORCHESTRATOR_DROPPED_WEBHOOK: { merchant: "autoanna", gateway: "meridian", hour: 15.2, write(o) {
    o.merchantCreatesOrder(); o.merchantStartsPayment(); o.paymentCall();
    o.statusChecksUntil(APPROVED);
    // the gateway tries three times; our server fails each time
    [0, 30 * SECOND, 2 * MINUTE].forEach(retry => o.gatewayWebhook(APPROVED + retry, "SUCCESS", undefined, 500));
  } },
  ORCHESTRATOR_NEVER_CHECKED: { merchant: "dosadash", gateway: "cascade", hour: 18.4, write(o) {
    o.merchantCreatesOrder(); o.merchantStartsPayment(); o.paymentCall();
  } },
  GATEWAY_STATUS_STUCK: { merchant: "dosadash", gateway: "cascade", hour: 13.2, write(o) {
    // The customer pays and the bank approves, but the gateway never sends its SUCCESS webhook,
    // and every status check we send gets PENDING back.
    o.merchantCreatesOrder(); o.merchantStartsPayment(); o.paymentCall();
    STATUS_CHECK_AT.forEach(after => o.statusCheck(after, "PENDING"));
  } },
  GATEWAY_STATUS_LATE: { merchant: "dosadash", gateway: "cascade", hour: 13.5, write(o) {
    o.merchantCreatesOrder(); o.merchantStartsPayment(); o.paymentCall();
    STATUS_CHECK_AT.forEach(after => o.statusCheck(after, "PENDING"));
    o.gatewayWebhook(23 * HOUR, "SUCCESS");
    o.merchantWebhook(23 * HOUR + 250, "ORDER_SUCCEEDED");
  } },
  ORCHESTRATOR_DID_NOT_NOTIFY: { merchant: "kiranakart", gateway: "kestrel", hour: 16.3, write(o) {
    o.merchantCreatesOrder(); o.merchantStartsPayment(); o.paymentCall();
    o.statusChecksUntil(APPROVED);
    o.gatewayWebhook(APPROVED, "SUCCESS");
  } },
  MERCHANT_ENDPOINT_DOWN: { merchant: "kiranakart", gateway: "kestrel", hour: 10.2, write(o) {
    o.merchantCreatesOrder(); o.merchantStartsPayment(); o.paymentCall();
    o.statusChecksUntil(APPROVED);
    o.gatewayWebhook(APPROVED, "SUCCESS");
    // we retry after 1, 5 and 30 minutes; their server fails every time
    [0, 1, 5, 30].forEach(min => o.merchantWebhook(APPROVED + 250 + min * MINUTE, "ORDER_SUCCEEDED", min < 5 ? 503 : 504));
  } },
  MERCHANT_ENDPOINT_FLAKY: { merchant: "kiranakart", gateway: "kestrel", hour: 10.9, write(o) {
    o.merchantCreatesOrder(); o.merchantStartsPayment(); o.paymentCall();
    o.statusChecksUntil(APPROVED);
    o.gatewayWebhook(APPROVED, "SUCCESS");
    o.merchantWebhook(APPROVED + 250, "ORDER_SUCCEEDED", 503);
    o.merchantWebhook(APPROVED + 250 + 1 * MINUTE, "ORDER_SUCCEEDED", 503);
    o.merchantWebhook(APPROVED + 250 + 5 * MINUTE, "ORDER_SUCCEEDED", 200);
  } },
};

/** Builds the log lines of the one order in a scenario. */
export function buildScenario(rule: string): LogRow[] {
  seed = seedFrom(rule);
  const { merchant, gateway, hour, write } = SCENARIOS[rule];
  const order = new Order(merchant, gateway, hour);
  write(order);
  return order.rows.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
}

// Run directly (npm run sample): write one CSV per scenario.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "../public/samples");
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  for (const rule of Object.keys(SCENARIOS)) {
    const rows = buildScenario(rule);
    fs.writeFileSync(path.join(dir, `${rule}.csv`), writeLogFile(rows));
    console.log(`public/samples/${rule}.csv  ${rows.length} log lines, order ${rows[0].order_id}`);
  }
}
