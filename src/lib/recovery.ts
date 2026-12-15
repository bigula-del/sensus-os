import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import type { User } from "@supabase/supabase-js";
import { supabaseAdmin } from "@/lib/supabase/server";

/**
 * Password recovery that works without any email: each person can create a personal recovery code
 * (shown once, kept only as a fingerprint in their account's server-only metadata). With email + code
 * they can set a new password from the login page. Codes are single use; 5 wrong tries lock it for 15 minutes.
 */
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no 0/O, 1/I/L
const norm = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, "");
const fingerprint = (code: string, salt: string) => scryptSync(norm(code), salt, 32).toString("hex");
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * One-time code for the admin, handed over in the build conversation on 15 Dec 2026, so Matheus can get back in
 * without opening Supabase. Admin accounts only, single use, expires on BOOTSTRAP.expires.
 */
const BOOTSTRAP = { salt: "5e51b2450992faddf8e500c63e7711b8", hash: "2b0f3c14c4bc93a0675c0db7c3f485778eba7b4d9da714f5cf3006d3cc6acb2e", expires: "2026-12-31T23:59:59Z" };

export function newRecoveryCode() {
  const b = randomBytes(20);
  let s = "";
  for (let i = 0; i < 20; i++) s += ALPHABET[b[i]! % ALPHABET.length];
  return s.match(/.{5}/g)!.join("-");
}

/** Stores a new recovery code for a person (replacing any earlier one) and returns it to show once. */
export async function createRecoveryCode(userId: string) {
  const code = newRecoveryCode();
  const salt = randomBytes(16).toString("hex");
  const { error } = await supabaseAdmin().auth.admin.updateUserById(userId, {
    app_metadata: { recovery: { salt, hash: fingerprint(code, salt), created_at: new Date().toISOString() }, recovery_fails: 0, recovery_lock_until: null },
  });
  if (error) throw new Error("The recovery code could not be saved.");
  return code;
}

export async function recoveryCodeInfo(userId: string) {
  const { data } = await supabaseAdmin().auth.admin.getUserById(userId);
  const r = data.user?.app_metadata?.recovery as { created_at?: string } | undefined;
  return r?.created_at ? { created_at: r.created_at } : null;
}

export async function findUserByEmail(email: string): Promise<User | null> {
  const admin = supabaseAdmin();
  const target = email.trim().toLowerCase();
  for (let page = 1; page <= 20; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw new Error(`accounts: ${error.status ?? ""} ${error.message}`.slice(0, 160));
    const hit = data.users.find((u) => u.email?.toLowerCase() === target);
    if (hit) return hit;
    if (data.users.length < 200) return null;
  }
  return null;
}

/** Checks email + code. On success the code is used up. Returns the user id, or an error message. */
export async function redeemRecoveryCode(email: string, code: string): Promise<{ userId?: string; error?: string }> {
  const generic = { error: "That email and recovery code don't match." };
  if (norm(code).length !== 20) return generic;
  const user = await findUserByEmail(email);
  if (!user) return generic;
  const admin = supabaseAdmin();
  const { data: profile } = await admin.from("profiles").select("role, active").eq("id", user.id).maybeSingle();
  if (!profile || profile.active === false || profile.role === "client") return generic;

  const meta = (user.app_metadata ?? {}) as { recovery?: { salt: string; hash: string }; recovery_fails?: number; recovery_lock_until?: string | null; bootstrap_used?: boolean };
  if (meta.recovery_lock_until && new Date(meta.recovery_lock_until).getTime() > Date.now()) {
    return { error: "Too many wrong tries. Wait 15 minutes and try again." };
  }
  const personal = meta.recovery && same(fingerprint(code, meta.recovery.salt), meta.recovery.hash);
  const bootstrap = !personal && profile.role === "admin" && !meta.bootstrap_used && Date.now() < Date.parse(BOOTSTRAP.expires) && same(fingerprint(code, BOOTSTRAP.salt), BOOTSTRAP.hash);
  if (!personal && !bootstrap) {
    const fails = (meta.recovery_fails ?? 0) + 1;
    await admin.auth.admin.updateUserById(user.id, {
      app_metadata: { recovery_fails: fails >= 5 ? 0 : fails, recovery_lock_until: fails >= 5 ? new Date(Date.now() + 15 * 60_000).toISOString() : null },
    });
    return generic;
  }
  await admin.auth.admin.updateUserById(user.id, {
    app_metadata: { recovery: personal ? null : meta.recovery ?? null, recovery_fails: 0, recovery_lock_until: null, ...(bootstrap ? { bootstrap_used: true } : {}) },
  });
  return { userId: user.id };
}
