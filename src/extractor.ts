import { z } from 'zod';

import { extractJsonObject } from './json.js';
import type { LlmProvider } from './provider.js';
import { StructuredNote, type ExtractionResult } from './schema.js';

const SYSTEM_PROMPT = `You convert a clinician's free-text note into JSON.

Rules:
- Use only what the note says. If the note does not state a field, return null.
- Do not infer, estimate, or fill a field from what is typical.
- Copy excerpts verbatim from the note; do not paraphrase them.
- Return only the JSON object, with no commentary.`;

export interface ExtractOptions {
  maxRepairAttempts?: number;
  correlationId?: string;
  signal?: AbortSignal;
}

export class ExtractionFailedError extends Error {
  constructor(
    message: string,
    readonly attempts: number,
    readonly lastIssues: string[],
  ) {
    super(message);
    this.name = 'ExtractionFailedError';
  }
}

/**
 * Phrases that mean a human reads this note before anything downstream uses the
 * extraction. Matched against the source text, never against the model's
 * output -- a model that omits or softens the phrase must not be able to clear
 * the flag by omission.
 */
const RISK_PATTERNS: readonly RegExp[] = [
  /\bsuicid\w*/i,
  /\bself[-\s]?harm\w*/i,
  /\bharm(?:ing)?\s+(?:my|him|her|them)self\b/i,
  /\bend(?:ing)?\s+(?:my|his|her|their)\s+life\b/i,
  /\bnot\s+(?:want|wanting)\s+to\s+(?:be\s+here|live)\b/i,
  /\boverdos\w*/i,
];

/** Returns the verbatim sentences that tripped a risk pattern. */
export function findRiskExcerpts(noteText: string): string[] {
  const sentences = noteText
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);

  return sentences.filter((sentence) =>
    RISK_PATTERNS.some((pattern) => pattern.test(sentence)),
  );
}

/**
 * Turns a free-text note into a validated [StructuredNote].
 *
 * The loop is the interesting part. A schema violation is not a failure to give
 * up on -- it is fed back to the model as the specific list of what was wrong,
 * which recovers most malformed responses in one extra call. Attempts are
 * bounded, because a model that cannot satisfy the schema twice will not
 * satisfy it on the sixth try either, and the clinician is waiting.
 */
export async function extractNote(
  provider: LlmProvider,
  noteText: string,
  options: ExtractOptions = {},
): Promise<ExtractionResult> {
  const maxRepairAttempts = options.maxRepairAttempts ?? 2;
  const correlationId = options.correlationId ?? '-';

  if (noteText.trim().length === 0) {
    throw new ExtractionFailedError('Note text is empty', 0, []);
  }

  let lastIssues: string[] = [];

  for (let attempt = 0; attempt <= maxRepairAttempts; attempt += 1) {
    const user =
      attempt === 0
        ? `Note:\n${noteText}`
        : `Note:\n${noteText}\n\nYour previous response did not satisfy the schema:\n${lastIssues
            .map((issue) => `- ${issue}`)
            .join('\n')}\n\nReturn corrected JSON.`;

    const raw = await provider.complete(
      { system: SYSTEM_PROMPT, user, maxTokens: 1200 },
      options.signal,
    );

    let candidate: unknown;
    try {
      candidate = extractJsonObject(raw);
    } catch {
      lastIssues = ['Response was not valid JSON'];
      continue;
    }

    const parsed = StructuredNote.safeParse(candidate);
    if (!parsed.success) {
      lastIssues = describeIssues(parsed.error);
      continue;
    }

    return finalise(parsed.data, noteText, attempt, correlationId);
  }

  throw new ExtractionFailedError(
    'Model did not return a valid structured note',
    maxRepairAttempts + 1,
    lastIssues,
  );
}

/**
 * Post-conditions the model is not trusted to enforce itself.
 *
 * Risk flags are recomputed from the source text and merged in. A model that
 * failed to flag risk language gets the flag added; one that flagged it keeps
 * it. There is no path through this function that removes one.
 */
function finalise(
  note: StructuredNote,
  noteText: string,
  repairAttempts: number,
  correlationId: string,
): ExtractionResult {
  const modelFlags = note.reviewFlags;
  const detected = findRiskExcerpts(noteText).map((excerpt) => ({
    reason: 'risk_language' as const,
    excerpt,
  }));

  const merged = [...modelFlags];
  for (const flag of detected) {
    const alreadyPresent = merged.some(
      (existing) =>
        existing.reason === 'risk_language' &&
        normalise(existing.excerpt) === normalise(flag.excerpt),
    );
    if (!alreadyPresent) merged.push(flag);
  }

  return {
    note: { ...note, reviewFlags: merged },
    repairAttempts,
    requiresHumanReview: merged.length > 0,
    correlationId,
  };
}

const normalise = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

function describeIssues(error: z.ZodError): string[] {
  return error.issues.map((issue) => {
    const path = issue.path.length > 0 ? issue.path.join('.') : '(root)';
    return `${path}: ${issue.message}`;
  });
}
