---
name: ui
description: House UI system for every app the user builds — shadcn/ui + Tailwind themed to look like Notion (clean, minimal, warm-gray, sleek and techy). Use whenever building, scaffolding, restyling, or adding UI to any web app, dashboard, internal tool, admin panel, portal, or React/Next.js component; when the user mentions shadcn, "our UI", "house style", "make it look like the other apps", or "Notion-like"; and when setting up a new frontend project. For app UI this takes precedence over frontend-design, because the goal is every app looking the same, not a new aesthetic each time.
---

# Notion UI — the house design system

Every app gets the same look: **shadcn/ui components, one shared token file, Notion-style restraint.** Consistency comes from three things, in order of importance:

1. **The same tokens** (`assets/globals.v4.css` or `assets/globals.v3.css`) — colors, radius, fonts.
2. **The same components** — shadcn primitives, never ad-hoc styled divs when a primitive exists.
3. **The same layout patterns** — see `references/patterns.md` (app shell, page header, tables, empty states, forms, command menu).

Don't invent a new palette, font, or radius per app. If something looks off, fix it in the tokens, not with one-off classes.

## Setup

### 1. Detect the project state

```bash
cat components.json 2>/dev/null          # shadcn already initialized?
grep -E '"tailwindcss"' package.json      # v3 (^3.x) or v4 (^4.x)?
ls components/ui 2>/dev/null              # which primitives exist?
```

### 2a. New project

```bash
npx create-next-app@latest <name> --ts --tailwind --eslint --app --src-dir=false --import-alias "@/*"
cd <name>
npx shadcn@latest init        # pick Neutral base color; accept defaults otherwise
npx shadcn@latest add button input label textarea select checkbox switch \
  dialog sheet dropdown-menu popover tooltip command separator badge \
  card table tabs avatar skeleton sonner sidebar breadcrumb scroll-area
```

Then apply the theme (step 3) and fonts (step 4).

### 2b. Existing project with shadcn

Keep its `components/ui` files. Apply the theme tokens (step 3) — the components restyle automatically because they read CSS variables. Add missing primitives with `npx shadcn@latest add <name>`. If `npm install` hits ERESOLVE, retry with `--legacy-peer-deps` (check the project's memory/notes first).

### 2c. Existing project without shadcn

Run `npx shadcn@latest init` (it will detect Tailwind v3 vs v4), then step 3. If the project has no Tailwind at all, ask before adding it.

### 3. Apply the tokens

- **Tailwind v4** (`@import "tailwindcss"` in the CSS): merge `assets/globals.v4.css` into the project's global CSS file (path is in `components.json` → `tailwind.css`). Replace the shadcn-generated `:root`, `.dark`, `@theme inline`, and `@layer base` blocks; keep any project-specific CSS below them.
- **Tailwind v3** (`@tailwind base;` + `tailwind.config.*`): merge `assets/globals.v3.css` the same way, and make sure `tailwind.config` has the `fontFamily` and `sidebar` color entries listed at the top of that file.

Read the asset file and copy it — don't retype values from memory.

### 4. Fonts (Next.js)

```tsx
// app/layout.tsx
import { Geist, Geist_Mono } from "next/font/google";
const sans = Geist({ subsets: ["latin"], variable: "--font-geist-sans" });
const mono = Geist_Mono({ subsets: ["latin"], variable: "--font-geist-mono" });

<html lang="en" suppressHydrationWarning>
  <body className={`${sans.variable} ${mono.variable} font-sans antialiased`}>
```

For dark mode use `next-themes` (`<ThemeProvider attribute="class" defaultTheme="system" enableSystem>`). Non-Next apps: load Geist from `@fontsource-variable/geist` and `@fontsource-variable/geist-mono`.

## Design rules

These are what make it read as "Notion, but techy". Follow them by default; break one only with a reason.

**Color**
- Almost everything is warm gray on white (dark: on `#191919`). Color is for *meaning* — the primary action, links, focus, status — never decoration.
- One `primary` (blue) button per view, max. Everything else is `variant="ghost"`, `"outline"`, or `"secondary"`.
- No gradients, no colored page backgrounds, no glows, no colored card headers.
- Status/tags use the Notion tag palette in `references/patterns.md` (soft tinted bg + darker text), not saturated fills.

**Surfaces & depth**
- Separate regions with whitespace first, a 1px `border` second, a shadow almost never. Popovers/menus/dialogs get `shadow-md` or lighter; cards get none.
- The sidebar is the only tinted surface (`bg-sidebar`, `#F7F7F5`).
- Radius is small: `rounded-md` (6px) for controls, `rounded-lg` (8px) for cards/dialogs. No `rounded-2xl`/`rounded-full` on containers. Avatars and dots may be round.

**Type**
- UI text defaults to `text-sm` (14px). Page titles `text-3xl font-semibold tracking-tight` (Notion-style big title), section headings `text-sm font-medium`, metadata `text-xs text-muted-foreground`.
- Weights: 400 and 500, with 600 only for page titles. Never 700+ in app chrome.
- **Techy touch:** use `font-mono text-xs` for IDs, keys, timestamps, counts, code, keyboard hints (`<kbd>`), and numeric table columns (`tabular-nums`).
- Sentence case everywhere ("New project", not "New Project"). No ALL CAPS except tiny `text-[11px] uppercase tracking-wider text-muted-foreground` group labels.

**Density & spacing**
- Compact: controls are `h-8` (shadcn `size="sm"`) in toolbars/tables, default `h-9` in forms. Table rows ~36–40px.
- Page content max width `max-w-5xl` for documents/settings, full width for tables/boards. Page padding `px-6 md:px-12`, `py-8`.
- Use a 4px grid: gaps of `1, 2, 3, 4, 6, 8, 12`.

**Interaction**
- Hover = subtle bg (`hover:bg-accent`), not color shifts or scaling. Transitions `duration-150`, colors only.
- Focus is always visible (`ring` = blue). Never remove outlines.
- Icons: `lucide-react` only, `size-4` (16px), `strokeWidth={1.75}` or default, `text-muted-foreground` unless active.
- Every app gets a ⌘K command menu (`Command` + `CommandDialog`) and keyboard hints in tooltips.
- Loading = `Skeleton` shaped like the content; toasts via `sonner` (bottom-right, no colored variants except error).
- Empty states: an icon, one line of text, one action. No illustrations.

**Don't**
- Don't install a second component library (MUI, Chakra, Mantine, Ant) alongside shadcn.
- Don't hardcode hex colors or arbitrary values in components (`bg-[#...]`) — use tokens (`bg-muted`, `text-muted-foreground`, `border-border`). Exception: the tag palette.
- Don't edit `components/ui/*` to restyle a single usage — pass `className` or add a variant. Edit the primitive only for a house-wide change (and then mirror it in this skill).
- Don't use emoji as icons in UI chrome. (Emoji as user-chosen page icons, Notion-style, is fine.)

## Building a screen

1. Start from the **app shell** in `references/patterns.md` (sidebar + header + content).
2. Compose with shadcn primitives; reach for the patterns file before inventing a layout.
3. Check both light and dark mode.
4. Before finishing, scan for: hardcoded colors, more than one primary button, shadows on cards, bold text, ALL CAPS headings, missing focus states, mismatched radius.

## When to change the system

If the user asks for a house-wide change (new accent color, different font, tighter radius), edit the asset files in this skill *and* the current project, so future apps inherit it. Per-app branding (e.g. a client portal in a client's color) should only swap `--primary` and `--ring` — everything else stays.
