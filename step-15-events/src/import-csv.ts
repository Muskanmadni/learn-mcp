import { z } from "zod";

/** CSV travels in a tool argument, so it passes through the model's context: keep it small. */
export const CSV_MAX_CHARS = 100_000;
export const CSV_MAX_ROWS = 1_000;
export const IMPORT_BATCH_SIZE = 50;

export const CSV_HEADER = [
  "order_id",
  "customer_email",
  "order_date",
  "product_name",
  "quantity",
  "unit_price",
] as const;

export class CsvError extends Error {}

export interface ParsedCsv {
  header: string[];
  /** rowNo is the 1-based data row number; CSV line number is rowNo + 1. */
  rows: { rowNo: number; cells: string[] }[];
}

/** Small RFC 4180 CSV reader: quoted commas, doubled quotes, CRLF or LF. */
export function parseCsv(text: string): ParsedCsv {
  const cleaned = text.replace(/^\uFEFF/, "");
  const records: { cells: string[] }[] = [];
  let cells: string[] = [];
  let field = "";
  let quoted = false;

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i]!;
    if (quoted) {
      if (ch === '"') {
        if (cleaned[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"' && field === "") {
      quoted = true;
    } else if (ch === ",") {
      cells.push(field.trim());
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && cleaned[i + 1] === "\n") i++;
      cells.push(field.trim());
      if (cells.some((cell) => cell !== "")) records.push({ cells });
      cells = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (quoted) throw new CsvError("Unclosed quoted field in the CSV.");
  cells.push(field.trim());
  if (cells.some((cell) => cell !== "")) records.push({ cells });
  if (records.length < 2) {
    throw new CsvError("CSV needs a header row and at least one order row.");
  }

  const header = records[0]!.cells.map((column) => column.toLowerCase());
  const missing = CSV_HEADER.filter((column) => !header.includes(column));
  if (missing.length > 0) {
    throw new CsvError(
      `CSV header is missing required column(s): ${missing.join(", ")}. Expected: ${CSV_HEADER.join(",")}.`
    );
  }
  const columnIndex = Object.fromEntries(CSV_HEADER.map((column) => [column, header.indexOf(column)]));
  const rows = records.slice(1).map((record, index) => ({
    rowNo: index + 1,
    cells: CSV_HEADER.map((column) => record.cells[columnIndex[column]] ?? ""),
  }));
  if (rows.length > CSV_MAX_ROWS) {
    throw new CsvError(`CSV has ${rows.length} rows; the limit is ${CSV_MAX_ROWS} rows per import.`);
  }
  return { header, rows };
}

/** Raw row shape inside a queue message; strict validation runs in the consumer. */
export const importRowSchema = z.object({
  rowNo: z.number().int().min(1).max(CSV_MAX_ROWS),
  orderId: z.string().max(200),
  customerEmail: z.string().max(300),
  orderDate: z.string().max(80),
  productName: z.string().max(300),
  quantity: z.string().max(80),
  unitPrice: z.string().max(80),
});
export type ImportRow = z.infer<typeof importRowSchema>;

/** Strict per-row validation. Failures are recorded on the import, never retried. */
export const validOrderRowSchema = z.object({
  orderId: z.string().trim().min(1).max(64),
  customerEmail: z.email().max(200),
  orderDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use an ISO date like 2026-03-08."),
  productName: z.string().trim().min(1).max(120),
  quantity: z.coerce.number().int().min(1).max(1000),
  unitPrice: z.coerce.number().positive().max(100000),
});

export function rowFromCells(row: ImportRow): z.infer<typeof validOrderRowSchema> {
  return validOrderRowSchema.parse({
    orderId: row.orderId,
    customerEmail: row.customerEmail,
    orderDate: row.orderDate,
    productName: row.productName,
    quantity: row.quantity,
    unitPrice: row.unitPrice,
  });
}
