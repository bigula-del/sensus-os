"use server";

import { redirect } from "next/navigation";
import { supabaseAdmin, supabaseServer } from "@/lib/supabase/server";
import { SITE_URL } from "@/lib/agent/oauth";
import { mailConfigured, sendSystemEmail, systemEmail } from "@/lib/mail";
import { findUserByEmail, redeemRecoveryCode } from "@/lib/recovery";
import { field } from "@/lib/format";

export async function signIn(_prev: unknown, fd: FormData) {
  const email = field(fd, "email");
  const password = field(fd, "password");
  if (!email || !password) return { error: "Enter your email and password." };
  const sb = await supabaseServer();
  const { error } = await sb.auth.signInWithPassword({ email, password });
  if (error) {
    if (/api key/i.test(error.message)) return { error: "Sensus OS cannot connect to the database (setup key). Tell Claude: \"Invalid API key\"." };
    return { error: "Email or password is not right. Try again, or ask Matheus for a new password." };
  }
  const next = field(fd, "next");
  redirect(next && next.startsWith("/") && !next.startsWith("//") ? next : "/");
}

/**
 * "Forgot password": Sensus OS makes the reset link itself and emails it with its own sender (see src/lib/mail.ts),
 * so it no longer depends on Supabase's test email service. The link works in any browser.
 */
export async function sendReset(_prev: unknown, fd: FormData): Promise<{ error?: string; ok?: string }> {
  const email = field(fd, "email")?.toLowerCase();
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return { error: "Enter your email first." };
  if (!mailConfigured()) {
    return { error: "Reset by email is not switched on yet. Use your recovery code (the other option below), or ask Matheus to reset your password in Team & access." };
  }
  const generic = { ok: "If this email has an account, a link to set a new password is on its way. Check your inbox (and spam) in a minute." };
  try {
    const user = await findUserByEmail(email);
    if (!user) return generic;
    const admin = supabaseAdmin();
    const { data: profile } = await admin.from("profiles").select("full_name, role, active").eq("id", user.id).maybeSingle();
    if (!profile || profile.active === false || profile.role === "client") return generic;
    const last = (user.app_metadata as { reset_sent_at?: string } | undefined)?.reset_sent_at;
    if (last && Date.now() - Date.parse(last) < 60_000) return generic; // at most one email a minute
    const { data, error } = await admin.auth.admin.generateLink({ type: "recovery", email });
    if (error || !data.properties?.hashed_token) throw new Error("link");
    const link = `${SITE_URL}/auth/confirm?token_hash=${encodeURIComponent(data.properties.hashed_token)}&type=recovery&next=/set-password`;
    const mail = systemEmail({
      title: "Set a new password",
      lines: [`Hello ${profile.full_name.split(" ")[0]},`, "Someone (hopefully you) asked to reset the password of your Sensus OS account. Click the button to choose a new one. The link works once and expires in one hour."],
      button: { href: link, label: "Choose a new password" },
      footer: "If you didn't ask for this, ignore this email: your password stays the same.",
    });
    await sendSystemEmail({ to: email, subject: "Sensus OS: set a new password", ...mail });
    await admin.auth.admin.updateUserById(user.id, { app_metadata: { reset_sent_at: new Date().toISOString() } });
    return generic;
  } catch {
    return { error: "The email could not be sent right now. Use your recovery code, or ask Matheus to reset your password in Team & access." };
  }
}

/** Recovery without email: email + personal recovery code + new password. */
export async function recoverWithCode(_prev: unknown, fd: FormData): Promise<{ error?: string; ok?: string }> {
  const email = field(fd, "email")?.toLowerCase();
  const code = field(fd, "code") ?? "";
  const password = String(fd.get("password") ?? "");
  if (!email || !code) return { error: "Enter your email and your recovery code." };
  if (password.length < 10) return { error: "Choose a new password of at least 10 characters." };
  if (password !== String(fd.get("confirm") ?? "")) return { error: "The two passwords are different." };
  let userId: string | undefined;
  try {
    const r = await redeemRecoveryCode(email, code);
    if (r.error) return { error: r.error };
    userId = r.userId;
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    console.error("recovery check failed:", m);
    const why = m.startsWith("SETUP") ? "server key setting" : m.replace(/sb_(secret|publishable)_[\w-]+/g, "[key]").slice(0, 120);
    return { error: `Sensus OS could not check the code right now (${why}). Tell Claude this message.` };
  }
  const { error } = await supabaseAdmin().auth.admin.updateUserById(userId!, { password });
  if (error) return { error: "That password could not be saved. Try a different one." };
  const sb = await supabaseServer();
  await sb.auth.signInWithPassword({ email, password });
  redirect("/settings/security?recovered=1");
}

export async function signOut() {
  const sb = await supabaseServer();
  await sb.auth.signOut();
  redirect("/login");
}
