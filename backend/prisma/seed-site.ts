import { Prisma, PrismaClient } from '@prisma/client';
import {
  ADVISOR_KB,
  CONTACT,
  FAQS,
  LEGAL_DOCS,
  PIPELINE_STAGES,
  PROJECTS,
  SERVICES,
  TEAM,
  TESTIMONIALS,
} from '../../design file/website/src/data/siteData.js';
import { siteContentSchema } from '../src/modules/content/schema.js';

const prisma = new PrismaClient();
const SITE_KEY = 'default';

async function main(): Promise<void> {
  const existingPointer = await prisma.sitePointer.findUnique({
    where: { siteKey: SITE_KEY },
  });

  if (existingPointer?.activeRevisionId) {
    console.log(
      `Active published revision already exists (${existingPointer.activeRevisionId}) — skipping seed (idempotent).`
    );
    return;
  }

  const author = await prisma.user.findFirst({
    where: { roles: { some: { role: { key: { in: ['owner', 'admin'] } } } } },
    orderBy: { createdAt: 'asc' },
  });
  if (!author) {
    throw new Error('No owner/admin user found. Run `npm run prisma:seed` first.');
  }

  const rawContent = {
    services: SERVICES,
    projects: PROJECTS,
    pipeline: PIPELINE_STAGES,
    team: TEAM,
    testimonials: TESTIMONIALS,
    faqs: FAQS,
    advisorKb: ADVISOR_KB,
    settings: {
      email: CONTACT.email,
      phoneDisplay: CONTACT.phoneDisplay,
      whatsappUrl: CONTACT.whatsappUrl,
      linkedinUrl: CONTACT.linkedinUrl,
      githubUrl: CONTACT.githubUrl,
      xUrl: CONTACT.xUrl,
      instagramUrl: CONTACT.instagramUrl,
      hours: CONTACT.hours,
    },
    legalDocs: Object.values(LEGAL_DOCS),
  };

  // Validate against the exact Phase 2C Zod contract before writing to Supabase.
  const validated = siteContentSchema.parse(rawContent);

  const created = await prisma.$transaction(async (tx) => {
    const last = await tx.siteRevision.findFirst({
      where: { siteKey: SITE_KEY },
      orderBy: { revisionNumber: 'desc' },
    });
    const rev = await tx.siteRevision.create({
      data: {
        siteKey: SITE_KEY,
        revisionNumber: (last?.revisionNumber ?? 0) + 1,
        parentRevisionId: last?.id ?? null,
        status: 'PUBLISHED',
        contentJson: validated as unknown as Prisma.InputJsonValue,
        changeSummary: 'Initial seed from design file/website/src/data/siteData.ts',
        authorId: author.id,
        approvedById: author.id,
        approvedAt: new Date(),
      },
    });

    await tx.sitePointer.upsert({
      where: { siteKey: SITE_KEY },
      update: { activeRevisionId: rev.id, draftRevisionId: rev.id },
      create: {
        siteKey: SITE_KEY,
        activeRevisionId: rev.id,
        draftRevisionId: rev.id,
      },
    });

    await tx.auditEvent.create({
      data: {
        actorUserId: author.id,
        action: 'cms.seed_initial',
        targetType: 'site_revision',
        targetId: rev.id,
        outcome: 'SUCCESS',
        metadataJson: { revisionNumber: rev.revisionNumber },
      },
    });

    return rev;
  });

  console.log(
    `Seeded rev-${created.revisionNumber} (${created.id}) as PUBLISHED with ` +
      `${validated.services.length} services, ${validated.projects.length} projects, ` +
      `${validated.pipeline.length} stages, ${validated.team.length} team, ` +
      `${validated.testimonials.length} reviews, ${validated.faqs.length} faqs, ` +
      `${validated.advisorKb.length} advisorKb, ${validated.legalDocs?.length ?? 0} legalDocs.`
  );
}

main()
  .catch((err) => {
    console.error('Site seed failed:', err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
