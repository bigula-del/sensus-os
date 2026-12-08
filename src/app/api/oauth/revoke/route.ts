import { oauthJson, sha256 } from "@/lib/agent/oauth";
import { supabaseAdmin } from "@/lib/supabase/server";

/** Token revocation (RFC 7009): always answers 200. */
export async function POST(req: Request) {
  const f = new URLSearchParams(await req.text().catch(() => ""));
  const t = f.get("token");
  if (t) {
    const h = sha256(t);
    await supabaseAdmin().from("oauth_grants").update({ revoked_at: new Date().toISOString() }).or(`access_hash.eq.${h},refresh_hash.eq.${h}`);
  }
  return oauthJson({});
}
export function OPTIONS() { return oauthJson({}); }
