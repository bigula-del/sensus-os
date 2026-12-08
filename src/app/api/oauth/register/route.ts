import { allowedRedirect, oauthJson, randomToken } from "@/lib/agent/oauth";
import { supabaseAdmin } from "@/lib/supabase/server";

/** Dynamic client registration (RFC 7591). Only Claude's callback URLs are accepted. */
export async function POST(req: Request) {
  let body: { redirect_uris?: unknown; client_name?: unknown; token_endpoint_auth_method?: unknown };
  try { body = await req.json(); } catch { return oauthJson({ error: "invalid_client_metadata", error_description: "JSON body required." }, 400); }
  const uris = Array.isArray(body.redirect_uris) ? body.redirect_uris.filter((u): u is string => typeof u === "string").slice(0, 10) : [];
  if (!uris.length || !uris.every(allowedRedirect)) {
    return oauthJson({ error: "invalid_redirect_uri", error_description: "Only Claude callback URLs are accepted by Sensus OS." }, 400);
  }
  const client_id = `sensus_${randomToken(18)}`;
  const client_name = typeof body.client_name === "string" ? body.client_name.slice(0, 100) : "Claude";
  const { error } = await supabaseAdmin().from("oauth_clients").insert({ client_id, client_name, redirect_uris: uris });
  if (error) return oauthJson({ error: "server_error", error_description: "Registration failed." }, 500);
  return oauthJson({
    client_id, client_name, redirect_uris: uris, client_id_issued_at: Math.floor(Date.now() / 1000),
    grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none",
  }, 201);
}
export function OPTIONS() { return oauthJson({}); }
