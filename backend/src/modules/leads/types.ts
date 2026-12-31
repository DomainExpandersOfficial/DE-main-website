import type { CreateLeadInput } from './schema.js';

export type ContactMethod = 'EMAIL' | 'PHONE' | 'WHATSAPP';
export type LeadStage =
  | 'NEW'
  | 'CONTACTED'
  | 'MEETING_SCHEDULED'
  | 'PROPOSAL_SENT'
  | 'NEGOTIATION'
  | 'WON'
  | 'LOST';
export type LeadSource = 'WEB_FORM' | 'ADVISOR' | 'REFERRAL' | 'DIRECT' | 'OTHER';

export interface LeadRecord {
  id: string;
  reference: string;
  idempotencyKey: string;
  payloadFingerprint: string;
  version: number;
  name: string;
  contactMethod: ContactMethod;
  contactValue: string;
  serviceId: string | null;
  company: string | null;
  budgetRange: string | null;
  targetDate: string | null;
  referenceUrl: string | null;
  brief: string;
  source: LeadSource;
  stage: LeadStage;
  lostReason: string | null;
  ownerUserId: string | null;
  nextAction: string | null;
  nextFollowUpAt: Date | null;
  firstHumanReplyAt: Date | null;
  meetingAt: Date | null;
  meetingTimezone: string | null;
  marketingOptIn: boolean;
  privacyAcceptedAt: Date;
  attachmentMediaId: string | null;
  convertedClientOrgId: string | null;
  convertedProjectBriefId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface LeadJobSummary {
  id: string;
  type: string;
  status: 'PENDING' | 'PROCESSING' | 'SUCCEEDED' | 'FAILED' | 'DEAD';
  attempts: number;
  maxAttempts: number;
  lastError: string | null;
  dedupeKey: string | null;
  availableAt: Date;
  createdAt: Date;
}

export interface LeadMetricsResult {
  cohortTotal: number;
  wonCount: number;
  lostCount: number;
  openCount: number;
  conversionRate: number;
  avgFirstResponseMinutes: number | null;
  bySource: Record<string, number>;
  byService: Record<string, number>;
}

export interface CreateLeadResult {
  status: 'created' | 'replayed' | 'conflict';
  lead: LeadRecord | null;
  reference: string | null;
}

export interface LeadListFilters {
  stage?: LeadStage;
  ownerUserId?: string;
  overdueOnly?: boolean;
  search?: string;
  cursor?: string;
  limit: number;
  restrictToOwnerId?: string;
}

export interface LeadDetailResult {
  lead: LeadRecord;
  notes: { id: string; authorUserId: string; body: string; createdAt: Date }[];
  followUps: { id: string; ownerUserId: string; dueAt: Date; note: string; completedAt: Date | null; createdAt: Date }[];
  events: { id: string; actorUserId: string | null; eventType: string; fromStage: LeadStage | null; toStage: LeadStage | null; metadata: unknown; createdAt: Date }[];
}

export interface LeadsStore {
  createLeadAtomic(input: {
    data: CreateLeadInput;
    idempotencyKey: string;
    payloadFingerprint: string;
  }): Promise<CreateLeadResult>;
  listLeads(filters: LeadListFilters): Promise<{ leads: LeadRecord[]; nextCursor: string | null }>;
  getLeadDetail(id: string): Promise<LeadDetailResult | null>;
  findLeadById(id: string): Promise<LeadRecord | null>;
  updateLead(input: {
    leadId: string;
    expectedVersion: number;
    actorUserId: string;
    stage?: LeadStage;
    lostReason?: string;
    ownerUserId?: string | null;
    nextAction?: string | null;
    nextFollowUpAt?: Date | null;
    markFirstHumanReply?: boolean;
  }): Promise<{ conflict: true; currentVersion: number } | { conflict: false; lead: LeadRecord } | null>;
  addNote(input: { leadId: string; authorUserId: string; body: string }): Promise<{ id: string; body: string; createdAt: Date } | null>;
  addFollowUp(input: { leadId: string; ownerUserId: string; dueAt: Date; note: string }): Promise<{ id: string; dueAt: Date; note: string } | null>;
  scheduleMeeting(input: {
    leadId: string;
    actorUserId: string;
    meetingAt: Date;
    timezone: string;
  }): Promise<LeadRecord | null>;
  convertLeadOnce(input: {
    leadId: string;
    actorUserId: string;
  }): Promise<{
    alreadyConverted: boolean;
    clientOrg: { id: string; name: string; slug: string };
    projectBrief: { id: string; title: string };
    lead: LeadRecord;
  } | null>;
  recordOutboundEvent(input: { eventType: string; pagePath: string; serviceId?: string }): Promise<void>;
  getMetrics(input: { from?: Date; to?: Date }): Promise<LeadMetricsResult>;
  listJobs(statusFilter?: string[]): Promise<LeadJobSummary[]>;
}
