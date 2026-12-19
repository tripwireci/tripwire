import type { Env } from './env.ts';

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

const PLAN_LABEL: Record<string, string> = { solo: 'Solo', team: 'Team' };

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function welcomeEmail(env: Env, to: string, key: string, plan: string): EmailMessage {
  const label = PLAN_LABEL[plan] ?? 'Tripwire';
  const yaml = [
    '- uses: tripwireci/tripwire@v1',
    '  with:',
    '    licence-key: ${{ secrets.TRIPWIRE_LICENCE_KEY }}',
  ].join('\n');
  const text = [
    `Thanks for subscribing to Tripwire ${label}.`,
    '',
    'Your licence key:',
    '',
    `  ${key}`,
    '',
    'Add it as a repository or organisation secret named TRIPWIRE_LICENCE_KEY, then reference it in your workflow:',
    '',
    yaml,
    '',
    'The scan runs entirely on your runner. Only the signed feed is downloaded, and your code never leaves CI.',
    '',
    `Setup guide: ${env.SITE_URL}/docs/#private-repositories`,
    `Questions or a refund within 30 days: reply to this email or write to ${env.SUPPORT_EMAIL}.`,
    '',
    'Tripwire',
  ].join('\n');
  const html = `<!doctype html><html><body style="font-family:system-ui,sans-serif;line-height:1.5;color:#111">
<p>Thanks for subscribing to Tripwire ${escapeHtml(label)}.</p>
<p>Your licence key:</p>
<pre style="background:#f4f4f5;padding:12px;border-radius:6px;font-size:14px">${escapeHtml(key)}</pre>
<p>Add it as a repository or organisation secret named <code>TRIPWIRE_LICENCE_KEY</code>, then reference it in your workflow:</p>
<pre style="background:#f4f4f5;padding:12px;border-radius:6px;font-size:13px">${escapeHtml(yaml)}</pre>
<p>The scan runs entirely on your runner. Only the signed feed is downloaded, and your code never leaves CI.</p>
<p><a href="${escapeHtml(env.SITE_URL)}/docs/#private-repositories">Setup guide</a></p>
<p>Questions or a refund within 30 days: reply to this email or write to ${escapeHtml(env.SUPPORT_EMAIL)}.</p>
<p>Tripwire</p>
</body></html>`;
  return { to, subject: `Your Tripwire ${label} licence key`, text, html };
}

export function revokedEmail(env: Env, to: string): EmailMessage {
  const text = [
    'Your Tripwire subscription has ended and your licence key has been deactivated.',
    '',
    'Public repositories can keep using the Action without a key.',
    `You can subscribe again at any time: ${env.SITE_URL}/#pricing`,
    '',
    'Tripwire',
  ].join('\n');
  return {
    to,
    subject: 'Your Tripwire licence key has been deactivated',
    text,
    html: `<!doctype html><html><body style="font-family:system-ui,sans-serif;line-height:1.5">${text
      .split('\n')
      .map((l) => (l ? `<p>${escapeHtml(l)}</p>` : ''))
      .join('')}</body></html>`,
  };
}

/** Configurable provider hook. "log" is a no-op used locally and in tests. */
export async function sendEmail(env: Env, msg: EmailMessage): Promise<{ provider: string; ok: boolean }> {
  const provider = (env.EMAIL_PROVIDER || 'log').toLowerCase();
  const doFetch = env.FETCH ?? fetch;
  if (provider === 'log' || !env.EMAIL_API_KEY) return { provider: 'log', ok: true };
  if (provider === 'resend') {
    const res = await doFetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${env.EMAIL_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        from: env.FROM_EMAIL, to: [msg.to], reply_to: env.SUPPORT_EMAIL,
        subject: msg.subject, text: msg.text, html: msg.html,
      }),
    });
    return { provider, ok: res.ok };
  }
  if (provider === 'postmark') {
    const res = await doFetch('https://api.postmarkapp.com/email', {
      method: 'POST',
      headers: {
        'x-postmark-server-token': env.EMAIL_API_KEY,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({
        From: env.FROM_EMAIL, To: msg.to, ReplyTo: env.SUPPORT_EMAIL,
        Subject: msg.subject, TextBody: msg.text, HtmlBody: msg.html, MessageStream: 'outbound',
      }),
    });
    return { provider, ok: res.ok };
  }
  throw new Error(`unknown EMAIL_PROVIDER ${provider}`);
}
