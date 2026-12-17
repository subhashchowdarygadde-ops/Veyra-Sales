/**
 * Minimal RFC 4180 CSV support (CRM import and export, invitation uploads).
 *
 * Export guards against CSV/formula injection: a cell that starts with =, +, -, @, tab or carriage
 * return is prefixed with an apostrophe so spreadsheet apps show it as text instead of running it.
 */
import { validation } from "./errors.js";

const FORMULA_START = /^[=+\-@\t\r]/;

export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  let text =
    value instanceof Date ? value.toISOString() : Array.isArray(value) ? value.join("; ") : String(value);
  // A plain (possibly negative) number is not a formula; anything else starting with = + - @ is neutralised.
  if (FORMULA_START.test(text) && !/^-?\d+(\.\d+)?$/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) || text !== text.trim() ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv(columns: string[], rows: Record<string, unknown>[]): string {
  const lines = [columns.map(csvCell).join(",")];
  for (const row of rows) lines.push(columns.map((c) => csvCell(row[c])).join(","));
  // Byte-order mark so Excel opens UTF-8 (₹, Indian names) correctly.
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

/** Parses CSV text into rows of cells. Handles quoted fields, escaped quotes and CRLF/LF. */
export function parseCsv(text: string): string[][] {
  const input = text.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (quoted) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += ch;
      continue;
    }
    if (ch === '"' && cell === "") quoted = true;
    else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && input[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (quoted)
    throw validation("The CSV has an unclosed quote", [
      { field: "csv", code: "invalid_csv", message: "Check the quotes in the file" },
    ]);
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}
