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

export const CMS_STORAGE_KEY = 'de_site_cms_v1';
export const CMS_SNAPSHOT_KEY = 'de_site_cms_snapshot_v1';

export interface PublicSiteResponse extends Partial<CmsState> {
  revision?: string;
  revisionNumber?: number;
}

function normalizeCmsState(parsed: Partial<CmsState>, defaults: CmsState): CmsState {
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

export function loadApprovedSnapshot(): CmsState | null {
  const defaults = getDefaultCmsState();
  try {
    const raw = window.localStorage.getItem(CMS_SNAPSHOT_KEY);
    if (!raw) return null;
    return normalizeCmsState(JSON.parse(raw) as Partial<CmsState>, defaults);
  } catch {
    return null;
  }
}

/**
 * Fetches the active published site from GET /api/v1/site (Phase 2J).
 * On API failure, keeps the last approved snapshot (or defaults) so public pages never blank out.
 */
export async function fetchPublicSiteWithFallback(): Promise<{
  state: CmsState;
  source: 'api' | 'snapshot' | 'local';
  revision?: string;
}> {
  const defaults = getDefaultCmsState();
  try {
    const remote = await apiRequest<PublicSiteResponse>('/site', { timeoutMs: 4000, retries: 1 });
    const next = normalizeCmsState(remote, defaults);
    saveApprovedSnapshot(next, remote.revision);
    return { state: next, source: 'api', revision: remote.revision };
  } catch {
    const snap = loadApprovedSnapshot();
    if (snap) return { state: snap, source: 'snapshot' };
    return { state: loadCmsState(), source: 'local' };
  }
}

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

export function loadCmsState(): CmsState {
  const defaults = getDefaultCmsState();
  try {
    const raw = window.localStorage.getItem(CMS_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<CmsState>;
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
