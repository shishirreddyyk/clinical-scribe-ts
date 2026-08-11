/**
 * Prometheus text-format metrics.
 *
 * Deliberately small and dependency-free. The four series here are the ones
 * that answer "is this degrading?" before a clinician has to say so: request
 * volume by outcome, latency distribution, how often the model needs repairing,
 * and how often a note needs a human.
 */
export class Metrics {
  private requests = new Map<string, number>();
  private latencyBuckets = new Map<number, number>();
  private latencySum = 0;
  private latencyCount = 0;
  private repairs = new Map<number, number>();
  private humanReview = 0;

  static readonly BUCKETS = [50, 100, 250, 500, 1000, 2500, 5000] as const;

  observeRequest(outcome: string): void {
    this.requests.set(outcome, (this.requests.get(outcome) ?? 0) + 1);
  }

  observeLatency(ms: number): void {
    this.latencySum += ms;
    this.latencyCount += 1;
    for (const bucket of Metrics.BUCKETS) {
      if (ms <= bucket) {
        this.latencyBuckets.set(bucket, (this.latencyBuckets.get(bucket) ?? 0) + 1);
      }
    }
  }

  observeRepairs(attempts: number): void {
    this.repairs.set(attempts, (this.repairs.get(attempts) ?? 0) + 1);
  }

  observeHumanReview(): void {
    this.humanReview += 1;
  }

  render(): string {
    const lines: string[] = [];

    lines.push('# HELP scribe_requests_total Extraction requests by outcome.');
    lines.push('# TYPE scribe_requests_total counter');
    for (const [outcome, count] of [...this.requests].sort()) {
      lines.push(`scribe_requests_total{outcome="${outcome}"} ${count}`);
    }

    lines.push('# HELP scribe_latency_ms Extraction latency in milliseconds.');
    lines.push('# TYPE scribe_latency_ms histogram');
    let cumulative = 0;
    for (const bucket of Metrics.BUCKETS) {
      cumulative = Math.max(cumulative, this.latencyBuckets.get(bucket) ?? 0);
      lines.push(`scribe_latency_ms_bucket{le="${bucket}"} ${cumulative}`);
    }
    lines.push(`scribe_latency_ms_bucket{le="+Inf"} ${this.latencyCount}`);
    lines.push(`scribe_latency_ms_sum ${this.latencySum}`);
    lines.push(`scribe_latency_ms_count ${this.latencyCount}`);

    lines.push('# HELP scribe_repair_attempts Schema repair rounds per extraction.');
    lines.push('# TYPE scribe_repair_attempts counter');
    for (const [attempts, count] of [...this.repairs].sort((a, b) => a[0] - b[0])) {
      lines.push(`scribe_repair_attempts{attempts="${attempts}"} ${count}`);
    }

    lines.push('# HELP scribe_human_review_total Extractions routed to a human.');
    lines.push('# TYPE scribe_human_review_total counter');
    lines.push(`scribe_human_review_total ${this.humanReview}`);

    return `${lines.join('\n')}\n`;
  }
}
