import crypto from 'node:crypto';
import { z } from 'zod';
import { isSafeLink, stableIdSchema } from '../content/schema.js';

export const CONTACT_METHODS = ['EMAIL', 'PHONE', 'WHATSAPP'] as const;
export const LEAD_STAGES = [
  'NEW',
  'CONTACTED',
  'MEETING_SCHEDULED',
  'PROPOSAL_SENT',
  'NEGOTIATION',
  'WON',
  'LOST',
] as const;
export const LEAD_SOURCES = ['WEB_FORM', 'ADVISOR', 'REFERRAL', 'DIRECT', 'OTHER'] as const;

const emailCheck = z.string().trim().email().max(254);
const phoneCheck = z
  .string()
  .trim()
  .regex(/^[+0-9][0-9\s()-]{6,20}$/, 'Enter a valid phone or WhatsApp number.');

export const createLeadSchema = z
  .object({
    name: z.string().trim().min(2, 'Please enter your name.').max(120),
    contactMethod: z.enum(CONTACT_METHODS),
    contactValue: z.string().trim().min(3, 'Please enter your email or phone number.').max(254),
    serviceId: stableIdSchema.optional(),
    company: z.string().trim().max(160).optional(),
    budgetRange: z.string().trim().max(80).optional(),
    targetDate: z.string().trim().max(40).optional(),
    referenceUrl: z
      .string()
      .trim()
      .max(512)
      .refine(isSafeLink, 'Reference URL must be a valid http(s) link.')
      .optional(),
    brief: z.string().trim().min(10, 'Please share a short project brief (min 10 chars).').max(3000),
    source: z.enum(LEAD_SOURCES).default('WEB_FORM'),
    marketingOptIn: z.boolean().default(false),
    privacyAccepted: z.literal(true, {
      errorMap: () => ({ message: 'Please confirm how we may use your contact details.' }),
    }),
    attachmentMediaId: stableIdSchema.optional(),
  })
  .superRefine((data, ctx) => {
    if (data.contactMethod === 'EMAIL') {
      if (!emailCheck.safeParse(data.contactValue).success) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['contactValue'],
          message: 'Please enter a valid email address.',
        });
      }
    } else if (!phoneCheck.safeParse(data.contactValue).success) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['contactValue'],
        message: 'Please enter a valid phone or WhatsApp number.',
      });
    }
  });

export type CreateLeadInput = z.infer<typeof createLeadSchema>;

export const updateLeadSchema = z
  .object({
    expectedVersion: z.number().int().min(1),
    stage: z.enum(LEAD_STAGES).optional(),
    lostReason: z.string().trim().min(3).max(300).optional(),
    ownerUserId: z.string().min(1).nullable().optional(),
    nextAction: z.string().trim().max(240).nullable().optional(),
    nextFollowUpAt: z.string().datetime().nullable().optional(),
    markFirstHumanReply: z.boolean().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.stage === 'LOST' && !data.lostReason) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['lostReason'],
        message: 'A reason is required when marking a lead as Lost.',
      });
    }
  });

export const addNoteSchema = z.object({
  body: z.string().trim().min(1).max(2000),
});

export const addFollowUpSchema = z.object({
  dueAt: z.string().datetime(),
  note: z.string().trim().min(1).max(500),
  ownerUserId: z.string().min(1).optional(),
});

export const scheduleMeetingSchema = z.object({
  meetingAt: z.string().datetime(),
  timezone: z.string().trim().min(2).max(64).default('Asia/Kolkata'),
});

export const outboundEventSchema = z.object({
  eventType: z.enum(['WHATSAPP_CLICK', 'EMAIL_CLICK', 'PHONE_CLICK']),
  pagePath: z.string().trim().min(1).max(200),
  serviceId: stableIdSchema.optional(),
});

export function computePayloadFingerprint(input: CreateLeadInput): string {
  const normalized = JSON.stringify({
    name: input.name.trim(),
    contactMethod: input.contactMethod,
    contactValue: input.contactValue.trim().toLowerCase(),
    serviceId: input.serviceId ?? null,
    company: input.company?.trim() ?? null,
    budgetRange: input.budgetRange?.trim() ?? null,
    targetDate: input.targetDate?.trim() ?? null,
    referenceUrl: input.referenceUrl?.trim() ?? null,
    brief: input.brief.trim(),
    source: input.source,
    marketingOptIn: input.marketingOptIn,
    attachmentMediaId: input.attachmentMediaId ?? null,
  });
  return crypto.createHash('sha256').update(normalized, 'utf8').digest('hex');
}
