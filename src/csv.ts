// Reads a log file (CSV text) into LogRow objects.
import type { LogRow } from "./types.ts";

const COLUMNS = ["timestamp", "order_id", "action", "counterparty", "method", "url", "res_code", "latency_ms", "req_body", "res_body"] as const;

/** Splits CSV text into rows of cells. Handles "quoted, cells" and "" inside quotes. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') inQuotes = false;
      else cell += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
    else if (ch !== "\r") cell += ch;
  }
  if (cell !== "" || row.length > 0) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(c => c !== ""));
}

/** Keeps a body only if it is valid JSON, because the SQL reads fields out of it. */
function jsonOrNull(text: string | undefined): string | null {
  if (!text) return null;
  try { JSON.parse(text); return text; } catch { return null; }
}

/** Turns the CSV text of a log file into LogRow objects. Throws a readable error if a column is missing. */
export function readLogFile(text: string): LogRow[] {
  const [header, ...lines] = parseCsv(text);
  if (!header) throw new Error("The file is empty.");

  const position = Object.fromEntries(header.map((name, i) => [name.trim().toLowerCase(), i]));
  const missing = COLUMNS.filter(name => !(name in position));
  if (missing.length > 0) throw new Error(`The file is missing these columns: ${missing.join(", ")}`);

  return lines.map(cells => {
    const get = (name: (typeof COLUMNS)[number]) => (cells[position[name]] ?? "").trim();
    return {
      timestamp: get("timestamp"),
      order_id: get("order_id"),
      action: get("action").toUpperCase(),
      counterparty: get("counterparty").toLowerCase(),
      method: get("method").toUpperCase(),
      url: get("url"),
      res_code: Number(get("res_code")) || 0,
      latency_ms: Number(get("latency_ms")) || 0,
      req_body: jsonOrNull(get("req_body")),
      res_body: jsonOrNull(get("res_body")),
    };
  });
}

/** Writes LogRow objects back to CSV text (used to build the sample file). */
export function writeLogFile(rows: LogRow[]): string {
  const cell = (value: string | number | null) => {
    const text = value == null ? "" : String(value);
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return [COLUMNS.join(","), ...rows.map(row => COLUMNS.map(name => cell(row[name])).join(","))].join("\n") + "\n";
}
