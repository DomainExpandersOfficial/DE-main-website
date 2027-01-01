import { expect, test, type Page } from '@playwright/test';

const PLACEHOLDER_QR_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120"><rect width="120" height="120" fill="#eee"/></svg>';

const MOCK_USER_A = {
  id: 'user-a',
  email: 'account-a@example.test',
  displayName: 'Account A',
  status: 'ACTIVE',
  mfaEnabled: true,
  roles: ['owner'],
  permissions: ['cms:draft', 'cms:publish', 'leads:read'],
};

const MOCK_USER_B = {
  id: 'user-b',
  email: 'account-b@example.test',
  displayName: 'Account B',
  status: 'ACTIVE',
  mfaEnabled: false,
  roles: ['sales'],
  permissions: ['leads:read', 'leads:write'],
};

const EMPTY_SITE = {
  services: [],
  projects: [],
  pipeline: [],
  team: [],
  testimonials: [],
  faqs: [],
  advisorKb: [],
  updatedAt: '2027-01-01T00:00:00.000Z',
};

async function stubCommonApi(page: Page) {
  await page.route('**/api/v1/**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({}) })
  );
  await page.route('**/api/v1/me', (route) =>
    route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'Sign in required.' } }) })
  );
  await page.route('**/api/v1/admin/site', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        siteKey: 'default',
        activeRevisionId: 'rev-1',
        revision: {
          id: 'rev-1',
          revisionNumber: 1,
          status: 'PUBLISHED',
          updatedAt: EMPTY_SITE.updatedAt,
          content: EMPTY_SITE,
        },
      }),
    })
  );
  await page.route('**/api/v1/admin/leads/metrics', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ cohortTotal: 0, wonCount: 0, lostCount: 0, openCount: 0, conversionRate: 0, avgFirstResponseMinutes: null }) })
  );
  await page.route('**/api/v1/admin/leads/assignees', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ assignees: [] }) })
  );
  await page.route('**/api/v1/admin/leads**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ leads: [], nextCursor: null }) })
  );
  await page.route('**/api/v1/auth/logout', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'signed_out' }) })
  );
}

test('R9-01 Case A: changing, clearing, or pasting email clears MFA setup immediately and submits new account cleanly', async ({ page }) => {
  const verifyCalls: { email?: string; factorId?: string }[] = [];
  const loginCalls: { email?: string; totpCode?: string }[] = [];

  await stubCommonApi(page);
  await page.route('**/api/v1/auth/mfa/enroll', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        factorId: 'fac-synthetic-a',
        qrCode: PLACEHOLDER_QR_SVG,
        secret: 'DUMMYSECRETKEY00',
        uri: 'otpauth://totp/DE:a@example.test?secret=DUMMYSECRETKEY00',
      }),
    })
  );
  await page.route('**/api/v1/auth/mfa/verify', (route) => {
    const body = route.request().postDataJSON() as { email?: string; factorId?: string };
    verifyCalls.push({ email: body.email, factorId: body.factorId });
    return route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: { code: 'BAD_REQUEST', message: 'Unexpected verify call' } }) });
  });
  await page.route('**/api/v1/auth/login', (route) => {
    const body = route.request().postDataJSON() as { email?: string; totpCode?: string };
    loginCalls.push({ email: body.email, totpCode: body.totpCode });
    return route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ user: MOCK_USER_B, expiresAt: '2027-01-02T00:00:00.000Z' }) });
  });

  await page.goto('/admin.html');
  await expect(page.locator('#adminGate')).toBeVisible();

  await page.fill('#gateEmail', 'account-a@example.test');
  await page.fill('#gatePassword', 'fixture-pass-a');
  await page.click('#setupMfaBtn');

  await expect(page.locator('#gateMfaSetupWrap')).toBeVisible();
  await expect(page.locator('#gateTotpWrap')).toBeVisible();
  await expect(page.locator('#gateSubmit')).toHaveText('Verify MFA & Sign In');
  await page.fill('#gateTotp', '112233');

  // Switch email immediately (no blur, no submit).
  await page.fill('#gateEmail', 'account-b@example.test');
  await expect(page.locator('#gateMfaSetupWrap')).toBeHidden();
  await expect(page.locator('#gateTotpWrap')).toBeHidden();
  await expect(page.locator('#gateSubmit')).toHaveText('Sign In');
  await expect(page.locator('#gateTotp')).toHaveValue('');
  await expect(page.locator('#gateMfaSecret')).toHaveText('');
  expect(await page.locator('#gateMfaQr').getAttribute('src')).toBeNull();

  // Repeat with empty email after re-enrolling A, then pasting B's address via change event.
  await page.fill('#gateEmail', 'account-a@example.test');
  await page.click('#setupMfaBtn');
  await expect(page.locator('#gateMfaSetupWrap')).toBeVisible();
  await page.fill('#gateEmail', '');
  await expect(page.locator('#gateMfaSetupWrap')).toBeHidden();
  await expect(page.locator('#gateSubmit')).toHaveText('Sign In');

  await page.fill('#gateEmail', 'account-a@example.test');
  await page.click('#setupMfaBtn');
  await expect(page.locator('#gateMfaSetupWrap')).toBeVisible();
  await page.evaluate(() => {
    const el = document.getElementById('gateEmail') as HTMLInputElement;
    el.value = 'account-b@example.test';
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await expect(page.locator('#gateMfaSetupWrap')).toBeHidden();
  await expect(page.locator('#gateSubmit')).toHaveText('Sign In');

  // Submitting B uses /auth/login with zero verify requests for A.
  await page.fill('#gatePassword', 'fixture-pass-b');
  await page.click('#gateSubmit');
  await expect(page.locator('#adminApp')).toBeVisible();
  expect(verifyCalls.length).toBe(0);
  expect(loginCalls).toEqual([{ email: 'account-b@example.test', totpCode: undefined }]);
});

test('R9-01 Case B: delayed enrollment responses (A->B and A->B->A) are ignored safely', async ({ page }) => {
  await stubCommonApi(page);

  let releaseA!: (fail?: boolean) => void;
  let releaseB!: () => void;
  let enrollCount = 0;

  await page.route('**/api/v1/auth/mfa/enroll', async (route) => {
    const body = route.request().postDataJSON() as { email?: string };
    enrollCount += 1;
    const seq = enrollCount;
    if (body.email === 'account-a@example.test' && seq === 1) {
      const shouldFail = await new Promise<boolean>((resolve) => {
        releaseA = (fail = false) => resolve(fail);
      });
      if (shouldFail) {
        return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'ERR', message: 'Late A error' } }) }).catch(() => undefined);
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ factorId: 'fac-stale-a', qrCode: PLACEHOLDER_QR_SVG, secret: 'STALE_SECRET_A', uri: '' }),
      }).catch(() => undefined);
    }
    if (body.email === 'account-b@example.test') {
      await new Promise<void>((resolve) => { releaseB = resolve; });
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ factorId: 'fac-fresh-b', qrCode: PLACEHOLDER_QR_SVG, secret: 'FRESH_SECRET_B', uri: '' }),
      }).catch(() => undefined);
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ factorId: 'fac-new-a', qrCode: PLACEHOLDER_QR_SVG, secret: 'NEW_SECRET_A', uri: '' }),
    }).catch(() => undefined);
  });

  await page.goto('/admin.html');
  await page.fill('#gateEmail', 'account-a@example.test');
  await page.fill('#gatePassword', 'fixture-pass-a');
  await page.click('#setupMfaBtn');
  await expect(page.locator('#setupMfaBtn')).toHaveText('Starting…');

  // Switch to B while A is in flight -> start B enrollment and resolve B first.
  await page.fill('#gateEmail', 'account-b@example.test');
  await page.fill('#gatePassword', 'fixture-pass-b');
  await page.click('#setupMfaBtn');
  await expect.poll(() => typeof releaseB).toBe('function');
  releaseB();

  await expect(page.locator('#gateMfaSecret')).toHaveText('FRESH_SECRET_B');
  // Now resolve stale A -> MUST NOT overwrite B's panel or button!
  releaseA(false);
  await page.waitForTimeout(100);
  await expect(page.locator('#gateMfaSecret')).toHaveText('FRESH_SECRET_B');
  await expect(page.locator('#gateSubmit')).toHaveText('Verify MFA & Sign In');
});

test('R9-01 Case C: invalid code retry completes on same account; already-enrolled login skips QR panel', async ({ page }) => {
  await stubCommonApi(page);
  let verifyAttempts = 0;

  await page.route('**/api/v1/auth/mfa/enroll', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ factorId: 'fac-retry-a', qrCode: PLACEHOLDER_QR_SVG, secret: 'RETRYSECRETKEY', uri: '' }),
    })
  );
  await page.route('**/api/v1/auth/mfa/verify', (route) => {
    verifyAttempts += 1;
    const body = route.request().postDataJSON() as { totpCode?: string };
    if (body.totpCode !== '654321') {
      return route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'Invalid 6-digit authenticator code.' } }) });
    }
    return route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ user: MOCK_USER_A, expiresAt: '2027-01-02T00:00:00.000Z' }) });
  });
  await page.route('**/api/v1/auth/login', (route) => {
    const body = route.request().postDataJSON() as { totpCode?: string };
    if (!body.totpCode) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ mfaRequired: true, enrolled: true, message: 'Enter your 6-digit code.' }) });
    }
    return route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ user: MOCK_USER_A, expiresAt: '2027-01-02T00:00:00.000Z' }) });
  });

  await page.goto('/admin.html');
  await page.fill('#gateEmail', 'account-a@example.test');
  await page.fill('#gatePassword', 'fixture-pass-a');
  await page.click('#setupMfaBtn');
  await expect(page.locator('#gateMfaSetupWrap')).toBeVisible();

  // Wrong code keeps setup open for retry on same account.
  await page.fill('#gateTotp', '000000');
  await page.click('#gateSubmit');
  await expect(page.locator('#gateError')).toContainText('Invalid 6-digit');
  await expect(page.locator('#gateMfaSetupWrap')).toBeVisible();

  // Valid code completes sign-in and clears setup.
  await page.fill('#gateTotp', '654321');
  await page.click('#gateSubmit');
  await expect(page.locator('#adminApp')).toBeVisible();
  expect(verifyAttempts).toBe(2);

  // Sign out and verify fresh form label + already-enrolled code prompt skips QR panel.
  await page.click('#lockBtn');
  await expect(page.locator('#adminGate')).toBeVisible();
  await expect(page.locator('#gateSubmit')).toHaveText('Sign In');
  await expect(page.locator('#gateMfaSetupWrap')).toBeHidden();

  await page.fill('#gateEmail', 'account-a@example.test');
  await page.fill('#gatePassword', 'fixture-pass-a');
  await page.click('#gateSubmit');
  await expect(page.locator('#gateTotpWrap')).toBeVisible();
  await expect(page.locator('#gateMfaSetupWrap')).toBeHidden();
  await expect(page.locator('#gateSubmit')).toHaveText('Sign In');
});

test('R9-01 Case D: token-mode switch clears setup; mobile viewport and failed enroll recover cleanly', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await stubCommonApi(page);

  let failNext = true;
  await page.route('**/api/v1/auth/mfa/enroll', (route) => {
    if (failNext) {
      failNext = false;
      return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'SERVICE_UNAVAILABLE', message: 'Network hiccup.' } }) });
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ factorId: 'fac-mob', qrCode: PLACEHOLDER_QR_SVG, secret: 'MOBILESECRET', uri: '' }),
    });
  });

  await page.goto('/admin.html');
  await page.fill('#gateEmail', 'account-a@example.test');
  await page.fill('#gatePassword', 'fixture-pass-a');

  // Network failure must re-enable controls cleanly.
  await page.click('#setupMfaBtn');
  await expect(page.locator('#gateError')).toContainText('Network hiccup');
  await expect(page.locator('#setupMfaBtn')).toBeEnabled();
  await expect(page.locator('#setupMfaBtn')).toHaveText('Set up MFA');

  // Successful enroll then switch to token mode and back -> setup completely cleared.
  await page.click('#setupMfaBtn');
  await expect(page.locator('#gateMfaSetupWrap')).toBeVisible();
  await page.click('#toggleAuthModeBtn');
  await expect(page.locator('#gateTokenMode')).toBeVisible();
  await expect(page.locator('#setupMfaBtn')).toBeHidden();
  await page.click('#toggleAuthModeBtn');
  await expect(page.locator('#gateMfaSetupWrap')).toBeHidden();
  await expect(page.locator('#gateTotpWrap')).toBeHidden();
  await expect(page.locator('#gateSubmit')).toHaveText('Sign In');
  await expect(page.locator('#gateEmail')).toBeFocused();
});

test('R10-01 Test 1: ordinary sign-in locks email and mode controls and blocks duplicate submit', async ({ page }) => {
  await stubCommonApi(page);
  let loginCalls = 0;
  let releaseLogin!: () => void;

  await page.route('**/api/v1/auth/login', async (route) => {
    loginCalls += 1;
    await new Promise<void>((resolve) => {
      releaseLogin = resolve;
    });
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        mfaRequired: true,
        enrolled: true,
        message: 'Authenticator code for account A only.',
      }),
    });
  });

  await page.goto('/admin.html');
  await page.fill('#gateEmail', 'account-a@example.test');
  await page.fill('#gatePassword', 'fixture-pass-a');
  await page.click('#gateSubmit');

  await expect.poll(() => loginCalls).toBe(1);
  // While A's /auth/login is pending, email, mode switch, and setup MUST be disabled.
  await expect(page.locator('#gateEmail')).toBeDisabled();
  await expect(page.locator('#toggleAuthModeBtn')).toBeDisabled();
  await expect(page.locator('#setupMfaBtn')).toBeDisabled();
  await expect(page.locator('#gateSubmit')).toBeDisabled();
  await expect(page.locator('#gateSubmit')).toHaveText('Signing in…');

  // Pressing Enter while busy must NOT send a duplicate login request.
  await page.keyboard.press('Enter');
  await page.waitForTimeout(80);
  expect(loginCalls).toBe(1);

  // Release valid challenge for A -> single code field, NO QR panel, prompt matches A.
  releaseLogin();
  await expect(page.locator('#gateTotpWrap')).toBeVisible();
  await expect(page.locator('#gateMfaSetupWrap')).toBeHidden();
  await expect(page.locator('#gateError')).toContainText('Authenticator code for account A only.');
  await expect(page.locator('#gateEmail')).toBeEnabled();
  await expect(page.locator('#toggleAuthModeBtn')).toBeEnabled();
  await expect(page.locator('#gateSubmit')).toHaveText('Sign In');

  // Changing email after challenge arrives clears A's challenge prompt immediately.
  await page.fill('#gateEmail', 'account-b@example.test');
  await expect(page.locator('#gateTotpWrap')).toBeHidden();
  await expect(page.locator('#gateError')).toBeHidden();
});

test('R10-01 Test 2: invalidated in-flight login ignores stale challenge, failure, and recovers on retry', async ({ page }) => {
  await stubCommonApi(page);
  let callNum = 0;
  let releaseFirst!: () => void;

  await page.route('**/api/v1/auth/login', async (route) => {
    callNum += 1;
    const n = callNum;
    if (n === 1) {
      await new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          mfaRequired: true,
          enrolled: true,
          message: 'STALE prompt from attempt 1',
        }),
      }).catch(() => undefined);
    }
    if (n === 2) {
      return route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'Invalid email or password.' } }),
      });
    }
    return route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({ user: MOCK_USER_B, expiresAt: '2027-01-02T00:00:00.000Z' }),
    });
  });

  await page.goto('/admin.html');
  await page.fill('#gateEmail', 'account-a@example.test');
  await page.fill('#gatePassword', 'fixture-pass-a');
  await page.click('#gateSubmit');
  await expect.poll(() => callNum).toBe(1);

  // Force an account change event while attempt 1 is pending (simulates programmatic/autofill reset).
  await page.evaluate(() => {
    const el = document.getElementById('gateEmail') as HTMLInputElement;
    el.value = 'account-b@example.test';
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await expect(page.locator('#gateEmail')).toBeEnabled();
  await expect(page.locator('#gateSubmit')).toBeEnabled();

  // Release stale attempt 1 -> MUST NOT reveal A's challenge prompt!
  releaseFirst();
  await page.waitForTimeout(80);
  await expect(page.locator('#gateTotpWrap')).toBeHidden();
  await expect(page.locator('#gateError')).toBeHidden();

  // Attempt 2 fails with 401 -> controls recover cleanly so user can edit and retry without reloading.
  await page.fill('#gatePassword', 'wrong-pass');
  await page.click('#gateSubmit');
  await expect(page.locator('#gateError')).toContainText('Invalid email or password.');
  await expect(page.locator('#gateEmail')).toBeEnabled();
  await expect(page.locator('#toggleAuthModeBtn')).toBeEnabled();
  await expect(page.locator('#gateSubmit')).toBeEnabled();

  // Attempt 3 succeeds for B.
  await page.fill('#gatePassword', 'fixture-pass-b');
  await page.click('#gateSubmit');
  await expect(page.locator('#adminApp')).toBeVisible();
});
