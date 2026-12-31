const ENDPOINT = '/api/v1/events/outbound';

function sendOutbound(eventType: 'WHATSAPP_CLICK' | 'EMAIL_CLICK' | 'PHONE_CLICK'): void {
  const payload = JSON.stringify({
    eventType,
    pagePath: window.location.pathname || '/',
  });
  try {
    if (typeof navigator.sendBeacon === 'function') {
      const blob = new Blob([payload], { type: 'application/json' });
      if (navigator.sendBeacon(ENDPOINT, blob)) return;
    }
    void fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
      keepalive: true,
    }).catch(() => undefined);
  } catch {
    // Outbound analytics must never interfere with navigation.
  }
}

/**
 * Tracks outbound WhatsApp / email / phone clicks strictly as outbound interest (Phase 3).
 * Never claims visitor identity or a confirmed conversation.
 */
export function initOutboundTracking(): void {
  document.addEventListener('click', (event) => {
    const anchor = (event.target as HTMLElement | null)?.closest<HTMLAnchorElement>('a[href]');
    if (!anchor) return;
    const href = anchor.getAttribute('href') ?? '';
    if (href.includes('wa.me/')) {
      sendOutbound('WHATSAPP_CLICK');
    } else if (href.startsWith('mailto:')) {
      sendOutbound('EMAIL_CLICK');
    } else if (href.startsWith('tel:')) {
      sendOutbound('PHONE_CLICK');
    }
  });
}
