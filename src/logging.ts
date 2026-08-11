/**
 * Structured logging with a field allowlist.
 *
 * Clinical note text is the whole input to this service, so the default has to
 * be that nothing from it is loggable. Unknown keys are dropped rather than
 * redacted: adding a field to a log call cannot silently start emitting note
 * content, because a field that is not on the list simply does not appear.
 */
export const SAFE_FIELDS = new Set([
  'event',
  'correlationId',
  'method',
  'path',
  'status',
  'durationMs',
  'repairAttempts',
  'requiresHumanReview',
  'reviewFlagCount',
  'noteLength',
  'errorCode',
  'provider',
]);

export interface LogSink {
  write(line: string): void;
}

export class MemorySink implements LogSink {
  readonly lines: string[] = [];
  write(line: string) {
    this.lines.push(line);
  }
  get text() {
    return this.lines.join('\n');
  }
}

export class StdoutSink implements LogSink {
  write(line: string) {
    process.stdout.write(`${line}\n`);
  }
}

export class Logger {
  constructor(private readonly sink: LogSink = new StdoutSink()) {}

  info(message: string, fields: Record<string, unknown> = {}): void {
    const safe: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(fields)) {
      if (SAFE_FIELDS.has(key)) safe[key] = value;
    }
    this.sink.write(
      JSON.stringify({ ts: Date.now(), level: 'info', message, ...safe }),
    );
  }
}
