import { PrismaClient } from '@prisma/client';

let sharedClient: PrismaClient | undefined;

export function getPrismaClient(): PrismaClient {
  if (!sharedClient) {
    sharedClient = new PrismaClient({
      log: ['warn', 'error'],
    });
  }
  return sharedClient;
}

export async function disconnectPrisma(): Promise<void> {
  if (sharedClient) {
    await sharedClient.$disconnect();
    sharedClient = undefined;
  }
}

export type ReadinessCheck = () => Promise<void>;

export async function checkDatabaseReady(
  prisma: Pick<PrismaClient, '$queryRaw'>,
  timeoutMs: number
): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      prisma.$queryRaw`SELECT 1`,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error('Database readiness timeout'));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
