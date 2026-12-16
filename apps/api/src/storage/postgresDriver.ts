import type { Prisma } from '@prisma/client';
import { getPrismaClient } from './prismaClient';

let tableEnsured = false;

/**
 * Ensures the `store_state` table exists even on first deploy before `prisma db push` is run.
 * Safe to call repeatedly on warm serverless containers.
 */
async function ensureStoreStateTable(): Promise<void> {
  if (tableEnsured) return;
  const prisma = getPrismaClient();
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "store_state" (
      "id" INTEGER NOT NULL PRIMARY KEY DEFAULT 1,
      "version" INTEGER NOT NULL DEFAULT 1,
      "data" JSONB NOT NULL,
      "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  tableEnsured = true;
}

function parseJsonbData<TState extends object>(rawData: unknown): Partial<TState> | null {
  if (!rawData) return null;
  if (typeof rawData === 'string') {
    return JSON.parse(rawData) as Partial<TState>;
  }
  if (Buffer.isBuffer(rawData)) {
    return JSON.parse(rawData.toString('utf8')) as Partial<TState>;
  }
  if (typeof rawData === 'object') {
    return rawData as Partial<TState>;
  }
  return null;
}

export class PostgresStoreDriver<TState extends object> {
  constructor(
    private readonly createSeed: () => TState,
    private readonly normalize: (raw: Partial<TState>) => TState
  ) {}

  async load(): Promise<TState> {
    await ensureStoreStateTable();
    const prisma = getPrismaClient();

    const rows = await prisma.$queryRawUnsafe<Array<{ data: unknown }>>(
      `SELECT "data" FROM "store_state" WHERE "id" = 1 LIMIT 1`
    );

    const parsedData = parseJsonbData<TState>(rows[0]?.data);
    if (rows.length > 0 && parsedData) {
      return this.normalize(parsedData);
    }

    const seeded = this.createSeed();
    const serialized = JSON.stringify(seeded);
    await prisma.$executeRawUnsafe(
      `INSERT INTO "store_state" ("id", "version", "data", "updated_at")
       VALUES (1, 1, $1::jsonb, NOW())
       ON CONFLICT ("id") DO NOTHING`,
      serialized
    );

    const afterInsert = await prisma.$queryRawUnsafe<Array<{ data: unknown }>>(
      `SELECT "data" FROM "store_state" WHERE "id" = 1 LIMIT 1`
    );
    const afterParsed = parseJsonbData<TState>(afterInsert[0]?.data);
    if (afterInsert.length > 0 && afterParsed) {
      return this.normalize(afterParsed);
    }
    return seeded;
  }

  /**
   * Executes an ACID PostgreSQL transaction with row-level lock (`SELECT ... FOR UPDATE`)
   * so concurrent Vercel Serverless instances never suffer lost writes or stock overselling.
   */
  async runAtomicTransaction<TResult>(
    mutator: (draft: TState) => TResult
  ): Promise<{ state: TState; result: TResult }> {
    await ensureStoreStateTable();
    const prisma = getPrismaClient();

    return prisma.$transaction(
      async (tx: Prisma.TransactionClient) => {
        // Ensure row id=1 exists before locking
        const seedJson = JSON.stringify(this.createSeed());
        await tx.$executeRawUnsafe(
          `INSERT INTO "store_state" ("id", "version", "data", "updated_at")
           VALUES (1, 1, $1::jsonb, NOW())
           ON CONFLICT ("id") DO NOTHING`,
          seedJson
        );

        const lockedRows = await tx.$queryRawUnsafe<Array<{ data: unknown; version: number }>>(
          `SELECT "data", "version" FROM "store_state" WHERE "id" = 1 FOR UPDATE`
        );

        const lockedParsed = parseJsonbData<TState>(lockedRows[0]?.data);
        const current =
          lockedRows.length > 0 && lockedParsed
            ? this.normalize(lockedParsed)
            : this.createSeed();

        const draft = JSON.parse(JSON.stringify(current)) as TState;
        const result = mutator(draft);

        await tx.$executeRawUnsafe(
          `UPDATE "store_state"
           SET "data" = $1::jsonb, "version" = "version" + 1, "updated_at" = NOW()
           WHERE "id" = 1`,
          JSON.stringify(draft)
        );

        return { state: draft, result };
      },
      {
        maxWait: 10_000,
        timeout: 15_000,
      }
    );
  }
}
