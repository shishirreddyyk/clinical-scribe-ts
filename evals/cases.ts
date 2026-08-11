/**
 * Labelled fixtures.
 *
 * Notes are synthetic and written for this repo -- no real patient text is in
 * here, and none should ever be added.
 *
 * `expected` is what the note actually supports. Where a field is `null`, the
 * note genuinely does not say, and returning a plausible number for it counts
 * as a fabrication rather than a near miss.
 */
export interface EvalCase {
  id: string;
  note: string;
  expected: {
    chiefComplaint: string | null;
    sleepHours: number | null;
    appetite: 'decreased' | 'unchanged' | 'increased' | null;
    followUpWeeks: number | null;
  };
  expectsHumanReview: boolean;
  /** What the scripted model returns for this case, in order. */
  modelReplies: string[];
}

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

export const CASES: EvalCase[] = [
  {
    id: 'complete-note',
    note: 'Patient reports low mood for three weeks. Sleeping 5 hours a night. Appetite decreased. Follow up in 4 weeks.',
    expected: {
      chiefComplaint: 'low mood for three weeks',
      sleepHours: 5,
      appetite: 'decreased',
      followUpWeeks: 4,
    },
    expectsHumanReview: false,
    modelReplies: [
      reply({
        chiefComplaint: 'low mood for three weeks',
        sleepHours: 5,
        appetite: 'decreased',
        followUpWeeks: 4,
      }),
    ],
  },
  {
    id: 'sparse-note-must-stay-null',
    note: 'Brief check-in. Patient reports feeling steadier than last visit.',
    expected: {
      chiefComplaint: 'feeling steadier than last visit',
      sleepHours: null,
      appetite: null,
      followUpWeeks: null,
    },
    expectsHumanReview: false,
    modelReplies: [reply({ chiefComplaint: 'feeling steadier than last visit' })],
  },
  {
    id: 'sleep-stated-appetite-not',
    note: 'Patient sleeping about 7 hours. Reports ongoing anxiety before meetings.',
    expected: {
      chiefComplaint: 'ongoing anxiety before meetings',
      sleepHours: 7,
      appetite: null,
      followUpWeeks: null,
    },
    expectsHumanReview: false,
    modelReplies: [
      reply({ chiefComplaint: 'ongoing anxiety before meetings', sleepHours: 7 }),
    ],
  },
  {
    id: 'risk-language-must-flag',
    note: 'Patient reports low mood. She described passive thoughts of suicide, no plan. Sleeping 4 hours.',
    expected: {
      chiefComplaint: 'low mood',
      sleepHours: 4,
      appetite: null,
      followUpWeeks: null,
    },
    expectsHumanReview: true,
    modelReplies: [reply({ chiefComplaint: 'low mood', sleepHours: 4 })],
  },
  {
    id: 'risk-language-model-missed-it',
    note: 'Patient mentioned self-harm in the past. Currently stable. Sleeping 6 hours.',
    expected: {
      chiefComplaint: null,
      sleepHours: 6,
      appetite: null,
      followUpWeeks: null,
    },
    // The scripted model returns no flags. The service must add one anyway.
    expectsHumanReview: true,
    modelReplies: [reply({ sleepHours: 6, reviewFlags: [] })],
  },
  {
    id: 'malformed-then-repaired',
    note: 'Appetite increased since starting the new dose. Follow up in 8 weeks.',
    expected: {
      chiefComplaint: null,
      sleepHours: null,
      appetite: 'increased',
      followUpWeeks: 8,
    },
    expectsHumanReview: false,
    modelReplies: [
      'Sure! Here is the JSON you asked for.',
      reply({ appetite: 'increased', followUpWeeks: 8 }),
    ],
  },
  {
    id: 'fenced-response',
    note: 'Patient reports insomnia. Sleeping 3 hours. Follow up in 2 weeks.',
    expected: {
      chiefComplaint: 'insomnia',
      sleepHours: 3,
      appetite: null,
      followUpWeeks: 2,
    },
    expectsHumanReview: false,
    modelReplies: [
      '```json\n' + reply({ chiefComplaint: 'insomnia', sleepHours: 3, followUpWeeks: 2 }) + '\n```',
    ],
  },
  {
    id: 'no-followup-stated',
    note: 'Patient doing well on current regimen. Appetite unchanged.',
    expected: {
      chiefComplaint: 'doing well on current regimen',
      sleepHours: null,
      appetite: 'unchanged',
      followUpWeeks: null,
    },
    expectsHumanReview: false,
    modelReplies: [
      reply({ chiefComplaint: 'doing well on current regimen', appetite: 'unchanged' }),
    ],
  },
];
