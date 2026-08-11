import { z } from 'zod';

/**
 * The contract for a structured note.
 *
 * Every clinical field is nullable on purpose. A model asked to fill a form
 * will fill the form -- so the schema has to make "this was not in the note" a
 * first-class, representable answer rather than something the model has to
 * invent its way around. `null` here means the source text did not say, and
 * that is a legitimate result the extractor is expected to return often.
 */
export const StructuredNote = z.object({
  /** Chief complaint, verbatim or near-verbatim from the note. */
  chiefComplaint: z.string().min(1).nullable(),

  /** Sleep hours per night, if the note states one. */
  sleepHours: z.number().min(0).max(24).nullable(),

  /** Appetite, only when the note characterises it. */
  appetite: z.enum(['decreased', 'unchanged', 'increased']).nullable(),

  /** Medications named in the note. Empty array means none were named. */
  medications: z.array(
    z.object({
      name: z.string().min(1),
      dose: z.string().nullable(),
      /** True only when the note says the patient is not taking it as prescribed. */
      adherenceConcern: z.boolean(),
    }),
  ),

  /** Follow-up interval in weeks, if stated. */
  followUpWeeks: z.number().int().min(0).max(104).nullable(),

  /**
   * Spans of the source note that need a human to read them before this
   * extraction is trusted. Never a decision -- a pointer back to the text.
   */
  reviewFlags: z.array(
    z.object({
      reason: z.enum(['risk_language', 'ambiguous', 'contradiction']),
      excerpt: z.string().min(1),
    }),
  ),
});

export type StructuredNote = z.infer<typeof StructuredNote>;

/** What the service returns, with provenance about how it got there. */
export interface ExtractionResult {
  note: StructuredNote;
  /** How many times the model had to be asked again to satisfy the schema. */
  repairAttempts: number;
  /** True when a human must look at this before it is used for anything. */
  requiresHumanReview: boolean;
  correlationId: string;
}
