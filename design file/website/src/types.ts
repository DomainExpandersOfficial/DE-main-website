export interface ServiceItem {
  id: 'marketing' | 'ai' | 'engineering' | 'saas';
  number: string;
  title: string;
  badge: string;
  tagline: string;
  description: string;
  metrics: string;
  telemetry: string;
  capabilities: string[];
}

export interface ProjectItem {
  id: string;
  number: string;
  title: string;
  url: string;
  external: boolean;
  client: string;
  category: string;
  statShort: string;
  statLabel: string;
  metrics: string;
  description: string;
  tags: string[];
  linkText: string;
  features: string[];
  imageUrl?: string;
}

export interface PipelineStage {
  number: string;
  code: string;
  phase: string;
  title: string;
  cmsTitle: string;
  cmsDesc: string;
  description: string;
  capabilities: string[];
  systemTag: string;
  coord: string;
}

export interface TeamMember {
  name: string;
  initials: string;
  role: string;
  email: string;
  photoUrl?: string;
}

export interface TestimonialItem {
  id: string;
  author: string;
  initials: string;
  company: string;
  rating: number;
  note: string;
}

export interface FaqItem {
  question: string;
  answer: string;
  category: string;
  highlight: string;
}

export interface AdvisorEntry {
  keys: string[];
  tag: string;
  answer: string;
  ctaText: string;
  ctaHref: string;
}

export interface LegalDoc {
  id: 'imprint' | 'security' | 'privacy' | 'vulnerability';
  eyebrow: string;
  title: string;
  summary: string;
  points: string[];
}
