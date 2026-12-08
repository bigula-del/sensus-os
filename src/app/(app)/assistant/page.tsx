import type { Metadata } from "next";
import Link from "next/link";
import { requireStaff } from "@/lib/auth";
import { aiEnabled } from "@/lib/ai";
import type { Block } from "@/lib/agent/assistant";
import { toolByName } from "@/lib/agent/tools";
import { deleteThread } from "./actions";
import { Chat, type View } from "./chat";

export const metadata: Metadata = { title: "Claude" };
export const maxDuration = 180;

/** Turns stored API messages into what the person sees: their text, Claude's text, and the actions Claude took. */
function toView(rows: { role: string; content: Block[] }[]): View[] {
  const out: View[] = [];
  const results = new Map<string, boolean>();
  for (const r of rows) for (const b of r.content) if (b.type === "tool_result") results.set(b.tool_use_id, !b.is_error);
  for (const r of rows) {
    if (r.role === "user") {
      const text = r.content.filter((b) => b.type === "text").map((b) => (b as { text: string }).text).join("\n");
      if (text) out.push({ who: "me", text });
      continue;
    }
    for (const b of r.content) {
      if (b.type === "text" && b.text.trim()) out.push({ who: "claude", text: b.text });
      if (b.type === "tool_use") out.push({ who: "step", text: toolByName(b.name)?.title ?? b.name, ok: results.get(b.id) ?? true });
    }
  }
  return out;
}

export default async function AssistantPage({ searchParams }: { searchParams: Promise<{ t?: string }> }) {
  const { t } = await searchParams;
  const { sb, profile } = await requireStaff();
  const { data: threads, error } = await sb.from("assistant_threads").select("id, title, updated_at").order("updated_at", { ascending: false }).limit(60);
  const current = t && (threads ?? []).some((x) => x.id === t) ? t : null;
  const { data: rows } = current ? await sb.from("assistant_messages").select("role, content").eq("thread_id", current).order("created_at") : { data: [] };
  const on = aiEnabled();

  return (
    <>
      <div className="head">
        <div><h1>Claude</h1><p className="sub">Ask anything about your leads, proposals, projects, itineraries, calendar and finance. Claude can also create and update them for you.</p></div>
        <div className="row"><Link className="btn" href="/settings/claude">Use Claude from the Claude app</Link><Link className="btn primary" href="/assistant">+ New conversation</Link></div>
      </div>
      {!on && <p className="err" style={{ marginBottom: 14 }}>The assistant is switched off until the AI key (ANTHROPIC_API_KEY) is added in Vercel. You can already use Claude with Sensus OS from the Claude app: see “Use Claude from the Claude app”.</p>}
      {error && <p className="err" style={{ marginBottom: 14 }}>Conversations are waiting for the Claude database step.</p>}
      <div className="panel split" style={{ minHeight: "calc(100vh - 220px)" }}>
        <div className="listcol" style={{ padding: 0 }}>
          {(threads ?? []).length ? (threads ?? []).map((x) => (
            <div key={x.id} className="row" style={{ flexWrap: "nowrap", gap: 0, borderBottom: "1px solid var(--line)", background: x.id === current ? "var(--soft)" : undefined }}>
              <Link href={`/assistant?t=${x.id}`} aria-current={x.id === current} style={{ flex: 1, minWidth: 0, padding: "10px 14px", textDecoration: "none" }}>
                <span style={{ display: "block", fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{x.title}</span>
                <span className="note">{new Date(x.updated_at).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}</span>
              </Link>
              <form action={deleteThread}><input type="hidden" name="id" value={x.id} /><button className="x" aria-label={`Delete conversation ${x.title}`} title="Delete">✕</button></form>
            </div>
          )) : <div className="empty">No conversations yet.</div>}
        </div>
        <Chat key={current ?? "new"} threadId={current} initial={toView((rows ?? []) as { role: string; content: Block[] }[])} enabled={on && !error} name={profile.full_name.split(" ")[0] ?? ""} />
      </div>
    </>
  );
}
