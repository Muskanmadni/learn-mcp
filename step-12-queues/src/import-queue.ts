import { z } from "zod";
import { importRowSchema } from "./import-csv.js";
import { tenantEnvelopeSchema } from "./import-authority.js";

export const importIdSchema = z
  .string()
  .regex(/^IMP-[A-Z0-9]{8}$/, "Use an import id like IMP-1A2B3C4D.");

/** Every message carries the step 7 tenant envelope, set from the verified token. */
export const importMessageSchema = z.object({
  importId: importIdSchema,
  batchIndex: z.number().int().min(0),
  tenant: tenantEnvelopeSchema,
  rows: z.array(importRowSchema).min(1).max(50),
});
export type ImportMessage = z.infer<typeof importMessageSchema>;
