# DESIGN-HCLTECH.md — Supercharged Kinetic Enterprise Design Direction & Rulebook

> **Source Reference:** [hcltech.com](https://www.hcltech.com/) (extracted directly from live HTML & compiled `hcltech` theme stylesheets — `~1.09 MB` CSS)  
> **Approach:** Extract the **best of the best** from HCLTech's *"Supercharging Progress"* visual identity — its bold luminous indigo-to-blue signature gradient, custom geometric `Roobert` typography, crisp high-contrast `#14142B` midnight base, interactive AI-first entry point, and structured pillar storytelling — elevated into a disciplined, modern, accessible design system.

---

## 1. Brand Essence & Design Direction

### Aesthetic Position: **"Supercharged Kinetic Enterprise"**
HCLTech differentiates itself from conservative IT consultancies by fusing **deep enterprise credibility** (`#14142B` midnight navy + clean white grids) with **high-energy digital velocity** (luminous Indigo → Electric Violet → Brand Blue gradients and contemporary `Roobert` display type).

- **Primary Feeling:** Forward-moving, ambitious, intelligent, human-centric, high-velocity.
- **Visual Metaphor:** Precision laser beam cutting through deep indigo space — momentum with purpose.
- **Key Differentiators We Keep ("Best of the Best"):**
  1. **Signature 3-stop luminous brand gradient:** Deep Indigo (`#341687`) → Electric Violet (`#5F1EBE`) → Brand Blue (`#0F5FDC`).
  2. **Geometric-humanist display typography:** `HCLTech Roobert` across Light to Heavy weights *(open fallback: `Plus Jakarta Sans` + `Inter`)*.
  3. **Deep Midnight Navy (`#14142B`) anchor ink & dark canvas** — noticeably richer and warmer-violet than plain black or charcoal.
  4. **AI-native utility right on the homepage** — dedicated interactive **AI Answer Engine** module inviting instant exploration.
  5. **Soft cool-lavender light neutrals (`#EFF0F6`, `#D9DBE9`)** giving light bands subtle harmony with the violet-blue brand spectrum.
  6. **3-pillar clarity showcase** — crisp modular blocks for **AI · Cloud · Engineering**.

### What We Upgrade ("Best of the Best" Polish)
| Source Issue Found | Elevated Rule |
| --- | --- |
| Live stylesheet mixes raw Bootstrap defaults (`#0D6EFD`, `#6C757D`, `#212529`) alongside brand tokens (`#0F5FDC`, `#14142B`, `#6E7191`) | **Unify strictly on HCLTech brand tokens** — ban raw Bootstrap default blues and grays. |
| Multiple competing accent purples/pinks (`#3D04DB`, `#5B0BB1`, `#FCB0F3`, `#572AC2`) | **Standardize on 3 core chromatic tokens** (`#0F5FDC`, `#5F1EBE`, `#341687`) + 1 subtle tint (`#EFF0F6`); reserve `#FCB0F3` strictly for micro-glow highlights inside dark hero visuals. |
| Heavy `1200px`+ section density with carousel overload | Add generous breathing room (`80px–96px` vertical padding), clear visual hierarchy, and concise scannable cards (`max 3–4` visible per row). |
| Mixing sharp `0px`, `4px`, `5px`, `8px`, `10px`, and `50px` radii | Lock into **3 intentional radii**: `8px` (cards/inputs), `12px` (feature panels), `9999px` (CTA pills/chips). |

---

## 2. Color System & Design Tokens

### Extracted Verified Live Palette (`hcltech.com` CSS)

| Token | Value | Role | Usage Rule |
| --- | --- | --- | --- |
| `--brand-blue` | `#0F5FDC` | Primary Action Blue | Primary buttons, active states, links, icon highlights (`154x` in live CSS) |
| `--brand-violet` | `#5F1EBE` | Secondary Brand Violet | Gradient mid-stop, secondary accents, focus highlights (`60x` in live CSS) |
| `--brand-indigo` | `#341687` | Deep Anchor Indigo | Gradient start-stop, dark decorative bands (`71x` in live CSS) |
| `--brand-blue-bright` | `#2678F5` | Interactive Hover | Hover highlight on dark surfaces, secondary data lines |
| `--brand-sky-glow` | `#499DFD` | Micro-Highlight | Luminous accents strictly on dark `#14142B` backgrounds |
| `--brand-pink-glow` | `#FCB0F3` | Atmospheric Spark | **Glow/artwork accent only** — never body text or solid buttons |
| `--surface-midnight` | `#14142B` | Primary Dark Canvas | Dark hero bands, AI answer module, footer (`115x` in live CSS) |
| `--surface-white` | `#FFFFFF` | Primary Light Canvas | Editorial sections, cards, header |
| `--surface-lavender` | `#EFF0F6` | Soft Alternating Band | Alternating light sections, pill chips, quiet panels |
| `--border-lavender` | `#D9DBE9` | Subtle Hairline Border | Card borders, dividers, subtle input outlines |
| `--ink-primary` | `#14142B` | Primary Heading/Ink | High-contrast text on `#FFFFFF` and `#EFF0F6` |
| `--ink-body` | `#262626` | Body Text | Paragraphs and long-form descriptions |
| `--ink-muted` | `#6E7191` | Secondary / Meta | Eyebrows, captions, dates, helper labels |

### Signature Brand Gradients (Extracted Verbatim)
```css
:root {
  /* Core Signature Gradient — Horizontal / Diagonal */
  --gradient-supercharge: linear-gradient(87deg, #341687 -75.07%, #5f1ebe 19.28%, #0f5fdc 115.45%);
  --gradient-supercharge-vertical: linear-gradient(3deg, #341687 -75.07%, #5f1ebe 19.28%, #0f5fdc 115.45%);

  /* Subtle Surface Sheen (Light Mode) */
  --gradient-lavender-mist: linear-gradient(275deg, #d9dbe9 -4.87%, #ffffff 107.43%);

  /* Surfaces */
  --bg-canvas: #ffffff;
  --bg-subtle: #eff0f6;
  --bg-dark: #14142b;

  /* Brand Colors */
  --brand-blue: #0f5fdc;
  --brand-violet: #5f1ebe;
  --brand-indigo: #341687;

  /* Ink & Borders */
  --ink-primary: #14142b;
  --ink-body: #262626;
  --ink-muted: #6e7191;
  --border-subtle: #d9dbe9;

  /* Unified Radii */
  --radius-control: 8px;
  --radius-card: 12px;
  --radius-pill: 9999px;

  /* Elevation */
  --shadow-sm: 0 4px 16px rgba(20, 20, 43, 0.06);
  --shadow-hover: 0 12px 32px rgba(52, 22, 135, 0.14);

  /* Layout */
  --container-max: 1240px;
}
```

---

## 3. Typography System

- **Brand Font (Extracted):** `"HCLTech Roobert"` (full live weight family: `Light`, `Regular`, `Medium`, `SemiBold`, `Bold`, `Heavy` + italics).
- **Open-Source Fallback Stack:** `"HCLTech Roobert", "Plus Jakarta Sans", "Inter", system-ui, sans-serif`
- **Scale & Hierarchy:**

| Role | Desktop | Mobile | Weight | Line Height | Tracking |
| --- | --- | --- | --- | --- | --- |
| **Display Hero (H1)** | `56px–64px` | `34px–38px` | `700` or `600` | `1.08` | `-0.025em` |
| **Section Title (H2)** | `38px–44px` | `28px–32px` | `600` | `1.18` | `-0.02em` |
| **Card / Pillar Title (H3)** | `22px–24px` | `20px` | `600` | `1.30` | `-0.01em` |
| **Eyebrow Tag** | `12px–13px` | `12px` | `600` | `1.20` | `0.06em` (uppercase) |
| **Body Lead** | `18px–20px` | `16px` | `400` | `1.58` | `0` |
| **Body Default** | `16px` | `15px` | `400` | `1.62` | `0` |
| **Button / Chip / Nav** | `14px–15px` | `14px` | `600` | `1.20` | `0.01em` |

> **Typography Rule:** Pair **bold geometric headlines (`600–700`)** with crisp **regular UI copy (`400`)**. Never use `Heavy` (`800–900`) on multi-line paragraphs or long card descriptions.

---

## 4. Layout, Grid & Section Architecture

### Grid & Spacing
- **Max Container Width:** `1200px–1240px` (matches live `1201px` breakpoint core) with `24px` mobile / `40px` desktop horizontal padding.
- **Grid:** `12-column` grid (`24px`–`32px` gutter), collapsing cleanly to `2` columns tablet, `1` column mobile.
- **Section Vertical Padding:** `64px` mobile · `88px–104px` desktop.

### Signature Homepage Blueprint (`hcltech.com`)
1. **Clean Global Header (`72px`):** Crisp logo left · Concise top-level links (`What we do`, `Industries`, `Insights`, `About us`, `Careers`) · Search + Contact CTA right.
2. **High-Impact Thought-Leadership / Brand Hero:** Full-width `#14142B` dark canvas energized with subtle `--gradient-supercharge` light sweep · Bold concise headline · 1–2 line strategic statement · Primary gradient/blue pill button + crisp outline CTA.
3. **Interactive AI Answer Engine Band:** Prominent, clean prompt/search card on subtle lavender/midnight surface inviting visitors to ask tech questions, paired with curated *Related content* chips.
4. **Featured Partnerships & Analyst Recognition:** Clean asymmetric cards highlighting major strategic alliances (e.g., AI, sovereign cloud, hardware labs) and analyst honors.
5. **Latest Highlights Carousel / Grid:** 3-column editorial cards with uniform image ratios (`16:9`), crisp category chip, bold H3, and directional arrow link.
6. **Core 3-Pillar Showcase (`AI · Cloud · Engineering`):** Signature high-impact 3-column module using `--gradient-supercharge` accents on hover to anchor business capabilities.
7. **Global Recognition & Proof Band:** Clean symmetrical badges/awards grid on `#EFF0F6` lavender surface.
8. **Closing Progress CTA Band:** Full-width `--gradient-supercharge` banner with `#FFFFFF` headline + crisp white pill button.
9. **Structured Dark Enterprise Footer:** `#14142B` background · Multi-column sitemap · Social channels · Sustainability/Careers/Investor quick links · Clean legal sub-footer.

---

## 5. Component Specifications

### Buttons (Clean Pill & Control System)
- **Primary (Solid):** `#0F5FDC` fill, `#FFFFFF` text, `9999px` pill radius, `12px 28px` padding → *Hover:* `--gradient-supercharge` or `#341687` deepen + subtle `translateY(-1px)`.
- **Primary (On Dark / Gradient Banner):** `#FFFFFF` fill, `#14142B` text → *Hover:* `#EFF0F6` tint + crisp scale/shadow lift.
- **Secondary Outline:** Transparent fill, `1.5px` solid `#0F5FDC` (or `#FFFFFF` on dark), matching text → *Hover:* subtle `8%` tint fill.
- **Inline Action Link:** Bold `#0F5FDC` (or `#FFFFFF` on dark) with arrow `→` sliding `4px` right on hover.

### Cards (Highlights, Pillars, News)
- **Surface:** `#FFFFFF` on `#EFF0F6` bands, or `#1D1D3B` subtle tint on `#14142B` dark bands.
- **Radius:** `12px` (`--radius-card`).
- **Border:** `1px solid #D9DBE9` (light) or `1px solid rgba(255,255,255,0.12)` (dark).
- **Hover:** Smooth border shift toward `#5F1EBE` / `#0F5FDC` + `--shadow-hover` + `translateY(-3px)`.
- **Top Accent Bar (Optional on Pillar Cards):** `3px` strip using `--gradient-supercharge`.

### AI Answer Engine Input
- Single elevated rounded container (`12px`–`16px` radius) with subtle gradient focus ring, generous padding (`16px 20px`), crisp send icon button in `#0F5FDC`, and 3–4 clickable starter-prompt pills below.

---

## 6. Imagery, Iconography & Motion

- **Imagery:** Bold editorial photography with cool indigo/blue color grading, futuristic engineering labs, enterprise collaboration, and clean abstract light streaks.
- **Graphics & Gradients:** Keep luminous gradients **contained** (hero sweeps, thin card accent lines, CTA banners, icon glows) — never paste rainbow gradients behind dense body paragraphs.
- **Iconography:** Sharp geometric monoline/duotone icons (`2px` stroke) tinted in `#0F5FDC` / `#5F1EBE` on light or `#FFFFFF` / `#499DFD` on dark.
- **Motion:** **Kinetic & smooth (purposeful velocity):**
  - Micro-interactions: `180ms–220ms cubic-bezier(0.22, 1, 0.36, 1)`.
  - Gradient shimmer or subtle card lift on hover — no distracting flashing loops.
  - Respect `prefers-reduced-motion: reduce`.

---

## 7. Non-Negotiable Rules to Follow (DO / DON'T)

### ALWAYS DO
1. **Anchor every page in `#14142B` midnight ink + `#0F5FDC` brand blue** with `--gradient-supercharge` used selectively for peak moments.
2. **Use `#EFF0F6` soft lavender-gray** instead of harsh warm grays for light alternating sections.
3. **Keep body copy crisp in `#262626` / `#14142B`** on `#FFFFFF` and `#EFF0F6` for rock-solid AA/AAA readability.
4. **Surface the 3-pillar structure cleanly** (never scatter core capabilities across messy random lists).
5. **Maintain consistent `16:9` aspect ratios** across highlight & news cards so grids align flawlessly.
6. **Lock into unified radii** (`8px` controls, `12px` cards, `9999px` pills).
7. **Ban raw Bootstrap defaults** (`#0D6EFD`, `#212529`, `#6C757D`) — always use custom brand tokens.

### NEVER DO
1. **Never put `--gradient-supercharge` behind long reading paragraphs** — reserve gradients for hero surfaces, CTAs, thin accents, and short headlines.
2. **Never use `#FCB0F3` pink glow as readable text or solid button background.**
3. **Never stack multiple bright violet/blue/pink gradients adjacent to each other** — always separate vibrant bands with crisp `#FFFFFF`, `#EFF0F6`, or `#14142B` breathing room.
4. **Never clutter carousels with tiny low-contrast dots or truncated headlines.**
5. **Never mix 5+ border radii** on the same view.
6. **Never drop `HCLTech Roobert` / `Plus Jakarta Sans` below `14px` for interactive UI controls.**

---

## 8. Quick QA Checklist
- [ ] All colors pull from CSS custom properties (zero raw Bootstrap `#0D6EFD` leaks).
- [ ] Signature gradient `--gradient-supercharge` appears only in high-impact hero/accent/CTA zones.
- [ ] Contrast verified (`≥ 4.5:1`) on `#14142B`, `#FFFFFF`, `#EFF0F6`, and gradient CTA surfaces.
- [ ] Cards lock to `12px` radius, `1px` `#D9DBE9` border, and uniform `16:9` media aspect ratio.
- [ ] 3-pillar capability section reads cleanly at desktop (`3-col`), tablet (`2-col`), and mobile (`1-col`).
- [ ] AI Answer Engine / search input has visible focus-visible gradient ring and `44px+` touch targets.
- [ ] `prefers-reduced-motion` is respected across carousels, hovers, and ambient glows.
