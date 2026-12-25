# Ticketiv — Claude Code Guide

## Tech stack

| Layer | Technology |
|---|---|
| Framework | Next.js 16 (App Router, React Server Components) |
| Runtime | React 19.2 / Node 22 |
| Language | TypeScript 5.7+ |
| Styling | Tailwind CSS 4.x via `@tailwindcss/postcss` |
| Package manager | **pnpm 10.28** — never use `npm install` or `yarn` |
| Backend | Supabase (project `radsfmlsjznqvcpogluo`) |
| Deployment | Self-hosted Coolify (Docker, `Dockerfile`) behind a Cloudflare Tunnel — see `DEPLOYMENT.md` |
| Mobile | React Native (pnpm workspace: `apps/ticketiv`, `apps/access`; shared code in `packages/shared`, tokens in `packages/tokens`) — see `docs/adr/0001-mobile-packaging.md` |

## Monorepo layout

The repo is a pnpm workspace (TICK-328). The Next.js web app still lives at
the repo root (the Coolify `Dockerfile` builds from root — do not move it
without updating the `Dockerfile`). Platform-neutral logic goes in
`packages/shared` (`@ticketiv/shared`, consumed by web via `transpilePackages`);
Quiet UI tokens for RN live in `packages/tokens` and must stay in sync with
the `@theme` block in `app/globals.css`.

## Design system — Quiet UI

The project uses a bespoke **Quiet UI** design system, not shadcn/ui. Do not use shadcn component names, `bg-background`, `text-foreground`, or any shadcn token.

### Components (always import from `@/components/quiet/ui/`)
- `Card`, `CardBody`, `CardDivider`
- `Button` — variants: `default | primary | accent | ghost | outline`, sizes: `xs | sm | md | lg`
- `Chip` — variants: `default | active | accent | muted`
- `Icon` — import `IconName` type too (a strict union: an invalid name fails typecheck); the only icon set, never `lucide-react`. Valid names: `search heart bell user pin cal ticket share filter chevR chevL chevD chevU plus minus arrowR arrowUR close check map music spark copy fire zap globe wallet qr nfc clock fileText download trash settings trending checkCircle alertCircle alert info ring loader refresh menu logout shield building card receipt flag key activity clipboard users`
- `FormField` — controlled input with label

### CSS design tokens (use these, not Tailwind defaults)
```
bg-bg          bg-surface        bg-surface-2
text-ink       text-ink-2        text-ink-3        text-ink-4
border-line    border-line-2
text-accent    bg-accent-soft
text-danger    bg-danger-soft
text-warning   bg-warning-soft
text-success   bg-success-soft
var(--radius)  var(--radius-md)  var(--radius-lg)  var(--radius-xl)
var(--shadow-card)
```

### Typography utilities
```
text-h1   text-h2   text-h3   text-label
font-mono text-[11px] uppercase tracking-wider   ← mono meta labels
font-mono text-[22px] font-semibold tabular-nums ← big numbers
```

## Supabase conventions

### Client helpers
```ts
createServerSupabaseClient()   // server components / route handlers
createClientSupabaseClient()   // client components ('use client')
createAdminClient()            // service-role, admin pages only
```

### Security rules (hard rules — never violate)
1. **All data mutations go through SECURITY DEFINER RPCs** — never raw client-side `insert`/`update` on protected tables.
2. **RLS pattern**: use `(select auth.uid())` (scalar subquery) not `auth.uid()` directly — keeps the planner's InitPlan optimization.
3. Reads are RLS-scoped. Do not add `service_role` to browser paths.
4. Never expose `details_encrypted` fields or provider secrets to the browser.

### Money
- Stored as integer cents in `_cents` columns.
- Display format: `SZL X,XXX.XX` (locale `en-SZ`).
- Helper: `(cents / 100).toLocaleString("en-SZ", { minimumFractionDigits: 2 })`.

### Migrations
Files live in `supabase/migrations/` with prefix `YYYYMMDDHHMMSS_slug.sql`.
Apply via Supabase MCP `apply_migration` — never raw `psql` on VPS.

Before pushing a migration or a `supabase/tests/*.sql` harness, run the same
database check the CI release gate runs, on a throwaway local database:
`supabase db start && pnpm check:sql` (needs Docker; `supabase stop` after).
Most release-gate failures on pull requests are harnesses that were never run
locally. Remember that pg_cron calls functions as `postgres` with no JWT, so a
harness for a scheduled function should call it the same way.

## Project layout (key paths)

```
app/
  (consumer)/          # Buyer-facing journeys (tickets, waitlist, resale, notifications)
  (focused)/           # Checkout and post-purchase flows
  (public)/            # Public discovery (events, artists, venues, search)
  (scanner)/           # Gate scanner (offline-first PWA)
  (app)/               # Auth'd user shell (profile, payments)
  orgs/[orgId]/        # Organizer workspace
    dashboard/         # Org dashboard with onboarding checklist
    events/[eventId]/  # Event editor, orders, staff, devices, scanner, guestlist
    finance/           # Finance summary (fn_org_finance_summary RPC)
    payouts/accounts/  # Payout account setup
  super-admin/         # Admin command centre
    audit/             # Audit log viewer
    exports/           # CSV reconciliation exports
    flags/             # Feature flag management
    routing/           # Payment routing rules
    payments/          # Payment failure investigation
    payouts/           # Admin payout queue
api/
  orgs/[orgId]/events/[eventId]/attendees.csv/
  super-admin/exports/[kind]/
  scanner/events|manifest|scans/
  payments/paystack/webhook/
components/
  quiet/ui/            # Design system primitives
  quiet/screens/       # Full-page screen components (server/client split)
  quiet/shell/         # Workspace shells
lib/
  supabase/            # Supabase client factories
  super-admin/         # Admin auth, permissions, command-centre data
  data/                # Data access layer (admin/, organizer/, attendee/, public/)
  scanner/             # Scanner manifest, session, outcome helpers
supabase/migrations/   # Database migrations (timestamped SQL files)
```

## Admin role tiers
`super_admin` > `finance_admin` > `support_admin` > `event_ops_admin` > `read_only_admin`

Use `requireAdminRole(ADMIN_ROLE_TIERS)` — returns `{ user, roleTier }`.
Gate mutations with `const canAct = roleTier !== "read_only_admin"`.

## Org member roles
`organizer_owner | organizer_admin | organizer | admin | organizer_staff | staff | scanner | member`

## Key RPCs
| RPC | Purpose |
|---|---|
| `fn_org_finance_summary(p_org_id)` | Single source of truth for org money figures |
| `fn_request_payout` | Payout request gated on org admin + payout account |
| `create_event_draft` | Create event, returns event ID |

## Important — what NOT to do
- Never `npm install` — use `pnpm add` if adding a dep (but avoid adding deps).
- Never import from `@/components/ui/` (legacy shadcn path) — always `@/components/quiet/ui/`.
- Never use `<Icon name="circle" />`, `<Icon name="x" />`, `<Icon name="arrowL" />` — not in the icon map. Use `chevL`, `close`, or a `<span>` instead.
- Never use `bg-background`, `text-foreground`, `text-muted-foreground`, `bg-muted` — these are shadcn tokens not present in Quiet UI.
- Never add `service_role` key to client-side code.
- Never expose `details_encrypted` column values to the browser.
