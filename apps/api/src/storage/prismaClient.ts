import { PrismaClient } from '@prisma/client';

const globalForPrisma = globalThis as unknown as {
  __tokokuPrisma?: PrismaClient;
};

export function hasDatabaseUrl(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.DATABASE_URL && env.DATABASE_URL.trim().length > 0);
}

/**
 * Lazy singleton PrismaClient reused across warm Vercel Serverless invocations.
 * Never instantiates Prisma when DATABASE_URL is absent (local file / unit tests).
 */
export function getPrismaClient(): PrismaClient {
  if (!globalForPrisma.__tokokuPrisma) {
    globalForPrisma.__tokokuPrisma = new PrismaClient({
      log: process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
    });
  }
  return globalForPrisma.__tokokuPrisma;
}
