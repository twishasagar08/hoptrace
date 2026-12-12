// The database: SQLite running in memory (sql.js).
// It is built fresh from a log file each time: create tables and views, then insert the log lines.
import type { Database, SqlJsStatic, SqlValue } from "sql.js";
import type { LogRow } from "./types.ts";

/**
 * @param SQL       the sql.js library, already started
 * @param setupSql  the files sql/1_tables.sql to sql/4_order_verdicts.sql, in that order
 * @param rows      the log lines to analyse
 */
export function buildDatabase(SQL: SqlJsStatic, setupSql: string[], rows: LogRow[]): Database {
  const db = new SQL.Database();
  for (const sql of setupSql) db.run(sql);

  db.run("BEGIN");
  const insert = db.prepare(
    "INSERT INTO api_logs (timestamp, order_id, action, counterparty, method, url, res_code, latency_ms, req_body, res_body) VALUES (?,?,?,?,?,?,?,?,?,?)",
  );
  for (const r of rows) {
    insert.run([r.timestamp, r.order_id, r.action, r.counterparty, r.method, r.url, r.res_code, r.latency_ms, r.req_body, r.res_body]);
  }
  insert.free();
  db.run("COMMIT");
  return db;
}

/** Runs a SELECT and returns the rows as plain objects. */
export function query<Row = Record<string, SqlValue>>(db: Database, sql: string, params: Record<string, SqlValue> = {}): Row[] {
  const statement = db.prepare(sql);
  statement.bind(params);
  const rows: Row[] = [];
  while (statement.step()) rows.push(statement.getAsObject() as Row);
  statement.free();
  return rows;
}
