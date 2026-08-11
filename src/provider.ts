/**
 * The model behind the extractor, kept behind an interface.
 *
 * Two reasons this is not a direct SDK call. The obvious one is that the test
 * suite and the eval harness need to run in CI without a key or a network. The
 * less obvious one is that it forces every failure a real provider can produce
 * -- a timeout, a truncated stream, prose wrapped around the JSON -- to be
 * something the caller has to handle explicitly rather than something that only
 * shows up in production.
 */
export interface CompletionRequest {
  system: string;
  user: string;
  /** Bounded so a pathological note cannot run up an unbounded bill. */
  maxTokens: number;
}

export interface LlmProvider {
  readonly name: string;
  complete(req: CompletionRequest, signal?: AbortSignal): Promise<string>;
}

export class ProviderTimeoutError extends Error {
  constructor(readonly timeoutMs: number) {
    super(`Model did not respond within ${timeoutMs}ms`);
    this.name = 'ProviderTimeoutError';
  }
}

/**
 * Wraps a provider with a deadline. A model that hangs is worse than one that
 * fails: the request holds a connection, the clinician sees a spinner, and
 * nothing upstream knows anything is wrong.
 */
export function withTimeout(inner: LlmProvider, timeoutMs: number): LlmProvider {
  return {
    name: `${inner.name}+timeout(${timeoutMs}ms)`,
    async complete(req, signal) {
      const controller = new AbortController();
      const onAbort = () => controller.abort();
      signal?.addEventListener('abort', onAbort, { once: true });

      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        return await inner.complete(req, controller.signal);
      } catch (err) {
        if (controller.signal.aborted && !signal?.aborted) {
          throw new ProviderTimeoutError(timeoutMs);
        }
        throw err;
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
      }
    },
  };
}

/** Scripted provider for tests and evals. Returns each reply in order. */
export class ScriptedProvider implements LlmProvider {
  readonly name = 'scripted';
  readonly calls: CompletionRequest[] = [];
  private index = 0;

  constructor(private readonly replies: readonly (string | Error)[]) {}

  async complete(req: CompletionRequest): Promise<string> {
    this.calls.push(req);
    const reply = this.replies[Math.min(this.index, this.replies.length - 1)];
    this.index += 1;
    if (reply instanceof Error) throw reply;
    if (reply === undefined) throw new Error('ScriptedProvider exhausted');
    return reply;
  }
}
