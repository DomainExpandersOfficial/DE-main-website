export type EmailSendResult =
  | { ok: true; providerMessageId: string }
  | { ok: false; retryable: boolean; reason: string };

/**
 * Provider-agnostic transactional email sender (e.g. Resend).
 * Distinguishes retryable outages (5xx/timeout) from permanent rejections (4xx bounce/invalid address).
 */
export interface EmailSenderAdapter {
  send(input: {
    to: string;
    subject: string;
    text: string;
    dedupeKey?: string;
  }): Promise<EmailSendResult>;
}

export interface LeadJobOutcome {
  nextStatus: 'SUCCEEDED' | 'FAILED' | 'DEAD';
  providerMessageId?: string;
  errorMessage?: string;
  retryDelaySeconds?: number;
}

export async function executeEmailJob(input: {
  sender: EmailSenderAdapter;
  to: string;
  subject: string;
  text: string;
  dedupeKey?: string;
  attempts: number;
  maxAttempts: number;
}): Promise<LeadJobOutcome> {
  const result = await input.sender.send({
    to: input.to,
    subject: input.subject,
    text: input.text,
    dedupeKey: input.dedupeKey,
  });

  if (result.ok) {
    return { nextStatus: 'SUCCEEDED', providerMessageId: result.providerMessageId };
  }

  // Stop immediately on permanent rejection (3H).
  if (!result.retryable) {
    return { nextStatus: 'DEAD', errorMessage: result.reason.slice(0, 500) };
  }

  const exhausted = input.attempts >= input.maxAttempts;
  return {
    nextStatus: exhausted ? 'DEAD' : 'FAILED',
    errorMessage: result.reason.slice(0, 500),
    retryDelaySeconds: exhausted ? undefined : Math.min(300, 2 ** input.attempts * 5),
  };
}
