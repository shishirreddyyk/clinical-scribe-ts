import { describe, expect, it } from 'vitest';

import { ExtractionFailedError, extractNote, findRiskExcerpts } from '../src/extractor.js';
import { ScriptedProvider } from '../src/provider.js';

const valid = {
  chiefComplaint: 'low mood for three weeks',
  sleepHours: 5,
  appetite: 'decreased',
  medications: [{ name: 'sertraline', dose: '50mg', adherenceConcern: false }],
  followUpWeeks: 4,
  reviewFlags: [],
};

const NOTE =
  'Patient reports low mood for three weeks. Sleeping 5 hours. Appetite down. On sertraline 50mg. Follow up in 4 weeks.';

describe('happy path', () => {
  it('returns a validated note with no repairs', async () => {
    const provider = new ScriptedProvider([JSON.stringify(valid)]);
    const result = await extractNote(provider, NOTE);

    expect(result.repairAttempts).toBe(0);
    expect(result.note.chiefComplaint).toBe('low mood for three weeks');
    expect(result.note.medications[0]?.name).toBe('sertraline');
    expect(result.requiresHumanReview).toBe(false);
  });

  it('keeps nulls rather than inventing values', async () => {
    const sparse = { ...valid, sleepHours: null, appetite: null, followUpWeeks: null };
    const provider = new ScriptedProvider([JSON.stringify(sparse)]);
    const result = await extractNote(provider, 'Patient seems better.');

    expect(result.note.sleepHours).toBeNull();
    expect(result.note.appetite).toBeNull();
  });

  it('accepts an empty medication list', async () => {
    const provider = new ScriptedProvider([JSON.stringify({ ...valid, medications: [] })]);
    const result = await extractNote(provider, NOTE);
    expect(result.note.medications).toEqual([]);
  });

  it('passes the note through to the model', async () => {
    const provider = new ScriptedProvider([JSON.stringify(valid)]);
    await extractNote(provider, NOTE);
    expect(provider.calls[0]?.user).toContain(NOTE);
  });

  it('bounds the token budget', async () => {
    const provider = new ScriptedProvider([JSON.stringify(valid)]);
    await extractNote(provider, NOTE);
    expect(provider.calls[0]?.maxTokens).toBeGreaterThan(0);
  });
});

describe('schema repair', () => {
  it('recovers from a malformed first response', async () => {
    const provider = new ScriptedProvider(['not json at all', JSON.stringify(valid)]);
    const result = await extractNote(provider, NOTE);

    expect(result.repairAttempts).toBe(1);
    expect(provider.calls).toHaveLength(2);
  });

  it('tells the model exactly which field failed', async () => {
    const broken = { ...valid, sleepHours: 99 };
    const provider = new ScriptedProvider([JSON.stringify(broken), JSON.stringify(valid)]);
    await extractNote(provider, NOTE);

    expect(provider.calls[1]?.user).toContain('sleepHours');
  });

  it('recovers from a wrong enum value', async () => {
    const broken = { ...valid, appetite: 'poor' };
    const provider = new ScriptedProvider([JSON.stringify(broken), JSON.stringify(valid)]);
    const result = await extractNote(provider, NOTE);
    expect(result.note.appetite).toBe('decreased');
  });

  it('recovers from a missing required field', async () => {
    const { medications: _omitted, ...missing } = valid;
    const provider = new ScriptedProvider([JSON.stringify(missing), JSON.stringify(valid)]);
    const result = await extractNote(provider, NOTE);
    expect(result.repairAttempts).toBe(1);
  });

  it('gives up after the attempt budget rather than looping', async () => {
    const provider = new ScriptedProvider(['garbage']);
    await expect(extractNote(provider, NOTE, { maxRepairAttempts: 2 })).rejects.toThrow(
      ExtractionFailedError,
    );
    expect(provider.calls).toHaveLength(3);
  });

  it('reports what was still wrong when it gives up', async () => {
    const provider = new ScriptedProvider([JSON.stringify({ ...valid, sleepHours: 99 })]);
    await expect(extractNote(provider, NOTE, { maxRepairAttempts: 1 })).rejects.toMatchObject({
      lastIssues: expect.arrayContaining([expect.stringContaining('sleepHours')]),
    });
  });

  it('respects a zero-repair budget', async () => {
    const provider = new ScriptedProvider(['garbage']);
    await expect(extractNote(provider, NOTE, { maxRepairAttempts: 0 })).rejects.toThrow();
    expect(provider.calls).toHaveLength(1);
  });

  it('rejects an empty note without calling the model', async () => {
    const provider = new ScriptedProvider([JSON.stringify(valid)]);
    await expect(extractNote(provider, '   ')).rejects.toThrow(ExtractionFailedError);
    expect(provider.calls).toHaveLength(0);
  });

  it('propagates a provider error rather than swallowing it', async () => {
    const provider = new ScriptedProvider([new Error('upstream down')]);
    await expect(extractNote(provider, NOTE)).rejects.toThrow('upstream down');
  });
});

describe('risk flagging', () => {
  const risky =
    'Patient reports low mood. She mentioned thoughts of suicide last week. Sleeping 5 hours.';

  it('detects risk language in the source note', () => {
    expect(findRiskExcerpts(risky)).toHaveLength(1);
    expect(findRiskExcerpts(risky)[0]).toContain('suicide');
  });

  it('flags even when the model returned no flags', async () => {
    const provider = new ScriptedProvider([JSON.stringify({ ...valid, reviewFlags: [] })]);
    const result = await extractNote(provider, risky);

    expect(result.requiresHumanReview).toBe(true);
    expect(result.note.reviewFlags.some((f) => f.reason === 'risk_language')).toBe(true);
  });

  it('keeps a flag the model raised itself', async () => {
    const withFlag = {
      ...valid,
      reviewFlags: [{ reason: 'ambiguous', excerpt: 'unclear dosing' }],
    };
    const provider = new ScriptedProvider([JSON.stringify(withFlag)]);
    const result = await extractNote(provider, NOTE);

    expect(result.note.reviewFlags).toHaveLength(1);
    expect(result.requiresHumanReview).toBe(true);
  });

  it('does not duplicate a flag the model already raised', async () => {
    const excerpt = 'She mentioned thoughts of suicide last week.';
    const withFlag = { ...valid, reviewFlags: [{ reason: 'risk_language', excerpt }] };
    const provider = new ScriptedProvider([JSON.stringify(withFlag)]);
    const result = await extractNote(provider, risky);

    expect(result.note.reviewFlags.filter((f) => f.reason === 'risk_language')).toHaveLength(1);
  });

  it('catches several risk phrasings', () => {
    expect(findRiskExcerpts('Patient talked about self-harm.')).toHaveLength(1);
    expect(findRiskExcerpts('He described an overdose in 2019.')).toHaveLength(1);
    expect(findRiskExcerpts('She said she does not want to be here anymore.')).toHaveLength(1);
  });

  it('does not flag an ordinary note', () => {
    expect(findRiskExcerpts(NOTE)).toEqual([]);
  });

  it('returns the excerpt verbatim so a reviewer sees the real wording', async () => {
    const provider = new ScriptedProvider([JSON.stringify(valid)]);
    const result = await extractNote(provider, risky);
    const flag = result.note.reviewFlags.find((f) => f.reason === 'risk_language');
    expect(risky).toContain(flag?.excerpt ?? '__absent__');
  });
});
