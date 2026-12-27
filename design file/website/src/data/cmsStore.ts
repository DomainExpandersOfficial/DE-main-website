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
