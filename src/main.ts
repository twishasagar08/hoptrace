// The page. Loads a log file into SQLite, asks the SQL for verdicts, and shows them.
// All the deciding happens in the sql/ folder. This file only wires buttons to queries.
import "@fontsource-variable/gabarito";
import "@fontsource-variable/geologica";
import "@fontsource-variable/reddit-mono";
import "./style.css";

import type { Database } from "sql.js";
import type { SavedReply } from "./ai.ts";
import { readLogFile } from "./csv.ts";
import { buildDatabase, query } from "./db.ts";
import { QUERIES, SETUP, startSqlite } from "./setup.ts";
import type { Hop, LogStep, Verdict } from "./types.ts";
import { caseFile, culpritTiles, orderList, problemsTable, resultTable, ruleBookTable, sampleList } from "./view.ts";
import type { ProblemRow, SummaryRow } from "./view.ts";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const sampleUrl = (rule: string) => `${import.meta.env.BASE_URL}samples/${rule}.csv`;
const FIRST_SAMPLE = "GATEWAY_STATUS_STUCK";

const SQL = await startSqlite();

// An empty database, used only to read the rule book and the hops for the sample list and the rule book table.
const reference = buildDatabase(SQL, Object.values(SETUP), []);
const RULES = query<{ rule: string; hop: number | null; culprit: string; title: string }>(reference, "SELECT rule, hop, culprit, title FROM rule_book ORDER BY hop IS NULL, hop, rule");
$("rule-book").innerHTML = ruleBookTable(RULES, query<Hop>(reference, "SELECT * FROM hops ORDER BY hop"));

let db: Database;
let activeSample: string | null = null;
let verdicts: Verdict[] = [];
let hops: Hop[] = [];

// What the user has chosen on the page.
const chosen = { culprit: null as string | null, rule: null as string | null, order: null as string | null };

/** Loads one of the sample files. */
async function loadSample(rule: string) {
  const response = await fetch(sampleUrl(rule));
  if (!response.ok) throw new Error(`samples/${rule}.csv answered ${response.status}`);
  activeSample = rule;
  load(await response.text(), `${rule}.csv`);
}

/** Builds a fresh database from a log file and shows it. */
function load(csvText: string, fileName: string) {
  const rows = readLogFile(csvText);
  db = buildDatabase(SQL, Object.values(SETUP), rows);
  verdicts = query<Verdict>(db, QUERIES.orders);
  hops = query<Hop>(db, "SELECT * FROM hops ORDER BY hop");

  chosen.culprit = chosen.rule = null;
  chosen.order = (verdicts.find(v => v.culprit !== "none") ?? verdicts[0])?.order_id ?? null;

  $("file-name").textContent = fileName;
  $("file-size").textContent = `${rows.length.toLocaleString("en-IN")} log lines, ${verdicts.length} ${verdicts.length === 1 ? "order" : "orders"}`;
  const download = $<HTMLAnchorElement>("download");
  download.hidden = activeSample === null;
  if (activeSample) download.href = sampleUrl(activeSample);
  $("samples").innerHTML = sampleList(RULES, activeSample);
  // With one order in the file, the summary and the order list add nothing, so only the case is shown.
  $("desk").classList.toggle("single", verdicts.length === 1);
  show();
}

/** Redraws the desk from the database and the current choices. */
function show() {
  const visible = verdicts.filter(v => (!chosen.culprit || v.culprit === chosen.culprit) && (!chosen.rule || v.rule === chosen.rule));
  if (!visible.some(v => v.order_id === chosen.order)) chosen.order = visible[0]?.order_id ?? null;

  $("tiles").innerHTML = culpritTiles(query<SummaryRow>(db, QUERIES.summary), verdicts.length, chosen.rule ? "-" : chosen.culprit);
  $("problems").innerHTML = problemsTable(query<ProblemRow>(db, QUERIES.problems), chosen.rule);
  $("orders").innerHTML = orderList(visible, chosen.order);
  $("orders-count").textContent = `${visible.length} of ${verdicts.length}`;

  const verdict = verdicts.find(v => v.order_id === chosen.order);
  if (!verdict) { $("case").innerHTML = `<p class="quiet">Pick an order to see its case.</p>`; return; }
  const lines = query<LogStep>(db, QUERIES.timeline, { ":order_id": verdict.order_id });
  $("case").innerHTML = caseFile(verdict, hops, lines);
}

// ---------- clicks ----------
document.addEventListener("click", async event => {
  const target = event.target as HTMLElement;
  const sample = target.closest<HTMLElement>("[data-sample]");
  const tile = target.closest<HTMLElement>("[data-culprit]");
  const problem = target.closest<HTMLElement>("[data-rule]");
  const order = target.closest<HTMLElement>("[data-order]");

  if (sample) {
    try { await loadSample(sample.dataset.sample!); $("file-error").hidden = true; }
    catch (error) { $("file-error").textContent = `Could not load the sample. ${(error as Error).message}`; $("file-error").hidden = false; }
  }
  else if (tile) { chosen.culprit = tile.dataset.culprit || null; chosen.rule = null; show(); }
  else if (problem) { chosen.rule = chosen.rule === problem.dataset.rule ? null : problem.dataset.rule!; chosen.culprit = null; show(); }
  else if (order) {
    chosen.order = order.dataset.order!;
    show();
    if (window.matchMedia("(max-width: 900px)").matches) $("case").scrollIntoView({ behavior: "smooth", block: "start" });
  }
  else if (target.id === "copy-note") {
    await navigator.clipboard.writeText($("note").textContent ?? "");
    target.textContent = "Copied";
  }
  else if (target.id === "draft-reply") await writeReply();
  else if (target.id === "run-sql") runSql();
  else if (target.dataset.sql) { $<HTMLTextAreaElement>("sql-box").value = target.dataset.sql; runSql(); }
});

document.addEventListener("keydown", event => {
  const row = (event.target as HTMLElement).closest<HTMLElement>("tr[data-rule]");
  if (row && event.key === "Enter") row.click();
});

// ---------- upload your own log file ----------
$<HTMLInputElement>("upload").addEventListener("change", async event => {
  const file = (event.target as HTMLInputElement).files?.[0];
  if (!file) return;
  try {
    activeSample = null;
    load(await file.text(), file.name);
    $("file-error").hidden = true;
  } catch (error) {
    $("file-error").textContent = `Could not read ${file.name}. ${(error as Error).message}`;
    $("file-error").hidden = false;
  }
});

// ---------- AI reply to the merchant ----------
// The replies were written ahead of time by scripts/write-replies.ts and saved in public/replies.json,
// so the page never needs an API key.
let savedReplies: Promise<Record<string, SavedReply>> | null = null;

async function writeReply() {
  $("ai").hidden = false;
  const status = $("ai-status"), reply = $("reply");
  savedReplies ??= fetch(`${import.meta.env.BASE_URL}replies.json`).then(r => r.json());
  const saved = activeSample ? (await savedReplies)[activeSample] : undefined;
  if (!saved) {
    status.textContent = "AI replies are written in advance for the sample cases. For your own file, copy the case note above.";
    reply.hidden = true;
    return;
  }
  reply.textContent = saved.reply;
  reply.hidden = false;
  status.textContent = "Written by AI (OpenAI gpt-5.4-mini) from the case note above. The culprit was decided by the SQL rules, not by the AI.";
}

// ---------- ask your own question in SQL ----------
function runSql() {
  const out = $("sql-out");
  try {
    out.innerHTML = resultTable(query(db, $<HTMLTextAreaElement>("sql-box").value));
  } catch (error) {
    out.innerHTML = `<p class="error">${(error as Error).message}</p>`;
  }
}

// ---------- the SQL shown under "How it decides" ----------
$("sql-label").textContent = SETUP.logSteps.trim();
$("sql-count").textContent = SETUP.orderFacts.trim();
$("sql-decide").textContent = SETUP.orderVerdicts.trim();

// ---------- start with the gateway case ----------
try {
  await loadSample(FIRST_SAMPLE);
  runSql();
} catch (error) {
  $("file-error").textContent = `Could not load the sample. ${(error as Error).message}`;
  $("file-error").hidden = false;
}
document.documentElement.classList.add("ready");
