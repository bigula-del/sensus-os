@AGENTS.md

# Sensus OS

Management platform for Sensus Travel DMC (premium MICE and leisure DMC, Lisbon; works across PT, ES, FR, IT, CV, BR, AR, CL, CO, MX).
The product owner is Matheus (admin). He does not code: explain decisions in plain language, never ask him technical questions,
and guide him click by click whenever an account or dashboard step is needed.

Spec: the "Sensus OS & Companion PWA — Product Specification" doc. Clickable prototype of all modules: the "Sensus OS" artifact.

## Stack
- Next.js 16 (App Router, `src/`), TypeScript, plain CSS in `src/app/globals.css` (brand tokens; no Tailwind).
  Next 16 renames middleware to `src/proxy.ts`. Read `node_modules/next/dist/docs/` before using an API you are unsure of.
  `cacheComponents` is deliberately OFF: every page depends on the signed-in user.
- Supabase (Postgres, Auth, Storage), EU region. Schema in `supabase/migrations/`.
- Hosting: Vercel (sensus-os.vercel.app). Supabase project URL and publishable key are in `src/lib/supabase/config.ts` (public by design);
  env vars: `SUPABASE_SERVICE_ROLE_KEY` (secret), `ANTHROPIC_API_KEY` (secret, optional: AI receipt reading, lead from email),
  `MS_CLIENT_ID` + `MS_TENANT_ID` (Entra app, not secret) and `MS_CLIENT_SECRET` (secret) for Outlook. Pushing to `main` deploys automatically.

## Non-negotiable rules
1. **Internal costs never reach clients.** Net prices, actual costs, margins, expenses and supplier data live in
   separate internal tables (`proposal_line_costs`, `project_service_costs`, `supplier_rates`, `expenses`, `client_payments`).
   Client-facing pages (`/p/[token]`, future portal, Companion) read ONLY through `security definer` functions
   such as `client_proposal()` that return client-facing fields. Never add a cost field to those functions or tables.
   In staff UI, mark internal columns with the "Internal" label and `netcell` shading.
2. **Authorise on the server.** Every page and server action calls `requireStaff()` or `requireAdmin()` from `src/lib/auth.ts`.
   Row level security is the second wall, not the only one.
3. **HR is admin only** (`hr_*` tables, `/people`, `/settings/team`). Non-admins get a 404.
4. **Pro-formas and invoices have no fiscal value** and must say so. Official invoices stay in certified software.
5. Brand: yellow `#F3EA1F`, black, white; Familjen Grotesk (display) + Instrument Sans (body). Logos in `public/brand/`.
6. Supabase grants new tables AND functions to `anon`/`authenticated` by default: every migration that creates a table must enable RLS and
   `revoke all on <table> from anon`; every function not meant for visitors must `revoke all ... from public, anon` (and `authenticated` if staff-only via service role).

## Quotation rules (from Matheus) for the proposal builder
- Per-person prices are for one person sharing a double room; single supplement shown separately.
- FOC: cost the full group including free places, then spread the free places' cost over the paying travellers.
- Standard meal allowance US$60 per person per meal at standard restaurants, with 1 alcoholic drink included.

## Testing the database
Local Postgres 16 is available. To test migrations and security rules:
```
psql -h <socket dir> -p <port> -U postgres -d <fresh db> -f supabase/tests/local_supabase_stub.sql \
  -f supabase/migrations/*.sql -f supabase/tests/rls_test.sql
```
Every migration change must keep `rls_test.sql` passing; add a test for every new rule.

## Build status
Done: schema + security rules, login, team accounts created by the admin with a temporary password (no SMTP yet), change password, role-based shell, Today, Pipeline (create, view, move), Suppliers (list, add),
People (admin, read-only), Team & access (invite, roles, block), public client proposal page,
Proposals (builder with internal net/margin columns, FOC, single supplement, locked FX, US$60 meal preset, versions, send + client link, staff preview).
Proposal maths lives in src/lib/proposals.ts; the server recalculates sell totals on save.
Leads are numbered from 680735 (`leads.number`, sequence `lead_number_seq`); the number is the client-facing reference.
Projects: approve_proposal() turns a Sent proposal into a project (code = lead number), services carry sell (client) and net (internal, project_service_costs).
Project finance in src/lib/projects.ts (projected while running, final when Completed). Payments received in client_payments.
Expenses: receipts upload from the browser to the private `receipts` bucket (shrunk on device), AI reading via Anthropic API when
ANTHROPIC_API_KEY is set in Vercel (optional ANTHROPIC_MODEL), EUR conversion at ECB rate of the expense date, approval by admin/finance.
SQL migrations must be pasted by Matheus in Supabase SQL Editor (no DB access from the build environment).
Calendar: /calendar month view (events + project days), reminders on Today and project pages, done/delete. No Outlook sync yet.
Notes (/notes, autosave, private unless shared or linked to a project). Team chat (/chat, channels, project channels, DMs, 8s auto-refresh; no realtime yet).
Forms (/forms builder with templates, public /f/[token] via public_form/submit_form). E-signature (/signatures staff, public /sign/[token]
via sign_open/sign_complete/sign_decline, private `documents` bucket, SHA-256 fingerprint + audit trail; simple electronic signature).
Inbox (/inbox): each person connects their own Microsoft 365 mailbox (OAuth, /api/microsoft/connect + callback, delegated Graph scopes).
Refresh tokens are AES-GCM encrypted (key derived from SUPABASE_SERVICE_ROLE_KEY) in `ms_accounts`, readable only by the service role.
Graph helper in src/lib/microsoft.ts (immutable message IDs). Read/search/reply/compose, link email to lead/project (`email_links` keeps a text copy
so the team can read it), create lead from email (AI when ANTHROPIC_API_KEY is set), "Send by email" for proposal and signing links.
Home (/): mini month calendar (events, project days, holiday flags), coming up 30 days, quick notes & reminders window (home-actions.ts),
public holidays next 60 days for the 10 countries (src/lib/holidays.ts, date-holidays package, public + bank types), destination news
(src/lib/news.ts: Google News RSS per country, tourism + travel alerts + MICE industry, cached 30 min). Holidays also on /calendar.
Itineraries (/itineraries, Travefy/Tern style): itineraries / itinerary_days / itinerary_items / itinerary_library, saved atomically via
save_itinerary(); travellers open /i/[token] via client_itinerary() (Shared only, no internal notes, no prices); print-to-PDF; public
`itinerary-media` bucket for photos; Wikimedia Commons photo search + Wikipedia descriptions (src/lib/web-content.ts); AI draft/polish via src/lib/ai.ts;
start from a proposal (no prices), duplicate as template, content library, send link by email.
Claude: shared actions in src/lib/agent/tools.ts (25 tools, zod schemas, run with the person's own Supabase session so RLS applies; never HR).
(a) Claude connector = remote MCP server at /api/mcp (mcp-handler 2 + @modelcontextprotocol/server 2), OAuth 2.1 authorization server in
src/lib/agent/oauth.ts: DCR at /api/oauth/register (only claude.ai/claude.com callbacks + loopback), consent at /oauth/authorize, PKCE S256,
rotating refresh tokens at /api/oauth/token, discovery under /.well-known/. Each connection holds a dedicated Supabase session (magic-link
token verified server-side), encrypted in oauth_grants (service-role only). Revoke in /settings/claude.
(b) In-app assistant at /assistant (src/lib/agent/assistant.ts, Anthropic Messages API tool loop, conversations in assistant_threads/messages,
private per person). Needs ANTHROPIC_API_KEY; model via ANTHROPIC_ASSISTANT_MODEL or ANTHROPIC_MODEL.
Passwords: Supabase's built-in email is NOT used. "Forgot password" builds the recovery link with admin.generateLink and sends it via
src/lib/mail.ts (Microsoft Graph app-only Mail.Send, SMTP_URL e.g. Gmail app password, or Resend; MAIL_FROM). Without a sender, people use a
personal recovery code (src/lib/recovery.ts; fingerprint in auth app_metadata, single use, 5 tries then 15 min lock) from /settings/security.
A one-time admin bootstrap code (hash in recovery.ts) expires 2026-12-31. Admin can still reset others in Team & access.
Next: Outlook calendar sync, Marketing (needs Meta/LinkedIn or a scheduler like Buffer).
