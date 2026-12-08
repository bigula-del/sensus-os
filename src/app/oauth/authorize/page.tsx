import type { Metadata } from "next";
import { requireStaff } from "@/lib/auth";
import { MCP_URL, redirectMatches } from "@/lib/agent/oauth";
import { supabaseAdmin } from "@/lib/supabase/server";
import { approve, deny } from "./actions";

export const metadata: Metadata = { title: "Connect Claude", robots: { index: false } };

type SP = Record<string, string | undefined>;

function Card({ children }: { children: React.ReactNode }) {
  return (
    <main className="login">
      <div className="panel pad stack" style={{ width: "min(480px, 100%)", gap: 18 }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/brand/lockup-black.png" alt="sensus" style={{ width: 150 }} />
        {children}
      </div>
    </main>
  );
}

/** Consent screen: the signed-in person lets Claude work in Sensus OS on their behalf. */
export default async function Authorize({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const { profile } = await requireStaff();
  const bad = (msg: string) => <Card><h1 style={{ fontSize: 22 }}>This link can&apos;t be used</h1><p>{msg}</p><p className="note">Start the connection again from Claude: Settings → Connectors.</p></Card>;
  if (sp.invalid) return bad("The approval request was not valid.");
  const clientId = sp.client_id ?? "", redirectUri = sp.redirect_uri ?? "";
  if (sp.response_type !== "code") return bad("Unsupported request type.");
  if (!sp.code_challenge || sp.code_challenge_method !== "S256") return bad("A secure (PKCE) request is required.");
  if (sp.resource && sp.resource.replace(/\/$/, "") !== MCP_URL) return bad("This request is for a different service.");
  const { data: client } = await supabaseAdmin().from("oauth_clients").select("client_name, redirect_uris").eq("client_id", clientId).maybeSingle();
  if (!client) return bad("Unknown application. Remove the connector in Claude and add it again.");
  if (!redirectMatches(client.redirect_uris, redirectUri)) return bad("The return address is not allowed.");
  const host = new URL(redirectUri).host;
  const loopback = /^(localhost|127\.0\.0\.1)(:|$)/.test(host);
  const hidden = (["client_id", "redirect_uri", "state", "code_challenge", "scope", "resource"] as const).map((k) => <input key={k} type="hidden" name={k} value={sp[k] ?? ""} />);

  return (
    <Card>
      <div>
        <h1 style={{ fontSize: 24 }}>Connect Claude to Sensus OS</h1>
        <p className="sub" style={{ marginTop: 6 }}>Signed in as <b>{profile.full_name}</b></p>
      </div>
      <p><b>{client.client_name || "Claude"}</b> wants to work in Sensus OS as you. It will be able to:</p>
      <ul style={{ margin: 0, paddingLeft: 20, lineHeight: 1.7 }}>
        <li>read and update leads, clients, proposals, projects and itineraries</li>
        <li>read project finance and expenses, and add expenses</li>
        <li>read and add calendar events, reminders and notes</li>
      </ul>
      <p className="note">It sees only what you can see in Sensus OS, never the HR area, and you can switch it off any time in Settings → Claude. You will return to <b>{host}</b>.</p>
      {loopback && <p className="err">This request comes from a program on your own computer (Claude Code). Only continue if you started it yourself.</p>}
      <div className="row" style={{ gap: 8 }}>
        <form action={approve}>{hidden}<button className="btn primary">Allow</button></form>
        <form action={deny}>{hidden}<button className="btn ghost">Cancel</button></form>
      </div>
    </Card>
  );
}
