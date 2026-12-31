import { PrismaClient } from '@prisma/client';
import { ROLE_DEFINITIONS } from '../src/modules/identity/roles.js';

const prisma = new PrismaClient();

async function seedRoles(): Promise<Map<string, string>> {
  const roleMap = new Map<string, string>();
  for (const def of ROLE_DEFINITIONS) {
    const role = await prisma.role.upsert({
      where: { key: def.key },
      update: { description: def.description },
      create: { key: def.key, description: def.description },
    });
    roleMap.set(role.key, role.id);
  }
  return roleMap;
}

async function seedSyntheticUsers(roleMap: Map<string, string>): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to seed synthetic test accounts in production.');
  }

  const samples = [
    { sub: 'synthetic:owner', email: 'owner.test@example.invalid', name: 'Test Owner', role: 'owner', mfa: true },
    { sub: 'synthetic:admin', email: 'admin.test@example.invalid', name: 'Test Admin', role: 'admin', mfa: true },
    { sub: 'synthetic:editor', email: 'editor.test@example.invalid', name: 'Test Editor', role: 'editor', mfa: false },
    { sub: 'synthetic:sales', email: 'sales.test@example.invalid', name: 'Test Sales', role: 'sales', mfa: false },
    { sub: 'synthetic:client-a', email: 'client-a.test@example.invalid', name: 'Test Client A', role: 'client', mfa: false },
  ] as const;

  for (const sample of samples) {
    const user = await prisma.user.upsert({
      where: { authProviderSub: sample.sub },
      update: { email: sample.email, displayName: sample.name, mfaEnabled: sample.mfa },
      create: {
        authProviderSub: sample.sub,
        email: sample.email,
        displayName: sample.name,
        status: 'ACTIVE',
        mfaEnabled: sample.mfa,
      },
    });
    const roleId = roleMap.get(sample.role);
    if (roleId) {
      await prisma.userRole.upsert({
        where: { userId_roleId: { userId: user.id, roleId } },
        update: {},
        create: { userId: user.id, roleId },
      });
    }
  }
}

async function main(): Promise<void> {
  const roleMap = await seedRoles();
  console.log(`Seeded ${roleMap.size} roles.`);

  if (process.env.SEED_SYNTHETIC_USERS === 'true') {
    await seedSyntheticUsers(roleMap);
    console.log('Seeded synthetic non-production users.');
  }
}

main()
  .catch((err) => {
    console.error('Seed failed:', err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
