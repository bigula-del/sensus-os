"use server";

import { redirect } from "next/navigation";
import { requireStaff } from "@/lib/auth";
import { createCode, redirectMatches } from "@/lib/agent/oauth";
import { supabaseAdmin } from "@/lib/supabase/server";

/** The person approved: create a one-time code and send them back to Claude. */
export async function approve(fd: FormData) {
  const { user } = await requireStaff();
  const g = (k: string) => String(fd.get(k) ?? "");
  const clientId = g("client_id"), redirectUri = g("redirect_uri"), state = g("state"), challenge = g("code_challenge");
  const { data: client } = await supabaseAdmin().from("oauth_clients").select("redirect_uris").eq("client_id", clientId).maybeSingle();
  if (!client || !redirectMatches(client.redirect_uris, redirectUri) || !/^[A-Za-z0-9\-_]{43}$/.test(challenge)) redirect("/oauth/authorize?invalid=1");
  let target: string;
  try {
    const code = await createCode({ clientId, profileId: user.id, redirectUri, codeChallenge: challenge, scope: g("scope") || "sensus", resource: g("resource") || null });
    const u = new URL(redirectUri);
    u.searchParams.set("code", code);
    if (state) u.searchParams.set("state", state);
    target = u.toString();
  } catch (e) {
    const u = new URL(redirectUri);
    u.searchParams.set("error", "server_error");
    u.searchParams.set("error_description", e instanceof Error ? e.message.slice(0, 150) : "Approval failed");
    if (state) u.searchParams.set("state", state);
    target = u.toString();
  }
  redirect(target);
}

export async function deny(fd: FormData) {
  await requireStaff();
  const clientId = String(fd.get("client_id") ?? ""), redirectUri = String(fd.get("redirect_uri") ?? ""), state = String(fd.get("state") ?? "");
  const { data: client } = await supabaseAdmin().from("oauth_clients").select("redirect_uris").eq("client_id", clientId).maybeSingle();
  if (!client || !redirectMatches(client.redirect_uris, redirectUri)) redirect("/");
  const u = new URL(redirectUri);
  u.searchParams.set("error", "access_denied");
  if (state) u.searchParams.set("state", state);
  redirect(u.toString());
}
