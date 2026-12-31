import type { EmailSendResult, EmailSenderAdapter } from './emailWorker.js';

export interface ResendSenderOptions {
  apiKey: string;
  from: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/**
 * Resend transactional email adapter (Phase 3H).
 * Sends Idempotency-Key on retries and distinguishes retryable (429/5xx/network)
 * from permanent rejections (other 4xx) so the worker never loops endlessly on bad addresses.
 */
export function createResendEmailSender(options: ResendSenderOptions): EmailSenderAdapter {
  const fetchFn = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 10_000;

  return {
    async send(input): Promise<EmailSendResult> {
      try {
        const headers: Record<string, string> = {
          Authorization: `Bearer ${options.apiKey}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        };
        if (input.dedupeKey) {
          headers['Idempotency-Key'] = input.dedupeKey.slice(0, 250);
        }

        const res = await fetchFn('https://api.resend.com/emails', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            from: options.from,
            to: [input.to],
            subject: input.subject,
            text: input.text,
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });

        if (res.ok) {
          const data = (await res.json().catch(() => ({}))) as { id?: string };
          return {
            ok: true,
            providerMessageId: typeof data.id === 'string' ? data.id : 'resend-accepted',
          };
        }

        const errText = await res.text().catch(() => '');
        const retryable = res.status === 429 || res.status >= 500;
        return {
          ok: false,
          retryable,
          reason: `Resend HTTP ${res.status}${errText ? `: ${errText.slice(0, 240)}` : ''}`,
        };
      } catch (err) {
        return {
          ok: false,
          retryable: true,
          reason: err instanceof Error ? err.message.slice(0, 240) : 'Email network error',
        };
      }
    },
  };
}
