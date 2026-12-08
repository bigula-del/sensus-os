import type { Metadata } from "next";
import Link from "next/link";
import { requireStaff } from "@/lib/auth";
import { aiEnabled } from "@/lib/ai";
import { MCP_URL } from "@/lib/agent/oauth";
import { supabaseAdmin } from "@/lib/supabase/server";
import { revokeConnection } from "./actions";
import { CopyField } from "./copy";

export const metadata: Metadata = { title: "Claude" };

const when = (s: string | null) => (s ? new Date(s).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Lisbon" }) : "never");

export default async function ClaudeSettings() {
  const { user } = await requireStaff();
  let grants: { id: string; client_name: string | null; created_at: string; last_used_at: string | null }[] = [];
  let dbReady = true;
  try {
    const { data, error } = await supabaseAdmin().from("oauth_grants").select("id, client_name, created_at, last_used_at").eq("profile_id", user.id).is("revoked_at", null).order("created_at", { ascending: false });
    if (error) dbReady = false;
    grants = data ?? [];
  } catch {
    dbReady = false;
  }

  return (
    <>
      <div className="head"><div><h1>Claude</h1><p className="sub">Two ways to work with Claude in Sensus OS. Both see only what you can see, never HR.</p></div></div>
      {!dbReady && <p className="err" style={{ marginBottom: 14 }}>Waiting for the Claude database step (see the instructions from Claude).</p>}

      <section className="panel pad stack" style={{ marginBottom: 16 }}>
        <div><h3>1 · Use Sensus OS from the Claude app</h3><p className="note">Keep working in Claude (computer or phone), with your memory and other connectors. Claude reads and updates Sensus OS directly. Included in your Claude plan.</p></div>
        <ol style={{ margin: 0, paddingLeft: 20, lineHeight: 1.8 }}>
          <li>In Claude, open <b>Settings → Connectors</b> and click <b>Add custom connector</b>.</li>
          <li>Name: <b>Sensus OS</b>. Address (copy it here):</li>
        </ol>
        <CopyField value={MCP_URL} />
        <ol start={3} style={{ margin: 0, paddingLeft: 20, lineHeight: 1.8 }}>
          <li>Click <b>Add</b>, then <b>Connect</b>. A Sensus OS page opens: check it says your name and click <b>Allow</b>.</li>
          <li>In any chat, ask for example: <i>“In Sensus OS, what are my open leads?”</i></li>
        </ol>
        <div>
          <h4 style={{ margin: "8px 0 6px" }}>Your connections</h4>
          {grants.length ? (
            <ul className="agenda">
              {grants.map((g) => (
                <li key={g.id} style={{ gridTemplateColumns: "1fr auto" }}>
                  <div><b>{g.client_name || "Claude"}</b><div className="note">Connected {when(g.created_at)} · last used {when(g.last_used_at)}</div></div>
                  <form action={revokeConnection}><input type="hidden" name="id" value={g.id} /><button className="btn sm ghost" style={{ color: "var(--bad)" }}>Disconnect</button></form>
                </li>
              ))}
            </ul>
          ) : <p className="note">No Claude connection yet.</p>}
        </div>
      </section>

      <section className="panel pad stack">
        <div><h3>2 · Claude inside Sensus OS</h3><p className="note">A Claude assistant in the menu, for you and your team, working on Sensus OS data. Uses the Anthropic API key in Vercel and is billed per use, separately from Claude plans.</p></div>
        <p>{aiEnabled() ? <span className="okmsg">Switched on.</span> : <span className="err">Switched off: the ANTHROPIC_API_KEY setting is missing in Vercel.</span>}</p>
        <div><Link className="btn primary" href="/assistant">Open the assistant</Link></div>
      </section>
    </>
  );
}
