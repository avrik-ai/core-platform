/**
 * CSV cells for the audit export (feature 008, research R12). Every cell is quoted, and a value a spreadsheet would
 * run as a formula is written as text with a leading apostrophe (OWASP CSV injection).
 */
import "server-only";

/** Full-width `=`, `+`, `-` and `@`, which spreadsheets also read as formulas. */
const FULL_WIDTH = [0xff1d, 0xff0b, 0xff0d, 0xff20].map((code) => String.fromCodePoint(code));

/** What a formula can start with: `=`, `+`, `-`, `@`, tab, CR and LF, and the full-width forms. */
const FORMULA_START = new Set(["=", "+", "-", "@", "\t", "\r", "\n", ...FULL_WIDTH]);

export function escapeCsvCell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return '""';
  let text = String(value);
  if (FORMULA_START.has(text.charAt(0))) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

export function csvRow(values: (string | number | boolean | null | undefined)[]): string {
  return `${values.map(escapeCsvCell).join(",")}\r\n`;
}

/** A UTF-8 byte order mark, so spreadsheets read the file as UTF-8. */
export const BOM = String.fromCodePoint(0xfeff);
