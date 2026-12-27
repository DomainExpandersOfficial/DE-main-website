# DESIGN-CISCO.md — Infrastructure-Grade Enterprise Design Direction & Rulebook

> **Source Reference:** [cisco.com](https://www.cisco.com) & Cisco **Momentum Design System**  
> **Collection Note:** Direct automated fetch of `cisco.com` returned `403 Forbidden`, so this specification is grounded in Cisco's public **brand guidelines**, **Momentum Design System** token architecture, and documented `cisco.com` enterprise design patterns.  
> **Approach:** Capture the **best of the best** of Cisco's visual DNA — surgical precision, layered dark/light confidence, single-accent discipline, crisp geometric typography, and modular enterprise clarity — elevated into an accessible, token-driven modern design system.

---

## 1. Brand Essence & Design Direction

### Aesthetic Position: **"Infrastructure-Grade Precision"**
Cisco designs for mission-critical global systems (networking, security, AI infrastructure, cloud). Its visual language avoids playful startup gimmicks and noisy gradients, relying instead on **cinematic restraint, geometric discipline, and one razor-sharp trust color**.

- **Primary Feeling:** Authoritative, resilient, precise, global, engineered.
- **Visual Metaphor:** Precision optical hardware & illuminated network topology.
- **Key Differentiators We Keep ("Best of the Best"):**
  1. **Layered dark surfaces (never pure flat `#000000`)** — deep navy-charcoal bands (`#07111F`, `#121821`, `#1E242B`) alternated strategically with crisp `#FFFFFF` reading zones.
  2. **Single-accent discipline** — **Cisco Blue `#049FD9`** is used *surgically* (primary actions, active tabs, key indicators, data highlights), never dumped as loud wallpaper.
  3. **Restrained geometric sans typography** — tight, confident headlines backed by ultra-legible screen UI text.
  4. **Crisp architectural modularity** — balanced 3- and 4-column grids, hairline `1px` borders, subtle `8px`–`12px` card radii, and clean inline arrow links.
  5. **Translucent / dark-glass floating header** balancing deep enterprise mega-menus without feeling bloated.
  6. **Interactive solution discovery** — tabbed product/solution pickers that keep dense enterprise catalogs effortless to scan.

### What We Upgrade ("Best of the Best" Polish)
| Common Enterprise Weakness | Elevated Rule |
| --- | --- |
| Dense mega-menus overwhelming first-time visitors | Max **6 top-level groups** + right-aligned Search/Sign-in/Primary CTA; progressive disclosure inside clean structured columns. |
| Pure cyan `#049FD9` on white failing AA contrast for small text | Use **`#049FD9`** strictly for large accents/icons/dark-surface fills; use **`#006B99` / `#004BAF`** for small text links & light-surface primary buttons with white text. |
| Heavy multi-tier stock photography clashing across cards | Unify card visuals around cool dark-graded architectural/system imagery, clean isometric diagrams, or pure typographic metric cards. |
| Rigid legacy font-loading fallbacks (`Arial`) | Pair `CiscoSans` (where licensed) with **`Plus Jakarta Sans` / `Inter`** as crisp geometric open-source equivalents. |

---

## 2. Color System & Design Tokens

| Token | Value | Role | Usage Rule |
| --- | --- | --- | --- |
| `--surface-void` | `#07111F` | Hero / Deep Canvas | Cinematic dark hero, global flagship banners |
| `--surface-dark` | `#121A24` | Dark Band / Footer | Alternate dark sections, footer, feature showcases |
| `--surface-card-dark` | `#1B2430` | Elevated Dark Card | Cards & modals on dark surfaces (`1px` border `#2D3A4A`) |
| `--surface-light` | `#FFFFFF` | Light Reading Band | High-density specs, case studies, documentation bands |
| `--surface-mist` | `#F4F6F9` | Subtle Light Band | Tabbed solution pickers, light alternating rows |
| `--accent-cisco` | `#049FD9` | Signature Brand Blue | Logo mark, dark-surface primary CTA, active tab lines, focus rings |
| `--accent-cisco-strong` | `#006B99` | AA Light-Surface Blue | Small text links & primary buttons with `#FFFFFF` text on light backgrounds |
| `--accent-deep-blue` | `#004BAF` | Hover / Deep Anchor | Button hover states, structural depth gradients |
| `--accent-sky-tint` | `#C4D6ED` | Soft Highlight | Subtle light-mode active pills, selected data series |
| `--text-on-dark` | `#FFFFFF` | Dark-Surface Heading | Primary headlines on `#07111F` / `#121A24` |
| `--text-on-dark-muted` | `#A9B4C2` | Dark-Surface Body/Meta | Secondary text on dark (passes AA contrast) |
| `--text-on-light` | `#141920` | Light-Surface Heading | Crisp primary ink on `#FFFFFF` / `#F4F6F9` |
| `--text-on-light-muted` | `#525C68` | Light-Surface Body/Meta | Supporting descriptions and labels |
| `--border-dark` | `#2D3A4A` | Dark Hairline | Card outlines and dividers on dark surfaces |
| `--border-light` | `#DCE2E9` | Light Hairline | Card outlines and table borders on light surfaces |

### CSS Custom Properties Baseline
```css
:root {
  --bg-void: #07111f;
  --bg-dark: #121a24;
  --bg-card-dark: #1b2430;
  --bg-light: #ffffff;
  --bg-mist: #f4f6f9;

  --cisco-blue: #049fd9;
  --cisco-blue-aa: #006b99;
  --cisco-blue-deep: #004baf;
  --cisco-sky-tint: #c4d6ed;

  --ink-dark-primary: #ffffff;
  --ink-dark-muted: #a9b4c2;
  --ink-light-primary: #141920;
  --ink-light-muted: #525c68;

  --border-dark: #2d3a4a;
  --border-light: #dce2e9;

  --radius-sm: 6px;
  --radius-md: 10px;
  --radius-lg: 14px;
  --radius-pill: 9999px;

  --shadow-card-light: 0 4px 20px rgba(7, 17, 31, 0.06);
  --shadow-card-dark: 0 8px 32px rgba(0, 0, 0, 0.32);

  --container-max: 1280px;
}
```

---

## 3. Typography System

- **Primary Stack:** `"CiscoSans", "Plus Jakarta Sans", "Inter", system-ui, -apple-system, sans-serif`
- **Monospace (Technical Specs / Code / CLI / Metrics):** `"JetBrains Mono", "SFMono-Regular", ui-monospace, monospace`
- **Scale & Hierarchy:**

| Role | Desktop | Mobile | Weight | Line Height | Tracking |
| --- | --- | --- | --- | --- | --- |
| **Display Hero (H1)** | `56px–64px` | `36px–40px` | `600` or `500` | `1.06` | `-0.025em` |
| **Section Title (H2)** | `36px–42px` | `28px–30px` | `600` | `1.18` | `-0.02em` |
| **Card Title (H3)** | `20px–22px` | `19px` | `600` | `1.30` | `-0.01em` |
| **Eyebrow / Category** | `12px–13px` | `12px` | `600` | `1.20` | `0.06em` (uppercase) |
| **Body Lead** | `18px–20px` | `16px` | `400` | `1.55` | `0` |
| **Body Default** | `16px` | `15px` | `400` | `1.60` | `0` |
| **Button / Tab / Nav** | `14px–15px` | `14px` | `600` | `1.20` | `0.01em` |

---

## 4. Layout, Grid & Section Architecture

### Grid & Spacing
- **Max Container Width:** `1280px` (`24px` mobile · `32px` tablet · `48px` desktop gutters).
- **Grid:** `12-column` grid with `24px` gutters.
- **Section Vertical Padding:** `64px` mobile · `96px–112px` desktop.
- **Rhythm Rule:** Alternate heavy dark atmospheric zones with crisp, breathable light zones so enterprise pages stay energizing, never exhausting.

### Signature Homepage Blueprint
1. **Sticky Dark/Translucent Glass Header (`68px–72px`):** Bridge logo left · 5–6 concise mega-menu triggers (`Products`, `Solutions`, `Services`, `Support`, `Learn`, `Partners`) · Search, Account, and subtle Primary CTA right.
2. **Full-Width Dark Cinematic Hero:** `#07111F` base with subtle radial/grid network glow · Short, high-confidence headline · 1–2 line outcome statement · Primary Cisco Blue pill/rounded button + Secondary ghost outline button.
3. **3–4 Column Featured Innovation Cards:** Clean `#1B2430` dark cards or crisp `#FFFFFF` cards highlighting flagship announcements, events, and launches with crisp category eyebrows + directional arrow links (`Learn more →`).
4. **Tabbed Solutions & Products Finder:** Interactive horizontal tabs (`Networking`, `Security`, `AI Infrastructure`, `Collaboration`, `Observability`) with crisp `#049FD9` active bottom bar.
5. **High-Contrast Editorial Split Band:** Alternating light/dark 50/50 showcases featuring architectural product visuals, quantified resilience metrics (`tabular-nums`), and focused CTAs.
6. **Customer Proof & Industry Case Studies:** Uniform-height monochrome partner logos + 3-column outcome-led story cards.
7. **Enterprise Resources & Insights Grid:** Whitepapers, webinars, architecture guides in clean scannable rows.
8. **Global Multi-Column Dark Footer:** `#07111F` surface · 4–5 structured sitemap columns · Social/Region switcher · Legal, Privacy, Accessibility, and Compliance bar.

---

## 5. Component Specifications

- **Buttons:** Clean `6px–8px` technical radius or crisp `9999px` pill *(choose one consistently per project — default Momentum-style pill for CTAs)*.
  - *Primary (on dark):* `#049FD9` fill, `#07111F` or bold high-contrast `#FFFFFF` check (prefer `#006B99` if `#FFFFFF` small text is required).
  - *Primary (on light):* `#006B99` fill, `#FFFFFF` text → Hover `#004BAF`.
  - *Secondary:* `1.5px` solid border matching ink (`#FFFFFF` on dark / `#141920` on light), transparent fill.
  - *Text Link:* Crisp chevron/arrow (`→`) that shifts `translateX(4px)` on hover.
- **Cards:** `10px–12px` radius · `1px` crisp border (`--border-dark` or `--border-light`) · Zero muddy shadows · Subtle border brightening (`#049FD9` at `40%` opacity) on interactive hover.
- **Tabs & Filter Controls:** Minimalist underline tabs (no chunky boxed buttons) with crisp `2px` `#049FD9` active indicator.
- **Data Metrics:** Always use `font-variant-numeric: tabular-nums` so numbers align cleanly in grids and dashboards.

---

## 6. Imagery, Iconography & Motion

- **Imagery:** Precision hardware, modern network topology visuals, clean global infrastructure, and authentic enterprise engineering teams. Avoid cheesy neon matrix lines or cliché sci-fi holograms.
- **Iconography:** Crisp geometric `1.5px–2px` stroke monoline icons (Lucide / Momentum-style) — uniform grid sizing (`20px`, `24px`, `32px`).
- **Motion:** **Engineered & crisp, never bouncy.**
  - Transitions: `150ms–200ms cubic-bezier(0.2, 0, 0, 1)`.
  - Micro-interactions: subtle border tint shift, `4px` arrow nudge, smooth tab indicator slide.
  - Respect `prefers-reduced-motion: reduce`.

---

## 7. Non-Negotiable Rules to Follow (DO / DON'T)

### ALWAYS DO
1. **Treat Cisco Blue (`#049FD9`) as a scalpel, not paint** — reserve it for focal actions, active states, and key data highlights.
2. **Use layered dark navy-charcoal (`#07111F` / `#121A24` / `#1B2430`)** instead of flat `#000000` black.
3. **Alternate dark flagship bands with crisp light reading bands** for effortless visual pacing.
4. **Enforce `1px` structural hairline borders** on cards to convey engineering precision.
5. **Keep hero copy outcome-driven and executive** — concise headline, clear metric/value, 2 actions max.
6. **Use `tabular-nums`** for all KPIs, latency figures, uptime stats, and pricing tables.
7. **Ensure keyboard focus rings (`2px solid #049FD9` with `2px` offset)** are unmistakably visible on dark and light surfaces.

### NEVER DO
1. **Never flood the whole page with bright blue backgrounds** — it destroys contrast and feels dated.
2. **Never use bouncy/springy/playful animations** or neon rainbow gradients.
3. **Never place small `#FFFFFF` text directly on bright `#049FD9` without verifying AA contrast** (use `#006B99` / `#004BAF` on light surfaces).
4. **Never stack multiple competing primary buttons** in the same card or hero block.
5. **Never mix sharp `0px` cards, rounded `12px` cards, and `28px` bubbly cards** on the same screen.
6. **Never overload cards with more than 4 data elements** (eyebrow + headline + short summary + 1 link).

---

## 8. Quick QA Checklist
- [ ] Single crisp `<h1>` with tight negative tracking (`-0.02em` to `-0.025em`).
- [ ] Every dark surface uses layered `#07111F`–`#1B2430` tones (no flat `#000000`).
- [ ] All small text & button labels pass WCAG AA contrast (`≥ 4.5:1`).
- [ ] Cards use uniform `10px–12px` radius + `1px` hairline borders.
- [ ] Tabbed modules have smooth `#049FD9` active indicator and keyboard arrow support.
- [ ] Responsive collapse cleanly stacks grids at `1024px`, `768px`, and `375px` with zero horizontal overflow.
- [ ] Visible focus-visible outlines and `prefers-reduced-motion` support verified.
