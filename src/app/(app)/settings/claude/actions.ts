"use server";

import { revalidatePath } from "next/cache";
import { requireStaff } from "@/lib/auth";
import { supabaseAdmin } from "@/lib/supabase/server";

/** Switches off one of my own Claude connections. */
export async function revokeConnection(fd: FormData) {
  const { user } = await requireStaff();
  const id = String(fd.get("id") ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(id)) return;
  await supabaseAdmin().from("oauth_grants").update({ revoked_at: new Date().toISOString(), access_hash: null, refresh_hash: null }).eq("id", id).eq("profile_id", user.id);
  revalidatePath("/settings/claude");
}
