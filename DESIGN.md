# Design System: Adobe Stock Studio

## Brand Identity & Direction
- **Product Kind**: Internal Creative Production Workbench (`software`, App Shell pattern, Density 8/10, Variance 6/10, Motion 4/10).
- **Theme Identity**: *Archival Darkroom & Stock Craft* (Obsidian Dark default + Warm Archival Lightbox theme toggle).
- **Anti-Slop Commitment**: Zero generic blue-purple gradients, zero blur-everywhere glassmorphism, zero glow-everywhere, zero decorative background grid patterns, zero emoji UI icons, zero em dashes in UI copy, zero fabricated metrics.

## Color Tokens (WCAG 2.1 AA Verified)

### Dark Studio (`[data-theme="dark"]`)
| Token | Value | Purpose |
|---|---|---|
| `--bg` | `#0E1013` | Obsidian workspace ground |
| `--surface` | `#15181D` | Primary cards, sidebar, drawers |
| `--surface-2` | `#1D2128` | Inputs, secondary panels, table headers |
| `--surface-hover` | `#252A33` | Interactive hover surface |
| `--border` | `#2C323D` | 1px structural dividers |
| `--border-strong` | `#6B778B` | Interactive control borders (>= 3.3:1 non-text contrast) |
| `--ink` | `#F2F4F7` | Primary text (16.15:1 on `--surface`) |
| `--ink-muted` | `#A4AEBE` | Secondary labels (7.94:1 on `--surface`) |
| `--accent` | `#F06A38` | Primary CTA fill (6.19:1 with `--on-accent`) |
| `--on-accent` | `#0E1013` | Primary CTA ink |
| `--accent-text` | `#F5855B` | Accent inline links/highlights (7.11:1) |
| `--teal` | `#14B8A6` | Pipeline active/flow accent (7.65:1 with `--on-teal`) |
| `--teal-text` | `#2DD4BF` | Secondary highlight labels (9.56:1) |
| `--success` | `#34D399` | Pass / compliant state (9.26:1) |
| `--warning` | `#FBBF24` | Capped / review state (10.66:1) |
| `--danger` | `#F87171` | Failed / exceeded state (6.43:1) |
| `--ring` | `#F06A38` | Focus outline indicator (5.78:1) |

### Light Studio (`[data-theme="light"]`)
| Token | Value | Purpose |
|---|---|---|
| `--bg` | `#F5F3EF` | Warm archival lightbox canvas |
| `--surface` | `#FFFFFF` | Cards and drawers |
| `--surface-2` | `#ECE8E0` | Inputs and secondary bands |
| `--surface-hover` | `#E3DDD2` | Interactive hover surface |
| `--border` | `#D6D0C4` | 1px hairlines |
| `--border-strong` | `#736D60` | Control outlines (>= 4.2:1) |
| `--ink` | `#16181D` | Primary ink (17.76:1 on `--surface`) |
| `--ink-muted` | `#4E5563` | Muted labels (7.49:1 on `--surface`) |
| `--accent` | `#C84316` | Terracotta CTA fill (4.92:1 with `#FFFFFF`) |
| `--on-accent` | `#FFFFFF` | Primary CTA text |
| `--accent-text` | `#B83A10` | Inline accent label (5.75:1) |
| `--teal` | `#0F766E` | Pipeline active accent (5.47:1 with `#FFFFFF`) |
| `--teal-text` | `#0F766E` | Pipeline label (5.47:1) |
| `--success` | `#047857` | Pass / compliant state (5.48:1) |
| `--warning` | `#92400E` | Capped / review state (7.09:1) |
| `--danger` | `#B91C1C` | Failed / exceeded state (6.47:1) |
| `--ring` | `#C84316` | Focus ring (4.92:1) |

## Typography & Scale
- `--font-ui`: `'Instrument Sans', 'Segoe UI', system-ui, -apple-system, sans-serif`
- `--font-mono`: `'JetBrains Mono', ui-monospace, SFMono-Regular, Consolas, monospace` (`font-variant-numeric: tabular-nums`)
- Spacing scale: `4px`, `8px`, `12px`, `16px`, `24px`, `32px`
- Radii: `--r-sm: 4px` (badges), `--r-md: 6px` (inputs, buttons), `--r-lg: 10px` (panels), `--r-full: 999px` (status dots/switches only)
- Interaction motion: `180ms cubic-bezier(0.2, 0.8, 0.2, 1)` on hover/press transitions; disabled under `prefers-reduced-motion: reduce`.
