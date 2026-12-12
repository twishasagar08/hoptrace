// Starts SQLite in the browser and gathers the SQL files.
// "?raw" tells Vite to hand us the file's text.
import initSqlJs from "sql.js";
import wasmUrl from "sql.js/dist/sql-wasm-browser.wasm?url";

import tables from "../sql/1_tables.sql?raw";
import logSteps from "../sql/2_log_steps.sql?raw";
import orderFacts from "../sql/3_order_facts.sql?raw";
import orderVerdicts from "../sql/4_order_verdicts.sql?raw";

import orders from "../sql/queries/orders.sql?raw";
import timeline from "../sql/queries/timeline.sql?raw";
import summary from "../sql/queries/summary.sql?raw";
import problems from "../sql/queries/problems.sql?raw";

/** The setup files, in the order they must run. */
export const SETUP = { tables, logSteps, orderFacts, orderVerdicts };

/** The questions the page asks the database. */
export const QUERIES = { orders, timeline, summary, problems };

export function startSqlite() {
  return initSqlJs({ locateFile: () => wasmUrl });
}
