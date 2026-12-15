"use client";

import { useState, useTransition } from "react";
import { makeRecoveryCode } from "./actions";

export function RecoveryCode({ hasCode }: { hasCode: boolean }) {
  const [code, setCode] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [pending, start] = useTransition();
  const create = () => {
    if (hasCode && !code && !window.confirm("Create a new code? Your old recovery code will stop working.")) return;
    start(async () => { const r = await makeRecoveryCode(); setCode(r.code ?? null); setErr(r.error ?? null); setCopied(false); });
  };
  return (
    <div className="stack" style={{ gap: 10 }}>
      {code ? (
        <div className="panel pad stack" style={{ background: "var(--soft)", gap: 8 }}>
          <b>Your recovery code (shown only now):</b>
          <div style={{ font: "700 22px/1.2 var(--display)", letterSpacing: ".06em", userSelect: "all", overflowWrap: "anywhere" }}>{code}</div>
          <div className="row" style={{ gap: 8 }}>
            <button type="button" className="btn" onClick={() => { navigator.clipboard?.writeText(code); setCopied(true); }}>{copied ? "Copied" : "Copy"}</button>
            <button type="button" className="btn ghost" onClick={() => window.print()}>Print</button>
          </div>
          <p className="note" style={{ margin: 0 }}>Save it in your password manager or print it and keep it somewhere safe. It works once: after using it, create a new one here.</p>
        </div>
      ) : (
        <p className="note" style={{ margin: 0 }}>{hasCode ? "You have a recovery code saved." : "You don't have a recovery code yet."}</p>
      )}
      {err && <p className="err">{err}</p>}
      <div><button type="button" className="btn primary" onClick={create} disabled={pending}>{pending ? "Creating…" : hasCode || code ? "Create a new recovery code" : "Create my recovery code"}</button></div>
    </div>
  );
}
