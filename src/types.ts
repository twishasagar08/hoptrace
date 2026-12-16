// The shapes of the data that moves through the app.
// Column names match the SQL exactly, so a row from a query can be used as-is.

/** One line of the log file. */
export interface LogRow {
  timestamp: string;
  order_id: string;
  action: string;        // INCOMING_REQUEST or OUTGOING_REQUEST
  counterparty: string;  // merchant or gateway
  method: string;
  url: string;
  res_code: number;
  latency_ms: number;
  req_body: string | null;
  res_body: string | null;
}

/** A log line after STEP 1 (sql/2_log_steps.sql) has labelled it. */
export interface LogStep extends LogRow {
  log_id: number;
  step: string;
  hop: number | null;
  gateway_said: string | null;
  error_code: string | null;
}

export type Culprit = "customer" | "merchant" | "orchestrator" | "gateway" | "bank" | "none";

/** One order after STEP 2 (facts) and STEP 3 (verdict). A row of the order_verdicts view. */
export interface Verdict {
  order_id: string;
  started_at: string;
  log_lines: number;
  merchant_requests_rejected: number;
  merchant_requests_crashed: number;
  payment_calls: number;
  payment_calls_failed: number;
  payment_call_ms: number | null;
  status_checks: number;
  pending_answers: number;
  gateway_webhooks_we_failed: number;
  final_status: "SUCCESS" | "FAILED" | "PENDING";
  error_code: string | null;
  minutes_to_final_status: number | null;
  merchant_webhooks: number;
  merchant_webhooks_delivered: number;
  waited: string;       // minutes_to_final_status in words, e.g. "23 hours"
  rule: string;
  hop: number | null;   // the hop that broke, or null when nothing broke
  culprit: Culprit;
  title: string;
  why: string;
  next_step: string;
}

/** A row of the hops table. */
export interface Hop {
  hop: number;
  from_party: string;
  to_party: string;
  question: string;
  when_ok: string;
}
