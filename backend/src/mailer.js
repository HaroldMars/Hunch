// Outgoing email. Configured only through the environment; the first one set is used:
//   1. Gmail API over HTTPS (free): GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN + EMAIL_FROM.
//      Works on hosts that block SMTP (Railway below Pro). Get the token with backend/scripts/gmail-token.mjs.
//   2. Google Apps Script relay over HTTPS (free, simplest Google setup, ~100/day on a free Gmail):
//      GOOGLE_SCRIPT_URL + GOOGLE_SCRIPT_SECRET. Script and steps: docs/google-mail-relay.gs.
//   3. Brevo API over HTTPS (free plan, 300/day): BREVO_API_KEY + EMAIL_FROM.
//   4. SMTP (e.g. Gmail App Password): EMAIL_HOST, EMAIL_PORT, EMAIL_USER, EMAIL_PASS, EMAIL_FROM.
// Without any of them, nothing is sent and the app keeps working (in-app mail still delivers between Hunch accounts).
import nodemailer from 'nodemailer';
import path from 'node:path';
import fs from 'node:fs/promises';
import { UPLOAD_DIR } from './db.js';
import { CLIENT_URL, ADMIN_URL, REAL_SERVICES } from './config.js';
import { isStaffRole } from '../../shared/constants.js';

const cfg = {
  host: process.env.EMAIL_HOST || '',
  port: Number(process.env.EMAIL_PORT) || 587,
  user: process.env.EMAIL_USER || '',
  pass: (process.env.EMAIL_PASS || '').replace(/\s+/g, ''), // Gmail App Passwords work with or without the spaces
  from: process.env.EMAIL_FROM || process.env.EMAIL_USER || '',
};
// Brevo's HTTPS email API. Use it on hosts that block outgoing SMTP (e.g. Railway below the Pro plan).
// When BREVO_API_KEY is set it is used instead of SMTP; EMAIL_FROM must be a sender verified in Brevo.
const brevoKey = process.env.BREVO_API_KEY || '';
// Gmail API: sends as the Google account that granted the refresh token (EMAIL_FROM should be that address).
const gmail = { clientId: process.env.GMAIL_CLIENT_ID || '', clientSecret: process.env.GMAIL_CLIENT_SECRET || '', refreshToken: process.env.GMAIL_REFRESH_TOKEN || '' };
const gmailOn = () => !!(gmail.clientId && gmail.clientSecret && gmail.refreshToken && cfg.from);
// Google Apps Script web app that sends with the owner's Gmail (GmailApp.sendEmail).
const script = { url: process.env.GOOGLE_SCRIPT_URL || '', secret: process.env.GOOGLE_SCRIPT_SECRET || '' };
const scriptOn = () => /^https:\/\/script\.google(usercontent)?\.com\//.test(script.url) && script.secret.length >= 16;
export const mailEnabled = () => REAL_SERVICES && (gmailOn() || scriptOn() || !!(brevoKey && cfg.from) || !!(cfg.host && cfg.user && cfg.pass));
/** Which delivery method is active, for logs and the admin test (never includes secrets). */
export const mailMethod = () => (!mailEnabled() ? 'none' : gmailOn() ? 'gmail-api' : scriptOn() ? 'google-script' : brevoKey ? 'brevo-api' : 'smtp');

async function sendScript({ list, subject, text, html, attachments }) {
  const files = await Promise.all(attachments.map(async (a) => ({
    name: a.filename,
    base64: /^https?:\/\//.test(a.path) ? Buffer.from(await (await fetch(a.path, { signal: AbortSignal.timeout(20000) })).arrayBuffer()).toString('base64') : (await fs.readFile(a.path)).toString('base64'),
  })));
  // Apps Script answers POSTs with a redirect to the result; fetch follows it.
  const r = await fetch(script.url, {
    method: 'POST', headers: { 'content-type': 'text/plain;charset=utf-8' }, redirect: 'follow',
    body: JSON.stringify({ secret: script.secret, to: list, subject, text, html, fromName: 'Hunch', attachments: files }),
    signal: AbortSignal.timeout(25000),
  });
  const body = await r.text();
  let j = null; try { j = JSON.parse(body); } catch { /* an HTML page means the deployment isn't public */ }
  if (!j) throw new Error(`Google Apps Script returned ${r.status} (not JSON). Redeploy it with "Who has access: Anyone" and use the /exec URL.`);
  if (!j.ok) throw new Error(`Google Apps Script: ${j.error || 'failed'}`);
}

let gmailToken = { value: null, exp: 0 };
async function gmailAccessToken() {
  if (gmailToken.value && gmailToken.exp > Date.now() + 60e3) return gmailToken.value;
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: gmail.clientId, client_secret: gmail.clientSecret, refresh_token: gmail.refreshToken, grant_type: 'refresh_token' }),
    signal: AbortSignal.timeout(15000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Google sign-in for email failed (${r.status} ${j.error || ''}: ${j.error_description || ''}). Create a new GMAIL_REFRESH_TOKEN.`);
  gmailToken = { value: j.access_token, exp: Date.now() + (Number(j.expires_in) || 3600) * 1000 };
  return gmailToken.value;
}
// Builds the full email (text, HTML, attachments) in memory, then hands it to the Gmail API.
const composer = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'unix' });
async function sendGmail({ list, subject, text, html, attachments }) {
  const { message } = await composer.sendMail({ from: `Hunch <${cfg.from}>`, to: list.join(', '), subject, text, html, attachments });
  const r = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: { authorization: `Bearer ${await gmailAccessToken()}`, 'content-type': 'application/json' },
    body: JSON.stringify({ raw: message.toString('base64url') }),
    signal: AbortSignal.timeout(20000),
  });
  if (r.status === 401) gmailToken = { value: null, exp: 0 };
  if (!r.ok) throw new Error(`Gmail API ${r.status}: ${(await r.text()).slice(0, 300)}`);
}
let transport = null;
const tx = () => (transport ||= nodemailer.createTransport({
  host: cfg.host, port: cfg.port, secure: cfg.port === 465, requireTLS: cfg.port === 587,
  auth: { user: cfg.user, pass: cfg.pass }, connectionTimeout: 15000,
}));
// Demo and placeholder accounts never get real mail.
const deliverable = (addr) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(addr || '') && !/@hunch\.local$/i.test(addr) && !/@example\.(com|org)$/i.test(addr);

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/** Simple branded HTML wrapper; `lines` are plain text paragraphs. */
const layout = (title, lines, cta) => `<!doctype html><html><body style="margin:0;background:#f4f5f7;font-family:Inter,Segoe UI,Arial,sans-serif;color:#111">
<div style="max-width:520px;margin:0 auto;padding:32px 20px"><div style="background:#fff;border-radius:16px;padding:28px">
<div style="font-weight:800;font-size:20px;margin-bottom:18px">Hunch</div>
<h1 style="font-size:20px;margin:0 0 14px">${esc(title)}</h1>
${lines.map((l) => `<p style="font-size:15px;line-height:1.55;margin:0 0 12px;white-space:pre-wrap">${esc(l)}</p>`).join('')}
${cta ? `<p style="margin:22px 0 0"><a href="${esc(cta.url)}" style="background:#5b8def;color:#fff;text-decoration:none;font-weight:700;padding:12px 20px;border-radius:12px;display:inline-block">${esc(cta.label)}</a></p>` : ''}
</div><p style="font-size:12px;color:#888;text-align:center;margin-top:16px">Sent by Hunch. If you weren’t expecting this, you can ignore it.</p></div></body></html>`;

/** Send one email. Resolves to true when sent, false when skipped or failed (never throws). */
export async function sendMail({ to, subject, text, html, attachments = [] }) {
  const list = [].concat(to).filter(deliverable);
  if (!mailEnabled()) {
    // Local testing: show the email in the terminal instead of sending it.
    if (!REAL_SERVICES) console.log(`[hunch] (test mode, not sent) Email to ${[].concat(to).join(', ')}: "${subject}"\n${text}\n`);
    return false;
  }
  if (!list.length) return false;
  try {
    if (gmailOn()) await sendGmail({ list, subject, text, html, attachments });
    else if (scriptOn()) await sendScript({ list, subject, text, html, attachments });
    else if (brevoKey) await sendBrevo({ list, subject, text, html, attachments });
    else await tx().sendMail({ from: `Hunch <${cfg.from}>`, to: list.join(', '), subject, text, html, attachments });
    return true;
  } catch (e) {
    console.warn('[hunch] email not sent:', e.message);
    return false;
  }
}

async function sendBrevo({ list, subject, text, html, attachments }) {
  const attachment = await Promise.all(attachments.map(async (a) => (/^https?:\/\//.test(a.path)
    ? { name: a.filename, url: a.path }
    : { name: a.filename, content: (await fs.readFile(a.path)).toString('base64') })));
  const r = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': brevoKey, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      sender: { name: 'Hunch', email: cfg.from }, to: list.map((email) => ({ email })),
      subject, textContent: text, htmlContent: html || undefined, attachment: attachment.length ? attachment : undefined,
    }),
    signal: AbortSignal.timeout(20000),
  });
  if (!r.ok) throw new Error(`Brevo ${r.status}: ${(await r.text()).slice(0, 300)}`);
}

// Attachments stored by the email center: Cloudinary URLs are fetched by the mailer; local ones read from disk.
export const mailAttachments = (list) => (list || []).map((a) => (/^https?:\/\//.test(a.url) && !a.url.includes('/uploads/')
  ? { filename: a.name, path: a.url }
  : { filename: a.name, path: path.join(UPLOAD_DIR, path.basename(String(a.url))) }));

// ---------- templates ----------
export const sendVerificationCode = (to, name, code) => sendMail({
  to, subject: `Your Hunch verification code: ${code}`,
  text: `Hi ${name},\n\nYour Hunch verification code is ${code}. It expires in 15 minutes.`,
  html: layout('Verify your email', [`Hi ${name},`, `Your verification code is:`, code, 'It expires in 15 minutes.']),
});
export const sendWelcome = (to, name, login, tempPassword, role) => {
  const url = isStaffRole(role) ? ADMIN_URL : CLIENT_URL;
  return sendMail({
    to, subject: 'Your Hunch account is ready',
    text: `Hi ${name},\n\nAn account was created for you on Hunch.\nSign in: ${url}\nUsername or email: ${login}\nTemporary password: ${tempPassword}\n\nYou'll be asked to verify your email and choose a new password the first time you sign in.`,
    html: layout('Welcome to Hunch', [`Hi ${name},`, 'An account was created for you.', `Username or email: ${login}`, `Temporary password: ${tempPassword}`, 'You’ll verify your email and choose a new password the first time you sign in.'], { url, label: 'Sign in to Hunch' }),
  });
};
export const sendResetCode = (to, name, code) => sendMail({
  to, subject: `Your Hunch password reset code: ${code}`,
  text: `Hi ${name},\n\nUse this code to reset your Hunch password: ${code}\nIt expires in 10 minutes.\n\nIf you didn't ask to reset your password, you can ignore this email. Your password stays the same.`,
  html: layout('Reset your password', [`Hi ${name},`, 'Use this code to reset your Hunch password:', code, 'It expires in 10 minutes. If you didn’t ask for this, ignore this email and your password stays the same.']),
});
export const sendAccountLocked = (to, name, minutes) => sendMail({
  to, subject: 'Your Hunch account was locked for 30 minutes',
  text: `Hi ${name},\n\nSomeone entered the wrong password for your Hunch account 4 times, so sign-in is locked for ${minutes} minutes.\nIf this was you, wait and try again, or use "Forgot Password?" to set a new one.\nIf it wasn't you, reset your password as soon as the lock ends.`,
  html: layout('Sign-in locked for 30 minutes', [`Hi ${name},`, `Someone entered the wrong password for your account 4 times, so sign-in is locked for ${minutes} minutes.`, 'If this was you, wait and try again, or use “Forgot Password?” to set a new one. If it wasn’t you, reset your password when the lock ends.']),
});
export const sendPasswordReset = (to, name, tempPassword, role) => {
  const url = isStaffRole(role) ? ADMIN_URL : CLIENT_URL;
  return sendMail({
    to, subject: 'Your Hunch password was reset',
    text: `Hi ${name},\n\nYour Hunch password was reset by an administrator.\nTemporary password: ${tempPassword}\nSign in at ${url} and choose a new password.`,
    html: layout('Your password was reset', [`Hi ${name},`, 'An administrator reset your password.', `Temporary password: ${tempPassword}`, 'Sign in and choose a new password right away.'], { url, label: 'Sign in' }),
  });
};
export const sendTeamInvite = (to, inviter, teamName) => sendMail({
  to, subject: `${inviter} invited you to ${teamName} on Hunch`,
  text: `${inviter} invited you to join the team "${teamName}" on Hunch.\nCreate your free account with this email address at ${CLIENT_URL} and you'll find the invitation in Work.`,
  html: layout(`Join ${teamName} on Hunch`, [`${inviter} invited you to join the team “${teamName}”.`, 'Create your free Hunch account with this email address, turn on Work Mode in Settings, and accept the invitation in Work.'], { url: CLIENT_URL, label: 'Join Hunch' }),
});
export const sendComposed = (to, fromName, subject, body, attachments) => sendMail({
  to, subject: subject || '(no subject)',
  text: `${body}\n\n${fromName} via Hunch`,
  html: layout(subject || '(no subject)', [body, `${fromName} via Hunch`]),
  attachments: mailAttachments(attachments),
});
