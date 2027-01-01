import {
  ADVISOR_KB,
  FAQS,
  PIPELINE_STAGES,
  PROJECTS,
  SERVICES,
  TEAM,
  TESTIMONIALS,
} from './siteData';
import type {
  AdvisorEntry,
  FaqItem,
  PipelineStage,
  ProjectItem,
  ServiceItem,
  TeamMember,
  TestimonialItem,
} from '../types';
import { apiRequest } from '../utils/api';

export interface CmsState {
  services: ServiceItem[];
  projects: ProjectItem[];
  pipeline: PipelineStage[];
  team: TeamMember[];
  testimonials: TestimonialItem[];
  faqs: FaqItem[];
  advisorKb: AdvisorEntry[];
  updatedAt: string;
}

export interface PublicSiteApiResponse {
  revision: string;
  revisionNumber: number;
  updatedAt: string;
  services?: ServiceItem[];
  projects?: ProjectItem[];
  pipeline?: PipelineStage[];
  team?: TeamMember[];
  testimonials?: TestimonialItem[];
  faqs?: FaqItem[];
  advisorKb?: AdvisorEntry[];
}

export interface AdminSiteApiResponse {
  siteKey: string;
  activeRevisionId: string | null;
  draftRevisionId: string | null;
  revision: {
    id: string;
    revisionNumber: number;
    status: 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';
    parentRevisionId: string | null;
    changeSummary: string | null;
    updatedAt: string;
    content: Partial<CmsState>;
  } | null;
}

export const CMS_STORAGE_KEY = 'de_site_cms_v1';
export const CMS_SNAPSHOT_KEY = 'de_site_cms_snapshot_v1';

export function getDefaultCmsState(): CmsState {
  return {
    services: structuredClone(SERVICES),
    projects: structuredClone(PROJECTS),
    pipeline: structuredClone(PIPELINE_STAGES),
    team: structuredClone(TEAM),
    testimonials: structuredClone(TESTIMONIALS),
    faqs: structuredClone(FAQS),
    advisorKb: structuredClone(ADVISOR_KB),
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Preserves valid empty arrays ([]) strictly — only falls back to defaults
 * when a collection property is missing or not an array (A1.10).
 */
export function parseCmsContent(
  parsed: Partial<CmsState>,
  defaults: CmsState = getDefaultCmsState()
): CmsState {
  return {
    services: Array.isArray(parsed.services) ? parsed.services : defaults.services,
    projects: Array.isArray(parsed.projects) ? parsed.projects : defaults.projects,
    pipeline: Array.isArray(parsed.pipeline) ? parsed.pipeline : defaults.pipeline,
    team: Array.isArray(parsed.team) ? parsed.team : defaults.team,
    testimonials: Array.isArray(parsed.testimonials) ? parsed.testimonials : defaults.testimonials,
    faqs: Array.isArray(parsed.faqs) ? parsed.faqs : defaults.faqs,
    advisorKb: Array.isArray(parsed.advisorKb) ? parsed.advisorKb : defaults.advisorKb,
    updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : defaults.updatedAt,
  };
}

export function loadCmsState(): CmsState {
  const defaults = getDefaultCmsState();
  try {
    const raw = window.localStorage.getItem(CMS_STORAGE_KEY);
    if (!raw) return defaults;
    return parseCmsContent(JSON.parse(raw) as Partial<CmsState>, defaults);
  } catch {
    return defaults;
  }
}

export function saveCmsState(state: CmsState): CmsState {
  const next: CmsState = { ...state, updatedAt: new Date().toISOString() };
  window.localStorage.setItem(CMS_STORAGE_KEY, JSON.stringify(next));
  return next;
}

export function resetCmsState(): CmsState {
  window.localStorage.removeItem(CMS_STORAGE_KEY);
  return getDefaultCmsState();
}

export function saveApprovedSnapshot(state: CmsState, revisionId?: string): void {
  try {
    window.localStorage.setItem(
      CMS_SNAPSHOT_KEY,
      JSON.stringify({ ...state, ...(revisionId ? { revision: revisionId } : {}) })
    );
  } catch {
    // Storage quota failures must never break public rendering.
  }
}

export function loadApprovedSnapshot(): { state: CmsState; revision: string | null } | null {
  try {
    const raw = window.localStorage.getItem(CMS_SNAPSHOT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CmsState> & { revision?: unknown };
    return {
      state: parseCmsContent(parsed),
      revision: typeof parsed.revision === 'string' ? parsed.revision : null,
    };
  } catch {
    return null;
  }
}

/**
 * Public startup order (A1.10): last approved snapshot first, else bundled defaults.
 * NEVER reads local editor drafts (de_site_cms_v1) on public pages.
 */
export function loadInitialPublicSite(): {
  state: CmsState;
  source: 'snapshot' | 'default';
  revision: string | null;
} {
  const snap = loadApprovedSnapshot();
  if (snap) return { state: snap.state, source: 'snapshot', revision: snap.revision };
  return { state: getDefaultCmsState(), source: 'default', revision: null };
}

/**
 * Separate parser for public GET /api/v1/site (A1.1, A1.10).
 * Keeps valid empty arrays intact and never substitutes editor drafts on failure.
 */
export async function fetchPublicSiteWithFallback(): Promise<{
  state: CmsState;
  source: 'api' | 'snapshot' | 'default';
  revision: string | null;
}> {
  try {
    const remote = await apiRequest<PublicSiteApiResponse>('/site', { timeoutMs: 4000, retries: 1 });
    const next = parseCmsContent(remote);
    const revId = typeof remote.revision === 'string' ? remote.revision : null;
    saveApprovedSnapshot(next, revId ?? undefined);
    return { state: next, source: 'api', revision: revId };
  } catch {
    const snap = loadApprovedSnapshot();
    if (snap) return { state: snap.state, source: 'snapshot', revision: snap.revision };
    return { state: getDefaultCmsState(), source: 'default', revision: null };
  }
}

/**
 * Separate parser for staff GET /api/v1/admin/site (A1.1).
 * Throws on failure/timeout so the editor NEVER replaces failed responses with editable defaults.
 */
export async function fetchAdminDraftSite(): Promise<{
  siteKey: string;
  activeRevisionId: string | null;
  draftRevisionId: string | null;
  revisionId: string | null;
  revisionNumber: number | null;
  revisionStatus: 'DRAFT' | 'PUBLISHED' | 'ARCHIVED' | null;
  content: CmsState | null;
}> {
  const res = await apiRequest<AdminSiteApiResponse>('/admin/site', { timeoutMs: 8000 });
  return {
    siteKey: res.siteKey,
    activeRevisionId: res.activeRevisionId ?? null,
    draftRevisionId: res.draftRevisionId ?? null,
    revisionId: res.revision?.id ?? null,
    revisionNumber: res.revision?.revisionNumber ?? null,
    revisionStatus: res.revision?.status ?? null,
    content: res.revision ? parseCmsContent({ ...res.revision.content, updatedAt: res.revision.updatedAt }) : null,
  };
}
