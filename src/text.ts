// Small helpers that turn rows into words. No decisions are made here.
import type { Hop, LogStep, Verdict } from "./types.ts";

export const PARTY: Record<string, string> = {
  customer: "Customer",
  merchant: "Merchant",
  orchestrator: "Orchestrator",
  gateway: "Gateway",
  bank: "Bank",
  none: "No one",
};

export const STEP: Record<string, { name: string; direction: string }> = {
  MERCHANT_REQUEST: { name: "Merchant request", direction: "Merchant → Orchestrator" },
  PAYMENT_CALL: { name: "Payment call", direction: "Orchestrator → Gateway" },
  STATUS_CHECK: { name: "Status check", direction: "Orchestrator → Gateway" },
  GATEWAY_WEBHOOK: { name: "Gateway webhook", direction: "Gateway → Orchestrator" },
  MERCHANT_WEBHOOK: { name: "Merchant webhook", direction: "Orchestrator → Merchant" },
  OTHER: { name: "Order lookup", direction: "Merchant → Orchestrator" },
};

/** Makes text safe to put inside HTML. */
export function esc(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);
}

/** 3.2 -> "3.2 minutes", 1634 -> "27 hours" */
export function waited(minutes: number | null): string {
  if (minutes == null) return "an unknown time";
  if (minutes < 1) return `${Math.round(minutes * 60)} seconds`;
  if (minutes < 90) return `${minutes} minutes`;
  return `${Math.round(minutes / 60)} hours`;
}

/** Fills {column_name} in a rule book sentence with that column's value for this order. */
export function fill(template: string, verdict: Verdict): string {
  const values: Record<string, unknown> = { ...verdict, waited: waited(verdict.minutes_to_final_status) };
  return template.replace(/\{(\w+)\}/g, (_, name: string) => String(values[name] ?? "?"));
}

/** "2026-11-05 13:35:43.168" -> "13:35:43" */
export const clock = (timestamp: string) => timestamp.slice(11, 19);

/** "2026-11-05 13:35:43.168" -> "5 Nov" */
export function day(timestamp: string): string {
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${Number(timestamp.slice(8, 10))} ${months[Number(timestamp.slice(5, 7)) - 1]}`;
}

export const hopName = (hop: Hop) => `${PARTY[hop.from_party]} → ${PARTY[hop.to_party]}`;

/** The one thing worth reading in a log line's bodies. */
export function said(line: LogStep): string {
  if (line.gateway_said) return line.error_code ? `${line.gateway_said} · ${line.error_code}` : line.gateway_said;
  const read = (body: string | null) => (body ? (JSON.parse(body) as Record<string, unknown>) : {});
  const req = read(line.req_body), res = read(line.res_body);
  return String(res.message ?? res.error ?? req.event ?? res.status ?? "");
}

/** Is this log line proof of the verdict? Lines of the hop that broke are. */
export function isEvidence(line: LogStep, verdict: Verdict): boolean {
  if (verdict.hop === null) return false;
  if (verdict.hop === 1) return line.hop === 1 && line.res_code >= 400;  // the rejected request, not the fine ones
  if (verdict.hop === 3) return line.gateway_said === "FAILED";          // hop 3 has no lines of its own: the gateway reports it
  return line.hop === verdict.hop;
}

/** A plain-text summary of the case, ready to paste into a ticket. */
export function caseNote(verdict: Verdict, lines: LogStep[]): string {
  const evidence = lines.filter(line => isEvidence(line, verdict));
  return [
    `Order: ${verdict.order_id}`,
    `Culprit: ${PARTY[verdict.culprit]}`,
    `Finding: ${verdict.title}`,
    `Why: ${fill(verdict.why, verdict)}`,
    evidence.length > 0 ? "Evidence:" : "Evidence: no log line exists for the hop that broke, which is the finding itself.",
    ...evidence.map(l => `  ${day(l.timestamp)} ${clock(l.timestamp)}  ${STEP[l.step].name}  ${l.method} ${l.url}  answered ${l.res_code} in ${l.latency_ms} ms  ${said(l)}`),
    `Next step: ${verdict.next_step}`,
  ].join("\n");
}
