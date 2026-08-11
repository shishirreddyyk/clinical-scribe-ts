# clinical-scribe-ts

A TypeScript service that turns a clinician's free-text note into typed,
validated fields — with the parts that make an LLM safe to put in front of a
clinician treated as the actual product.

Fastify, Zod, vitest. 56 tests, an eval harness, and no API key required to run
any of it.

## The problem

A model asked to fill in a form will fill in the form. Ask it for `sleepHours`
from a note that never mentions sleep and you will frequently get `7` — a
plausible number, indistinguishable from a real one, in a field a clinician will
read as fact.

That is the failure this service is built around. Everything below follows from
it.

## Design

**`null` is a first-class answer.** Every clinical field in the schema is
nullable, and the prompt says to return `null` rather than infer. Making "the
note did not say" representable is what stops the model from having to invent
its way out of the schema.

**A schema violation is repaired, not surrendered to.** Invalid output is fed
back with the specific list of what failed validation — `sleepHours: Number must
be less than or equal to 24` — which recovers most malformed responses in one
extra call. Attempts are bounded: a model that cannot satisfy the schema twice
will not satisfy it on the sixth try, and the clinician is waiting.

**Risk language is detected from the source text, never from the model's
output.** If a note contains language about suicide or self-harm, the extraction
is flagged for human review. That check runs against the clinician's original
words, so a model that omitted or softened the phrase cannot clear the flag by
omission. There is no code path that removes a flag — flags only merge in. Tests
assert this by feeding a model response that flags nothing and checking the flag
appears anyway.

A flag is a pointer back to a verbatim excerpt, never a judgment. The service
does not classify severity, does not decide urgency, and does not act. It says
"a person needs to read this sentence" and stops.

**Note text never reaches a log line.** `logging.ts` holds an allowlist of
loggable fields; anything else is dropped rather than redacted, so adding a
field to a log call cannot silently start emitting note content. Logs carry
lengths, durations, counts, and correlation ids. A test asserts a planted phrase
never appears in the log output.

**A timeout is a 504, not a 500.** The caller can retry it and it is not their
bug. Errors are typed (`model_timeout`, `extraction_failed`, `invalid_request`)
and every one carries a correlation id, so a clinician reporting a failure hands
over an id rather than the note.

## The eval harness

Unit tests say the code works. They do not say the extraction is any good, and a
prompt change can keep every test green while quietly starting to invent sleep
hours.

`npm run eval` scores extraction against labelled fixtures, and counts
**fabrication separately from omission** — those failures are not equally bad
here. A missing field is visibly blank to the clinician; a fabricated one looks
exactly like a real answer. The CI gate is on fabrication and risk-flagging, not
on overall accuracy.

The committed run reports 100%, which means the harness works, *not* that a
model is accurate — the fixtures ship with scripted model replies so CI is
deterministic and offline. The number that matters comes from pointing it at a
live model. `test/evals.test.ts` holds the negative controls: deliberately
fabricated extractions, asserted to be detectable.

Fixture notes are synthetic and written for this repo. No real patient text is
in here, and none should be added.

## Running it

```bash
npm install
npm run typecheck
npm test        # 56 tests
npm run eval    # scores extraction against fixtures
npm run dev     # local server on :3000
```

```bash
curl -X POST localhost:3000/v1/notes/structure \
  -H 'content-type: application/json' \
  -d '{"note":"Patient reports low mood for three weeks. Sleeping 5 hours. Follow up in 4 weeks."}'
```

## API

| Method | Path | Notes |
|---|---|---|
| `GET`  | `/healthz` | liveness |
| `GET`  | `/metrics` | Prometheus text format |
| `POST` | `/v1/notes/structure` | free text in, validated JSON out |

`/metrics` exposes four series chosen to answer "is this degrading?" before a
clinician has to say so: requests by outcome, a latency histogram, repair
attempts per extraction, and how often a note needed a human.

## What is deliberately not here

No provider SDK. The model sits behind an `LlmProvider` interface, which is what
lets the whole suite run in CI with no key — and forces every real failure mode
(timeout, truncated response, prose wrapped around the JSON) to be handled
explicitly rather than discovered in production.

No severity scoring or triage. Deciding how urgent a patient's risk language is
belongs to a clinician. This service routes and stops.
