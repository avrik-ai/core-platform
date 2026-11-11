/** The audit export's CSV cells (008 task T032; FR-018, research R12): quoting and formula neutralizing. */
import { describe, expect, it } from "vitest";

import { BOM, csvRow, escapeCsvCell } from "../../../src/server/audit/csv.ts";

/** The full-width forms of =, +, - and @. */
const FW = {
  eq: String.fromCodePoint(0xff1d),
  plus: String.fromCodePoint(0xff0b),
  minus: String.fromCodePoint(0xff0d),
  at: String.fromCodePoint(0xff20),
};

describe("escapeCsvCell", () => {
  it("quotes every cell and doubles quotes inside", () => {
    expect(escapeCsvCell("plain")).toBe('"plain"');
    expect(escapeCsvCell('say "hi", then go')).toBe('"say ""hi"", then go"');
    expect(escapeCsvCell("two\nlines")).toBe('"two\nlines"');
    expect(escapeCsvCell("")).toBe('""');
    expect(escapeCsvCell(null)).toBe('""');
    expect(escapeCsvCell(undefined)).toBe('""');
    expect(escapeCsvCell(42)).toBe('"42"');
  });

  it.each([
    ["=1+1", `"'=1+1"`],
    ["+1", `"'+1"`],
    ["-1", `"'-1"`],
    ["@SUM(A1)", `"'@SUM(A1)"`],
    ["\tcmd", `"'\tcmd"`],
    ["\rcmd", `"'\rcmd"`],
    ["\ncmd", `"'\ncmd"`],
    [`${FW.eq}1+1`, `"'${FW.eq}1+1"`],
    [`${FW.plus}1`, `"'${FW.plus}1"`],
    [`${FW.minus}1`, `"'${FW.minus}1"`],
    [`${FW.at}SUM`, `"'${FW.at}SUM"`],
    ['=HYPERLINK("http://x")', `"'=HYPERLINK(""http://x"")"`],
  ])("neutralizes %j as text", (value, expected) => {
    expect(escapeCsvCell(value)).toBe(expected);
  });

  it("leaves values that only contain formula characters later alone", () => {
    expect(escapeCsvCell("a=1")).toBe('"a=1"');
    expect(escapeCsvCell("person@example.com")).toBe('"person@example.com"');
    expect(escapeCsvCell("2026-01-01T00:00:00.000Z")).toBe('"2026-01-01T00:00:00.000Z"');
  });

  it("builds rows ending in CRLF, and the BOM is U+FEFF", () => {
    expect(csvRow(["a", "=b", null])).toBe(`"a","'=b",""\r\n`);
    expect(BOM.codePointAt(0)).toBe(0xfeff);
  });
});
