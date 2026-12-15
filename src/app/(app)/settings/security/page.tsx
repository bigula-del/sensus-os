import type { Metadata } from "next";
import Link from "next/link";
import { requireStaff } from "@/lib/auth";
import { mailConfigured } from "@/lib/mail";
import { recoveryCodeInfo } from "@/lib/recovery";
import { RecoveryCode } from "./recovery";

export const metadata: Metadata = { title: "Password & recovery" };

export default async function SecurityPage({ searchParams }: { searchParams: Promise<{ recovered?: string }> }) {
  const { recovered } = await searchParams;
  const { user, profile } = await requireStaff();
  let info: { created_at: string } | null = null;
  try { info = await recoveryCodeInfo(user.id); } catch { info = null; }
  return (
    <>
      <div className="head"><div><h1>Password &amp; recovery</h1><p className="sub">{profile.full_name} · {user.email}</p></div></div>
      {recovered && <p className="okmsg" style={{ marginBottom: 16 }}>Your new password is set and you&apos;re signed in. Your recovery code has been used: create a new one below now.</p>}
      <section className="panel pad stack" style={{ marginBottom: 16 }}>
        <h3>Password</h3>
        <p className="note" style={{ margin: 0 }}>Tip: let your browser or password manager save it when you sign in.</p>
        <div><Link className="btn" href="/set-password">Change password</Link></div>
      </section>
      <section className="panel pad stack" style={{ marginBottom: 16 }}>
        <h3>Recovery code</h3>
        <p style={{ margin: 0 }}>If you forget your password, this code lets you set a new one from the sign-in page (“Forgot your password?” → “I have a recovery code”), without email and without help.</p>
        {info && <p className="note" style={{ margin: 0 }}>Current code created {new Date(info.created_at).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}.</p>}
        <RecoveryCode hasCode={!!info} />
      </section>
      <section className="panel pad stack">
        <h3>Reset by email</h3>
        <p style={{ margin: 0 }}>{mailConfigured() ? <span className="okmsg">Switched on: “Forgot your password?” sends a reset link by email.</span> : <span className="err">Not switched on yet: Sensus OS has no email sender set up. The recovery code works in the meantime.</span>}</p>
        <p className="note" style={{ margin: 0 }}>Team members who are locked out can also ask the admin to reset their password in Team &amp; access.</p>
      </section>
    </>
  );
}
