import type { Logger } from '../lib/logger.ts';

/**
 * Fixed-interval job with an overlap guard: a tick that fires while the
 * previous run is still going is skipped, never queued.
 */
export class Job {
  private timer: ReturnType<typeof setInterval> | null = null;
  private running: Promise<void> | null = null;

  constructor(
    readonly name: string,
    private readonly intervalMs: number,
    private readonly run: () => Promise<void>,
    private readonly log: Logger,
  ) {}

  start(runNow = true): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), this.intervalMs);
    this.log.info({ job: this.name, intervalMs: this.intervalMs }, 'job scheduled');
    if (runNow) void this.tick();
  }

  async tick(): Promise<void> {
    if (this.running) {
      this.log.debug({ job: this.name }, 'previous run still active, skipping');
      return;
    }
    this.running = this.run()
      .catch((err: unknown) => this.log.error({ err, job: this.name }, 'job failed'))
      .finally(() => {
        this.running = null;
      });
    await this.running;
  }

  /** Stops scheduling and waits for an in-flight run, up to `timeoutMs`. */
  async stop(timeoutMs = 10_000): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (!this.running) return;
    await Promise.race([this.running, new Promise((r) => setTimeout(r, timeoutMs))]);
  }
}
