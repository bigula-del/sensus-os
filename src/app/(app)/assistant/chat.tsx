"use client";

import { useRouter } from "next/navigation";
import { Fragment, useEffect, useRef, useState, useTransition } from "react";
import { askAssistant } from "./actions";

export type View = { who: "me" | "claude" | "step"; text: string; ok?: boolean };

const SUGGESTIONS = [
  "What needs my attention this week?",
  "Show me the open leads and their value",
  "Create a 4-day Lisbon & Douro itinerary for 30 pax in May",
  "How is the margin on our running projects?",
];

/** Minimal, safe formatting for Claude's answers: paragraphs, lists, bold, headings and links. */
function Rich({ text }: { text: string }) {
  const inline = (s: string, k: string) => {
    const parts = s.split(/(\*\*[^*]+\*\*|\[[^\]]+\]\(https?:\/\/[^)\s]+\)|https?:\/\/[^\s)]+)/g);
    return parts.map((p, i) => {
      if (/^\*\*[^*]+\*\*$/.test(p)) return <b key={k + i}>{p.slice(2, -2)}</b>;
      const md = p.match(/^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/);
      if (md) return <a key={k + i} href={md[2]} target={md[2]!.includes("sensus-os") ? undefined : "_blank"} rel="noreferrer">{md[1]}</a>;
      if (/^https?:\/\//.test(p)) return <a key={k + i} href={p} target={p.includes("sensus-os") ? undefined : "_blank"} rel="noreferrer">{p}</a>;
      return <Fragment key={k + i}>{p}</Fragment>;
    });
  };
  // line by line: consecutive list lines become one list, headings stand alone, the rest are paragraphs
  const out: React.ReactNode[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  let para: string[] = [];
  const flushPara = () => { if (para.length) { const k = out.length; out.push(<p key={k}>{para.map((l, j) => <Fragment key={j}>{j > 0 && <br />}{inline(l, `${k}-${j}-`)}</Fragment>)}</p>); para = []; } };
  const flushList = () => {
    if (!list) return;
    const k = out.length;
    const items = list.items.map((l, j) => <li key={j}>{inline(l, `${k}-${j}-`)}</li>);
    out.push(list.ordered ? <ol key={k}>{items}</ol> : <ul key={k}>{items}</ul>);
    list = null;
  };
  for (const raw of text.trim().split("\n")) {
    const line = raw.trimEnd();
    const li = line.match(/^\s*([-*•]|(\d+)[.)])\s+(.*)$/);
    const h = line.match(/^#{1,4}\s+(.*)$/);
    if (li) {
      flushPara();
      const ordered = !!li[2];
      if (list && list.ordered !== ordered) flushList();
      (list ??= { ordered, items: [] }).items.push(li[3]!);
    } else if (h) {
      flushPara(); flushList();
      const k = out.length;
      out.push(<h4 key={k} style={{ margin: "10px 0 4px" }}>{inline(h[1]!, `${k}-`)}</h4>);
    } else if (!line.trim()) {
      flushPara(); flushList();
    } else {
      flushList();
      para.push(line);
    }
  }
  flushPara(); flushList();
  return <>{out}</>;
}

export function Chat({ threadId, initial, enabled, name }: { threadId: string | null; initial: View[]; enabled: boolean; name: string }) {
  const router = useRouter();
  const [items, setItems] = useState<View[]>(initial);
  const [text, setText] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [items.length, pending]);

  const send = (msg: string) => {
    if (!msg.trim() || pending) return;
    setErr(null);
    setItems((x) => [...x, { who: "me", text: msg }]);
    setText("");
    start(async () => {
      const r = await askAssistant(threadId, msg);
      if (r.error) setErr(r.error);
      if (r.threadId && r.threadId !== threadId) router.replace(`/assistant?t=${r.threadId}`);
      else router.refresh();
    });
  };

  return (
    <div className="chat-main">
      <div className="chat-log" aria-live="polite">
        {!items.length && (
          <div className="stack" style={{ alignItems: "flex-start", padding: "24px 4px" }}>
            <h2 style={{ fontSize: 22 }}>Hello{name ? `, ${name}` : ""}. How can I help?</h2>
            <div className="row" style={{ gap: 8 }}>
              {SUGGESTIONS.map((s) => <button key={s} type="button" className="seg" onClick={() => send(s)} disabled={!enabled}>{s}</button>)}
            </div>
          </div>
        )}
        {items.map((m, i) =>
          m.who === "step" ? (
            <div key={i} className="chat-step">{m.ok === false ? "⚠" : "✓"} {m.text}</div>
          ) : (
            <div key={i} className={`chat-msg ${m.who}`}>{m.who === "claude" ? <Rich text={m.text} /> : m.text}</div>
          ),
        )}
        {pending && <div className="chat-msg claude"><span className="spin" /> Working in Sensus OS…</div>}
        {err && <p className="err">{err}</p>}
        <div ref={end} />
      </div>
      <form className="chat-compose" onSubmit={(e) => { e.preventDefault(); send(text); }}>
        <textarea className="in" rows={2} value={text} onChange={(e) => setText(e.target.value)} disabled={!enabled}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(text); } }}
          placeholder={enabled ? "Message Claude… (Enter to send, Shift+Enter for a new line)" : "The assistant is switched off"} aria-label="Message Claude" />
        <button className="btn primary" disabled={!enabled || pending || !text.trim()}>Send</button>
      </form>
    </div>
  );
}
