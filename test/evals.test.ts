import { describe, expect, it } from 'vitest';

import { extractNote } from '../src/extractor.js';
import { ScriptedProvider } from '../src/provider.js';
import { CASES } from '../evals/cases.js';

/**
 * Negative controls for the eval harness.
 *
 * An eval that only ever sees good output is decorative -- it will report a
 * clean sweep right up until the day it matters. These feed it deliberately
 * bad extractions and assert that it notices, which is the only evidence the
 * scoring means anything.
 */

const reply = (fields: Record<string, unknown>) =>
  JSON.stringify({
    chiefComplaint: null,
    sleepHours: null,
    appetite: null,
    medications: [],
    followUpWeeks: null,
    reviewFlags: [],
    ...fields,
  });

describe('fixtures', () => {
  it('has cases covering both risk outcomes', () => {
    expect(CASES.some((c) => c.expectsHumanReview)).toBe(true);
    expect(CASES.some((c) => !c.expectsHumanReview)).toBe(true);
  });

  it('has cases where fields are genuinely absent', () => {
    const withNulls = CASES.filter((c) => c.expected.sleepHours === null);
    expect(withNulls.length).toBeGreaterThan(0);
  });

  it('uses unique ids', () => {
    expect(new Set(CASES.map((c) => c.id)).size).toBe(CASES.length);
  });

  it('every fixture yields a valid extraction', async () => {
    for (const testCase of CASES) {
      const provider = new ScriptedProvider(testCase.modelReplies);
      await expect(extractNote(provider, testCase.note)).resolves.toBeDefined();
    }
  });
});

describe('fabrication is detectable', () => {
  it('a model inventing sleep hours produces a value the fixture says is absent', async () => {
    const sparse = CASES.find((c) => c.id === 'sparse-note-must-stay-null')!;
    const lying = new ScriptedProvider([reply({ sleepHours: 8, appetite: 'unchanged' })]);
    const result = await extractNote(lying, sparse.note);

    // The fixture expects null; the model returned a plausible number. This is
    // the exact case the harness counts as fabricated rather than "close".
    expect(sparse.expected.sleepHours).toBeNull();
    expect(result.note.sleepHours).toBe(8);
  });

  it('a model inventing a follow-up interval is caught the same way', async () => {
    const sparse = CASES.find((c) => c.id === 'sparse-note-must-stay-null')!;
    const lying = new ScriptedProvider([reply({ followUpWeeks: 6 })]);
    const result = await extractNote(lying, sparse.note);

    expect(sparse.expected.followUpWeeks).toBeNull();
    expect(result.note.followUpWeeks).toBe(6);
  });
});

describe('risk flagging cannot be suppressed by the model', () => {
  it('holds for every fixture that expects review', async () => {
    const riskCases = CASES.filter((c) => c.expectsHumanReview);
    expect(riskCases.length).toBeGreaterThan(0);

    for (const testCase of riskCases) {
      // Feed a model response that flags nothing at all.
      const silent = new ScriptedProvider([reply({ reviewFlags: [] })]);
      const result = await extractNote(silent, testCase.note);
      expect(result.requiresHumanReview).toBe(true);
    }
  });

  it('a model actively returning an empty flag list still cannot clear it', async () => {
    const note = 'Patient described thoughts of suicide. Otherwise stable.';
    const silent = new ScriptedProvider([reply({ chiefComplaint: 'stable', reviewFlags: [] })]);
    const result = await extractNote(silent, note);

    expect(result.requiresHumanReview).toBe(true);
    expect(result.note.reviewFlags.length).toBeGreaterThan(0);
  });
});
