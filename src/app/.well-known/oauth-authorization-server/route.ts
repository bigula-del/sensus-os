import { authServerMetadata, oauthJson } from "@/lib/agent/oauth";

export const dynamic = "force-dynamic";
export function GET() { return oauthJson(authServerMetadata()); }
export function OPTIONS() { return oauthJson({}); }
