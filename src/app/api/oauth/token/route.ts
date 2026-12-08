import { exchangeCode, OAuthError, oauthJson, refreshGrant } from "@/lib/agent/oauth";

/** Token endpoint: authorization_code (with PKCE) and refresh_token (rotating). Form-encoded, per RFC 6749. */
export async function POST(req: Request) {
  let f: URLSearchParams;
  const type = req.headers.get("content-type") ?? "";
  try {
    f = type.includes("application/json") ? new URLSearchParams(Object.entries(await req.json()).map(([k, v]) => [k, String(v)])) : new URLSearchParams(await req.text());
  } catch {
    return oauthJson({ error: "invalid_request", error_description: "Unreadable body." }, 400);
  }
  const grant = f.get("grant_type");
  const clientId = f.get("client_id") ?? "";
  try {
    if (grant === "authorization_code") {
      const code = f.get("code"), redirectUri = f.get("redirect_uri"), verifier = f.get("code_verifier");
      if (!code || !redirectUri || !verifier || !clientId) throw new OAuthError("invalid_request", "code, redirect_uri, code_verifier and client_id are required.");
      return oauthJson(await exchangeCode({ code, clientId, redirectUri, verifier }));
    }
    if (grant === "refresh_token") {
      const rt = f.get("refresh_token");
      if (!rt || !clientId) throw new OAuthError("invalid_request", "refresh_token and client_id are required.");
      return oauthJson(await refreshGrant({ refreshToken: rt, clientId }));
    }
    throw new OAuthError("unsupported_grant_type", "Use authorization_code or refresh_token.");
  } catch (e) {
    if (e instanceof OAuthError) return oauthJson({ error: e.code, error_description: e.description }, e.status);
    return oauthJson({ error: "server_error", error_description: "Unexpected error." }, 500);
  }
}
export function OPTIONS() { return oauthJson({}); }
