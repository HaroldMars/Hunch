/**
 * Hunch mail relay: a free Google Apps Script that sends Hunch emails (verification and reset codes,
 * welcome emails) from your Gmail account over HTTPS. Use it on hosts that block SMTP, such as
 * Railway below the Pro plan.
 *
 * Setup (about 5 minutes, free):
 *  1. Sign in to https://script.google.com with the Gmail account that should send Hunch email
 *     (e.g. hunchofficial2026@gmail.com) > New project. Name it "Hunch mail relay".
 *  2. Delete the sample code, paste this whole file, and replace PASTE_YOUR_SECRET_HERE with the value
 *     of GOOGLE_SCRIPT_SECRET (at least 16 characters, keep it private). Save.
 *  3. Choose the function "authorize" in the toolbar and click Run. Allow access (Google may say the
 *     app isn't verified: Advanced > Go to Hunch mail relay). This grants permission to send email.
 *  4. Deploy > New deployment > type "Web app". Execute as: Me. Who has access: Anyone. Deploy.
 *     Copy the Web app URL (it ends in /exec).
 *  5. In Railway > Variables set GOOGLE_SCRIPT_URL (that URL) and GOOGLE_SCRIPT_SECRET (same secret),
 *     then redeploy. The deploy log shows "[hunch] Outgoing email: google-script".
 *
 * After editing this script later, use Deploy > Manage deployments > Edit > Version: New version,
 * so the same URL keeps working. Daily limit: about 100 recipients on a free Gmail account.
 */
const SECRET = 'PASTE_YOUR_SECRET_HERE';

function doPost(e) {
  try {
    const d = JSON.parse(e.postData.contents);
    if (SECRET.length < 16 || SECRET === 'PASTE_YOUR_SECRET_HERE' || d.secret !== SECRET) return reply({ ok: false, error: 'unauthorized' });
    const to = [].concat(d.to || []).filter(function (x) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x); });
    if (!to.length) return reply({ ok: false, error: 'no recipient' });
    const options = { name: d.fromName || 'Hunch' };
    if (d.html) options.htmlBody = d.html;
    if (d.attachments && d.attachments.length) {
      options.attachments = d.attachments.map(function (a) {
        return Utilities.newBlob(Utilities.base64Decode(a.base64), a.type || 'application/octet-stream', a.name || 'attachment');
      });
    }
    GmailApp.sendEmail(to.join(','), String(d.subject || '(no subject)'), String(d.text || ''), options);
    return reply({ ok: true, remaining: MailApp.getRemainingDailyQuota() });
  } catch (err) {
    return reply({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

// Visiting the URL in a browser shows that the relay is live (it never sends anything on GET).
function doGet() {
  return reply({ ok: true, service: 'Hunch mail relay', remaining: MailApp.getRemainingDailyQuota() });
}

// Run once from the editor to grant the "send email" permission.
function authorize() {
  Logger.log('Emails left today: ' + MailApp.getRemainingDailyQuota());
  GmailApp.getInboxUnreadCount();
}

function reply(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
