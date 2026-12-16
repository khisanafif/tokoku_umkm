import { PrismaClient } from '@prisma/client';

const globalForPrisma = globalThis as unknown as {
  __tokokuPrisma?: PrismaClient;
};

export function resolveDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  return (
    env.DATABASE_URL?.trim() ||
    env.POSTGRES_PRISMA_URL?.trim() ||
    env.POSTGRES_URL?.trim() ||
    env.DATABASE_URL_UNPOOLED?.trim() ||
    env.POSTGRES_URL_NON_POOLING?.trim() ||
    ''
  );
}

export function hasDatabaseUrl(env: NodeJS.ProcessEnv = process.env): boolean {
  return resolveDatabaseUrl(env).length > 0;
}

/**
 * Lazy singleton PrismaClient reused across warm Vercel Serverless invocations.
 * Never instantiates Prisma when DATABASE_URL / POSTGRES_PRISMA_URL / POSTGRES_URL is absent.
 */
export function getPrismaClient(): PrismaClient {
  if (!globalForPrisma.__tokokuPrisma) {
    const resolvedUrl = resolveDatabaseUrl();
    globalForPrisma.__tokokuPrisma = new PrismaClient({
      ...(resolvedUrl ? { datasources: { db: { url: resolvedUrl } } } : {}),
      log: process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
    });
  }
  return globalForPrisma.__tokokuPrisma;
}
