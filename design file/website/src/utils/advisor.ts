import { CONTACT } from '../data/siteData';
import type { AdvisorEntry, TestimonialItem } from '../types';
import { waUrl } from './ui';

export interface AdvisorReply {
  tag: string;
  answer: string;
  ctaText: string;
  ctaHref: string;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Matches whole words or exact phrases using non-alphanumeric boundaries
 * so short keywords like "ai" do not accidentally match inside "email".
 */
export function matchesKeyword(queryText: string, keyword: string): boolean {
  const k = keyword.trim().toLowerCase();
  if (!k) return false;
  const pattern = new RegExp(`(^|[^a-z0-9])${escapeRegExp(k)}([^a-z0-9]|$)`, 'i');
  return pattern.test(queryText);
}

/**
 * Pure, side-effect-free lookup for Project Advisor responses.
 */
export function findAdvisorReply(query: string, kb: AdvisorEntry[]): AdvisorReply {
  const q = query.trim().toLowerCase();
  const match = kb.find((item) => item.keys.some((k) => matchesKeyword(q, k)));
  if (match) {
    return {
      tag: match.tag,
      answer: match.answer,
      ctaText: match.ctaText,
      ctaHref: match.ctaHref,
    };
  }
  return {
    tag: 'DIRECT ADVISORY',
    answer: `We engineer tailored ERPs, autonomous AI agent workflows, marketing engines, and multi-tenant SaaS platforms (typically delivered in 4–6 weeks). Reach our core pod directly on WhatsApp (${CONTACT.phoneDisplay}) or ${CONTACT.email} for a custom architecture breakdown.`,
    ctaText: 'Message our core pod ↗',
    ctaHref: waUrl(`Hi Domain Expanders! Question: ${query}`),
  };
}

/**
 * Computes clamped rating summary without side effects.
 */
export function computeRatingSummary(reviews: TestimonialItem[]): {
  count: number;
  average: number;
  ratings: number[];
} {
  if (reviews.length === 0) {
    return { count: 0, average: 0, ratings: [] };
  }
  const ratings = reviews.map((r) => Math.max(1, Math.min(5, Number(r.rating) || 0)));
  const total = ratings.reduce((sum, n) => sum + n, 0);
  return {
    count: reviews.length,
    average: total / reviews.length,
    ratings,
  };
}
