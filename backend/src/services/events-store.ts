import type { AlertInput } from '../alerts/rules.ts';
import type { PrismaClient } from '../lib/prisma.ts';
import type { DecodedEvent } from '../lib/stellar/events.ts';

export interface EventQuery {
  tripwire: string;
  kind?: string;
  limit: number;
  /** Event id to page backwards from (exclusive). */
  before?: string;
}

export interface StoredEvent {
  id: string;
  contract: string;
  kind: string;
  data: unknown;
  ledger: number;
  txHash: string;
  ts: string;
}

export interface ChainOrderQuery {
  tripwire: string;
  kind: string;
  /** Rows of this kind to skip, oldest first. */
  offset: number;
  limit: number;
}

export interface EventStore {
  list(q: EventQuery): Promise<StoredEvent[]>;
  /** Oldest first, for replaying a contract's history (the claimer's leaves). */
  chainOrder(q: ChainOrderQuery): Promise<StoredEvent[]>;
}

export interface AlertQuery {
  tripwire: string;
  limit: number;
  /** Alert id to page backwards from (exclusive), in (ledger, id) order. */
  before?: string;
}

export interface StoredAlert {
  id: string;
  monitorId: string;
  severity: string;
  eventId: string | null;
  ledger: number;
  data: unknown;
  createdAt: string;
}

export interface AlertReader {
  listAlerts(q: AlertQuery): Promise<StoredAlert[]>;
}

/** What the workers need: resume points, atomic event appends and idempotent alerts. */
export interface WorkerStore {
  cursor(id: string): Promise<{ value: string; ledger: number; updatedAt: Date } | null>;
  setCursor(id: string, value: string, ledger: number): Promise<unknown>;
  /** Returns the alerts that were new; ones already stored are skipped. */
  append(
    events: DecodedEvent[],
    cursorId: string,
    cursor: string,
    ledger: number,
    alerts?: AlertInput[],
  ): Promise<AlertInput[]>;
  /** Inserts alerts outside an event batch (state rules, backfill); returns the new ones. */
  recordAlerts(alerts: AlertInput[]): Promise<AlertInput[]>;
  /** Count of a tripwire's events of `kinds` with fromLedger < ledger <= toLedger. */
  countEvents(tripwire: string, kinds: string[], fromLedger: number, toLedger: number): Promise<number>;
  /** A tripwire's indexed events in chain order (for alert backfill). */
  eventsOf(tripwire: string, limit: number): Promise<DecodedEvent[]>;
}

const alertRow = (a: AlertInput) => ({
  id: a.id,
  tripwire: a.tripwire,
  monitorId: a.monitorId,
  severity: a.severity,
  eventId: a.eventId,
  ledger: a.ledger,
  data: { summary: a.summary, occurredAt: a.occurredAt.toISOString(), ...a.data } as object,
});

const created = (alerts: AlertInput[], ids: { id: string }[]) => {
  const fresh = new Set(ids.map((r) => r.id));
  return alerts.filter((a) => fresh.has(a.id));
};

export interface Database {
  ping(): Promise<boolean>;
}

export class PrismaEventStore implements EventStore, AlertReader, Database, WorkerStore {
  constructor(private readonly prisma: PrismaClient) {}

  async list(q: EventQuery): Promise<StoredEvent[]> {
    const rows = await this.prisma.chainEvent.findMany({
      where: {
        tripwire: q.tripwire,
        ...(q.kind ? { kind: q.kind } : {}),
        ...(q.before ? { id: { lt: q.before } } : {}),
      },
      // RPC event ids are zero padded TOIDs, so string order is chain order.
      orderBy: { id: 'desc' },
      take: q.limit,
    });
    return rows.map((r) => ({
      id: r.id,
      contract: r.contract,
      kind: r.kind,
      data: r.data,
      ledger: r.ledger,
      txHash: r.txHash,
      ts: r.ts.toISOString(),
    }));
  }

  async chainOrder(q: ChainOrderQuery): Promise<StoredEvent[]> {
    const rows = await this.prisma.chainEvent.findMany({
      where: { tripwire: q.tripwire, kind: q.kind },
      orderBy: { id: 'asc' },
      skip: q.offset,
      take: q.limit,
    });
    return rows.map((r) => ({
      id: r.id,
      contract: r.contract,
      kind: r.kind,
      data: r.data,
      ledger: r.ledger,
      txHash: r.txHash,
      ts: r.ts.toISOString(),
    }));
  }

  /**
   * Inserts events, their alerts and the new cursor in one transaction, so the
   * cursor never moves past an event whose alert was not stored. Re-delivered
   * events and alerts are skipped by primary key.
   */
  async append(
    events: DecodedEvent[],
    cursorId: string,
    cursor: string,
    ledger: number,
    alerts: AlertInput[] = [],
  ): Promise<AlertInput[]> {
    // Defaults (2 s wait, 5 s run) tripped under slow Docker I/O; a miss only delays a tick.
    const opts = { maxWait: 10_000, timeout: 30_000 };
    const [, inserted] = await this.prisma.$transaction(
      [
        this.prisma.chainEvent.createMany({
          data: events.map((e) => ({ ...e, data: e.data as object })),
          skipDuplicates: true,
        }),
        this.prisma.alert.createManyAndReturn({
          data: alerts.map(alertRow),
          skipDuplicates: true,
          select: { id: true },
        }),
        this.prisma.cursor.upsert({
          where: { id: cursorId },
          create: { id: cursorId, value: cursor, ledger },
          update: { value: cursor, ledger },
        }),
      ],
      opts,
    );
    return created(alerts, inserted);
  }

  async recordAlerts(alerts: AlertInput[]): Promise<AlertInput[]> {
    if (!alerts.length) return [];
    const inserted = await this.prisma.alert.createManyAndReturn({
      data: alerts.map(alertRow),
      skipDuplicates: true,
      select: { id: true },
    });
    return created(alerts, inserted);
  }

  countEvents(tripwire: string, kinds: string[], fromLedger: number, toLedger: number): Promise<number> {
    return this.prisma.chainEvent.count({
      where: { tripwire, kind: { in: kinds }, ledger: { gt: fromLedger, lte: toLedger } },
    });
  }

  async eventsOf(tripwire: string, limit: number): Promise<DecodedEvent[]> {
    const rows = await this.prisma.chainEvent.findMany({ where: { tripwire }, orderBy: { id: 'asc' }, take: limit });
    return rows.map((r) => ({ ...r, data: r.data as Record<string, unknown> }));
  }

  async listAlerts(q: AlertQuery): Promise<StoredAlert[]> {
    let where: object = { tripwire: q.tripwire };
    if (q.before) {
      const anchor = await this.prisma.alert.findFirst({
        where: { id: q.before, tripwire: q.tripwire },
        select: { ledger: true },
      });
      if (!anchor) return [];
      where = {
        tripwire: q.tripwire,
        OR: [{ ledger: { lt: anchor.ledger } }, { ledger: anchor.ledger, id: { lt: q.before } }],
      };
    }
    const rows = await this.prisma.alert.findMany({
      where,
      orderBy: [{ ledger: 'desc' }, { id: 'desc' }],
      take: q.limit,
    });
    return rows.map((r) => ({
      id: r.id,
      monitorId: r.monitorId,
      severity: r.severity,
      eventId: r.eventId,
      ledger: r.ledger,
      data: r.data,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  cursor(id: string) {
    return this.prisma.cursor.findUnique({ where: { id } });
  }

  setCursor(id: string, value: string, ledger: number) {
    return this.prisma.cursor.upsert({
      where: { id },
      create: { id, value, ledger },
      update: { value, ledger },
    });
  }

  /** Answers within `timeoutMs` so the healthcheck never waits on the pool's 5 s connect timeout. */
  async ping(timeoutMs = 1_500): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<false>((r) => {
      timer = setTimeout(() => r(false), timeoutMs);
    });
    const query = this.prisma.$queryRaw`SELECT 1`.then(
      () => true,
      () => false,
    );
    try {
      return await Promise.race([query, late]);
    } finally {
      clearTimeout(timer);
    }
  }
}
