# DESIGN.md — IT Recruitment Design Direction & Rulebook

> **Source Reference:** [ashdowngroup.com/it-recruitment](https://www.ashdowngroup.com/it-recruitment)  
> **Approach:** Extract the **best-of-the-best** DNA from Ashdown Group's IT Recruitment experience (its calm editorial authority, alternating cadence, circular stat storytelling, dual-audience navigation, pill CTAs, and distinctive cool-pastel-meets-charcoal palette) and **elevate** it into a cohesive, accessible, token-driven modern design system.

---

## 1. Brand Essence & Design Direction

### Aesthetic Position: **"Warm Technical Authority"**
Most IT recruitment sites fall into two clichés: cold dark-navy corporate templates or noisy neon SaaS startups. Ashdown Group's standout differentiator is **human, light-filled editorial confidence**:

- **Primary Feeling:** Trustworthy, calm, specialist, approachable, and decisive.
- **Visual Metaphor:** Precision editorial publication meets modern talent marketplace.
- **Key Differentiators We Keep ("Best of the Best"):**
  1. **Airy alternating band rhythm** — light white, soft neutral (`#F4F4F4`), subtle mint tint (`#F3FAF8`), deep charcoal (`#2B3036` / `#4A4A4A`), and controlled sky-blue/mint accent bands.
  2. **Refined light display headlines (`300`–`400` weight)** contrasted against crisp **semi-bold (`600`) subheads and labels** — confident without shouting.
  3. **Dual-audience clarity from frame one** — distinct, frictionless paths for **Employers** (*Register a Vacancy / Hire Talent*) and **Candidates** (*Search IT Jobs / Upload CV*).
  4. **Signature circular stat badges** overlapping editorial case-study photography to anchor trust metrics visually.
  5. **Generous pill CTAs** with crisp fill-to-outline hover inversions.
  6. **Modular 2-column alternating splits** with bespoke flat/line SVG illustrations (never cluttered stock collages).
  7. **Progressive proof stack** — Specialisms → Value Pillars → Industry Accreditations/FAQs → Client Logos → Case Study Slider → Transparent Fees → Live Jobs Feed → Bespoke Benchmarking CTA.

### What We Upgrade (Fixing Source Weaknesses)
| Source Issue Found | Elevated Rule ("Best of the Best") |
| --- | --- |
| Sky blue `#80D8FF` & mint `#8AD2C3` used directly with white text (fails WCAG AA) | Use **accessible dark ink `#1C242B`** on pastel accents, or deepen interactive fills to **`#0B7A9E` / `#1E7F6E`** when paired with white text. |
| Multiple competing pastels (coral, mint, sky, periwinkle) mixed inconsistently | **One hero sector accent (IT Cyan/Sky)** + **one supporting brand accent (Mint/Teal)** per page; reserve coral/periwinkle strictly for other sector verticals. |
| Heavy stacked inline drop-shadows (`0 4px 8px rgba(0,0,0,0.2)`) | Replace with **whisper-light modern elevation** + hairline `1px` borders. |
| Inline CSS overrides & inconsistent gray buttons (`#757575`, `#D8D8D8`) | **Zero inline overrides.** Strict 3-tier button hierarchy powered by design tokens. |
| Legacy `Open Sans` weight `300` rendering thin at small sizes | Use **`Plus Jakarta Sans` or `Inter`** (or keep `Open Sans` strictly with `400+` for small sizes and `300` only ≥ `36px`). |

---

## 2. Color System & Design Tokens

### Extracted Core Palette (Faithful + Accessibility-Elevated)

| Token | Value | Role | Usage Rule |
| --- | --- | --- | --- |
| `--color-surface-white` | `#FFFFFF` | Primary Canvas | Main reading sections, cards, sticky header |
| `--color-surface-soft` | `#F4F4F4` | Alternating Band | Alternating splits, job listing row bands, sub-footer |
| `--color-surface-mint-tint` | `#F3FAF8` | Highlight Tint | Insights callouts, FAQ/Salary Guide feature bands |
| `--color-surface-ink` | `#4A4A4A` | Dark Feature Band | High-emphasis CTA banners, logo strip contrast bands *(upgrade to `#2B3036` for sharper modern contrast)* |
| `--color-ink-primary` | `#2B3036` | Primary Text | Headings, key labels (elevated from `#4A4A4A` for crisper hierarchy) |
| `--color-ink-body` | `#4A4A4A` | Body Copy | Standard paragraphs and descriptions (AA+ on white & `#F4F4F4`) |
| `--color-ink-muted` | `#666666` | Secondary / Meta | Captions, metadata, helper labels *(tightened from `#757575` for reliable AA)* |
| `--color-border-subtle` | `#E1E1E1` | Hairline Borders | Card borders, dividers, form outlines |
| `--color-accent-it` | `#80D8FF` | IT Sector Signature | Decorative accents, highlights, section backgrounds **with dark ink `#1C242B`** |
| `--color-accent-it-deep` | `#0B7A9E` | IT Action Primary | Primary buttons/links **with `#FFFFFF` text** (WCAG AA compliant) |
| `--color-accent-mint` | `#8AD2C3` | Brand Signature | Stat highlights, badges, secondary surfaces **with dark ink `#1C242B`** |
| `--color-accent-mint-deep` | `#1F7A6A` | Brand Action Hover | Active/hover links, verified badges, stat text on white |
| `--color-accent-coral` | `#FF9E80` | Cross-Sector Reserved | **Do not use as primary on IT pages**; reserve for sibling sectors/alerts |
| `--color-accent-periwinkle` | `#9299FE` | Cross-Sector Reserved | **Do not use on IT pages**; reserve for Executive/sibling sectors |

### CSS Custom Properties Baseline
```css
:root {
  /* Surfaces */
  --bg-canvas: #ffffff;
  --bg-subtle: #f4f4f4;
  --bg-tint-mint: #f3faf8;
  --bg-dark: #2b3036;

  /* Text */
  --text-primary: #2b3036;
  --text-body: #4a4a4a;
  --text-muted: #666666;
  --text-on-dark: #ffffff;

  /* Brand & IT Sector Accents */
  --brand-mint: #8ad2c3;
  --brand-mint-strong: #1f7a6a;
  --sector-it: #80d8ff;
  --sector-it-strong: #0b7a9e;

  /* Borders & Dividers */
  --border-light: #e1e1e1;
  --border-control: #cfcfcf;

  /* Radii */
  --radius-sm: 6px;
  --radius-md: 16px;
  --radius-pill: 9999px;

  /* Elevation */
  --shadow-sm: 0 2px 10px rgba(0, 0, 0, 0.05);
  --shadow-md: 0 8px 24px rgba(0, 0, 0, 0.08);
  --shadow-header: 0 2px 12px rgba(0, 0, 0, 0.08);

  /* Layout */
  --container-max: 1180px;
  --container-narrow: 840px;
}
```

---

## 3. Typography System

- **Recommended Font Stack:**
  - *Option A (Faithful Upgrade):* `"Open Sans", system-ui, -apple-system, sans-serif`
  - *Option B (Modern Best-of-Best):* `"Plus Jakarta Sans", "Inter", system-ui, sans-serif` for headings + `"Inter", "Open Sans", sans-serif` for UI/body.
- **Scale & Hierarchy (Desktop → Mobile):**

| Role | Size (Desktop) | Size (Mobile) | Weight | Line Height | Tracking | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| **H1 (Hero)** | `52px–56px` (`3.4375rem`) | `31px–34px` | `300` or `500` | `1.09` | `-0.02em` | Max 1 per page, concise value headline |
| **H2 (Section)** | `38px–42px` (`2.625rem`) | `28px–30px` | `300` or `500` | `1.22` | `-0.015em` | Calm, generous top margin |
| **H3 (Card / Feature)** | `22px–24px` | `20px` | `600` | `1.32` | `-0.01em` | Anchors icons, jobs, specialisms |
| **H4 (Subhead / Label)** | `18px–20px` | `17px` | `600` | `1.36` | `0` | Used in footer columns, fees, tags |
| **Body Lead** | `18px` | `16px` | `400` | `1.60` | `0` | Hero subtitle & section intros |
| **Body Default** | `16px` (`1rem`) | `15px` (`0.9375rem`) | `400` | `1.67` | `0` | Comfortable `60–70ch` max line length |
| **Button / Nav** | `15px–16px` | `14px–15px` | `600` | `1.2` | `0.01em` | Sentence case — never all-caps shouting |
| **Caption / Stat Label** | `12px–13px` | `12px` | `600` | `1.45` | `0.02em` | Circular badge captions, job meta |

> **Typography Rule:** Never pair `font-weight: 300` with small text (`< 24px`) or low-contrast tinted backgrounds.

---

## 4. Layout, Grid & Section Architecture

### Grid & Spacing
- **Max Container Width:** `1180px` (standard content), `840px` (centered intros, FAQs, reading blocks), `100%` (full-bleed alternating section bands).
- **Horizontal Padding:** `24px` mobile · `32px` tablet · `40px` desktop.
- **Section Vertical Padding:** `56px` mobile · `80px–96px` desktop (never cram adjacent sections).
- **Grid Columns:** `12-column` desktop grid (`24px`–`32px` gutter); collapse cleanly to `1` column on mobile (`< 768px`), `2` columns on tablet (`768px–1023px`).
- **Spacing Scale:** `4 / 8 / 12 / 16 / 24 / 32 / 48 / 64 / 80 / 96px` (strict `4px/8px` base unit).

### Signature Page Flow (IT Recruitment Blueprint)
1. **Sticky Header (`72px–80px`):** Brand logo left · Grouped top-level nav (`Jobseeker`, `Employer`, `About`, `Insights`, `Contact`) · Primary action pill button right (`Register a Vacancy`). Subtle bottom shadow on scroll.
2. **Hero Band:** Full-width clean architectural/tech visual with restrained overlay or split layout · H1 (`Specialist IT Recruitment Agency`) · Concise 1-sentence positioning · Dual CTA pair (*Search IT Jobs* + *Register a Vacancy*) · Quick-action icon bar (Upload CV / Browse Jobs / Register / Salary Guide).
3. **Alternating Editorial Splits (Left / Right / Left):**
   - *Permanent IT Recruitment Solutions*
   - *Interim IT Contractor Recruitment* (+ *How to become a Contractor* sub-link)
   - *Executive IT Recruitment*
4. **Centered Specialisms Intro (`narrow` width):** High-level overview establishing depth.
5. **2-Column Icon + Text Grid (`Our IT Recruitment Specialisms`):** *IT Leadership*, *Cyber Security*, *IT Support*, *Software Development*, *IT Skills & Qualifications* — paired with crisp custom SVG illustrations.
6. **Value Pillars Grid (`Why Ashdown IT?`):** 2×2 structured grid (*Market Leading Value*, *Technical Expertise*, *Access to more IT Professionals*, *Results that are Guaranteed*).
7. **Editorial Feature & Resource Highlights:** *IT Recruitment Insights*, *IT Recruitment FAQs*, and *IT Salary Guide* on `#F3FAF8` mint-tint band.
8. **Trusted-By Logo Bar:** Clean monochrome/muted enterprise logos (`O2`, `Dell EMC`, `British Airways`, `Zebra`, etc.) with generous breathing room and uniform optical height (`28px–36px`).
9. **Case Study / Content Slider:** 50/50 split with imagery left + **overlapping circular stat badge (`132px`, white fill, crisp border, bold metric)** + numbered step/label badge (`56px` pill) + narrative copy + pill CTA right.
10. **Transparent Fees & Rebates Grid:** 4-column structured summary (*Permanent*, *Guarantee*, *FTC / Interim*, *Contract*) with scannable numbers and zero wall-of-text.
11. **High-Contrast Dark CTA Band:** `#2B3036` background · White headline (*Want to know more?*) · Single focused primary action.
12. **Live Jobs Feed (`Latest IT Jobs`):** Clean stacked horizontal cards showing Job Title, Salary, Location, Work Mode (`Hybrid`/`Remote`/`On-site`), and clear *View Role* pill CTA.
13. **Closing Conversion Bar:** *Bespoke Salary Benchmarking* split band in IT Sky/Mint tint with dark ink.
14. **Multi-Column Structured Footer:** Logo + tagline left · 3 accordion-capable nav columns (`Recruitment Specialists`, `Explore`, `New Business` / `Policies`) · Direct contact info · Clean `#F4F4F4` sub-footer bar.

---

## 5. Component Specifications

### Buttons (Strict 3-Tier Pill System)
- **Shape:** Pill (`border-radius: 9999px`) across all primary/secondary CTAs.
- **Padding:** `12px 28px` (default) · `8px 20px` (compact/small).
- **Min Width:** `176px` for hero/section CTAs (prevents stubby button proportions).
- **Tiers:**
  1. **Primary:** Solid `#0B7A9E` fill, `#FFFFFF` text, `2px` transparent border → *Hover:* `#FFFFFF` fill, `#0B7A9E` text, `2px solid #0B7A9E` (or lift + darken `#085F7B` on dark surfaces).
  2. **Secondary:** Transparent fill, `#2B3036` text, `2px solid #2B3036` → *Hover:* `#2B3036` fill, `#FFFFFF` text.
  3. **Ghost / On-Dark:** Transparent fill, `#FFFFFF` text, `2px solid #FFFFFF` → *Hover:* `#FFFFFF` fill, `#2B3036` text.
- **Transitions:** `all 180ms cubic-bezier(0.2, 0, 0, 1)`.

### Cards (Jobs, Specialisms, Fees)
- **Surface:** `#FFFFFF` (on `#F4F4F4` bands) or `#F8FAFA` (on white bands).
- **Radius:** `16px` (`--radius-md`).
- **Border:** `1px solid #E1E1E1`.
- **Shadow:** `--shadow-sm` at rest; `--shadow-md` + `translateY(-2px)` on interactive hover.
- **Padding:** `24px–32px`.

### Signature Circular Stat Badge
- **Size:** `132px × 132px` desktop (`112px` mobile).
- **Shape:** `border-radius: 50%`.
- **Surface:** `#FFFFFF` with `1px solid #D8D8D8` (or `2px solid var(--brand-mint)`).
- **Typography:** Metric in `28px–30px` weight `600` (`#1F7A6A`); label in `12px` weight `600` (`#4A4A4A`).
- **Placement:** Overlaps the left edge of the slider media on desktop (`left: -66px`), docks neatly top-right on mobile.

### Navigation & Dropdowns
- Clear grouping into max **5 top-level items** + **1 primary CTA pill**.
- Subtle `1px` underline or tint shift on hover/active state.
- Mobile drawer uses accordion sections for multi-link categories (matching footer accordion behavior).

---

## 6. Imagery, Iconography & Motion

- **Illustration Style:** Crisp, minimal line/flat-duotone **SVGs** anchored in `#2B3036` strokes + `#80D8FF` / `#8AD2C3` fills. No 3D cartoon clipart or mismatched icon packs.
- **Photography:** Authentic workplace, leadership, and modern tech collaboration shots. Avoid dark cliché matrix code or glowing padlocks. Keep subtle cool/neutral grading so images harmonize with sky-blue and mint bands.
- **Logos:** Monochrome charcoal or muted white (on dark bands); uniform optical height so no single logo shouts louder than another.
- **Motion Principles:** Calm, purposeful, never gimmicky:
  - Hover transitions: `160ms–200ms` ease-out.
  - Scroll reveals (optional): subtle `fade + 12px translateY` once on enter (`prefers-reduced-motion` strictly respected).
  - Carousels/sliders: smooth horizontal slide with clear dots + prev/next controls and keyboard support.

---

## 7. Non-Negotiable Rules to Follow (DO / DON'T)

### ALWAYS DO
1. **Maintain alternating band rhythm** so adjacent sections clearly separate by tone (White → Soft Gray → White → Mint Tint → Dark CTA).
2. **Enforce WCAG AA contrast (`≥ 4.5:1` body, `≥ 3:1` large text)** — use `#1C242B` dark ink whenever placing text on `#80D8FF` or `#8AD2C3`.
3. **Keep dual-audience pathways visible** — never bury *Search Jobs* or *Register a Vacancy* behind deep menus.
4. **Use one hero sector accent per page** — IT pages lead with Sky Blue + supporting Mint; never throw in coral and periwinkle randomly.
5. **Respect the 3-tier pill button system** — consistent `9999px` radius, clear primary vs. secondary hierarchy, max 1 primary button per visual block.
6. **Use real proof early and often** — stats in circular badges, client logos, transparent fee structures, live jobs with salary + location + hybrid/remote tag.
7. **Design mobile-first** — single-column stacking, `15px–16px` readable body, `44px+` tap targets, accordion footer.
8. **Use semantic CSS custom properties** — zero hardcoded hex codes or inline `style=""` overrides in components.

### NEVER DO
1. **Never put `#FFFFFF` text on `#80D8FF` (sky blue) or `#8AD2C3` (mint)** — it fails readability and weakens authority.
2. **Never use heavy legacy drop shadows** (`rgba(0,0,0,0.2+)` large blurs) on buttons or flat cards.
3. **Never mix sharp square buttons with pill buttons** on the same screen.
4. **Never set `font-weight: 300` on body copy, captions, buttons, or nav links** — reserve light weights strictly for display headings `≥ 36px`.
5. **Never duplicate `<h1>` headings** on a single page (the source page had two `<h1>` tags — keep strictly **one `<h1>`** for hierarchy and accessibility).
6. **Never dump walls of unformatted text** — cap paragraph line width at `68ch` and break content into scannable grids, icon blocks, or alternating splits.
7. **Never use generic cliché IT stock imagery** (green falling code, glowing neon brains, padlock spam).
8. **Never exceed 5–6 top-level navigation items** before the primary action CTA.

---

## 8. Quick QA Checklist Before Shipping Any Page
- [ ] Exactly one `<h1>`, logical `<h2>` → `<h3>` heading order.
- [ ] Every text/background pair passes WCAG AA contrast.
- [ ] Alternating background cadence flows smoothly from hero to footer.
- [ ] Only IT sector tokens (`#80D8FF` / `#0B7A9E`) + Mint (`#8AD2C3` / `#1F7A6A`) + neutrals are used.
- [ ] All buttons follow the 3-tier pill system with clear hover/focus-visible states.
- [ ] Circular stat badge overlaps cleanly on desktop and repositions gracefully on mobile.
- [ ] All images/SVGs have crisp aspect ratios, descriptive `alt` text, and zero pixelation.
- [ ] Mobile viewport (`375px`) has zero horizontal overflow, clean accordion nav/footer, and `44px+` touch targets.
- [ ] `prefers-reduced-motion` is respected for all animations and sliders.
