// Checks that the SQL names the right culprit.
//   npm test
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import initSqlJs from "sql.js";
import { parseCsv, readLogFile, writeLogFile } from "../src/csv.ts";
import { buildDatabase, query } from "../src/db.ts";
import type { LogRow, Verdict } from "../src/types.ts";
import { SCENARIOS, buildScenario } from "../scripts/make-sample-logs.ts";
import { fingerprint, sampleCaseNotes } from "../scripts/case-notes.ts";
import type { SavedReply } from "../src/ai.ts";

const read = (file: string) => fs.readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const SETUP = ["sql/1_tables.sql", "sql/2_log_steps.sql", "sql/3_order_facts.sql", "sql/4_order_verdicts.sql"].map(read);
const SQL = await initSqlJs();

function verdictsFor(rows: LogRow[]): Verdict[] {
  return query<Verdict>(buildDatabase(SQL, SETUP, rows), read("sql/queries/orders.sql"));
}

/** A tiny helper to write one log line by hand in a test. */
function line(time: string, action: string, counterparty: string, method: string, code: number, req: object | null, res: object | null): LogRow {
  return {
    timestamp: `2026-11-05 ${time}`, order_id: "TEST-1", action, counterparty, method, url: "/test",
    res_code: code, latency_ms: 100, req_body: req && JSON.stringify(req), res_body: res && JSON.stringify(res),
  };
}

test("every rule in the rule book has its own sample file, and every sample file has a rule", () => {
  const rules = query<{ rule: string }>(buildDatabase(SQL, SETUP, []), "SELECT rule FROM rule_book ORDER BY rule").map(r => r.rule);
  const files = fs.readdirSync(new URL("../public/samples/", import.meta.url)).map(f => f.replace(".csv", "")).sort();
  assert.deepEqual(files, rules);
});

for (const rule of Object.keys(SCENARIOS)) {
  test(`samples/${rule}.csv: one order, and the SQL gives it ${rule}`, () => {
    const file = read(`public/samples/${rule}.csv`);
    assert.equal(file, writeLogFile(buildScenario(rule)), "the file on disk is the one the generator builds");
    const verdicts = verdictsFor(readLogFile(file));
    assert.equal(verdicts.length, 1, "exactly one order per file");
    assert.equal(verdicts[0].rule, rule);
  });
}

test("the first broken hop wins: a late gateway result beats a failing merchant webhook", () => {
  const [verdict] = verdictsFor([
    line("10:00:00.000", "INCOMING_REQUEST", "merchant", "POST", 200, null, { status: "NEW" }),
    line("10:00:05.000", "OUTGOING_REQUEST", "gateway", "POST", 200, null, { status: "PENDING" }),
    line("10:01:05.000", "OUTGOING_REQUEST", "gateway", "GET", 200, null, { status: "PENDING" }),
    line("16:00:00.000", "INCOMING_REQUEST", "gateway", "POST", 200, { status: "SUCCESS" }, { ack: true }),   // 6 hours late (hop 4)
    line("16:00:01.000", "OUTGOING_REQUEST", "merchant", "POST", 503, { event: "ORDER_SUCCEEDED" }, null),     // and the merchant is down (hop 5)
  ]);
  assert.equal(verdict.rule, "GATEWAY_STATUS_LATE");
  assert.equal(verdict.culprit, "gateway");
  assert.equal(verdict.minutes_to_final_status, 360);
});

test("a result we answered with 5xx does not count as known", () => {
  const [verdict] = verdictsFor([
    line("10:00:00.000", "INCOMING_REQUEST", "merchant", "POST", 200, null, { status: "NEW" }),
    line("10:00:05.000", "OUTGOING_REQUEST", "gateway", "POST", 200, null, { status: "PENDING" }),
    line("10:00:50.000", "INCOMING_REQUEST", "gateway", "POST", 500, { status: "SUCCESS" }, { error: "internal error" }),
  ]);
  assert.equal(verdict.final_status, "PENDING");
  assert.equal(verdict.culprit, "orchestrator");
});

test("the CSV reader keeps JSON bodies that contain commas and quotes", () => {
  const rows = parseCsv('a,b\n1,"{""status"":""SUCCESS"",""n"":2}"\n');
  assert.deepEqual(rows, [["a", "b"], ["1", '{"status":"SUCCESS","n":2}']]);
});

test("a file with a missing column is refused with a clear message", () => {
  assert.throws(() => readLogFile("timestamp,order_id\n2026-11-05 10:00:00,X\n"), /missing these columns: action/);
});

test("every sample case has a saved AI reply, written from its current case note and instructions", async () => {
  const replies: Record<string, SavedReply> = JSON.parse(read("public/replies.json"));
  for (const [rule, note] of Object.entries(await sampleCaseNotes())) {
    assert.ok(replies[rule], `no reply for ${rule}: run npm run replies`);
    assert.equal(replies[rule].note, note, `${rule}: the case note changed, run npm run replies`);
    assert.equal(replies[rule].fingerprint, fingerprint(note), `${rule}: the model or instructions changed, run npm run replies`);
  }
});

test("the view fills every {gap} in the why sentence with the order's values", () => {
  for (const rule of Object.keys(SCENARIOS)) {
    const [verdict] = verdictsFor(buildScenario(rule));
    assert.doesNotMatch(verdict.why, /[{}]/, `${rule}: ${verdict.why}`);
  }
  const [late] = verdictsFor(buildScenario("GATEWAY_STATUS_LATE"));
  assert.match(late.why, /^The final status SUCCESS reached us 23 hours after the order was created\. Before that, the gateway answered PENDING to 5 of our status checks\./);
});
