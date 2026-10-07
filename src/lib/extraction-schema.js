import { z } from "zod";

const nullableString = z.string().nullable();

export const printingHeaderSchema = z.object({
  rawText: z.string().min(1).max(6000), machine: nullableString, rawDate: nullableString,
  shift: nullableString, printedPageNumber: z.number().int().nullable(),
});

export const extractionResultSchema = z.object({
  complete: z.boolean(),
  warnings: z.array(z.string()),
  entries: z.array(z.object({
    page: z.number().int().positive(),
    sourceRow: z.string().min(1),
    rawText: z.string().min(1).max(6000),
    rowTopFraction: z.number().min(0).max(1).nullable().optional(),
    rowBottomFraction: z.number().min(0).max(1).nullable().optional(),
    jobNumber: z.number().int().positive().nullable(),
    jobCardNumber: z.number().int().positive().nullable(),
    clientName: nullableString,
    jobName: nullableString,
    jobNameSearch: nullableString,
    reference: nullableString,
    sourceMachineName: nullableString,
    shift: nullableString,
    processType: nullableString,
    operationExplicit: z.boolean().nullable().optional(),
    colour: nullableString,
    printSpec: nullableString,
    workDate: nullableString,
    quantity: z.number().positive().nullable(),
    unit: nullableString,
    side: nullableString,
    operator: nullableString,
    extractionConfidence: z.number().int().min(0).max(100),
    uncertainties: z.array(z.string()),
  })).max(150),
});

const fields = {
  page: { type: "integer", minimum: 1 }, sourceRow: { type: "string" }, rawText: { type: "string" },
  rowTopFraction: { type: ["number", "null"], minimum: 0, maximum: 1 }, rowBottomFraction: { type: ["number", "null"], minimum: 0, maximum: 1 },
  jobNumber: { type: ["integer", "null"] }, jobCardNumber: { type: ["integer", "null"] },
  clientName: { type: ["string", "null"] }, jobName: { type: ["string", "null"] }, jobNameSearch: { type: ["string", "null"] }, reference: { type: ["string", "null"] },
  sourceMachineName: { type: ["string", "null"] }, shift: { type: ["string", "null"] }, processType: { type: ["string", "null"] }, operationExplicit: { type: ["boolean", "null"] },
  colour: { type: ["string", "null"] }, printSpec: { type: ["string", "null"] }, workDate: { type: ["string", "null"] },
  quantity: { type: ["number", "null"] }, unit: { type: ["string", "null"] }, side: { type: ["string", "null"] }, operator: { type: ["string", "null"] },
  extractionConfidence: { type: "integer", minimum: 0, maximum: 100 }, uncertainties: { type: "array", items: { type: "string" } },
};

export const extractionJsonSchema = {
  type: "object", additionalProperties: false,
  properties: {
    complete: { type: "boolean" }, warnings: { type: "array", items: { type: "string" } },
    entries: { type: "array", maxItems: 150, items: { type: "object", additionalProperties: false, properties: fields, required: Object.keys(fields) } },
  },
  required: ["complete", "warnings", "entries"],
};
