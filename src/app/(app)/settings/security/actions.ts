"use server";

import { requireStaff } from "@/lib/auth";
import { createRecoveryCode } from "@/lib/recovery";

export async function makeRecoveryCode(): Promise<{ code?: string; error?: string }> {
  const { user } = await requireStaff();
  try {
    return { code: await createRecoveryCode(user.id) };
  } catch {
    return { error: "The code could not be created. Try again." };
  }
}
