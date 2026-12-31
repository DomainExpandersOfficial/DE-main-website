import crypto from 'node:crypto';
import type { SiteContent } from './schema.js';

export interface LegacyPhotoSource {
  key: string;
  mimeType: string;
  bytes: Buffer;
}

export interface MigrationManifestEntry {
  sourceKey: string;
  destinationId: string;
  collection: 'team' | 'projects';
  matchStrategy: 'stable_id' | 'email' | 'project_id' | 'positional_review';
  sha256: string;
  requiresManualReview: boolean;
}

export interface MigrationPlan {
  normalizedContent: SiteContent;
  manifest: MigrationManifestEntry[];
  unresolvedPhotos: string[];
  counts: Record<string, number>;
}

function slugifyId(prefix: string, raw: string, fallbackIdx: number): string {
  const clean = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return clean ? `${prefix}-${clean}` : `${prefix}-${fallbackIdx + 1}`;
}

/**
 * Pure, deterministic, idempotent migration planner (Phase 2F–2G).
 * Assigns stable IDs to legacy records, maps IndexedDB photos by stable ID -> email/project ID ->
 * positional fallback (flagged for manual review), and builds a SHA-256 asset manifest.
 */
export function buildMigrationPlan(input: {
  rawExport: Partial<Record<keyof SiteContent, unknown>>;
  defaults: SiteContent;
  photos: LegacyPhotoSource[];
  existingManifest?: MigrationManifestEntry[];
}): MigrationPlan {
  const pickList = <T extends Record<string, unknown>>(key: keyof SiteContent): T[] => {
    const raw = input.rawExport[key];
    if (Array.isArray(raw)) return raw as T[];
    return (input.defaults[key] as unknown as T[]) ?? [];
  };

  const services = pickList<Record<string, unknown>>('services').map((s, idx) => ({
    ...s,
    id: typeof s.id === 'string' && s.id.trim() ? s.id.trim() : slugifyId('service', String(s.title ?? ''), idx),
  }));
  const projects = pickList<Record<string, unknown>>('projects').map((p, idx) => ({
    ...p,
    id: typeof p.id === 'string' && p.id.trim() ? p.id.trim() : slugifyId('project', String(p.title ?? ''), idx),
  }));
  const pipeline = pickList<Record<string, unknown>>('pipeline').map((p, idx) => ({
    ...p,
    id: typeof p.id === 'string' && p.id.trim() ? p.id.trim() : slugifyId('stage', String(p.phase ?? p.code ?? ''), idx),
  }));
  const team = pickList<Record<string, unknown>>('team').map((m, idx) => ({
    ...m,
    id: typeof m.id === 'string' && m.id.trim() ? m.id.trim() : slugifyId('team', String(m.email ?? m.name ?? ''), idx),
  }));
  const testimonials = pickList<Record<string, unknown>>('testimonials').map((t, idx) => ({
    ...t,
    id: typeof t.id === 'string' && t.id.trim() ? t.id.trim() : slugifyId('rev', String(t.author ?? ''), idx),
  }));
  const faqs = pickList<Record<string, unknown>>('faqs').map((f, idx) => ({
    ...f,
    id: typeof f.id === 'string' && f.id.trim() ? f.id.trim() : slugifyId('faq', String(f.question ?? ''), idx),
  }));
  const advisorKb = pickList<Record<string, unknown>>('advisorKb').map((a, idx) => ({
    ...a,
    id: typeof a.id === 'string' && a.id.trim() ? a.id.trim() : slugifyId('kb', String(a.tag ?? ''), idx),
  }));

  const normalizedContent = {
    services,
    projects,
    pipeline,
    team,
    testimonials,
    faqs,
    advisorKb,
    ...(input.rawExport.settings ? { settings: input.rawExport.settings } : input.defaults.settings ? { settings: input.defaults.settings } : {}),
    ...(input.rawExport.legalDocs ? { legalDocs: input.rawExport.legalDocs } : input.defaults.legalDocs ? { legalDocs: input.defaults.legalDocs } : {}),
  } as SiteContent;

  const existingBySourceKey = new Map(
    (input.existingManifest ?? []).map((entry) => [entry.sourceKey, entry])
  );
  const manifest: MigrationManifestEntry[] = [];
  const unresolvedPhotos: string[] = [];

  for (const photo of input.photos) {
    const sha256 = crypto.createHash('sha256').update(photo.bytes).digest('hex');
    const prior = existingBySourceKey.get(photo.key);
    if (prior && prior.sha256 === sha256) {
      manifest.push(prior);
      continue;
    }

    if (photo.key.startsWith('id:')) {
      const targetId = photo.key.slice(3).trim();
      const hit = team.find((m) => m.id === targetId);
      if (hit) {
        manifest.push({
          sourceKey: photo.key,
          destinationId: String(hit.id),
          collection: 'team',
          matchStrategy: 'stable_id',
          sha256,
          requiresManualReview: false,
        });
        continue;
      }
    }

    if (photo.key.startsWith('email:')) {
      const email = photo.key.slice(6).trim().toLowerCase();
      const hit = team.find((m) => String((m as Record<string, unknown>).email ?? '').trim().toLowerCase() === email);
      if (hit) {
        manifest.push({
          sourceKey: photo.key,
          destinationId: String(hit.id),
          collection: 'team',
          matchStrategy: 'email',
          sha256,
          requiresManualReview: false,
        });
        continue;
      }
    }

    if (photo.key.startsWith('project:')) {
      const projectId = photo.key.slice(8).trim().toLowerCase();
      const hit = projects.find((p) => String(p.id).trim().toLowerCase() === projectId);
      if (hit) {
        manifest.push({
          sourceKey: photo.key,
          destinationId: String(hit.id),
          collection: 'projects',
          matchStrategy: 'project_id',
          sha256,
          requiresManualReview: false,
        });
        continue;
      }
    }

    if (photo.key.startsWith('idx:')) {
      const idx = Number.parseInt(photo.key.slice(4), 10);
      const hit = Number.isInteger(idx) ? team[idx] : undefined;
      if (hit) {
        manifest.push({
          sourceKey: photo.key,
          destinationId: String(hit.id),
          collection: 'team',
          matchStrategy: 'positional_review',
          sha256,
          requiresManualReview: true,
        });
        continue;
      }
    }

    if (photo.key.startsWith('project-idx:')) {
      const idx = Number.parseInt(photo.key.slice(12), 10);
      const hit = Number.isInteger(idx) ? projects[idx] : undefined;
      if (hit) {
        manifest.push({
          sourceKey: photo.key,
          destinationId: String(hit.id),
          collection: 'projects',
          matchStrategy: 'positional_review',
          sha256,
          requiresManualReview: true,
        });
        continue;
      }
    }

    unresolvedPhotos.push(photo.key);
  }

  return {
    normalizedContent,
    manifest,
    unresolvedPhotos,
    counts: {
      services: services.length,
      projects: projects.length,
      pipeline: pipeline.length,
      team: team.length,
      testimonials: testimonials.length,
      faqs: faqs.length,
      advisorKb: advisorKb.length,
      photosMatched: manifest.length,
      photosManualReview: manifest.filter((m) => m.requiresManualReview).length,
      photosUnresolved: unresolvedPhotos.length,
    },
  };
}
