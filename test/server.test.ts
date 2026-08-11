import { afterEach, describe, expect, it } from 'vitest';

import { MemorySink } from '../src/logging.js';
import { Metrics } from '../src/metrics.js';
import { ScriptedProvider, withTimeout, type LlmProvider } from '../src/provider.js';
import { buildServer } from '../src/server.js';

const valid = {
  chiefComplaint: 'low mood',
  sleepHours: 5,
  appetite: 'decreased',
  medications: [],
  followUpWeeks: 4,
  reviewFlags: [],
};

const NOTE = 'Patient reports low mood. Sleeping 5 hours. Follow up in 4 weeks.';

let toClose: Array<{ close: () => Promise<unknown> }> = [];

function serve(provider: LlmProvider, sink = new MemorySink()) {
  const app = buildServer({ provider, logSink: sink });
  toClose.push(app);
  return { app, sink };
}

afterEach(async () => {
  await Promise.all(toClose.map((a) => a.close()));
  toClose = [];
});

describe('routes', () => {
  it('reports health', async () => {
    const { app } = serve(new ScriptedProvider([JSON.stringify(valid)]));
    const res = await app.inject({ method: 'GET', url: '/healthz' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
  });

  it('structures a note', async () => {
    const { app } = serve(new ScriptedProvider([JSON.stringify(valid)]));
    const res = await app.inject({
      method: 'POST',
      url: '/v1/notes/structure',
      payload: { note: NOTE },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().note.chiefComplaint).toBe('low mood');
    expect(res.json().repairAttempts).toBe(0);
  });

  it('rejects a missing note with a typed error', async () => {
    const { app } = serve(new ScriptedProvider([JSON.stringify(valid)]));
    const res = await app.inject({ method: 'POST', url: '/v1/notes/structure', payload: {} });

    expect(res.statusCode).toBe(400);
    expect(res.json().errorCode).toBe('invalid_request');
    expect(res.json().correlationId).toBeTruthy();
  });

  it('rejects an empty note', async () => {
    const { app } = serve(new ScriptedProvider([JSON.stringify(valid)]));
    const res = await app.inject({
      method: 'POST',
      url: '/v1/notes/structure',
      payload: { note: '' },
    });
    expect(res.statusCode).toBe(400);
  });

  it('returns 422 when the model cannot satisfy the schema', async () => {
    const { app } = serve(new ScriptedProvider(['garbage']));
    const res = await app.inject({
      method: 'POST',
      url: '/v1/notes/structure',
      payload: { note: NOTE },
    });

    expect(res.statusCode).toBe(422);
    expect(res.json().errorCode).toBe('extraction_failed');
  });

  it('returns 504 rather than 500 when the model times out', async () => {
    // A timeout is the caller's to retry, not their bug -- the status has to
    // say so or every client treats it as fatal.
    const hanging: LlmProvider = {
      name: 'hanging',
      complete: (_req, signal) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        }),
    };
    const { app } = serve(withTimeout(hanging, 20));
    const res = await app.inject({
      method: 'POST',
      url: '/v1/notes/structure',
      payload: { note: NOTE },
    });

    expect(res.statusCode).toBe(504);
    expect(res.json().errorCode).toBe('model_timeout');
  });
});

describe('correlation ids', () => {
  it('echoes a supplied id', async () => {
    const { app } = serve(new ScriptedProvider([JSON.stringify(valid)]));
    const res = await app.inject({
      method: 'GET',
      url: '/healthz',
      headers: { 'x-correlation-id': 'abc123' },
    });
    expect(res.headers['x-correlation-id']).toBe('abc123');
  });

  it('mints one when none is supplied', async () => {
    const { app } = serve(new ScriptedProvider([JSON.stringify(valid)]));
    const a = await app.inject({ method: 'GET', url: '/healthz' });
    const b = await app.inject({ method: 'GET', url: '/healthz' });

    expect(a.headers['x-correlation-id']).toBeTruthy();
    expect(a.headers['x-correlation-id']).not.toBe(b.headers['x-correlation-id']);
  });

  it('puts the id on the error body too', async () => {
    const { app } = serve(new ScriptedProvider(['garbage']));
    const res = await app.inject({
      method: 'POST',
      url: '/v1/notes/structure',
      payload: { note: NOTE },
      headers: { 'x-correlation-id': 'trace-me' },
    });
    expect(res.json().correlationId).toBe('trace-me');
  });
});

describe('logging', () => {
  it('never writes note text to the log', async () => {
    const { app, sink } = serve(new ScriptedProvider([JSON.stringify(valid)]));
    const secret = 'patient disclosed a specific private detail';
    await app.inject({
      method: 'POST',
      url: '/v1/notes/structure',
      payload: { note: `${NOTE} ${secret}` },
    });

    expect(sink.text).not.toContain(secret);
    expect(sink.text).not.toContain('disclosed');
    expect(sink.text.length).toBeGreaterThan(0);
  });

  it('logs the length of the note but not its content', async () => {
    const { app, sink } = serve(new ScriptedProvider([JSON.stringify(valid)]));
    await app.inject({ method: 'POST', url: '/v1/notes/structure', payload: { note: NOTE } });

    const record = JSON.parse(sink.lines.at(-1)!);
    expect(record.noteLength).toBe(NOTE.length);
    expect(JSON.stringify(record)).not.toContain('low mood');
  });

  it('emits valid JSON lines', async () => {
    const { app, sink } = serve(new ScriptedProvider([JSON.stringify(valid)]));
    await app.inject({ method: 'POST', url: '/v1/notes/structure', payload: { note: NOTE } });

    for (const line of sink.lines) {
      expect(() => JSON.parse(line)).not.toThrow();
    }
  });

  it('records whether a human is needed without recording why', async () => {
    const risky = 'Patient described thoughts of suicide during the session.';
    const { app, sink } = serve(new ScriptedProvider([JSON.stringify(valid)]));
    await app.inject({ method: 'POST', url: '/v1/notes/structure', payload: { note: risky } });

    const record = JSON.parse(sink.lines.at(-1)!);
    expect(record.requiresHumanReview).toBe(true);
    expect(sink.text).not.toContain('suicide');
  });
});

describe('metrics', () => {
  it('exposes the Prometheus text format', async () => {
    const { app } = serve(new ScriptedProvider([JSON.stringify(valid)]));
    await app.inject({ method: 'POST', url: '/v1/notes/structure', payload: { note: NOTE } });
    const res = await app.inject({ method: 'GET', url: '/metrics' });

    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('scribe_requests_total{outcome="ok"} 1');
    expect(res.body).toContain('scribe_latency_ms_count 1');
  });

  it('counts failures separately from successes', async () => {
    const { app } = serve(new ScriptedProvider(['garbage']));
    await app.inject({ method: 'POST', url: '/v1/notes/structure', payload: { note: NOTE } });
    const res = await app.inject({ method: 'GET', url: '/metrics' });

    expect(res.body).toContain('scribe_requests_total{outcome="extraction_failed"} 1');
  });

  it('counts extractions routed to a human', async () => {
    const risky = 'Patient described thoughts of suicide during the session.';
    const { app } = serve(new ScriptedProvider([JSON.stringify(valid)]));
    await app.inject({ method: 'POST', url: '/v1/notes/structure', payload: { note: risky } });
    const res = await app.inject({ method: 'GET', url: '/metrics' });

    expect(res.body).toContain('scribe_human_review_total 1');
  });

  it('buckets latency cumulatively', () => {
    const metrics = new Metrics();
    metrics.observeLatency(30);
    metrics.observeLatency(300);
    const rendered = metrics.render();

    expect(rendered).toContain('scribe_latency_ms_bucket{le="50"} 1');
    expect(rendered).toContain('scribe_latency_ms_bucket{le="+Inf"} 2');
    expect(rendered).toContain('scribe_latency_ms_count 2');
  });

  it('tracks how often the model needed repairing', async () => {
    const { app } = serve(new ScriptedProvider(['bad', JSON.stringify(valid)]));
    await app.inject({ method: 'POST', url: '/v1/notes/structure', payload: { note: NOTE } });
    const res = await app.inject({ method: 'GET', url: '/metrics' });

    expect(res.body).toContain('scribe_repair_attempts{attempts="1"} 1');
  });
});
