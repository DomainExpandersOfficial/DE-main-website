import { WHATSAPP_BASE } from '../data/siteData';

export function escapeHtml(input: string): string {
  return input
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function waUrl(message: string): string {
  return `${WHATSAPP_BASE}?text=${encodeURIComponent(message)}`;
}

let toastTimer: number | undefined;

export function showToast(text: string): void {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = text;
  el.hidden = false;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    el.hidden = true;
  }, 2400);
}

export async function copyText(value: string, label: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(value);
    showToast(`Copied ${label}: ${value}`);
  } catch {
    showToast(`${label}: ${value}`);
  }
}

export function wireKeyboardTabs(
  container: ParentNode,
  selector: string,
  orientation: 'horizontal' | 'vertical' = 'horizontal'
): void {
  container.addEventListener('keydown', (event) => {
    const e = event as KeyboardEvent;
    const tabs = Array.from(container.querySelectorAll<HTMLButtonElement>(selector));
    const current = tabs.indexOf(document.activeElement as HTMLButtonElement);
    if (current === -1 || tabs.length === 0) return;

    const prevKey = orientation === 'horizontal' ? 'ArrowLeft' : 'ArrowUp';
    const nextKey = orientation === 'horizontal' ? 'ArrowRight' : 'ArrowDown';

    let nextIdx = -1;
    if (e.key === nextKey) nextIdx = (current + 1) % tabs.length;
    else if (e.key === prevKey) nextIdx = (current - 1 + tabs.length) % tabs.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = tabs.length - 1;

    if (nextIdx !== -1) {
      e.preventDefault();
      tabs[nextIdx].focus();
      tabs[nextIdx].click();
    }
  });
}
