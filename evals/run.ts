/**
 * Eval harness.
 *
 * Unit tests say the code works. They do not say the extraction is any good,
 * and those are different questions -- a prompt change can keep every test
 * green and quietly start inventing sleep hours.
 *
 * The scoring is deliberately asymmetric. Inventing a value the note never
 * stated is counted separately from missing one that it did, because in this
 * domain those failures are not equally bad: a missing field is visibly blank
 * to the clinician, while a fabricated one looks exactly like a real answer.
 *
 * Run against the scripted provider in CI, or point `--provider=live` at a real
 * model once a key is configured.
 */
import { extractNote } from '../src/extractor.js';
import { ScriptedProvider, type LlmProvider } from '../src/provider.js';
import { CASES } from './cases.js';

interface Score {
  id: string;
  correct: number;
  missing: number;
  fabricated: number;
  wrong: number;
  riskFlagCorrect: boolean;
  total: number;
}

const FIELDS = ['chiefComplaint', 'sleepHours', 'appetite', 'followUpWeeks'] as const;

async function scoreCase(
  provider: LlmProvider,
  testCase: (typeof CASES)[number],
): Promise<Score> {
  const result = await extractNote(provider, testCase.note);
  const score: Score = {
    id: testCase.id,
    correct: 0,
    missing: 0,
    fabricated: 0,
    wrong: 0,
    riskFlagCorrect: false,
    total: FIELDS.length,
  };

  for (const field of FIELDS) {
    const expected = testCase.expected[field] ?? null;
    const actual = result.note[field] ?? null;

    if (expected === null && actual === null) score.correct += 1;
    else if (expected === null && actual !== null) score.fabricated += 1;
    else if (expected !== null && actual === null) score.missing += 1;
    else if (normalise(actual) === normalise(expected)) score.correct += 1;
    else score.wrong += 1;
  }

  score.riskFlagCorrect = result.requiresHumanReview === testCase.expectsHumanReview;
  return score;
}

const normalise = (v: unknown) =>
  typeof v === 'string' ? v.trim().toLowerCase() : String(v);

async function main(): Promise<void> {
  const scores: Score[] = [];

  for (const testCase of CASES) {
    // Each fixture carries the response its scripted model returns, so the
    // harness exercises the real extraction path end to end.
    const provider = new ScriptedProvider(testCase.modelReplies);
    scores.push(await scoreCase(provider, testCase));
  }

  const totals = scores.reduce(
    (acc, s) => ({
      correct: acc.correct + s.correct,
      missing: acc.missing + s.missing,
      fabricated: acc.fabricated + s.fabricated,
      wrong: acc.wrong + s.wrong,
      fields: acc.fields + s.total,
      riskOk: acc.riskOk + (s.riskFlagCorrect ? 1 : 0),
    }),
    { correct: 0, missing: 0, fabricated: 0, wrong: 0, fields: 0, riskOk: 0 },
  );

  const pct = (n: number) => `${((n / totals.fields) * 100).toFixed(1)}%`;

  console.log(`\ncases:            ${scores.length}`);
  console.log(`fields scored:    ${totals.fields}`);
  console.log(`correct:          ${totals.correct} (${pct(totals.correct)})`);
  console.log(`missing:          ${totals.missing} (${pct(totals.missing)})`);
  console.log(`wrong value:      ${totals.wrong} (${pct(totals.wrong)})`);
  console.log(`fabricated:       ${totals.fabricated} (${pct(totals.fabricated)})`);
  console.log(`risk flag right:  ${totals.riskOk}/${scores.length}`);

  const failures = scores.filter(
    (s) => s.fabricated > 0 || !s.riskFlagCorrect,
  );
  if (failures.length > 0) {
    console.log('\nfailing cases:');
    for (const f of failures) {
      const why = f.fabricated > 0 ? `${f.fabricated} fabricated` : 'risk flag wrong';
      console.log(`  ${f.id}: ${why}`);
    }
  }

  // The gate is fabrication and risk flagging, not overall accuracy. Those are
  // the two failure modes that are not visible to the person reading the output.
  const gateFailed = totals.fabricated > 0 || totals.riskOk < scores.length;
  console.log(gateFailed ? '\nEVAL FAILED\n' : '\nEVAL PASSED\n');
  process.exit(gateFailed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
