// The page. Loads a log file into SQLite, asks the SQL for verdicts, and shows them.
// All the deciding happens in the sql/ folder. This file only wires buttons to queries.
import "@fontsource-variable/gabarito";
import "@fontsource-variable/geologica";
import "@fontsource-variable/reddit-mono";
import "./style.css";

import type { Database } from "sql.js";
import { draftReply, saveKey, savedKey } from "./ai.ts";
import { readLogFile } from "./csv.ts";
import { buildDatabase, query } from "./db.ts";
import { QUERIES, SETUP, startSqlite } from "./setup.ts";
import type { Hop, LogStep, Verdict } from "./types.ts";
import { caseFile, culpritTiles, orderList, problemsTable, resultTable, ruleBookTable } from "./view.ts";
import type { ProblemRow, SummaryRow } from "./view.ts";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const SAMPLE_URL = `${import.meta.env.BASE_URL}sample-logs.csv`;

const SQL = await startSqlite();
let db: Database;
let verdicts: Verdict[] = [];
let hops: Hop[] = [];

// What the user has chosen on the page.
const chosen = { culprit: null as string | null, rule: null as string | null, order: null as string | null };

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
  $("rule-book").innerHTML = ruleBookTable(query(db, "SELECT rule, hop, culprit, title FROM rule_book ORDER BY hop IS NULL, hop, rule"), hops);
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
  $<HTMLInputElement>("ai-key").value = savedKey();
}

// ---------- clicks ----------
document.addEventListener("click", async event => {
  const target = event.target as HTMLElement;
  const tile = target.closest<HTMLElement>("[data-culprit]");
  const problem = target.closest<HTMLElement>("[data-rule]");
  const order = target.closest<HTMLElement>("[data-order]");

  if (tile) { chosen.culprit = tile.dataset.culprit || null; chosen.rule = null; show(); }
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
    load(await file.text(), file.name);
    $("file-error").hidden = true;
  } catch (error) {
    $("file-error").textContent = `Could not read ${file.name}. ${(error as Error).message}`;
    $("file-error").hidden = false;
  }
});

// ---------- optional AI reply ----------
async function writeReply() {
  $("ai").hidden = false;
  const key = $<HTMLInputElement>("ai-key").value.trim();
  const status = $("ai-status"), reply = $("reply");
  if (!key) { status.textContent = "Paste a key above, then press the button again. Without a key, the case note is still complete."; return; }
  saveKey(key);
  status.textContent = "Writing the reply from the case note…";
  try {
    reply.textContent = await draftReply($("note").textContent ?? "", key);
    reply.hidden = false;
    status.textContent = "Written by AI from the case note above. Read it before you send it.";
  } catch (error) {
    status.textContent = (error as Error).message;
  }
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

// ---------- start with the sample file ----------
try {
  load(await (await fetch(SAMPLE_URL)).text(), "sample-logs.csv");
  runSql();
} catch (error) {
  $("file-error").textContent = `Could not load the sample file. ${(error as Error).message}`;
  $("file-error").hidden = false;
}
document.documentElement.classList.add("ready");
