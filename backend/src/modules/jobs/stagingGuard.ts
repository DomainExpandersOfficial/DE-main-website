export const REQUIRED_STAGING_CHECK_IDS = [
  '4.1-api-readiness',
  '4.3-storage',
  '4.4-lead-lifecycle',
  '4.4-worker-email',
] as const;

export type StagingCheckStatus = 'PASS' | 'FAIL' | 'BLOCKED' | 'SKIPPED';

export interface StagingCheckSummary {
  id: string;
  status: StagingCheckStatus;
  optional?: boolean;
}

/**
 * Redacts email local-part before writing diagnostic logs (R5-05).
 */
export function maskEmailForLog(email: string | null | undefined): string {
  if (!email) return 'none';
  const at = email.indexOf('@');
  if (at <= 0) return '***';
  return `***${email.slice(at)}`;
}

/**
 * Validates target environment and recipient approval before any write or email send (R5-05).
 */
export function validateStagingTarget(input: {
  nodeEnv: string;
  allowRealEmail: boolean;
  recipientEmail?: string | null;
  approvedRecipientEmail?: string | null;
}): { ok: true } | { ok: false; reason: string } {
  if (input.nodeEnv === 'production') {
    return { ok: false, reason: 'Refusing to run staging verification against NODE_ENV=production.' };
  }
  if (input.allowRealEmail) {
    const recipient = (input.recipientEmail ?? '').trim().toLowerCase();
    const approved = (input.approvedRecipientEmail ?? '').trim().toLowerCase();
    if (!recipient || !approved) {
      return {
        ok: false,
        reason: 'Real email delivery requires both SALES_INBOX_EMAIL and STAGING_APPROVED_RECIPIENT to be set.',
      };
    }
    if (recipient !== approved) {
      return {
        ok: false,
        reason: 'SALES_INBOX_EMAIL does not match STAGING_APPROVED_RECIPIENT; refusing to send unapproved email.',
      };
    }
  }
  return { ok: true };
}

/**
 * Computes the process exit code strictly (R5-05):
 * - 0 ONLY when every required check is present with status === 'PASS' AND cleanupOk === true.
 * - 1 on any FAIL, any required BLOCKED, any missing required check, or incomplete cleanup.
 * - Optional SKIPPED checks do not cause failure.
 */
export function evaluateStagingExitCode(input: {
  requiredCheckIds: readonly string[];
  checks: StagingCheckSummary[];
  cleanupOk: boolean;
}): { exitCode: 0 | 1; reasons: string[] } {
  const reasons: string[] = [];
  const byId = new Map(input.checks.map((c) => [c.id, c]));

  for (const check of input.checks) {
    if (check.status === 'FAIL') {
      reasons.push(`Check ${check.id} failed.`);
    }
    if (check.status === 'BLOCKED' && !check.optional) {
      reasons.push(`Required check ${check.id} is blocked.`);
    }
  }

  for (const reqId of input.requiredCheckIds) {
    const found = byId.get(reqId);
    if (!found) {
      reasons.push(`Required check ${reqId} is missing.`);
    } else if (found.status !== 'PASS') {
      reasons.push(`Required check ${reqId} ended with status ${found.status}.`);
    }
  }

  if (!input.cleanupOk) {
    reasons.push('Cleanup was incomplete or reported an error.');
  }

  return {
    exitCode: reasons.length === 0 ? 0 : 1,
    reasons: [...new Set(reasons)],
  };
}
