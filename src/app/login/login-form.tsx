"use client";

import { useActionState, useState } from "react";
import { recoverWithCode, sendReset, signIn } from "./actions";

type State = { error?: string; ok?: string } | null;
type Mode = "in" | "reset" | "code";

const TITLES: Record<Mode, string> = { in: "Sign in to Sensus OS", reset: "Reset your password", code: "Use your recovery code" };

export function LoginForm({ next, notice, mailOn = true }: { next?: string; notice?: string; mailOn?: boolean }) {
  const [mode, setMode] = useState<Mode>("in");
  const [inState, inAction, inPending] = useActionState<State, FormData>(signIn, null);
  const [rState, rAction, rPending] = useActionState<State, FormData>(sendReset, null);
  const [cState, cAction, cPending] = useActionState<State, FormData>(recoverWithCode, null);
  const state = mode === "in" ? inState : mode === "reset" ? rState : cState;
  const pending = inPending || rPending || cPending;

  return (
    <form className="box" action={mode === "in" ? inAction : mode === "reset" ? rAction : cAction} key={mode}>
      <div className="head">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/brand/lockup-black.png" alt="sensus · dmc · mice · leisure" />
      </div>
      <h2>{TITLES[mode]}</h2>
      {mode === "in" && notice && <p className="err">{notice}</p>}
      {mode === "reset" && <p className="note" style={{ margin: 0 }}>We&apos;ll email you a link to choose a new password.</p>}
      {mode === "code" && <p className="note" style={{ margin: 0 }}>Enter the recovery code you saved, then choose a new password. No code? Ask your admin to reset your password in Team &amp; access.</p>}
      {state?.error && <p className="err" role="alert">{state.error}</p>}
      {state?.ok && <p className="okmsg" role="status">{state.ok}</p>}
      <input type="hidden" name="next" value={next ?? ""} />
      <label className="f" htmlFor="email">
        Email
        <input className="in" id="email" name="email" type="email" autoComplete={mode === "code" ? "username" : "email"} required />
      </label>
      {mode === "in" && (
        <label className="f" htmlFor="password">
          Password
          <input className="in" id="password" name="password" type="password" autoComplete="current-password" required />
        </label>
      )}
      {mode === "code" && (
        <>
          <label className="f" htmlFor="code">
            Recovery code
            <input className="in" id="code" name="code" autoComplete="one-time-code" placeholder="XXXXX-XXXXX-XXXXX-XXXXX" autoCapitalize="characters" spellCheck={false} required style={{ letterSpacing: ".04em" }} />
          </label>
          <label className="f" htmlFor="npw">
            New password (at least 10 characters)
            <input className="in" id="npw" name="password" type="password" autoComplete="new-password" minLength={10} required />
          </label>
          <label className="f" htmlFor="cpw">
            Repeat new password
            <input className="in" id="cpw" name="confirm" type="password" autoComplete="new-password" minLength={10} required />
          </label>
        </>
      )}
      <button className="btn primary" disabled={pending} style={{ justifyContent: "center" }}>
        {mode === "in" ? (inPending ? "Signing in…" : "Sign in") : mode === "reset" ? (rPending ? "Sending…" : "Email me a link") : cPending ? "Checking…" : "Set new password"}
      </button>
      {mode === "in" ? (
        <button type="button" className="btn ghost" onClick={() => setMode(mailOn ? "reset" : "code")}>Forgot your password?</button>
      ) : (
        <div className="row" style={{ justifyContent: "space-between", gap: 6 }}>
          <button type="button" className="btn ghost" onClick={() => setMode("in")}>← Back to sign in</button>
          {mailOn && <button type="button" className="btn ghost" onClick={() => setMode(mode === "reset" ? "code" : "reset")}>{mode === "reset" ? "I have a recovery code" : "Email me a link instead"}</button>}
        </div>
      )}
    </form>
  );
}
