import type {
  AdCountryMetricRepositoryPort,
  AdHourlyMetricRepositoryPort,
  CountryMetricInsert,
  HourlyMetricInsert,
} from '../../application/ports/outbound';

interface BreakdownDelegate {
  deleteMany(args: unknown): Promise<unknown> | any;
  createMany(args: unknown): Promise<unknown> | any;
}

// Runs the delete and the insert as one unit when a batch transaction is available (Prisma's
// `$transaction([...])`); the delegate calls must then be lazy, which Prisma's are.
export type BatchTransaction = (operations: any[]) => Promise<unknown>;

async function deleteThenInsert(
  delegate: BreakdownDelegate,
  deleteArgs: unknown,
  data: unknown[],
  transaction?: BatchTransaction,
): Promise<void> {
  if (transaction) {
    const operations = [delegate.deleteMany(deleteArgs)];
    if (data.length > 0) operations.push(delegate.createMany({ data }));
    await transaction(operations);
    return;
  }
  await delegate.deleteMany(deleteArgs);
  if (data.length > 0) await delegate.createMany({ data });
}

export class PrismaAdHourlyMetricRepository implements AdHourlyMetricRepositoryPort {
  constructor(
    private readonly delegate: BreakdownDelegate,
    private readonly newId: () => string,
    private readonly transaction?: BatchTransaction,
  ) {}

  async replaceWindow(input: { connectionId: string; from: Date; to: Date; rows: HourlyMetricInsert[] }): Promise<number> {
    const syncedAt = new Date();
    const data = input.rows.map((row) => ({ id: this.newId(), ...row, syncedAt }));
    await deleteThenInsert(
      this.delegate,
      { where: { creative: { connectionId: input.connectionId }, hourStart: { gte: input.from, lt: input.to } } },
      data,
      this.transaction,
    );
    return data.length;
  }
}

export class PrismaAdCountryMetricRepository implements AdCountryMetricRepositoryPort {
  constructor(
    private readonly delegate: BreakdownDelegate,
    private readonly newId: () => string,
    private readonly transaction?: BatchTransaction,
  ) {}

  async replaceWindow(input: { connectionId: string; start: string; end: string; rows: CountryMetricInsert[] }): Promise<number> {
    const syncedAt = new Date();
    const data = input.rows.map((row) => ({
      id: this.newId(),
      ...row,
      date: new Date(`${row.date}T00:00:00.000Z`),
      syncedAt,
    }));
    await deleteThenInsert(
      this.delegate,
      {
        where: {
          creative: { connectionId: input.connectionId },
          date: { gte: new Date(`${input.start}T00:00:00.000Z`), lte: new Date(`${input.end}T00:00:00.000Z`) },
        },
      },
      data,
      this.transaction,
    );
    return data.length;
  }
}
