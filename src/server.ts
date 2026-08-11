import { randomUUID } from 'node:crypto';

import Fastify, { type FastifyInstance } from 'fastify';
import { z } from 'zod';

import { ExtractionFailedError, extractNote } from './extractor.js';
import { Logger, type LogSink } from './logging.js';
import { Metrics } from './metrics.js';
import { ProviderTimeoutError, type LlmProvider } from './provider.js';

const StructureRequest = z.object({
  note: z.string().min(1).max(20_000),
});

export interface BuildOptions {
  provider: LlmProvider;
  logSink?: LogSink;
  maxRepairAttempts?: number;
}

/**
 * Every non-2xx carries the same shape, including the correlation id. A
 * clinician reporting "it wouldn't save my note" can hand over that id, and it
 * is enough to find the request without anyone quoting the note back.
 */
interface ApiError {
  errorCode: string;
  detail: string;
  correlationId: string;
}

export function buildServer(options: BuildOptions): FastifyInstance {
  const app = Fastify({ logger: false });
  const logger = new Logger(options.logSink);
  const metrics = new Metrics();

  app.addHook('onRequest', async (request, reply) => {
    const correlationId =
      (request.headers['x-correlation-id'] as string | undefined) ?? randomUUID().slice(0, 16);
    (request as { correlationId?: string }).correlationId = correlationId;
    reply.header('x-correlation-id', correlationId);
  });

  app.get('/healthz', async () => ({ status: 'ok' }));

  app.get('/metrics', async (_request, reply) => {
    reply.header('content-type', 'text/plain; version=0.0.4');
    return metrics.render();
  });

  app.post('/v1/notes/structure', async (request, reply) => {
    const correlationId = (request as { correlationId?: string }).correlationId ?? '-';
    const started = performance.now();

    const parsed = StructureRequest.safeParse(request.body);
    if (!parsed.success) {
      metrics.observeRequest('invalid_request');
      logger.info('rejected request', {
        event: 'structure',
        correlationId,
        errorCode: 'invalid_request',
      });
      return reply.status(400).send({
        errorCode: 'invalid_request',
        detail: 'Body must be { note: string } with a non-empty note.',
        correlationId,
      } satisfies ApiError);
    }

    try {
      const result = await extractNote(options.provider, parsed.data.note, {
        maxRepairAttempts: options.maxRepairAttempts ?? 2,
        correlationId,
      });

      const durationMs = Math.round(performance.now() - started);
      metrics.observeRequest('ok');
      metrics.observeLatency(durationMs);
      metrics.observeRepairs(result.repairAttempts);
      if (result.requiresHumanReview) metrics.observeHumanReview();

      logger.info('structured note', {
        event: 'structure',
        correlationId,
        durationMs,
        noteLength: parsed.data.note.length,
        repairAttempts: result.repairAttempts,
        requiresHumanReview: result.requiresHumanReview,
        reviewFlagCount: result.note.reviewFlags.length,
      });

      return reply.status(200).send(result);
    } catch (err) {
      const durationMs = Math.round(performance.now() - started);
      metrics.observeLatency(durationMs);

      const { status, errorCode, detail } = classify(err);
      metrics.observeRequest(errorCode);
      logger.info('extraction failed', {
        event: 'structure',
        correlationId,
        durationMs,
        errorCode,
      });

      return reply.status(status).send({ errorCode, detail, correlationId } satisfies ApiError);
    }
  });

  return app;
}

function classify(err: unknown): { status: number; errorCode: string; detail: string } {
  if (err instanceof ProviderTimeoutError) {
    // 504, not 500: the caller can retry this and it is not their bug.
    return {
      status: 504,
      errorCode: 'model_timeout',
      detail: 'The model did not respond in time. The note was not saved; retry.',
    };
  }
  if (err instanceof ExtractionFailedError) {
    return {
      status: 422,
      errorCode: 'extraction_failed',
      detail: 'The note could not be structured reliably. It needs manual entry.',
    };
  }
  return { status: 500, errorCode: 'internal_error', detail: 'Unexpected server error.' };
}
