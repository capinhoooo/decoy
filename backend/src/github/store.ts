import type { PrismaClient } from '../lib/prisma.ts';
import type { DecodedEvent } from '../lib/stellar/events.ts';
import type { FiledReport } from './client.ts';
import type { ReportRow, ReportStatus, ReportStore } from './reporter.ts';

const MAX_TX_EVENTS = 200;

const decoded = (r: { data: unknown } & Omit<DecodedEvent, 'data'>): DecodedEvent => ({
  ...r,
  data: r.data as Record<string, unknown>,
});

/** Status transitions are conditional updates, so two overlapping runs cannot both send a row. */
export class PrismaReportStore implements ReportStore {
  constructor(private readonly prisma: PrismaClient) {}

  async recentClaims(tripwire: string, since: Date, limit: number): Promise<DecodedEvent[]> {
    const rows = await this.prisma.chainEvent.findMany({
      // contract = tripwire: only the tripwire itself can announce a claim.
      where: { tripwire, contract: tripwire, kind: 'claimed', ts: { gte: since } },
      orderBy: { id: 'asc' },
      take: limit,
    });
    return rows.map(decoded);
  }

  async enqueue(rows: { claimTx: string; tripwire: string; eventId: string }[]): Promise<number> {
    if (!rows.length) return 0;
    const r = await this.prisma.githubReport.createMany({ data: rows, skipDuplicates: true });
    return r.count;
  }

  async due(now: Date, limit: number, tripwire: string): Promise<ReportRow[]> {
    const rows = await this.prisma.githubReport.findMany({
      where: { status: 'pending', nextAttemptAt: { lte: now }, tripwire },
      orderBy: { createdAt: 'asc' },
      take: limit,
    });
    return rows.map((r) => ({
      claimTx: r.claimTx,
      tripwire: r.tripwire,
      eventId: r.eventId,
      status: r.status as ReportStatus,
      attempts: r.attempts,
      nextAttemptAt: r.nextAttemptAt,
    }));
  }

  async begin(claimTx: string): Promise<boolean> {
    const r = await this.prisma.githubReport.updateMany({
      where: { claimTx, status: 'pending' },
      data: { status: 'sending', attempts: { increment: 1 } },
    });
    return r.count === 1;
  }

  async filed(claimTx: string, f: FiledReport): Promise<void> {
    await this.prisma.githubReport.updateMany({
      where: { claimTx, status: 'sending' },
      data: { status: 'filed', ghsaId: f.ghsaId, htmlUrl: f.htmlUrl, lastError: null },
    });
  }

  async retry(claimTx: string, error: string, next: Date): Promise<void> {
    await this.prisma.githubReport.updateMany({
      where: { claimTx, status: 'sending' },
      data: { status: 'pending', lastError: error, nextAttemptAt: next },
    });
  }

  async unknown(claimTx: string, error: string): Promise<void> {
    await this.prisma.githubReport.updateMany({
      where: { claimTx, status: 'sending' },
      data: { status: 'unknown', lastError: error },
    });
  }

  async expireSending(before: Date, tripwire: string): Promise<string[]> {
    const stale = await this.prisma.githubReport.findMany({
      where: { status: 'sending', updatedAt: { lt: before }, tripwire },
      select: { claimTx: true },
    });
    if (!stale.length) return [];
    const ids = stale.map((r) => r.claimTx);
    await this.prisma.githubReport.updateMany({
      where: { claimTx: { in: ids }, status: 'sending' },
      data: { status: 'unknown', lastError: 'lease expired while sending' },
    });
    return ids;
  }

  async txEvents(tripwire: string, txHash: string): Promise<DecodedEvent[]> {
    const rows = await this.prisma.chainEvent.findMany({
      where: { tripwire, txHash },
      orderBy: { id: 'asc' },
      take: MAX_TX_EVENTS,
    });
    return rows.map(decoded);
  }
}
