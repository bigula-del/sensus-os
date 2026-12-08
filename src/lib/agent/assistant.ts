import { z } from "zod";
import { runTool, TOOLS, toolByName, type AgentCtx } from "@/lib/agent/tools";

/** The Claude assistant inside Sensus OS: Anthropic Messages API + the shared Sensus actions. */

export type Block =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: unknown }
  | { type: "tool_result"; tool_use_id: string; content: string; is_error?: boolean };
export type Msg = { role: "user" | "assistant"; content: Block[] };

export const assistantModel = () => process.env.ANTHROPIC_ASSISTANT_MODEL?.trim() || process.env.ANTHROPIC_MODEL?.trim() || "claude-sonnet-5-5";

const apiTools = () => {
  const defs = TOOLS.map((t) => {
    const s = z.toJSONSchema(t.schema, { io: "input" }) as Record<string, unknown>;
    delete s.$schema;
    return { name: t.name, description: t.description, input_schema: s };
  });
  // cache the (large, stable) tool list between turns
  (defs[defs.length - 1] as Record<string, unknown>).cache_control = { type: "ephemeral" };
  return defs;
};

function system(ctx: AgentCtx) {
  const today = new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Lisbon" });
  return [
    {
      type: "text",
      text: `You are Claude, the assistant built into Sensus OS, the management platform of Sensus Travel DMC: a premium MICE and leisure destination management company based in Lisbon, operating in Portugal, Spain, France, Italy, Cape Verde, Brazil, Argentina, Chile, Colombia and Mexico.

You help the Sensus team with leads, proposals, itineraries, projects, finance, calendar, notes and suppliers, using the Sensus OS tools. Look things up with the tools instead of guessing; when a question is about Sensus data, call a tool first.

Rules:
- Internal figures (net costs, margins, expenses, supplier rates) are for the team only. Never place them in text meant for a client (emails, proposal intros, itineraries).
- Quotation standards: per-person prices are for one person sharing a double room, single supplement shown separately; FOC places are costed with the group and spread over the paying travellers; standard meal allowance US$60 per person per meal at standard restaurants with one alcoholic drink.
- Pro-formas and invoices in Sensus OS have no fiscal value.
- Programme design: realistic timings and travel times, real high-standard places, one clear highlight per day, warm and concise client-facing writing, premium tone.
- Before anything that reaches a client (sharing an itinerary) or a large change, say what you will do and ask for a yes.
- After creating or changing something, give the link the tool returned.
- Reply in the language the person writes in. Be concise; use short lists when they help.`,
    },
    { type: "text", text: `Today is ${today} (Lisbon). You are talking with ${ctx.me.full_name} (role: ${ctx.me.role}).`, cache_control: { type: "ephemeral" } },
  ];
}

/** Keeps the conversation within budget, always starting at a plain user message so tool calls stay paired. */
function trim(history: Msg[], maxChars = 160_000) {
  let total = 0;
  let start = history.length;
  for (let i = history.length - 1; i >= 0; i--) {
    total += JSON.stringify(history[i]!.content).length;
    if (total > maxChars) break;
    start = i;
  }
  while (start < history.length && !(history[start]!.role === "user" && history[start]!.content.some((b) => b.type === "text"))) start++;
  return history.slice(start);
}

export type Step = { tool: string; title: string; ok: boolean };

/** Runs one turn: Claude may call several Sensus actions before answering. Returns the new messages to store. */
export async function runAssistant(ctx: AgentCtx, history: Msg[], opts: { maxRounds?: number; deadlineMs?: number } = {}): Promise<{ added: Msg[]; steps: Step[]; error?: string }> {
  const key = process.env.ANTHROPIC_API_KEY?.trim();
  if (!key) return { added: [], steps: [], error: "The assistant is switched off: the ANTHROPIC_API_KEY setting is missing in Vercel." };
  const added: Msg[] = [];
  const steps: Step[] = [];
  const deadline = Date.now() + (opts.deadlineMs ?? 150_000);
  for (let round = 0; round < (opts.maxRounds ?? 12); round++) {
    let res: Response;
    try {
      res = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
        body: JSON.stringify({ model: assistantModel(), max_tokens: 8000, system: system(ctx), tools: apiTools(), messages: trim([...history, ...added]) }),
        signal: AbortSignal.timeout(Math.max(10_000, deadline - Date.now())),
      });
    } catch {
      return { added, steps, error: "Claude took too long to answer. Try again, or ask for a smaller step." };
    }
    if (res.status === 401) return { added, steps, error: "The AI key in Vercel is not valid." };
    if (res.status === 429 || res.status === 529) return { added, steps, error: "Claude is busy right now. Try again in a minute." };
    if (!res.ok) return { added, steps, error: `Claude could not answer (error ${res.status}).` };
    const j = (await res.json()) as { content: Block[]; stop_reason: string };
    const content = (j.content ?? []).filter((b) => b.type === "text" || b.type === "tool_use");
    added.push({ role: "assistant", content });
    if (j.stop_reason !== "tool_use") return { added, steps };
    const results: Block[] = [];
    for (const b of content) {
      if (b.type !== "tool_use") continue;
      const r = await runTool(ctx, b.name, b.input);
      steps.push({ tool: b.name, title: toolByName(b.name)?.title ?? b.name, ok: r.ok });
      let text = JSON.stringify(r.result);
      if (text.length > 40_000) text = text.slice(0, 40_000) + "… (truncated)";
      results.push({ type: "tool_result", tool_use_id: b.id, content: text, ...(r.ok ? {} : { is_error: true }) });
    }
    added.push({ role: "user", content: results });
    if (Date.now() > deadline - 15_000) {
      return { added, steps, error: "This took longer than expected. Send “continue” and Claude will carry on." };
    }
  }
  return { added, steps, error: "Claude used many steps. Send “continue” to let it carry on." };
}
