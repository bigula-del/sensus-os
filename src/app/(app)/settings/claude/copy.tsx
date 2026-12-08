"use client";

import { useState } from "react";

export function CopyField({ value }: { value: string }) {
  const [done, setDone] = useState(false);
  return (
    <div className="row" style={{ gap: 8, flexWrap: "nowrap" }}>
      <input className="in" readOnly value={value} aria-label="Connector address" onFocus={(e) => e.currentTarget.select()} style={{ fontWeight: 600 }} />
      <button type="button" className="btn primary" onClick={() => { navigator.clipboard?.writeText(value); setDone(true); setTimeout(() => setDone(false), 2000); }}>{done ? "Copied" : "Copy"}</button>
    </div>
  );
}
