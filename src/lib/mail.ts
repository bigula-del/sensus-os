import nodemailer from "nodemailer";

/**
 * System email (password resets and other notices) sent by Sensus OS itself, not by Supabase.
 * The first configured sender in Vercel is used:
 *  1. Microsoft 365 (recommended): MS_CLIENT_ID + MS_TENANT_ID + MS_CLIENT_SECRET with the *application* permission
 *     Mail.Send, and MAIL_FROM = the mailbox to send from (e.g. noreply@sensustravel.com).
 *  2. SMTP: SMTP_URL, e.g. smtps://you%40gmail.com:APP-PASSWORD@smtp.gmail.com:465 (Gmail app password), plus MAIL_FROM.
 *  3. Resend: RESEND_API_KEY plus MAIL_FROM on a verified domain.
 */
const env = (k: string) => process.env[k]?.trim() || "";

export function mailProvider(): "microsoft" | "smtp" | "resend" | null {
  if (env("MAIL_FROM") && env("MS_CLIENT_ID") && env("MS_TENANT_ID") && env("MS_CLIENT_SECRET") && env("MAIL_VIA") !== "smtp") return "microsoft";
  if (env("SMTP_URL")) return "smtp";
  if (env("RESEND_API_KEY") && env("MAIL_FROM")) return "resend";
  return null;
}
export const mailConfigured = () => mailProvider() !== null;

type Mail = { to: string; subject: string; html: string; text: string };

async function viaMicrosoft(m: Mail) {
  const tokenRes = await fetch(`https://login.microsoftonline.com/${env("MS_TENANT_ID")}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: env("MS_CLIENT_ID"), client_secret: env("MS_CLIENT_SECRET"), scope: "https://graph.microsoft.com/.default", grant_type: "client_credentials" }),
    signal: AbortSignal.timeout(15000),
  });
  const tok = (await tokenRes.json()) as { access_token?: string; error_description?: string };
  if (!tok.access_token) throw new Error(`Microsoft sign-in for email failed: ${tok.error_description?.split("\r")[0] ?? tokenRes.status}`);
  const res = await fetch(`https://graph.microsoft.com/v1.0/users/${encodeURIComponent(env("MAIL_FROM"))}/sendMail`, {
    method: "POST",
    headers: { authorization: `Bearer ${tok.access_token}`, "content-type": "application/json" },
    body: JSON.stringify({ message: { subject: m.subject, body: { contentType: "HTML", content: m.html }, toRecipients: [{ emailAddress: { address: m.to } }] }, saveToSentItems: false }),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`Microsoft could not send the email (${res.status}). Check the Mail.Send application permission.`);
}

async function viaSmtp(m: Mail) {
  const t = nodemailer.createTransport(env("SMTP_URL"));
  const user = (() => { try { return decodeURIComponent(new URL(env("SMTP_URL")).username); } catch { return ""; } })();
  await t.sendMail({ from: env("MAIL_FROM") || (user ? `Sensus OS <${user}>` : undefined), to: m.to, subject: m.subject, html: m.html, text: m.text });
}

async function viaResend(m: Mail) {
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: `Bearer ${env("RESEND_API_KEY")}`, "content-type": "application/json" },
    body: JSON.stringify({ from: env("MAIL_FROM"), to: [m.to], subject: m.subject, html: m.html, text: m.text }),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`Resend could not send the email (${res.status}).`);
}

export async function sendSystemEmail(m: Mail) {
  const p = mailProvider();
  if (p === "microsoft") return viaMicrosoft(m);
  if (p === "smtp") return viaSmtp(m);
  if (p === "resend") return viaResend(m);
  throw new Error("No email sender is set up.");
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** Branded system email with one yellow button. */
export function systemEmail(opts: { title: string; lines: string[]; button: { href: string; label: string }; footer: string }) {
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;background:#F2F1EA;padding:24px">
<div style="max-width:520px;margin:0 auto;background:#fff;border-radius:8px;overflow:hidden">
<div style="background:#0B0B0A;padding:18px 24px"><span style="color:#F3EA1F;font-weight:bold;font-size:20px;letter-spacing:.5px">sensus</span><span style="color:#D9D8CF;font-size:12px"> &nbsp;·&nbsp; dmc · mice · leisure</span></div>
<div style="padding:24px;color:#141412;font-size:15px;line-height:1.55">
<h1 style="font-size:20px;margin:0 0 14px">${esc(opts.title)}</h1>
${opts.lines.map((l) => `<p style="margin:0 0 12px">${esc(l)}</p>`).join("")}
<p style="margin:22px 0"><a href="${esc(opts.button.href)}" style="background:#F3EA1F;color:#0B0B0A;text-decoration:none;font-weight:bold;padding:12px 22px;border-radius:6px;display:inline-block">${esc(opts.button.label)}</a></p>
<p style="margin:0;font-size:12px;color:#6B6A61">${esc(opts.footer)}</p>
</div></div></div>`;
  const text = `${opts.title}\n\n${opts.lines.join("\n\n")}\n\n${opts.button.label}: ${opts.button.href}\n\n${opts.footer}`;
  return { html, text };
}
