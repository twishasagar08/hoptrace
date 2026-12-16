// Builds the case note for each sample file, exactly as the page shows it.
// Shared by scripts/write-replies.ts and the tests.
import { createHash } from "node:crypto";
import fs from "node:fs";
import initSqlJs from "sql.js";
import { readLogFile } from "../src/csv.ts";
import { buildDatabase, query } from "../src/db.ts";
import { INSTRUCTIONS, MODEL } from "../src/ai.ts";
import { caseNote } from "../src/text.ts";
import type { LogStep, Verdict } from "../src/types.ts";

const read = (file: string) => fs.readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const SETUP = ["sql/1_tables.sql", "sql/2_log_steps.sql", "sql/3_order_facts.sql", "sql/4_order_verdicts.sql"].map(read);

/** { RULE: case note } for every file in public/samples/ */
export async function sampleCaseNotes(): Promise<Record<string, string>> {
  const SQL = await initSqlJs();
  const notes: Record<string, string> = {};
  for (const file of fs.readdirSync(new URL("../public/samples/", import.meta.url)).sort()) {
    const db = buildDatabase(SQL, SETUP, readLogFile(read(`public/samples/${file}`)));
    const [verdict] = query<Verdict>(db, read("sql/queries/orders.sql"));
    const lines = query<LogStep>(db, read("sql/queries/timeline.sql"), { ":order_id": verdict.order_id });
    notes[file.replace(".csv", "")] = caseNote(verdict, lines);
  }
  return notes;
}

/** A short fingerprint of what a reply depends on: the model, the instructions and the case note. */
export function fingerprint(note: string): string {
  return createHash("sha256").update(`${MODEL}\n${INSTRUCTIONS}\n${note}`).digest("hex").slice(0, 16);
}
