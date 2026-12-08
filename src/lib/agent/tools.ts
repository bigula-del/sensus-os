import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { Role } from "@/lib/auth";
import { ALL_STAGES } from "@/lib/format";
import { ecbRates } from "@/lib/fx";
import { COUNTRIES, holidaysBetween } from "@/lib/holidays";
import { cleanPayload, KINDS, type ItPayload } from "@/lib/itineraries";
import { EXPENSE_CATEGORIES, projectFinance, type ServiceRow } from "@/lib/projects";
import { CURRENCIES, DEFAULT_FX, lineSellQuote, proposalTotals, round2, type Basis, type Fx, type LineInput } from "@/lib/proposals";

/**
 * The actions Claude can take in Sensus OS, shared by the Claude connector (/api/mcp) and the in-app assistant.
 * Every action runs with the signed-in person's own database session, so row level security applies
 * exactly as in the app. HR is never exposed here. Internal figures (net, margins, expenses) are for staff
 * eyes only and are labelled as such in the answers.
 */
export type AgentCtx = { sb: SupabaseClient; me: { id: string; full_name: string; role: Role }; origin: string };

type AnyTool = {
  name: string;
  title: string;
  description: string;
  schema: z.ZodObject;
  readOnly: boolean;
  destructive?: boolean;
  run: (ctx: AgentCtx, input: never) => Promise<unknown>;
};
function tool<S extends z.ZodObject>(t: { name: string; title: string; description: string; schema: S; readOnly: boolean; destructive?: boolean; run: (ctx: AgentCtx, input: z.infer<S>) => Promise<unknown> }): AnyTool {
  return t as unknown as AnyTool;
}

export class ToolError extends Error {}
const uuid = z.string().regex(/^[0-9a-f-]{36}$/i, "must be an id (uuid)");
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD");
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "HH:MM");
const country = z.string().regex(/^[A-Za-z]{2}$/).transform((s) => s.toUpperCase());
const like = (s: string) => `%${s.replace(/[%_,()\\]/g, " ").trim().slice(0, 80)}%`;
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "Europe/Lisbon" });
const plusDays = (iso: string, n: number) => { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
const must = (r: { data: unknown; error: { message: string } | null }, what: string): Row => {
  if (r.error) throw new ToolError(`${what} failed: ${r.error.message}`);
  if (r.data == null) throw new ToolError(`${what}: not found or not allowed.`);
  return r.data as Row;
};
const INTERNAL_NOTE = "Fields under `internal` are Sensus internal figures (net costs, margins, expenses): never put them in anything sent to a client.";

async function findLead(sb: SupabaseClient, ref: string) {
  const q = sb.from("leads").select("id, number, title, stage, kind, destinations, dates_text, start_date, end_date, pax, market, source, estimated_value_eur, lost_reason, created_at, clients(id, name, kind), contacts(id, full_name, email, phone)");
  const r = /^\d{5,}$/.test(ref) ? await q.eq("number", Number(ref)).maybeSingle() : await q.eq("id", ref).maybeSingle();
  return must(r, `Lead ${ref}`);
}
async function findProject(sb: SupabaseClient, ref: string) {
  const q = sb.from("projects").select("id, code, title, kind, status, start_date, end_date, pax, lead_id, proposal_id, clients(name)");
  const r = /^[0-9a-f-]{36}$/i.test(ref) ? await q.eq("id", ref).maybeSingle() : await q.eq("code", ref.replace(/^#/, "")).maybeSingle();
  return must(r, `Project ${ref}`);
}

async function ensureClient(ctx: AgentCtx, name: string, kind?: string, market?: string | null) {
  const { data: existing } = await ctx.sb.from("clients").select("id, name").ilike("name", name.trim()).limit(1).maybeSingle();
  if (existing) return existing.id as string;
  const r = await ctx.sb.from("clients").insert({ name: name.trim().slice(0, 200), kind: kind === "agency" ? "agency" : kind === "direct" ? "direct" : "corporate", country: market ?? null, market: market ?? null, created_by: ctx.me.id }).select("id").single();
  return must(r, "Saving the client").id as string;
}

const itemSchema = z.object({
  kind: z.enum(KINDS.map((k) => k.id) as [string, ...string[]]).default("activity"),
  title: z.string().max(300),
  start_time: time.optional(), end_time: time.optional(),
  location: z.string().max(300).optional(), address: z.string().max(500).optional(),
  description: z.string().max(8000).optional(),
  photo_url: z.string().url().optional(), photo_credit: z.string().max(300).optional(),
  link_url: z.string().url().optional(), booking_ref: z.string().max(120).optional(),
  internal_notes: z.string().max(3000).optional().describe("Staff only, never shown to travellers"),
});
const daySchema = z.object({
  title: z.string().max(200), city: z.string().max(120).optional(), description: z.string().max(5000).optional(),
  photo_url: z.string().url().optional(), photo_credit: z.string().max(300).optional(),
  items: z.array(itemSchema).max(40).default([]),
});
function toPayload(h: Partial<ItPayload["header"]>, days: z.infer<typeof daySchema>[]): ItPayload {
  return {
    header: {
      title: h.title ?? "", subtitle: h.subtitle ?? "", client_name: h.client_name ?? "", start_date: h.start_date ?? "", pax: h.pax ?? null,
      destinations: h.destinations ?? [], cover_url: h.cover_url ?? "", cover_credit: h.cover_credit ?? "", intro: h.intro ?? "", contacts: h.contacts ?? "", internal_notes: h.internal_notes ?? "",
    },
    days: days.map((d, i) => ({ day_number: i + 1, title: d.title, city: d.city ?? "", description: d.description ?? "", photo_url: d.photo_url ?? "", photo_credit: d.photo_credit ?? "" })),
    items: days.flatMap((d, i) => d.items.map((x, s) => ({
      id: "", day_number: i + 1, sort: s, kind: x.kind as ItPayload["items"][number]["kind"], title: x.title, start_time: x.start_time ?? "", end_time: x.end_time ?? "",
      location: x.location ?? "", address: x.address ?? "", description: x.description ?? "", photo_url: x.photo_url ?? "", photo_credit: x.photo_credit ?? "",
      link_url: x.link_url ?? "", booking_ref: x.booking_ref ?? "", internal_notes: x.internal_notes ?? "",
    }))),
  };
}
async function loadItinPayload(sb: SupabaseClient, id: string) {
  const [it, days, items] = await Promise.all([
    sb.from("itineraries").select("*").eq("id", id).maybeSingle(),
    sb.from("itinerary_days").select("*").eq("itinerary_id", id).order("day_number"),
    sb.from("itinerary_items").select("*").eq("itinerary_id", id).order("day_number").order("sort"),
  ]);
  const row = must(it, `Itinerary ${id}`);
  return { row, days: days.data ?? [], items: items.data ?? [] };
}

const lineSchema = z.object({
  day: z.number().int().min(1).max(60).default(1),
  service: z.string().max(300),
  description: z.string().max(2000).optional().describe("Client-facing description"),
  basis: z.enum(["pax", "group", "room"]).default("pax").describe("pax = per traveller (multiplied by pax + FOC), group = one price for the group, room = per room"),
  units: z.number().min(0).default(1).describe("e.g. number of nights, meals or rooms"),
  net_unit: z.number().min(0).describe("INTERNAL net cost per unit, in net_currency"),
  net_currency: z.enum(CURRENCIES).default("EUR"),
  margin_pct: z.number().min(-100).max(500).default(18).describe("INTERNAL margin %"),
  supplier: z.string().max(200).optional().describe("INTERNAL supplier name"),
  is_estimate: z.boolean().default(false),
});

export const TOOLS: AnyTool[] = [
  tool({
    name: "sensus_overview", title: "Today's overview", readOnly: true,
    description: "Snapshot of Sensus OS right now: open pipeline by stage, projects in operation or starting soon, the signed-in person's reminders and events for the next 14 days, and public holidays in the 10 Sensus countries for the next 30 days. Good first call.",
    schema: z.object({}),
    run: async ({ sb, me }) => {
      const t = today();
      const [leads, projects, events] = await Promise.all([
        sb.from("leads").select("stage, estimated_value_eur"),
        sb.from("projects").select("id, code, title, status, start_date, end_date, pax").in("status", ["Confirmed", "In operation"]).lte("start_date", plusDays(t, 60)).order("start_date"),
        sb.from("events").select("id, starts_on, starts_at, title, kind, owner_id, project_id").eq("done", false).gte("starts_on", plusDays(t, -7)).lte("starts_on", plusDays(t, 14)).order("starts_on"),
      ]);
      const byStage: Record<string, { count: number; value_eur: number }> = {};
      for (const l of leads.data ?? []) { const s = (byStage[l.stage] ??= { count: 0, value_eur: 0 }); s.count++; s.value_eur += Number(l.estimated_value_eur ?? 0); }
      return {
        today: t, you: me.full_name, role: me.role,
        pipeline_by_stage: byStage,
        projects_running_or_next_60_days: projects.data ?? [],
        events_next_14_days: (events.data ?? []).filter((e) => e.kind !== "reminder" || e.owner_id === me.id),
        public_holidays_next_30_days: holidaysBetween(t, plusDays(t, 30)).map((h) => ({ date: h.date, country: h.country, name: h.name })),
      };
    },
  }),
  tool({
    name: "sensus_search", title: "Search Sensus OS", readOnly: true,
    description: "Search clients, contacts, leads (by title or lead number), projects (by title or code), itineraries and suppliers by text.",
    schema: z.object({ query: z.string().min(2).max(80) }),
    run: async ({ sb }, { query }) => {
      const q = like(query);
      const num = /^\d{5,}$/.test(query.trim()) ? Number(query.trim()) : null;
      const [clients, contacts, leads, projects, itins, suppliers] = await Promise.all([
        sb.from("clients").select("id, name, kind, market").ilike("name", q).limit(10),
        sb.from("contacts").select("id, full_name, email, phone, clients(name)").or(`full_name.ilike.${q},email.ilike.${q}`).limit(10),
        num ? sb.from("leads").select("id, number, title, stage, clients(name)").eq("number", num).limit(5) : sb.from("leads").select("id, number, title, stage, clients(name)").ilike("title", q).limit(10),
        sb.from("projects").select("id, code, title, status, start_date").or(`title.ilike.${q},code.ilike.${q}`).limit(10),
        sb.from("itineraries").select("id, title, client_name, status, start_date").or(`title.ilike.${q},client_name.ilike.${q}`).limit(10),
        sb.from("suppliers").select("id, name, category, city, country").or(`name.ilike.${q},city.ilike.${q}`).limit(10),
      ]);
      return { clients: clients.data ?? [], contacts: contacts.data ?? [], leads: leads.data ?? [], projects: projects.data ?? [], itineraries: itins.data ?? [], suppliers: suppliers.data ?? [] };
    },
  }),

  // ── leads ──
  tool({
    name: "list_leads", title: "List leads", readOnly: true,
    description: `List pipeline leads, newest first. Stages: ${ALL_STAGES.join(", ")}.`,
    schema: z.object({ stage: z.enum(ALL_STAGES).optional(), open_only: z.boolean().default(true).describe("Hide Won and Lost"), limit: z.number().int().min(1).max(100).default(30) }),
    run: async ({ sb }, { stage, open_only, limit }) => {
      let q = sb.from("leads").select("id, number, title, stage, kind, destinations, start_date, pax, estimated_value_eur, clients(name)").order("created_at", { ascending: false }).limit(limit);
      if (stage) q = q.eq("stage", stage); else if (open_only) q = q.not("stage", "in", "(Won,Lost)");
      return { leads: (await q).data ?? [] };
    },
  }),
  tool({
    name: "get_lead", title: "Get a lead", readOnly: true,
    description: "Everything about one lead: client, contact, proposals, itineraries, linked emails and events. Accepts the lead number (e.g. 680735) or id.",
    schema: z.object({ lead: z.string().describe("Lead number or id") }),
    run: async ({ sb, origin }, { lead }) => {
      const l = await findLead(sb, lead);
      const [props, itins, mails, evs] = await Promise.all([
        sb.from("proposals").select("id, version, status, quote_currency, pax, share_token, proposal_lines(sell_total_quote)").eq("lead_id", l.id).order("version", { ascending: false }),
        sb.from("itineraries").select("id, title, status, share_token").eq("lead_id", l.id),
        sb.from("email_links").select("subject, sender, received_at, body_text").eq("lead_id", l.id).order("received_at", { ascending: false }).limit(10),
        sb.from("events").select("id, starts_on, starts_at, title, kind, done").eq("lead_id", l.id).order("starts_on"),
      ]);
      return {
        lead: l, link: `${origin}/pipeline/${l.id}`,
        proposals: (props.data ?? []).map((p) => ({ id: p.id, version: p.version, status: p.status, currency: p.quote_currency, pax: p.pax,
          total_sell: round2((p.proposal_lines ?? []).reduce((a: number, x: { sell_total_quote: number }) => a + Number(x.sell_total_quote), 0)),
          client_link: p.status === "Sent" || p.status === "Approved" ? `${origin}/p/${p.share_token}` : null })),
        itineraries: (itins.data ?? []).map((i) => ({ id: i.id, title: i.title, status: i.status, client_link: i.status === "Shared" ? `${origin}/i/${i.share_token}` : null })),
        linked_emails: (mails.data ?? []).map((m) => ({ ...m, body_text: (m.body_text ?? "").slice(0, 3000) })),
        events: evs.data ?? [],
      };
    },
  }),
  tool({
    name: "create_lead", title: "Create a lead", readOnly: false,
    description: "Create a new pipeline lead (gets the next lead number). Reuses the client if one with the same name exists; adds the contact. Destinations are ISO country codes (PT, ES, FR, IT, CV, BR, AR, CL, CO, MX…).",
    schema: z.object({
      title: z.string().min(2).max(200).describe("e.g. 'Pharma incentive Lisbon, 120 pax'"),
      client_name: z.string().min(1).max(200), client_kind: z.enum(["corporate", "agency", "direct"]).default("corporate"),
      contact_name: z.string().max(200).optional(), contact_email: z.string().email().optional(), contact_phone: z.string().max(60).optional(),
      kind: z.enum(["MICE", "Leisure"]).default("MICE"),
      destinations: z.array(country).max(10).default([]),
      pax: z.number().int().positive().optional(),
      start_date: isoDate.optional(), end_date: isoDate.optional(), dates_text: z.string().max(200).optional(),
      market: z.string().max(100).optional().describe("Client's country/market"),
      source: z.string().max(100).optional(), estimated_value_eur: z.number().nonnegative().optional(),
    }),
    run: async (ctx, i) => {
      const clientId = await ensureClient(ctx, i.client_name, i.client_kind, i.market);
      let contactId: string | null = null;
      if (i.contact_name || i.contact_email) {
        const c = await ctx.sb.from("contacts").insert({ client_id: clientId, full_name: i.contact_name || i.contact_email, email: i.contact_email?.toLowerCase() ?? null, phone: i.contact_phone ?? null }).select("id").single();
        contactId = c.data?.id ?? null;
      }
      const r = await ctx.sb.from("leads").insert({
        title: i.title, client_id: clientId, contact_id: contactId, kind: i.kind, destinations: i.destinations, pax: i.pax ?? null,
        start_date: i.start_date ?? null, end_date: i.end_date ?? null, dates_text: i.dates_text ?? null, market: i.market ?? null,
        source: i.source ?? "Claude", estimated_value_eur: i.estimated_value_eur ?? null, owner_id: ctx.me.id,
      }).select("id, number").single();
      const l = must(r, "Saving the lead");
      return { created: true, lead_number: l.number, id: l.id, link: `${ctx.origin}/pipeline/${l.id}` };
    },
  }),
  tool({
    name: "update_lead", title: "Update a lead", readOnly: false,
    description: `Change a lead's stage or details. Stages: ${ALL_STAGES.join(", ")}. A lost_reason is useful when moving to Lost.`,
    schema: z.object({
      lead: z.string().describe("Lead number or id"),
      stage: z.enum(ALL_STAGES).optional(), title: z.string().max(200).optional(), pax: z.number().int().positive().optional(),
      start_date: isoDate.optional(), end_date: isoDate.optional(), dates_text: z.string().max(200).optional(),
      destinations: z.array(country).max(10).optional(), estimated_value_eur: z.number().nonnegative().optional(), lost_reason: z.string().max(500).optional(),
    }),
    run: async ({ sb, origin }, { lead, ...rest }) => {
      const l = await findLead(sb, lead);
      const upd = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined));
      if (!Object.keys(upd).length) throw new ToolError("Nothing to change.");
      must(await sb.from("leads").update({ ...upd, updated_at: new Date().toISOString() }).eq("id", l.id).select("id").single(), "Updating the lead");
      return { updated: true, lead_number: l.number, changed: Object.keys(upd), link: `${origin}/pipeline/${l.id}` };
    },
  }),

  // ── proposals ──
  tool({
    name: "get_proposal", title: "Get a proposal", readOnly: true,
    description: `A proposal with its days and services: client prices plus internal net cost, margin and supplier per line, and totals. ${INTERNAL_NOTE}`,
    schema: z.object({ proposal_id: uuid }),
    run: async ({ sb, origin }, { proposal_id }) => {
      const p = must(await sb.from("proposals").select("*, leads(id, number, title)").eq("id", proposal_id).maybeSingle(), "Proposal");
      const [days, lines] = await Promise.all([
        sb.from("proposal_days").select("day_number, title").eq("proposal_id", proposal_id).order("day_number"),
        sb.from("proposal_lines").select("id, day_number, sort, service, description, basis, units, sell_total_quote, proposal_line_costs(*)").eq("proposal_id", proposal_id).order("day_number").order("sort"),
      ]);
      const fx = (p.fx ?? { EUR: 1 }) as Fx;
      const settings = { pax: p.pax, foc_places: p.foc_places, quote_currency: p.quote_currency, fx };
      type LRow = { id: string; day_number: number; sort: number; service: string; description: string | null; basis: Basis; units: number; sell_total_quote: number;
        proposal_line_costs: { supplier_id: string | null; supplier_text: string | null; net_unit: number; net_currency: string; margin_pct: number; is_estimate: boolean } | null };
      const rows = (lines.data ?? []) as unknown as LRow[];
      const li: LineInput[] = rows.map((l) => ({ id: l.id, day_number: l.day_number, sort: l.sort, service: l.service, description: l.description ?? "", basis: l.basis, units: Number(l.units),
        supplier_id: l.proposal_line_costs?.supplier_id ?? null, supplier_text: l.proposal_line_costs?.supplier_text ?? "", net_unit: Number(l.proposal_line_costs?.net_unit ?? 0),
        net_currency: l.proposal_line_costs?.net_currency ?? "EUR", margin_pct: Number(l.proposal_line_costs?.margin_pct ?? 0), is_estimate: !!l.proposal_line_costs?.is_estimate }));
      const t = proposalTotals(li, settings);
      return {
        note: INTERNAL_NOTE,
        proposal: { id: p.id, version: p.version, status: p.status, lead: p.leads, currency: p.quote_currency, pax: p.pax, foc_places: p.foc_places, single_supplement: p.single_supplement, valid_until: p.valid_until, intro: p.intro, fx_locked: fx },
        client_link: p.status === "Sent" || p.status === "Approved" ? `${origin}/p/${p.share_token}` : null, edit_link: `${origin}/proposals/${p.id}`,
        days: days.data ?? [],
        lines: li.map((l, i) => ({ day: l.day_number, service: l.service, description: l.description, basis: l.basis, units: l.units, sell_total: Number(rows[i]?.sell_total_quote ?? 0),
          internal: { net_unit: l.net_unit, net_currency: l.net_currency, margin_pct: l.margin_pct, supplier: l.supplier_text, is_estimate: l.is_estimate } })),
        totals: { sell: round2(t.sell), per_paying_person_sharing_double: round2(t.perPayingPerson), internal: { net: round2(t.net), margin: round2(t.margin), margin_pct: round2(t.marginPct) } },
      };
    },
  }),
  tool({
    name: "create_proposal", title: "Create a draft proposal", readOnly: false,
    description: `Create a new Draft proposal version for a lead, with days and priced services. Sell prices are calculated by Sensus OS from net + margin, at today's ECB rates (locked on the proposal). Sensus quotation rules: per-person prices are for one person sharing a double room (single supplement separate); FOC places are costed and spread over paying travellers (set foc_places, use basis 'pax'); standard meal allowance is US$60 per person per meal with one alcoholic drink (net_unit 60, net_currency USD). The person reviews and sends it from Sensus OS. ${INTERNAL_NOTE}`,
    schema: z.object({
      lead: z.string().describe("Lead number or id"),
      quote_currency: z.enum(CURRENCIES).default("EUR"), pax: z.number().int().positive(), foc_places: z.number().int().min(0).default(0),
      single_supplement: z.number().nonnegative().optional().describe("In the quote currency, per person"), valid_until: isoDate.optional(),
      intro: z.string().max(4000).optional().describe("Client-facing introduction"),
      days: z.array(z.string().max(200)).min(1).max(60).describe("Day titles in order, e.g. ['Arrival in Lisbon', 'Sintra & Cascais']"),
      lines: z.array(lineSchema).max(300),
    }),
    run: async ({ sb, me, origin }, i) => {
      const l = await findLead(sb, i.lead);
      const { data: last } = await sb.from("proposals").select("version").eq("lead_id", l.id).order("version", { ascending: false }).limit(1).maybeSingle();
      const rates = await ecbRates();
      const fx: Fx = { EUR: 1 };
      for (const c of CURRENCIES) if (c !== "EUR") fx[c] = Number(rates[c]) || DEFAULT_FX[c];
      const p = must(await sb.from("proposals").insert({
        lead_id: l.id, version: (last?.version ?? 0) + 1, quote_currency: i.quote_currency, pax: i.pax, foc_places: i.foc_places, single_supplement: i.single_supplement ?? null,
        valid_until: i.valid_until ?? plusDays(today(), 30), fx, intro: i.intro ?? null, ai_drafted: true, created_by: me.id,
      }).select("id, version").single(), "Saving the proposal");
      const settings = { pax: i.pax, foc_places: i.foc_places, quote_currency: i.quote_currency, fx };
      await sb.from("proposal_days").insert(i.days.map((t, n) => ({ proposal_id: p.id, day_number: n + 1, title: t })));
      const lines = i.lines.map((x, n) => ({ id: crypto.randomUUID(), day_number: Math.min(x.day, i.days.length), sort: n, service: x.service, description: x.description ?? "", basis: x.basis as Basis, units: x.units,
        supplier_id: null, supplier_text: x.supplier ?? "", net_unit: x.net_unit, net_currency: x.net_currency, margin_pct: x.margin_pct, is_estimate: x.is_estimate }));
      if (lines.length) {
        must(await sb.from("proposal_lines").insert(lines.map((x) => ({ id: x.id, proposal_id: p.id, day_number: x.day_number, sort: x.sort, service: x.service, description: x.description || null, basis: x.basis, units: x.units, sell_total_quote: round2(lineSellQuote(x, settings)) }))).select("id"), "Saving the services");
        must(await sb.from("proposal_line_costs").insert(lines.map((x) => ({ line_id: x.id, supplier_text: x.supplier_text || null, net_unit: x.net_unit, net_currency: x.net_currency, margin_pct: x.margin_pct, is_estimate: x.is_estimate }))).select("line_id"), "Saving the internal prices");
      }
      if (l.stage === "New") await sb.from("leads").update({ stage: "Qualifying" }).eq("id", l.id);
      const t = proposalTotals(lines, settings);
      return { created: true, proposal_id: p.id, version: p.version, status: "Draft", edit_link: `${origin}/proposals/${p.id}`,
        totals: { currency: i.quote_currency, sell: round2(t.sell), per_paying_person_sharing_double: round2(t.perPayingPerson), internal: { net: round2(t.net), margin_pct: round2(t.marginPct) } } };
    },
  }),

  // ── projects ──
  tool({
    name: "list_projects", title: "List projects", readOnly: true,
    description: "List projects (confirmed programmes), with status and dates. Statuses: Confirmed, In operation, Completed, Cancelled.",
    schema: z.object({ status: z.enum(["Confirmed", "In operation", "Completed", "Cancelled"]).optional(), limit: z.number().int().min(1).max(100).default(30) }),
    run: async ({ sb }, { status, limit }) => {
      let q = sb.from("projects").select("id, code, title, kind, status, start_date, end_date, pax, clients(name)").order("start_date", { ascending: false }).limit(limit);
      if (status) q = q.eq("status", status);
      return { projects: (await q).data ?? [] };
    },
  }),
  tool({
    name: "get_project", title: "Get a project with its finance", readOnly: true,
    description: `A project with services, expenses, payments received, schedule and the margin calculation (planned and actual/forecast). Accepts the project code (lead number) or id. ${INTERNAL_NOTE}`,
    schema: z.object({ project: z.string().describe("Project code or id") }),
    run: async ({ sb, origin }, { project }) => {
      const p = await findProject(sb, project);
      const [svcs, exps, pays, evs] = await Promise.all([
        sb.from("project_services").select("id, service, sell_eur, project_service_costs(net_eur, suppliers(name))").eq("project_id", p.id).order("sort"),
        sb.from("expenses").select("id, spent_on, supplier_name, description, amount, currency, amount_eur, category, service_id, status").eq("project_id", p.id).order("spent_on"),
        sb.from("client_payments").select("received_on, amount_eur, reference").eq("project_id", p.id).order("received_on"),
        sb.from("events").select("id, starts_on, starts_at, title, kind, done").eq("project_id", p.id).order("starts_on"),
      ]);
      type Svc = { id: string; service: string; sell_eur: number; project_service_costs: { net_eur: number; suppliers: { name: string } | null } | null };
      const services: ServiceRow[] = ((svcs.data ?? []) as unknown as Svc[]).map((s) => ({ id: s.id, service: s.service, sell_eur: Number(s.sell_eur), net_eur: Number(s.project_service_costs?.net_eur ?? 0), supplier: s.project_service_costs?.suppliers?.name ?? null }));
      const received = (pays.data ?? []).reduce((a, x) => a + Number(x.amount_eur), 0);
      const f = projectFinance(services, exps.data ?? [], p.status === "Completed", received);
      return {
        note: INTERNAL_NOTE, project: p, link: `${origin}/projects/${p.id}`,
        services: services.map((s) => ({ service: s.service, sell_eur: s.sell_eur, internal: { net_eur: s.net_eur, supplier: s.supplier, actual_spent_eur: round2(f.actualBy.get(s.id) ?? 0) } })),
        finance: { currency: "EUR", sell: round2(f.sell), received: round2(received), outstanding: round2(f.sell - received),
          internal: { planned_net: round2(f.net), planned_margin: round2(f.planned), planned_margin_pct: round2(f.plannedPct), actual_spent: round2(f.actual), extras_not_in_plan: round2(f.extras),
            margin: round2(f.margin), margin_pct: round2(f.marginPct), basis: p.status === "Completed" ? "final (actual spend)" : "forecast while running" } },
        expenses: { internal: exps.data ?? [] }, payments: { internal: pays.data ?? [] }, schedule: evs.data ?? [],
      };
    },
  }),

  // ── expenses ──
  tool({
    name: "list_expenses", title: "List expenses", readOnly: true,
    description: `List expenses (internal), filtered by project, status or dates. ${INTERNAL_NOTE}`,
    schema: z.object({ project: z.string().optional().describe("Project code or id"), status: z.enum(["To review", "Approved", "Rejected"]).optional(), from: isoDate.optional(), to: isoDate.optional(), limit: z.number().int().min(1).max(200).default(50) }),
    run: async ({ sb }, i) => {
      let q = sb.from("expenses").select("id, spent_on, supplier_name, description, amount, currency, amount_eur, category, status, projects(code, title)").order("spent_on", { ascending: false }).limit(i.limit);
      if (i.project) q = q.eq("project_id", (await findProject(sb, i.project)).id);
      if (i.status) q = q.eq("status", i.status);
      if (i.from) q = q.gte("spent_on", i.from);
      if (i.to) q = q.lte("spent_on", i.to);
      const rows = (await q).data ?? [];
      return { note: INTERNAL_NOTE, total_eur: round2(rows.filter((r) => r.status !== "Rejected").reduce((a, r) => a + Number(r.amount_eur), 0)), expenses: rows };
    },
  }),
  tool({
    name: "add_expense", title: "Add an expense", readOnly: false,
    description: `Record an expense (no receipt image; the person can attach it later in Sensus OS). Converted to EUR at the ECB rate of the expense date. Approved directly for admin/finance, otherwise 'To review'. Categories: ${EXPENSE_CATEGORIES.join(", ")}.`,
    schema: z.object({
      supplier_name: z.string().min(1).max(200), amount: z.number().positive(), currency: z.enum(CURRENCIES).default("EUR"),
      spent_on: isoDate.optional(), category: z.enum(EXPENSE_CATEGORIES).default("Other"), description: z.string().max(500).optional(),
      project: z.string().optional().describe("Project code or id"),
    }),
    run: async ({ sb, me }, i) => {
      const date = i.spent_on ?? today();
      const fx = i.currency === "EUR" ? { EUR: 1 } : await ecbRates(date);
      const amountEur = round2(i.amount / ((fx as Record<string, number>)[i.currency] || 1));
      const projectId = i.project ? (await findProject(sb, i.project)).id : null;
      const approver = me.role === "admin" || me.role === "finance";
      must(await sb.from("expenses").insert({ spent_on: date, supplier_name: i.supplier_name, description: i.description ?? null, amount: i.amount, currency: i.currency, amount_eur: amountEur,
        category: i.category, project_id: projectId, status: approver ? "Approved" : "To review", created_by: me.id, approved_by: approver ? me.id : null }).select("id").single(), "Saving the expense");
      return { created: true, amount_eur: amountEur, status: approver ? "Approved" : "To review" };
    },
  }),

  // ── calendar ──
  tool({
    name: "list_events", title: "Calendar: list events", readOnly: true,
    description: "Calendar events and reminders between two dates (default: next 30 days), plus project days and public holidays in the 10 Sensus countries.",
    schema: z.object({ from: isoDate.optional(), to: isoDate.optional(), include_done: z.boolean().default(false) }),
    run: async ({ sb, me }, i) => {
      const from = i.from ?? today(), to = i.to ?? plusDays(from, 30);
      let q = sb.from("events").select("id, starts_on, starts_at, title, kind, done, owner_id, projects(code, title), leads(number, title)").gte("starts_on", from).lte("starts_on", to).order("starts_on").order("starts_at", { nullsFirst: true });
      if (!i.include_done) q = q.eq("done", false);
      const [evs, projs] = await Promise.all([q, sb.from("projects").select("code, title, start_date, end_date, status").neq("status", "Cancelled").lte("start_date", to).gte("end_date", from)]);
      return {
        events: (evs.data ?? []).filter((e) => e.kind !== "reminder" || e.owner_id === me.id).map(({ owner_id, ...e }) => ({ ...e, mine: owner_id === me.id })),
        projects_on_the_ground: projs.data ?? [],
        public_holidays: holidaysBetween(from, to).map((h) => ({ date: h.date, country: h.country, name: h.name })),
      };
    },
  }),
  tool({
    name: "create_event", title: "Calendar: add event or reminder", readOnly: false,
    description: "Add a reminder (private to the person) or a meeting/project event, optionally linked to a project or lead.",
    schema: z.object({
      title: z.string().min(1).max(200), date: isoDate, time: time.optional(), kind: z.enum(["reminder", "meeting", "project"]).default("reminder"),
      project: z.string().optional().describe("Project code or id"), lead: z.string().optional().describe("Lead number or id"),
    }),
    run: async ({ sb, me, origin }, i) => {
      const project_id = i.project ? (await findProject(sb, i.project)).id : null;
      const lead_id = i.lead ? (await findLead(sb, i.lead)).id : null;
      const e = must(await sb.from("events").insert({ title: i.title, starts_on: i.date, starts_at: i.time ?? null, kind: i.kind, project_id, lead_id, owner_id: me.id }).select("id").single(), "Saving the event");
      return { created: true, id: e.id, link: `${origin}/calendar?m=${i.date.slice(0, 7)}&ev=${e.id}` };
    },
  }),
  tool({
    name: "complete_event", title: "Calendar: mark done", readOnly: false,
    description: "Mark a reminder or event as done.",
    schema: z.object({ event_id: uuid }),
    run: async ({ sb }, { event_id }) => {
      must(await sb.from("events").update({ done: true }).eq("id", event_id).select("id").single(), "Updating the event");
      return { done: true };
    },
  }),

  // ── notes ──
  tool({
    name: "search_notes", title: "Search notes", readOnly: true,
    description: "Search the person's notes and notes shared with the team (by title or text). Empty query returns the latest.",
    schema: z.object({ query: z.string().max(80).default(""), limit: z.number().int().min(1).max(50).default(15) }),
    run: async ({ sb, me }, { query, limit }) => {
      let q = sb.from("notes").select("id, title, body, shared, owner_id, updated_at, projects(code, title)").order("updated_at", { ascending: false }).limit(limit);
      if (query.trim()) q = q.or(`title.ilike.${like(query)},body.ilike.${like(query)}`);
      return { notes: ((await q).data ?? []).map(({ owner_id, body, ...n }) => ({ ...n, mine: owner_id === me.id, body: (body ?? "").slice(0, 4000) })) };
    },
  }),
  tool({
    name: "create_note", title: "Create a note", readOnly: false,
    description: "Save a note in Sensus OS (private to the person unless shared; can be linked to a project).",
    schema: z.object({ title: z.string().min(1).max(200), body: z.string().max(50000).default(""), shared: z.boolean().default(false), project: z.string().optional().describe("Project code or id") }),
    run: async ({ sb, me, origin }, i) => {
      const project_id = i.project ? (await findProject(sb, i.project)).id : null;
      const n = must(await sb.from("notes").insert({ owner_id: me.id, title: i.title, body: i.body, shared: i.shared, project_id }).select("id").single(), "Saving the note");
      return { created: true, link: `${origin}/notes?n=${n.id}` };
    },
  }),

  // ── itineraries ──
  tool({
    name: "list_itineraries", title: "List itineraries", readOnly: true,
    description: "List itineraries (Draft, Shared, Archived) with their client links.",
    schema: z.object({ status: z.enum(["Draft", "Shared", "Archived"]).optional(), limit: z.number().int().min(1).max(100).default(30) }),
    run: async ({ sb, origin }, { status, limit }) => {
      let q = sb.from("itineraries").select("id, title, client_name, start_date, pax, destinations, status, share_token, updated_at").order("updated_at", { ascending: false }).limit(limit);
      if (status) q = q.eq("status", status);
      return { itineraries: ((await q).data ?? []).map(({ share_token, ...i }) => ({ ...i, edit_link: `${origin}/itineraries/${i.id}`, client_link: i.status === "Shared" ? `${origin}/i/${share_token}` : null })) };
    },
  }),
  tool({
    name: "get_itinerary", title: "Get an itinerary", readOnly: true,
    description: "A full itinerary: trip details and every day with its items (times, places, descriptions, photos). Item internal_notes are staff-only.",
    schema: z.object({ itinerary_id: uuid }),
    run: async ({ sb, origin }, { itinerary_id }) => {
      const { row, days, items } = await loadItinPayload(sb, itinerary_id);
      const { share_token, ...it } = row;
      return {
        itinerary: it, edit_link: `${origin}/itineraries/${row.id}`, client_link: row.status === "Shared" ? `${origin}/i/${share_token}` : null,
        days: days.map((d) => ({ day: d.day_number, title: d.title, city: d.city, description: d.description, photo_url: d.photo_url,
          items: items.filter((x) => x.day_number === d.day_number).map((x) => ({ kind: x.kind, title: x.title, start_time: x.start_time, end_time: x.end_time, location: x.location, address: x.address, description: x.description, photo_url: x.photo_url, photo_credit: x.photo_credit, link_url: x.link_url, booking_ref: x.booking_ref, internal_notes: x.internal_notes })) })),
      };
    },
  }),
  tool({
    name: "create_itinerary", title: "Create an itinerary", readOnly: false,
    description: `Create a day-by-day traveller itinerary (Travefy style) in Sensus OS, as a Draft. Item kinds: ${KINDS.map((k) => k.id).join(", ")}. No prices in itineraries. Use real places, realistic timings, warm concise descriptions. Photos are optional https image URLs; the person can add photos later in the builder.`,
    schema: z.object({
      title: z.string().min(2).max(200), subtitle: z.string().max(300).optional(), client_name: z.string().max(200).optional(),
      start_date: isoDate.optional(), pax: z.number().int().positive().optional(), destinations: z.array(country).max(12).default([]),
      intro: z.string().max(5000).optional(), contacts: z.string().max(3000).optional().describe("Shown to travellers: duty phone, guide, emergency"),
      lead: z.string().optional().describe("Lead number or id to link"), project: z.string().optional().describe("Project code or id to link"),
      days: z.array(daySchema).min(1).max(60),
    }),
    run: async ({ sb, me, origin }, i) => {
      const lead_id = i.lead ? (await findLead(sb, i.lead)).id : null;
      const project_id = i.project ? (await findProject(sb, i.project)).id : null;
      const it = must(await sb.from("itineraries").insert({ title: i.title, client_name: i.client_name ?? null, start_date: i.start_date ?? null, pax: i.pax ?? null, destinations: i.destinations, lead_id, project_id, created_by: me.id }).select("id").single(), "Creating the itinerary");
      const c = cleanPayload(toPayload({ ...i, client_name: i.client_name ?? "", start_date: i.start_date ?? "", pax: i.pax ?? null } as Partial<ItPayload["header"]>, i.days));
      const r = await sb.rpc("save_itinerary", { p_id: it.id, p_header: c.header, p_days: c.days, p_items: c.items });
      if (r.error) throw new ToolError(`Saving the days failed: ${r.error.message}`);
      return { created: true, id: it.id, status: "Draft", days: c.days.length, items: c.items.length, edit_link: `${origin}/itineraries/${it.id}`, preview_link: `${origin}/itineraries/${it.id}/preview` };
    },
  }),
  tool({
    name: "update_itinerary", title: "Update an itinerary", readOnly: false, destructive: true,
    description: "Replace an itinerary's trip details and/or its full list of days. Read it first with get_itinerary, then send back the complete new version (days you leave out are removed). Fields you omit in the trip details keep their current value.",
    schema: z.object({
      itinerary_id: uuid,
      title: z.string().max(200).optional(), subtitle: z.string().max(300).optional(), client_name: z.string().max(200).optional(), start_date: isoDate.optional(),
      pax: z.number().int().positive().optional(), destinations: z.array(country).max(12).optional(), intro: z.string().max(5000).optional(), contacts: z.string().max(3000).optional(),
      days: z.array(daySchema).min(1).max(60).optional().describe("The complete new list of days; omit to keep the current days"),
    }),
    run: async ({ sb, origin }, { itinerary_id, days, ...h }) => {
      const cur = await loadItinPayload(sb, itinerary_id);
      const r0 = cur.row;
      const header = {
        title: h.title ?? r0.title, subtitle: h.subtitle ?? r0.subtitle ?? "", client_name: h.client_name ?? r0.client_name ?? "", start_date: h.start_date ?? r0.start_date ?? "",
        pax: h.pax ?? r0.pax, destinations: h.destinations ?? r0.destinations ?? [], cover_url: r0.cover_url ?? "", cover_credit: r0.cover_credit ?? "",
        intro: h.intro ?? r0.intro ?? "", contacts: h.contacts ?? r0.contacts ?? "", internal_notes: r0.internal_notes ?? "",
      };
      const s = (v: unknown) => (v == null ? "" : String(v));
      const payload: ItPayload = days ? toPayload(header, days) : {
        header,
        days: cur.days.map((d) => ({ day_number: d.day_number, title: s(d.title), city: s(d.city), description: s(d.description), photo_url: s(d.photo_url), photo_credit: s(d.photo_credit) })),
        items: cur.items.map((x) => ({ ...x, start_time: s(x.start_time).slice(0, 5), end_time: s(x.end_time).slice(0, 5) })),
      };
      payload.header = header as ItPayload["header"];
      const c = cleanPayload(payload);
      const r = await sb.rpc("save_itinerary", { p_id: itinerary_id, p_header: c.header, p_days: c.days, p_items: c.items });
      if (r.error) throw new ToolError(`Saving failed: ${r.error.message}`);
      return { updated: true, days: c.days.length, items: c.items.length, edit_link: `${origin}/itineraries/${itinerary_id}` };
    },
  }),
  tool({
    name: "share_itinerary", title: "Share or unshare an itinerary", readOnly: false,
    description: "Turn the traveller link of an itinerary on (Shared) or off (Draft). Returns the client link. Only share when the person asked to.",
    schema: z.object({ itinerary_id: uuid, share: z.boolean() }),
    run: async ({ sb, origin }, { itinerary_id, share }) => {
      const r = must(await sb.from("itineraries").update({ status: share ? "Shared" : "Draft", updated_at: new Date().toISOString() }).eq("id", itinerary_id).select("share_token").single(), "Updating the itinerary");
      return { status: share ? "Shared" : "Draft", client_link: share ? `${origin}/i/${r.share_token}` : null };
    },
  }),

  // ── suppliers & reference ──
  tool({
    name: "search_suppliers", title: "Search suppliers", readOnly: true,
    description: "Search Sensus suppliers (hotels, venues, transport, activities, guides, restaurants) by name, city, country or category.",
    schema: z.object({ query: z.string().max(80).default(""), category: z.enum(["Hotel", "Venue", "Transport", "Activity", "Guides", "Restaurant", "Other"]).optional(), country: country.optional(), limit: z.number().int().min(1).max(100).default(30) }),
    run: async ({ sb }, i) => {
      let q = sb.from("suppliers").select("id, name, category, city, country, payment_terms, rating, email, phone, notes").order("name").limit(i.limit);
      if (i.query.trim()) q = q.or(`name.ilike.${like(i.query)},city.ilike.${like(i.query)}`);
      if (i.category) q = q.eq("category", i.category);
      if (i.country) q = q.eq("country", i.country);
      return { suppliers: (await q).data ?? [] };
    },
  }),
  tool({
    name: "add_supplier", title: "Add a supplier", readOnly: false,
    description: "Add a supplier to Sensus OS.",
    schema: z.object({
      name: z.string().min(1).max(200), category: z.enum(["Hotel", "Venue", "Transport", "Activity", "Guides", "Restaurant", "Other"]).default("Other"),
      city: z.string().max(120).optional(), country: country.optional(), email: z.string().email().optional(), phone: z.string().max(60).optional(),
      payment_terms: z.string().max(200).optional(), rating: z.number().int().min(1).max(5).optional(), notes: z.string().max(3000).optional(),
    }),
    run: async ({ sb }, i) => {
      const s = must(await sb.from("suppliers").insert(i).select("id").single(), "Saving the supplier");
      return { created: true, id: s.id };
    },
  }),
  tool({
    name: "public_holidays", title: "Public holidays", readOnly: true,
    description: `National public holidays (and bank holidays such as Brazil's Carnival) between two dates for the Sensus countries: ${COUNTRIES.map((c) => `${c.code} ${c.name}`).join(", ")}.`,
    schema: z.object({ from: isoDate, to: isoDate, countries: z.array(country).max(10).optional() }),
    run: async (_ctx, { from, to, countries }) => {
      if (to < from || to > plusDays(from, 800)) throw new ToolError("Choose a range of up to about two years.");
      return { holidays: holidaysBetween(from, to, countries).map((h) => ({ date: h.date, country: h.country, name: h.name, local_name: h.local })) };
    },
  }),
];

export const toolByName = (name: string) => TOOLS.find((t) => t.name === name);

/** Runs one action with input validation. Always returns a plain object (errors included) for Claude to read. */
export async function runTool(ctx: AgentCtx, name: string, input: unknown): Promise<{ ok: boolean; result: unknown }> {
  const t = toolByName(name);
  if (!t) return { ok: false, result: { error: `Unknown action ${name}` } };
  const parsed = t.schema.safeParse(input ?? {});
  if (!parsed.success) return { ok: false, result: { error: "Invalid input", issues: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) } };
  try {
    return { ok: true, result: await t.run(ctx, parsed.data as never) };
  } catch (e) {
    return { ok: false, result: { error: e instanceof ToolError ? e.message : "Something went wrong in Sensus OS. Try again or check the page." } };
  }
}
