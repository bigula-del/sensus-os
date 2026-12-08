import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from "@/lib/supabase/config";
import { supabaseAdmin } from "@/lib/supabase/server";
import type { Role } from "@/lib/auth";

/**
 * OAuth 2.1 for the Claude connector. Sensus OS is its own authorization server:
 *  - Claude registers itself (dynamic client registration), the person approves on /oauth/authorize while signed in,
 *    Claude exchanges the code (PKCE S256) for an access token + rotating refresh token.
 *  - Behind each connection sits a dedicated Supabase session of that person, so every action runs with
 *    their own rights and row level security. Its tokens are stored encrypted; our tokens are stored hashed.
 */
export const SITE_URL = (process.env.SITE_URL?.trim() || "https://sensus-os.vercel.app").replace(/\/$/, "");
export const MCP_URL = `${SITE_URL}/api/mcp`;
export const SCOPES = ["sensus"];
export const ACCESS_TTL = 3600; // seconds
const CODE_TTL = 300;

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
export const randomToken = (bytes = 32) => randomBytes(bytes).toString("base64url");

function key() {
  const base = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!base) throw new Error("SETUP: SUPABASE_SERVICE_ROLE_KEY is missing in Vercel.");
  return createHash("sha256").update(`sensus-os/claude-connector/${base}`).digest();
}
export function seal(text: string) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(), iv);
  const enc = Buffer.concat([c.update(text, "utf8"), c.final()]);
  return [iv, c.getAuthTag(), enc].map((b) => b.toString("base64")).join(".");
}
export function unseal(payload: string) {
  const [iv, tag, enc] = payload.split(".").map((s) => Buffer.from(s, "base64"));
  const d = createDecipheriv("aes-256-gcm", key(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString("utf8");
}

/** Redirect URIs we accept: Claude's hosted callback, and loopback (any port) for Claude Code. */
export function allowedRedirect(uri: string) {
  try {
    const u = new URL(uri);
    if (u.protocol === "https:" && ["claude.ai", "claude.com"].includes(u.hostname) && u.pathname === "/api/mcp/auth_callback") return true;
    if (u.protocol === "http:" && ["localhost", "127.0.0.1"].includes(u.hostname)) return true;
    return false;
  } catch {
    return false;
  }
}

/** Redirect URI check against a client's registered list; loopback ports are ignored (RFC 8252). */
export function redirectMatches(registered: string[], uri: string) {
  const norm = (s: string) => { try { const u = new URL(s); if (["localhost", "127.0.0.1"].includes(u.hostname)) u.port = ""; return u.toString(); } catch { return s; } };
  return registered.some((r) => norm(r) === norm(uri));
}

export function verifyPkce(verifier: string, challenge: string) {
  if (!/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)) return false;
  const a = Buffer.from(createHash("sha256").update(verifier).digest("base64url"));
  const b = Buffer.from(challenge);
  return a.length === b.length && timingSafeEqual(a, b);
}

const anonClient = () => createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });

/** A fresh, separate Supabase session for this person (so the connector never logs them out of the browser). */
export async function newDedicatedSession(profileId: string) {
  const admin = supabaseAdmin();
  const { data: u, error: e1 } = await admin.auth.admin.getUserById(profileId);
  if (e1 || !u.user?.email) throw new Error("Your account could not be found.");
  const { data: link, error: e2 } = await admin.auth.admin.generateLink({ type: "magiclink", email: u.user.email });
  if (e2 || !link.properties?.hashed_token) throw new Error("Could not open a session for Claude.");
  const { data: s, error: e3 } = await anonClient().auth.verifyOtp({ type: "email", token_hash: link.properties.hashed_token });
  if (e3 || !s.session) throw new Error("Could not open a session for Claude.");
  return s.session;
}

async function refreshDedicated(sbRefreshEnc: string) {
  const { data, error } = await anonClient().auth.refreshSession({ refresh_token: unseal(sbRefreshEnc) });
  if (error || !data.session) throw new Error("session_expired");
  return data.session;
}

export async function createCode(input: { clientId: string; profileId: string; redirectUri: string; codeChallenge: string; scope: string; resource: string | null }) {
  const session = await newDedicatedSession(input.profileId);
  const code = randomToken();
  const { error } = await supabaseAdmin().from("oauth_codes").insert({
    code_hash: sha256(code), client_id: input.clientId, profile_id: input.profileId, redirect_uri: input.redirectUri, code_challenge: input.codeChallenge,
    scope: input.scope, resource: input.resource, sb_refresh_enc: seal(session.refresh_token), expires_at: new Date(Date.now() + CODE_TTL * 1000).toISOString(),
  });
  if (error) throw new Error("Could not save the approval. Has the Claude database step been run?");
  return code;
}

type TokenOut = { access_token: string; token_type: "Bearer"; expires_in: number; refresh_token: string; scope: string };

/** Issues (or rotates) our tokens for a grant, refreshing the person's database session at the same time. */
async function issue(grantId: string, sbRefreshEnc: string, scope: string): Promise<TokenOut> {
  const s = await refreshDedicated(sbRefreshEnc);
  const access = randomToken(), refresh = randomToken();
  const sbExp = (s.expires_at ?? Math.floor(Date.now() / 1000) + 3600) * 1000;
  const ttl = Math.max(300, Math.min(ACCESS_TTL, Math.floor((sbExp - Date.now()) / 1000) - 120));
  const { error } = await supabaseAdmin().from("oauth_grants").update({
    access_hash: sha256(access), access_expires_at: new Date(Date.now() + ttl * 1000).toISOString(), refresh_hash: sha256(refresh),
    sb_refresh_enc: seal(s.refresh_token), sb_access_enc: seal(s.access_token), sb_access_expires_at: new Date(sbExp).toISOString(), last_used_at: new Date().toISOString(),
  }).eq("id", grantId);
  if (error) throw new Error("server_error");
  return { access_token: access, token_type: "Bearer", expires_in: ttl, refresh_token: refresh, scope };
}

export class OAuthError extends Error {
  constructor(public code: string, public description: string, public status = 400) { super(description); }
}

export async function exchangeCode(p: { code: string; clientId: string; redirectUri: string; verifier: string }) {
  const admin = supabaseAdmin();
  const { data: c } = await admin.from("oauth_codes").select("*").eq("code_hash", sha256(p.code)).maybeSingle();
  if (!c || c.used || new Date(c.expires_at).getTime() < Date.now()) throw new OAuthError("invalid_grant", "The code is invalid or expired.");
  // single use, even if the rest fails
  const { data: claimed } = await admin.from("oauth_codes").update({ used: true }).eq("code_hash", c.code_hash).eq("used", false).select("code_hash").maybeSingle();
  if (!claimed) throw new OAuthError("invalid_grant", "The code was already used.");
  if (c.client_id !== p.clientId) throw new OAuthError("invalid_grant", "The code belongs to another client.");
  if (c.redirect_uri !== p.redirectUri) throw new OAuthError("invalid_grant", "redirect_uri does not match.");
  if (!verifyPkce(p.verifier, c.code_challenge)) throw new OAuthError("invalid_grant", "PKCE verification failed.");
  const { data: client } = await admin.from("oauth_clients").select("client_name").eq("client_id", c.client_id).maybeSingle();
  const { data: g, error } = await admin.from("oauth_grants").insert({
    profile_id: c.profile_id, client_id: c.client_id, client_name: client?.client_name ?? "Claude", sb_refresh_enc: c.sb_refresh_enc, scope: c.scope,
  }).select("id").single();
  if (error || !g) throw new OAuthError("server_error", "Could not save the connection.", 500);
  return issue(g.id, c.sb_refresh_enc, c.scope ?? SCOPES.join(" "));
}

export async function refreshGrant(p: { refreshToken: string; clientId: string }) {
  const admin = supabaseAdmin();
  const { data: g } = await admin.from("oauth_grants").select("id, client_id, sb_refresh_enc, scope, revoked_at").eq("refresh_hash", sha256(p.refreshToken)).maybeSingle();
  if (!g || g.revoked_at) throw new OAuthError("invalid_grant", "The refresh token is invalid or was revoked.");
  if (g.client_id !== p.clientId) throw new OAuthError("invalid_grant", "The refresh token belongs to another client.");
  try {
    return await issue(g.id, g.sb_refresh_enc, g.scope ?? SCOPES.join(" "));
  } catch (e) {
    if (e instanceof Error && e.message === "session_expired") {
      await admin.from("oauth_grants").update({ revoked_at: new Date().toISOString() }).eq("id", g.id);
      throw new OAuthError("invalid_grant", "The Sensus session behind this connection ended. Connect again.");
    }
    throw new OAuthError("server_error", "Could not refresh the connection.", 500);
  }
}

export type Caller = { grantId: string; clientId: string; profile: { id: string; full_name: string; role: Role }; sb: SupabaseClient; expiresAt: number };

/** Checks a bearer token and returns the person plus a database client that acts as them. */
export async function verifyAccessToken(token: string): Promise<Caller | null> {
  if (!token || token.length < 20) return null;
  const admin = supabaseAdmin();
  const { data: g } = await admin.from("oauth_grants").select("id, client_id, profile_id, access_expires_at, sb_access_enc, sb_access_expires_at, sb_refresh_enc, revoked_at").eq("access_hash", sha256(token)).maybeSingle();
  if (!g || g.revoked_at || !g.access_expires_at || new Date(g.access_expires_at).getTime() < Date.now()) return null;
  let jwt = g.sb_access_enc ? unseal(g.sb_access_enc) : null;
  if (!jwt || !g.sb_access_expires_at || new Date(g.sb_access_expires_at).getTime() < Date.now() + 30_000) {
    try {
      const s = await refreshDedicated(g.sb_refresh_enc);
      jwt = s.access_token;
      await admin.from("oauth_grants").update({ sb_refresh_enc: seal(s.refresh_token), sb_access_enc: seal(s.access_token), sb_access_expires_at: new Date((s.expires_at ?? 0) * 1000).toISOString() }).eq("id", g.id);
    } catch {
      return null;
    }
  }
  const sb = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false, autoRefreshToken: false }, global: { headers: { Authorization: `Bearer ${jwt}` } } });
  const { data: profile } = await sb.from("profiles").select("id, full_name, role, active").eq("id", g.profile_id).maybeSingle();
  if (!profile || profile.role === "client" || profile.active === false) return null;
  void admin.from("oauth_grants").update({ last_used_at: new Date().toISOString() }).eq("id", g.id);
  return { grantId: g.id, clientId: g.client_id, profile: { id: profile.id, full_name: profile.full_name, role: profile.role }, sb, expiresAt: Math.floor(new Date(g.access_expires_at).getTime() / 1000) };
}

export function oauthJson(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", "access-control-allow-origin": "*", "access-control-allow-headers": "authorization, content-type, mcp-protocol-version" },
  });
}

export function authServerMetadata() {
  return {
    issuer: SITE_URL,
    authorization_endpoint: `${SITE_URL}/oauth/authorize`,
    token_endpoint: `${SITE_URL}/api/oauth/token`,
    registration_endpoint: `${SITE_URL}/api/oauth/register`,
    revocation_endpoint: `${SITE_URL}/api/oauth/revoke`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    scopes_supported: SCOPES,
    service_documentation: `${SITE_URL}/settings/claude`,
  };
}

export function protectedResourceMetadata() {
  return { resource: MCP_URL, authorization_servers: [SITE_URL], scopes_supported: SCOPES, bearer_methods_supported: ["header"], resource_name: "Sensus OS" };
}
