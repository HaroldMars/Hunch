// Creates the GMAIL_REFRESH_TOKEN that lets Hunch send email through the Gmail API (free, over HTTPS,
// so it works on hosts that block SMTP such as Railway below the Pro plan).
//
// Usage (from the backend folder):
//   node scripts/gmail-token.mjs <GMAIL_CLIENT_ID> <GMAIL_CLIENT_SECRET>
// Then open the printed link, sign in with the Gmail account that should send Hunch email
// (e.g. hunchofficial2026@gmail.com), allow "Send email on your behalf", and copy the token it prints.
//
// The OAuth client must be of type "Desktop app" (Google Cloud > APIs & Services > Credentials).
// Nothing is saved to disk; the token is only printed in this terminal.
import http from 'node:http';
import crypto from 'node:crypto';

const [clientId, clientSecret] = process.argv.slice(2);
if (!clientId || !clientSecret) {
  console.log('Usage: node scripts/gmail-token.mjs <GMAIL_CLIENT_ID> <GMAIL_CLIENT_SECRET>');
  process.exit(1);
}
const PORT = 5056;
const redirect = `http://localhost:${PORT}/callback`;
const state = crypto.randomBytes(16).toString('hex');
const url = `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
  client_id: clientId, redirect_uri: redirect, response_type: 'code', state,
  scope: 'https://www.googleapis.com/auth/gmail.send', access_type: 'offline', prompt: 'consent',
})}`;

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, redirect);
  if (u.pathname !== '/callback') { res.writeHead(404).end(); return; }
  const done = (msg) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(`<p style="font:16px system-ui;padding:40px">${msg}</p>`); };
  if (u.searchParams.get('state') !== state) return done('This link has expired. Run the script again.');
  if (u.searchParams.get('error')) { done('Access was not granted. You can close this tab.'); console.log('\nNot granted:', u.searchParams.get('error')); return server.close(); }
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ code: u.searchParams.get('code'), client_id: clientId, client_secret: clientSecret, redirect_uri: redirect, grant_type: 'authorization_code' }),
  });
  const j = await r.json();
  if (!j.refresh_token) {
    done('Google did not return a refresh token. Check the terminal.');
    console.log('\nNo refresh token returned:', j.error || '', j.error_description || '', '\nRemove Hunch from https://myaccount.google.com/permissions and run the script again.');
    return server.close();
  }
  done('Done. Go back to the terminal and copy your GMAIL_REFRESH_TOKEN. You can close this tab.');
  console.log('\nAdd these to Railway > Variables (and backend/.env.production):\n');
  console.log(`GMAIL_CLIENT_ID=${clientId}`);
  console.log(`GMAIL_CLIENT_SECRET=${clientSecret}`);
  console.log(`GMAIL_REFRESH_TOKEN=${j.refresh_token}`);
  console.log('\nKeep EMAIL_FROM set to the Gmail address you just signed in with.\n');
  server.close();
});
server.listen(PORT, () => {
  console.log('\n1. Open this link and sign in with the Gmail account that should send Hunch email:\n');
  console.log(url);
  console.log('\n2. Allow "Send email on your behalf". This window will then print your token.\n');
});
