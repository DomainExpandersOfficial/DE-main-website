import type { ServiceItem } from '../types';
import { ApiError, apiRequest } from './api';
import { escapeHtml } from './ui';

interface LeadReceipt {
  reference: string;
  status: string;
  replayed: boolean;
  notificationStatus: string;
}

function createIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `lead-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export interface EnquiryModalHandle {
  updateServices(services: ServiceItem[], whatsappUrl: string): void;
}

/**
 * Mounts a written project enquiry modal keeping direct WhatsApp CTA available (Phase 3A–3C).
 * Reuses the same Idempotency-Key across retries of the same draft; rotates only after success.
 */
export function initEnquiryModal(services: ServiceItem[], whatsappUrl: string): EnquiryModalHandle {
  let idempotencyKey = createIdempotencyKey();

  const overlay = document.createElement('div');
  overlay.id = 'deEnquiryModal';
  overlay.hidden = true;
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-labelledby', 'deEnquiryTitle');
  overlay.style.cssText =
    'position:fixed;inset:0;z-index:1200;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(15,23,19,0.64);backdrop-filter:blur(6px);';

  const serviceOptions = services
    .map((s) => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.title)}</option>`)
    .join('');

  overlay.innerHTML = `
    <div style="width:100%;max-width:560px;max-height:92vh;overflow:auto;background:#fff;color:#1c2a23;border-radius:16px;padding:24px;box-shadow:0 24px 60px rgba(0,0,0,0.28);">
      <div style="display:flex;justify-content:space-between;align-items:start;gap:12px;margin-bottom:12px;">
        <div>
          <p style="margin:0;font-size:11px;letter-spacing:.12em;font-weight:700;color:#2a5f4a;">PROJECT ENQUIRY</p>
          <h2 id="deEnquiryTitle" style="margin:4px 0 0;font-size:22px;">Request a Written Proposal</h2>
        </div>
        <button type="button" data-close-enquiry aria-label="Close enquiry form" style="border:1px solid #d7e2dc;background:#fff;border-radius:8px;padding:6px 10px;cursor:pointer;">✕</button>
      </div>
      <p style="margin:0 0 16px;font-size:13px;line-height:1.5;color:#4a5a52;">
        Prefer instant chat? <a data-enquiry-wa href="${escapeHtml(whatsappUrl)}" target="_blank" rel="noopener noreferrer" style="color:#1b6a4d;font-weight:600;">Continue on WhatsApp ↗</a>
      </p>

      <form id="deEnquiryForm" novalidate style="display:grid;gap:12px;">
        <label style="display:grid;gap:4px;font-size:13px;font-weight:600;">
          Your Name *
          <input name="name" autocomplete="name" required maxlength="120" style="padding:10px 12px;border:1px solid #cfd9d3;border-radius:8px;font:inherit;" />
          <small data-err="name" style="color:#b42318;font-weight:500;" hidden></small>
        </label>

        <div style="display:grid;grid-template-columns:140px 1fr;gap:8px;align-items:start;">
          <label style="display:grid;gap:4px;font-size:13px;font-weight:600;">
            Contact Via *
            <select name="contactMethod" style="padding:10px 8px;border:1px solid #cfd9d3;border-radius:8px;font:inherit;background:#fff;">
              <option value="EMAIL">Email</option>
              <option value="WHATSAPP">WhatsApp</option>
              <option value="PHONE">Phone</option>
            </select>
          </label>
          <label style="display:grid;gap:4px;font-size:13px;font-weight:600;">
            Email or Phone *
            <input name="contactValue" autocomplete="email" required maxlength="254" placeholder="you@company.com" style="padding:10px 12px;border:1px solid #cfd9d3;border-radius:8px;font:inherit;" />
            <small data-err="contactValue" style="color:#b42318;font-weight:500;" hidden></small>
          </label>
        </div>

        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
          <label style="display:grid;gap:4px;font-size:13px;font-weight:600;">
            Service
            <select name="serviceId" style="padding:10px 8px;border:1px solid #cfd9d3;border-radius:8px;font:inherit;background:#fff;">
              <option value="">Select a service</option>
              ${serviceOptions}
            </select>
          </label>
          <label style="display:grid;gap:4px;font-size:13px;font-weight:600;">
            Company (optional)
            <input name="company" autocomplete="organization" maxlength="160" style="padding:10px 12px;border:1px solid #cfd9d3;border-radius:8px;font:inherit;" />
          </label>
        </div>

        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
          <label style="display:grid;gap:4px;font-size:13px;font-weight:600;">
            Budget Range (optional)
            <input name="budgetRange" maxlength="80" placeholder="e.g. ₹1L – ₹3L" style="padding:10px 12px;border:1px solid #cfd9d3;border-radius:8px;font:inherit;" />
          </label>
          <label style="display:grid;gap:4px;font-size:13px;font-weight:600;">
            Target Date (optional)
            <input name="targetDate" maxlength="40" placeholder="e.g. March 2027" style="padding:10px 12px;border:1px solid #cfd9d3;border-radius:8px;font:inherit;" />
          </label>
        </div>

        <label style="display:grid;gap:4px;font-size:13px;font-weight:600;">
          Reference URL (optional)
          <input name="referenceUrl" autocomplete="url" maxlength="512" placeholder="https://" style="padding:10px 12px;border:1px solid #cfd9d3;border-radius:8px;font:inherit;" />
          <small data-err="referenceUrl" style="color:#b42318;font-weight:500;" hidden></small>
        </label>

        <label style="display:grid;gap:4px;font-size:13px;font-weight:600;">
          Project Brief *
          <textarea name="brief" rows="3" required maxlength="3000" placeholder="What are you building and what problem should it solve?" style="padding:10px 12px;border:1px solid #cfd9d3;border-radius:8px;font:inherit;resize:vertical;"></textarea>
          <small data-err="brief" style="color:#b42318;font-weight:500;" hidden></small>
        </label>

        <label style="display:flex;gap:8px;align-items:flex-start;font-size:12px;line-height:1.45;color:#34433b;">
          <input type="checkbox" name="privacyAccepted" required style="margin-top:2px;" />
          <span>Domain Expanders may use these contact details to respond to this enquiry.</span>
        </label>
        <small data-err="privacyAccepted" style="color:#b42318;font-weight:500;margin-top:-6px;" hidden></small>

        <label style="display:flex;gap:8px;align-items:flex-start;font-size:12px;line-height:1.45;color:#526159;">
          <input type="checkbox" name="marketingOptIn" style="margin-top:2px;" />
          <span>Optional: Send me occasional updates and case studies (unsubscribe anytime).</span>
        </label>

        <p id="deEnquiryError" role="alert" style="margin:0;padding:10px 12px;border-radius:8px;background:#fef3f2;color:#b42318;font-size:13px;" hidden></p>
        <div id="deEnquirySuccess" role="status" style="margin:0;padding:12px;border-radius:8px;background:#ecfdf3;color:#067647;font-size:13px;" hidden></div>

        <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:4px;">
          <button type="button" data-close-enquiry class="btn btn-sm admin-btn-outline">Cancel</button>
          <button type="submit" id="deEnquirySubmit" class="btn btn-primary btn-sm">Send Enquiry</button>
        </div>
      </form>
    </div>
  `;

  document.body.appendChild(overlay);
  const form = overlay.querySelector<HTMLFormElement>('#deEnquiryForm')!;
  const errBox = overlay.querySelector<HTMLElement>('#deEnquiryError')!;
  const okBox = overlay.querySelector<HTMLElement>('#deEnquirySuccess')!;
  const submitBtn = overlay.querySelector<HTMLButtonElement>('#deEnquirySubmit')!;

  const clearErrors = () => {
    errBox.hidden = true;
    errBox.textContent = '';
    okBox.hidden = true;
    okBox.textContent = '';
    overlay.querySelectorAll<HTMLElement>('[data-err]').forEach((el) => {
      el.hidden = true;
      el.textContent = '';
    });
  };

  const openModal = () => {
    overlay.hidden = false;
    (form.elements.namedItem('name') as HTMLInputElement | null)?.focus();
  };

  const closeModal = () => {
    overlay.hidden = true;
  };

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay || (e.target as HTMLElement).closest('[data-close-enquiry]')) {
      closeModal();
    }
  });

  document.addEventListener('click', (e) => {
    if ((e.target as HTMLElement | null)?.closest('[data-open-enquiry]')) {
      e.preventDefault();
      openModal();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !overlay.hidden) closeModal();
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearErrors();

    const fd = new FormData(form);
    const body: Record<string, unknown> = {
      name: String(fd.get('name') ?? '').trim(),
      contactMethod: String(fd.get('contactMethod') ?? 'EMAIL'),
      contactValue: String(fd.get('contactValue') ?? '').trim(),
      brief: String(fd.get('brief') ?? '').trim(),
      source: 'WEB_FORM',
      marketingOptIn: fd.get('marketingOptIn') === 'on',
      privacyAccepted: fd.get('privacyAccepted') === 'on',
    };
    const optionalKeys = ['serviceId', 'company', 'budgetRange', 'targetDate', 'referenceUrl'] as const;
    for (const key of optionalKeys) {
      const val = String(fd.get(key) ?? '').trim();
      if (val) body[key] = val;
    }

    const setFieldErr = (field: string, msg: string) => {
      const slot = overlay.querySelector<HTMLElement>(`[data-err="${field}"]`);
      if (slot) {
        slot.textContent = msg;
        slot.hidden = false;
      }
    };

    let hasClientErr = false;
    if (String(body.name).length < 2) {
      setFieldErr('name', 'Please enter your name.');
      hasClientErr = true;
    }
    if (String(body.contactValue).length < 3) {
      setFieldErr('contactValue', 'Please enter your email or phone number.');
      hasClientErr = true;
    }
    if (String(body.brief).length < 10) {
      setFieldErr('brief', 'Please share a short project brief (min 10 chars).');
      hasClientErr = true;
    }
    if (!body.privacyAccepted) {
      setFieldErr('privacyAccepted', 'Please confirm how we may use your contact details.');
      hasClientErr = true;
    }
    if (hasClientErr) {
      errBox.textContent = 'Please check the highlighted fields and try again.';
      errBox.hidden = false;
      return;
    }

    submitBtn.disabled = true;
    const prevText = submitBtn.textContent;
    submitBtn.textContent = 'Sending…';

    try {
      const receipt = await apiRequest<LeadReceipt>('/leads', {
        method: 'POST',
        body,
        idempotencyKey,
        retries: 1,
      });
      okBox.textContent = `Enquiry received! Your reference is ${receipt.reference}.`;
      okBox.hidden = false;
      form.reset();
      // Rotate key ONLY after a confirmed submission so future enquiries create new records.
      idempotencyKey = createIdempotencyKey();
    } catch (error) {
      if (error instanceof ApiError) {
        if (error.fieldErrors) {
          for (const [field, msgs] of Object.entries(error.fieldErrors)) {
            const slot = overlay.querySelector<HTMLElement>(`[data-err="${field}"]`);
            if (slot && msgs.length > 0) {
              slot.textContent = msgs[0];
              slot.hidden = false;
            }
          }
        }
        errBox.textContent = error.message;
      } else {
        errBox.textContent = 'Unable to send your enquiry. Please try again or use WhatsApp.';
      }
      errBox.hidden = false;
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = prevText;
    }
  });

  return {
    /** Refreshes service options without clearing typed fields (A1.11). */
    updateServices(nextServices: ServiceItem[], nextWhatsappUrl: string): void {
      const select = form.elements.namedItem('serviceId') as HTMLSelectElement | null;
      if (select) {
        const previousValue = select.value;
        select.innerHTML =
          `<option value="">Select a service</option>` +
          nextServices
            .map((s) => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.title)}</option>`)
            .join('');
        select.value = nextServices.some((s) => s.id === previousValue) ? previousValue : '';
      }
      const waLink = overlay.querySelector<HTMLAnchorElement>('[data-enquiry-wa]');
      if (waLink) waLink.href = nextWhatsappUrl;
    },
  };
}
