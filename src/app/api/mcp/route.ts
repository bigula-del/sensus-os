import { createMcpHandler, withMcpAuth } from "mcp-handler";
import { runTool, TOOLS, type AgentCtx } from "@/lib/agent/tools";
import { SITE_URL, verifyAccessToken, type Caller } from "@/lib/agent/oauth";

/**
 * The Claude connector: a remote MCP server (Streamable HTTP) at /api/mcp.
 * Every call must carry a token from the Sensus OS sign-in (OAuth); actions then run as that person.
 */
export const maxDuration = 60;

const INSTRUCTIONS = `Sensus OS is the management platform of Sensus Travel DMC (premium MICE and leisure DMC based in Lisbon; Portugal, Spain, France, Italy, Cape Verde, Brazil, Argentina, Chile, Colombia, Mexico).
Use these tools to read and update leads, proposals, projects, itineraries, calendar, notes, expenses and suppliers.
Leads are referenced by number (from 680735); a project's code is its lead number.
Internal figures (net costs, margins, expenses, supplier data) must never appear in anything addressed to a client.
Proposals and invoices in Sensus OS have no fiscal value. Ask before sharing anything with a client (share_itinerary) or making bulk changes.`;

const handler = createMcpHandler(
  (server) => {
    for (const t of TOOLS) {
      server.registerTool(
        t.name,
        {
          title: t.title,
          description: t.description,
          inputSchema: t.schema,
          annotations: { title: t.title, readOnlyHint: t.readOnly, destructiveHint: !!t.destructive, idempotentHint: t.readOnly, openWorldHint: false },
        },
        async (args: unknown, ctx: { http?: { authInfo?: { extra?: Record<string, unknown> } } }) => {
          const caller = ctx.http?.authInfo?.extra?.caller as Caller | undefined;
          if (!caller) return { isError: true, content: [{ type: "text" as const, text: "Not signed in to Sensus OS." }] };
          const agentCtx: AgentCtx = { sb: caller.sb, me: caller.profile, origin: SITE_URL };
          const r = await runTool(agentCtx, t.name, args);
          return { isError: !r.ok, content: [{ type: "text" as const, text: JSON.stringify(r.result, null, 1) }] };
        },
      );
    }
  },
  { serverInfo: { name: "sensus-os", version: "1.0.0" }, instructions: INSTRUCTIONS },
);

const authed = withMcpAuth(
  handler,
  async (_req, token) => {
    if (!token) return undefined;
    const caller = await verifyAccessToken(token);
    if (!caller) return undefined;
    return { token, clientId: caller.clientId, scopes: ["sensus"], expiresAt: caller.expiresAt, extra: { caller } };
  },
  { required: true, resourceMetadataPath: "/.well-known/oauth-protected-resource", resourceUrl: SITE_URL },
);

export { authed as GET, authed as POST, authed as DELETE };
