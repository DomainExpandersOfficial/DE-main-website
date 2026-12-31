import { z } from 'zod';

const SAFE_ID_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$/;

export function isSafeLink(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('#')) return true;
  if (/^[a-zA-Z0-9._/-]+(\?[a-zA-Z0-9=&_%.-]*)?(#[a-zA-Z0-9_-]*)?$/.test(trimmed)) {
    return !trimmed.includes(':');
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' || parsed.protocol === 'mailto:';
  } catch {
    return false;
  }
}

export const safeLinkSchema = z
  .string()
  .trim()
  .min(1)
  .max(512)
  .refine(isSafeLink, 'URL must be a relative path, anchor, http(s)://, or mailto: link.');

export const stableIdSchema = z
  .string()
  .trim()
  .regex(SAFE_ID_REGEX, 'ID must contain only letters, numbers, hyphens, or underscores.');

const nonEmptyText = (max = 2000) => z.string().trim().min(1).max(max);

export const serviceItemSchema = z.object({
  id: stableIdSchema,
  number: nonEmptyText(16),
  title: nonEmptyText(160),
  badge: nonEmptyText(80),
  tagline: nonEmptyText(240),
  description: nonEmptyText(2000),
  metrics: nonEmptyText(200),
  telemetry: nonEmptyText(200),
  capabilities: z.array(nonEmptyText(240)).min(1).max(30),
});

export const projectItemSchema = z.object({
  id: stableIdSchema,
  number: nonEmptyText(16),
  title: nonEmptyText(160),
  url: safeLinkSchema,
  external: z.boolean(),
  client: nonEmptyText(160),
  category: nonEmptyText(160),
  statShort: nonEmptyText(60),
  statLabel: nonEmptyText(100),
  metrics: nonEmptyText(200),
  description: nonEmptyText(2000),
  tags: z.array(nonEmptyText(60)).max(20),
  linkText: nonEmptyText(120),
  features: z.array(nonEmptyText(240)).max(30),
  imageUrl: safeLinkSchema.optional(),
  mediaId: stableIdSchema.optional(),
});

export const pipelineStageSchema = z.object({
  id: stableIdSchema,
  number: nonEmptyText(16),
  code: nonEmptyText(60),
  phase: nonEmptyText(60),
  title: nonEmptyText(160),
  cmsTitle: nonEmptyText(160),
  cmsDesc: nonEmptyText(400),
  description: nonEmptyText(1000),
  capabilities: z.array(nonEmptyText(120)).max(20),
  systemTag: nonEmptyText(100),
  coord: nonEmptyText(100),
});

export const teamMemberSchema = z.object({
  id: stableIdSchema,
  name: nonEmptyText(120),
  initials: nonEmptyText(6),
  role: nonEmptyText(180),
  email: z.string().trim().email().max(254),
  photoUrl: safeLinkSchema.optional(),
  mediaId: stableIdSchema.optional(),
});

export const testimonialItemSchema = z.object({
  id: stableIdSchema,
  author: nonEmptyText(120),
  initials: nonEmptyText(6),
  company: nonEmptyText(160),
  rating: z.number().min(1).max(5),
  note: nonEmptyText(1500),
});

export const faqItemSchema = z.object({
  id: stableIdSchema,
  question: nonEmptyText(400),
  answer: nonEmptyText(3000),
  category: nonEmptyText(80),
  highlight: nonEmptyText(120),
});

export const advisorEntrySchema = z.object({
  id: stableIdSchema,
  keys: z.array(nonEmptyText(80)).min(1).max(40),
  tag: nonEmptyText(100),
  answer: nonEmptyText(2000),
  ctaText: nonEmptyText(120),
  ctaHref: safeLinkSchema,
});

export const legalDocSchema = z.object({
  id: z.enum(['imprint', 'security', 'privacy', 'vulnerability']),
  eyebrow: nonEmptyText(100),
  title: nonEmptyText(180),
  summary: nonEmptyText(1000),
  points: z.array(nonEmptyText(500)).min(1).max(20),
});

export const siteSettingsSchema = z.object({
  email: z.string().trim().email().max(254),
  phoneDisplay: nonEmptyText(40),
  whatsappUrl: safeLinkSchema,
  linkedinUrl: safeLinkSchema.optional(),
  githubUrl: safeLinkSchema.optional(),
  xUrl: safeLinkSchema.optional(),
  instagramUrl: safeLinkSchema.optional(),
  hours: nonEmptyText(160),
  pageTitleSuffix: nonEmptyText(120).optional(),
  metaDescription: nonEmptyText(320).optional(),
});

function hasUniqueIds<T extends { id: string }>(items: T[]): boolean {
  const seen = new Set<string>();
  for (const item of items) {
    if (seen.has(item.id)) return false;
    seen.add(item.id);
  }
  return true;
}

const uniqueList = <T extends z.ZodType<{ id: string }>>(schema: T, label: string) =>
  z.array(schema).refine(hasUniqueIds, `Duplicate IDs found in ${label}.`);

export const COLLECTION_SCHEMAS = {
  services: serviceItemSchema,
  projects: projectItemSchema,
  pipeline: pipelineStageSchema,
  team: teamMemberSchema,
  testimonials: testimonialItemSchema,
  faqs: faqItemSchema,
  advisorKb: advisorEntrySchema,
} as const;

export type CollectionKey = keyof typeof COLLECTION_SCHEMAS;

export const COLLECTION_KEYS = Object.keys(COLLECTION_SCHEMAS) as [CollectionKey, ...CollectionKey[]];

export const siteContentSchema = z.object({
  services: uniqueList(serviceItemSchema, 'services'),
  projects: uniqueList(projectItemSchema, 'projects'),
  pipeline: uniqueList(pipelineStageSchema, 'pipeline'),
  team: uniqueList(teamMemberSchema, 'team'),
  testimonials: uniqueList(testimonialItemSchema, 'testimonials'),
  faqs: uniqueList(faqItemSchema, 'faqs'),
  advisorKb: uniqueList(advisorEntrySchema, 'advisorKb'),
  settings: siteSettingsSchema.optional(),
  legalDocs: z.array(legalDocSchema).optional(),
});

export type SiteContent = z.infer<typeof siteContentSchema>;

export const ALLOWED_PUBLIC_MEDIA_MIMES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export const ALLOWED_PRIVATE_MEDIA_MIMES = [...ALLOWED_PUBLIC_MEDIA_MIMES, 'application/pdf'] as const;
export const MAX_PUBLIC_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_PRIVATE_FILE_BYTES = 20 * 1024 * 1024;

export const createMediaRequestSchema = z
  .object({
    visibility: z.enum(['PUBLIC', 'PRIVATE']).default('PUBLIC'),
    mimeType: z.string().trim().min(3).max(100),
    sizeBytes: z.number().int().min(1).max(MAX_PRIVATE_FILE_BYTES),
    filename: z.string().trim().min(1).max(180),
    ownerType: z.string().trim().max(60).optional(),
    ownerId: z.string().trim().max(120).optional(),
  })
  .superRefine((data, ctx) => {
    const allowed: readonly string[] =
      data.visibility === 'PUBLIC' ? ALLOWED_PUBLIC_MEDIA_MIMES : ALLOWED_PRIVATE_MEDIA_MIMES;
    if (!allowed.includes(data.mimeType)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['mimeType'],
        message: `Unsupported MIME type for ${data.visibility} upload.`,
      });
    }
    const maxBytes = data.visibility === 'PUBLIC' ? MAX_PUBLIC_IMAGE_BYTES : MAX_PRIVATE_FILE_BYTES;
    if (data.sizeBytes > maxBytes) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['sizeBytes'],
        message: `File size exceeds limit of ${maxBytes} bytes.`,
      });
    }
  });
