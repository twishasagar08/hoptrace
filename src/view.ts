// Turns rows from the database into HTML. Display only: nothing here decides anything.
import type { SqlValue } from "sql.js";
import { hopState, pathDiagram } from "./path.ts";
import { PARTY, STEP, caseNote, clock, day, esc, fill, hopName, isEvidence, said } from "./text.ts";
import type { Hop, LogStep, Verdict } from "./types.ts";

export interface SummaryRow { culprit: string; orders: number }
export interface ProblemRow { rule: string; culprit: string; title: string; orders: number; first_seen: string; last_seen: string }

/** The row of tiles: how many orders each culprit caused. */
export function culpritTiles(summary: SummaryRow[], total: number, active: string | null): string {
  const tile = (key: string, name: string, orders: number) =>
    `<button class="tile${key === "none" ? " fine" : ""}${active === key ? " on" : ""}" data-culprit="${key}">
       <b>${orders}</b><span>${name}</span>
     </button>`;
  return `<button class="tile all${active === null ? " on" : ""}" data-culprit=""><b>${total}</b><span>All orders</span></button>`
    + summary.map(row => tile(row.culprit, row.culprit === "none" ? "No problem" : PARTY[row.culprit], row.orders)).join("");
}

/** The sample cases: one button per rule in the rule book, each loading samples/<RULE>.csv. */
export function sampleList(rules: { rule: string; culprit: string; title: string }[], active: string | null): string {
  return rules.map(r => `
    <button class="sample${r.rule === active ? " on" : ""}" data-sample="${r.rule}">
      <span class="who${r.culprit === "none" ? " fine" : ""}">${PARTY[r.culprit]}</span>
      <span>${esc(r.title)}</span>
    </button>`).join("");
}

/** The table of problems found in the file. */
export function problemsTable(problems: ProblemRow[], active: string | null): string {
  if (problems.length === 0) return `<p class="quiet">No problems found in this file.</p>`;
  const rows = problems.map(p => `
    <tr class="${active === p.rule ? "on" : ""}" data-rule="${p.rule}" tabindex="0">
      <td><span class="who">${PARTY[p.culprit]}</span></td>
      <td>${esc(p.title)}</td>
      <td class="num">${p.orders}</td>
      <td class="when">${clock(p.first_seen).slice(0, 5)} to ${clock(p.last_seen).slice(0, 5)}</td>
    </tr>`).join("");
  return `<table class="problems"><thead><tr><th>Culprit</th><th>Problem</th><th class="num">Orders</th><th>Seen between</th></tr></thead><tbody>${rows}</tbody></table>`;
}

/** The list of orders on the left. */
export function orderList(verdicts: Verdict[], selected: string | null): string {
  if (verdicts.length === 0) return `<p class="quiet">No orders match this filter.</p>`;
  return verdicts.map(v => `
    <button class="order${v.order_id === selected ? " on" : ""}${v.culprit === "none" ? " fine" : ""}" data-order="${esc(v.order_id)}">
      <span class="dot"></span>
      <span class="id">${esc(v.order_id)}</span>
      <span class="at">${clock(v.started_at).slice(0, 5)}</span>
      <span class="who">${v.culprit === "none" ? "No problem" : PARTY[v.culprit]}</span>
    </button>`).join("");
}

/** The five hop checks: which passed, which broke, which were never reached. */
function hopChecks(verdict: Verdict, hops: Hop[]): string {
  const sentence = {
    ok: (hop: Hop) => fill(hop.when_ok, verdict),
    broke: () => `No. ${verdict.title}.`,
    unknown: () => "Not known. The gateway never gave a final status.",
    skipped: () => "Not checked. The payment broke before this hop, so anything here would only be a consequence.",
  };
  const badge = { ok: "passed", broke: "broke here", unknown: "not known", skipped: "not checked" };
  return hops.map(hop => {
    const state = hopState(hop.hop, verdict);
    return `<li class="check ${state}">
      <span class="badge">${badge[state]}</span>
      <div><b>${hopName(hop)}</b><span class="q">${esc(hop.question)}</span><p>${esc(sentence[state](hop))}</p></div>
    </li>`;
  }).join("");
}

/** The log lines of the order, with the evidence lines marked. */
function timelineTable(verdict: Verdict, lines: LogStep[]): string {
  const startDay = day(verdict.started_at);
  const rows = lines.map(line => {
    const codeClass = line.res_code >= 500 ? "bad" : line.res_code >= 400 ? "warn" : "good";
    const otherDay = day(line.timestamp) !== startDay ? `<em>${day(line.timestamp)}</em> ` : "";
    return `<tr class="${isEvidence(line, verdict) ? "evidence" : ""}">
      <td class="mono">${otherDay}${clock(line.timestamp)}</td>
      <td><b>${STEP[line.step].name}</b><span>${STEP[line.step].direction}</span></td>
      <td class="mono url">${line.method} ${esc(line.url.replace("https://", ""))}</td>
      <td><span class="code ${codeClass}">${line.res_code}</span></td>
      <td class="mono num">${line.latency_ms.toLocaleString("en-IN")} ms</td>
      <td class="mono">${esc(said(line))}</td>
    </tr>`;
  }).join("");
  return `<div class="scroll"><table class="timeline">
    <thead><tr><th>Time</th><th>Step</th><th>Call</th><th>Answer</th><th class="num">Took</th><th>What it said</th></tr></thead>
    <tbody>${rows}</tbody></table></div>`;
}

/** Everything about one order: verdict, path, checks, log lines and the case note. */
export function caseFile(verdict: Verdict, hops: Hop[], lines: LogStep[]): string {
  const fine = verdict.culprit === "none";
  const evidenceCount = lines.filter(line => isEvidence(line, verdict)).length;
  return `
    <header class="case-head">
      <span class="mono">${esc(verdict.order_id)}</span>
      <span>${day(verdict.started_at)}, ${clock(verdict.started_at)}</span>
      <span class="status ${verdict.final_status.toLowerCase()}">${verdict.final_status}</span>
    </header>

    <div class="verdict${fine ? " fine" : ""}">
      <div class="culprit"><span>Culprit</span><strong>${PARTY[verdict.culprit]}</strong></div>
      <div class="finding"><h3>${esc(verdict.title)}</h3><p>${esc(fill(verdict.why, verdict))}</p></div>
    </div>

    ${pathDiagram(verdict)}

    <h4>How it was decided</h4>
    <ol class="checks">${hopChecks(verdict, hops)}</ol>

    <div class="next"><b>Next step</b><p>${esc(verdict.next_step)}</p></div>

    <h4>Log lines <span class="quiet">${lines.length} lines${evidenceCount > 0 ? `, ${evidenceCount} marked as evidence` : ""}</span></h4>
    ${timelineTable(verdict, lines)}

    <h4>Case note</h4>
    <pre class="note" id="note">${esc(caseNote(verdict, lines))}</pre>
    <div class="actions">
      <button class="btn ghost" id="copy-note">Copy the note</button>
      <button class="btn" id="draft-reply">Draft a reply to the merchant with AI</button>
    </div>
    <div class="ai" id="ai" hidden>
      <label for="ai-key">Groq API key. It is saved in this browser only and sent only to Groq.</label>
      <input id="ai-key" type="password" autocomplete="off" placeholder="gsk_...">
      <p class="ai-status" id="ai-status"></p>
      <pre class="note reply" id="reply" hidden></pre>
    </div>`;
}

/** The rule book, read from the database, so the page can never disagree with the SQL. */
export function ruleBookTable(rules: { hop: number | null; culprit: string; title: string; rule: string }[], hops: Hop[]): string {
  const where = (hop: number | null) => (hop === null ? "" : hopName(hops.find(h => h.hop === hop)!));
  const rows = rules.map(r => `<tr><td>${where(r.hop)}</td><td><span class="who${r.culprit === "none" ? " fine" : ""}">${PARTY[r.culprit]}</span></td><td>${esc(r.title)}</td><td class="mono">${r.rule}</td></tr>`).join("");
  return `<div class="scroll"><table class="rules"><thead><tr><th>Hop</th><th>Culprit</th><th>Problem</th><th>Rule name in the SQL</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

/** Any query result as a table (used by the "ask in SQL" box). */
export function resultTable(rows: Record<string, SqlValue>[]): string {
  if (rows.length === 0) return `<p class="quiet">The query ran and returned no rows.</p>`;
  const columns = Object.keys(rows[0]);
  const body = rows.slice(0, 200).map(row => `<tr>${columns.map(c => `<td>${esc(row[c])}</td>`).join("")}</tr>`).join("");
  const more = rows.length > 200 ? `<p class="quiet">Showing the first 200 of ${rows.length} rows.</p>` : "";
  return `<div class="scroll"><table class="result"><thead><tr>${columns.map(c => `<th>${esc(c)}</th>`).join("")}</tr></thead><tbody>${body}</tbody></table></div>${more}`;
}
