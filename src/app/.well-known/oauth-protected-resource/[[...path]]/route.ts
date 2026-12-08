import { oauthJson, protectedResourceMetadata } from "@/lib/agent/oauth";

export const dynamic = "force-dynamic";
export function GET() { return oauthJson(protectedResourceMetadata()); }
export function OPTIONS() { return oauthJson({}); }
