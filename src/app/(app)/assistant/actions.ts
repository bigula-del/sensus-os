"use server";

import { revalidatePath } from "next/cache";
import { requireStaff } from "@/lib/auth";
import { runAssistant, type Msg, type Step } from "@/lib/agent/assistant";
import { SITE_URL } from "@/lib/agent/oauth";

const isUuid = (s: unknown): s is string => typeof s === "string" && /^[0-9a-f-]{36}$/i.test(s);

/** Sends one message to Claude in a conversation (creating it if needed) and stores the whole exchange. */
export async function askAssistant(threadId: string | null, text: string): Promise<{ threadId?: string; error?: string; steps?: Step[] }> {
  const { sb, profile } = await requireStaff();
  const msg = text.trim().slice(0, 20000);
  if (!msg) return { error: "Write a message first." };
  let id = isUuid(threadId) ? threadId : null;
  if (!id) {
    const { data, error } = await sb.from("assistant_threads").insert({ owner_id: profile.id, title: msg.split("\n")[0]!.slice(0, 80) }).select("id").single();
    if (error || !data) return { error: "The conversation could not be saved. Has the Claude database step been run?" };
    id = data.id as string;
  }
  const { data: rows } = await sb.from("assistant_messages").select("role, content").eq("thread_id", id).order("created_at");
  const history: Msg[] = (rows ?? []).map((r) => ({ role: r.role, content: r.content })) as Msg[];
  const userMsg: Msg = { role: "user", content: [{ type: "text", text: msg }] };
  await sb.from("assistant_messages").insert({ thread_id: id, role: "user", content: userMsg.content });

  const out = await runAssistant({ sb, me: profile, origin: SITE_URL }, [...history, userMsg]);
  // store in order, one millisecond apart so the order is kept
  const base = Date.now();
  if (out.added.length) {
    await sb.from("assistant_messages").insert(out.added.map((m, i) => ({ thread_id: id, role: m.role, content: m.content, created_at: new Date(base + i + 1).toISOString() })));
  }
  await sb.from("assistant_threads").update({ updated_at: new Date().toISOString() }).eq("id", id);
  revalidatePath("/assistant");
  return { threadId: id, error: out.error, steps: out.steps };
}

export async function deleteThread(fd: FormData) {
  const { sb } = await requireStaff();
  const id = fd.get("id");
  if (isUuid(id)) await sb.from("assistant_threads").delete().eq("id", id);
  revalidatePath("/assistant");
}
