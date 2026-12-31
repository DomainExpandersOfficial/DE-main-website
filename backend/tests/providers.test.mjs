import assert from 'node:assert/strict';
import test from 'node:test';
import { createSupabaseStorageAdapter } from '../dist/modules/content/supabaseStorage.js';
import { createResendEmailSender } from '../dist/modules/leads/resendSender.js';

test('3H: Resend adapter sends Idempotency-Key and classifies transient vs permanent errors', async () => {
  let capturedHeaders = {};
  const okSender = createResendEmailSender({
    apiKey: 're_test_key',
    from: 'Domain Expanders <noreply@de.test>',
    fetchImpl: async (_url, init) => {
      capturedHeaders = init.headers;
      return new Response(JSON.stringify({ id: 'msg_123' }), { status: 200 });
    },
  });
  const ok = await okSender.send({
    to: 'visitor@example.com',
    subject: 'Enquiry received',
    text: 'Ref DE-1042',
    dedupeKey: 'lead-client-receipt:123',
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.providerMessageId, 'msg_123');
  assert.equal(capturedHeaders['Idempotency-Key'], 'lead-client-receipt:123');

  const retrySender = createResendEmailSender({
    apiKey: 're_test_key',
    from: 'noreply@de.test',
    fetchImpl: async () => new Response('rate limit', { status: 429 }),
  });
  const retryRes = await retrySender.send({ to: 'a@b.com', subject: 's', text: 't' });
  assert.equal(retryRes.ok, false);
  assert.equal(retryRes.retryable, true);

  const permSender = createResendEmailSender({
    apiKey: 're_test_key',
    from: 'noreply@de.test',
    fetchImpl: async () => new Response('invalid recipient', { status: 422 }),
  });
  const permRes = await permSender.send({ to: 'bad@invalid', subject: 's', text: 't' });
  assert.equal(permRes.ok, false);
  assert.equal(permRes.retryable, false);

  const netSender = createResendEmailSender({
    apiKey: 're_test_key',
    from: 'noreply@de.test',
    fetchImpl: async () => { throw new Error('network down'); },
  });
  const netRes = await netSender.send({ to: 'a@b.com', subject: 's', text: 't' });
  assert.equal(netRes.ok, false);
  assert.equal(netRes.retryable, true);
});

test('2I: Supabase Storage adapter isolates public/private buckets and signs URLs', async () => {
  const calls = [];
  const adapter = createSupabaseStorageAdapter({
    supabaseUrl: 'https://demo.supabase.co',
    serviceRoleKey: 'sb_secret_test_key',
    publicBucket: 'de-public',
    privateBucket: 'de-private',
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), method: init?.method });
      if (String(url).includes('/object/upload/sign/')) {
        return new Response(JSON.stringify({ url: '/object/upload/sign/de-public/public/a.png?token=abc' }), { status: 200 });
      }
      if (String(url).includes('/object/authenticated/de-private/missing.pdf')) {
        return new Response('not found', { status: 404 });
      }
      if (String(url).includes('/object/authenticated/')) {
        return new Response(Buffer.from('PNGDATA'), { status: 200 });
      }
      if (String(url).includes('/object/sign/de-private/')) {
        return new Response(JSON.stringify({ signedURL: '/object/sign/de-private/private/doc.pdf?token=xyz' }), { status: 200 });
      }
      return new Response('unexpected', { status: 500 });
    },
  });

  const up = await adapter.createPresignedUpload({
    storageKey: 'public/a.png',
    visibility: 'PUBLIC',
    mimeType: 'image/png',
    sizeBytes: 100,
  });
  assert.equal(up.uploadUrl, 'https://demo.supabase.co/storage/v1/object/upload/sign/de-public/public/a.png?token=abc');
  assert.equal(up.method, 'PUT');

  assert.equal(adapter.getPublicUrl('public/a.png'), 'https://demo.supabase.co/storage/v1/object/public/de-public/public/a.png');

  const missing = await adapter.readObjectForInspection({ storageKey: 'missing.pdf', visibility: 'PRIVATE' });
  assert.equal(missing, null);

  const obj = await adapter.readObjectForInspection({ storageKey: 'public/a.png', visibility: 'PUBLIC' });
  assert.equal(obj.sizeBytes, 7);

  const signed = await adapter.createSignedReadUrl({ storageKey: 'private/doc.pdf', visibility: 'PRIVATE', ttlSeconds: 300 });
  assert.equal(signed.url, 'https://demo.supabase.co/storage/v1/object/sign/de-private/private/doc.pdf?token=xyz');
  assert.ok(calls.length === 4);
});
