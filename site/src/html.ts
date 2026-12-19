import type { SiteConfig } from './config.ts';

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export const h = escapeHtml;

export function jsonLd(data: unknown): string {
  const body = JSON.stringify(data).replace(/</g, '\\u003c');
  return `<script type="application/ld+json">${body}</script>`;
}

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

export function monthName(ym: string): string {
  const [y, m] = ym.split('-').map(Number);
  return `${MONTHS[m - 1]} ${y}`;
}

export function humanDate(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

export function daysBetween(from: string, to: string): number {
  const p = (s: string) => {
    const [y, m, d] = s.slice(0, 10).split('-').map(Number);
    return Date.UTC(y, m - 1, d);
  };
  return Math.round((p(to) - p(from)) / 86_400_000);
}

export interface PageOptions {
  title: string;
  description: string;
  path: string;
  body: string;
  head?: string;
}

export function layout(cfg: SiteConfig, opts: PageOptions): string {
  const canonical = `${cfg.siteUrl}${opts.path}`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${h(opts.title)}</title>
<meta name="description" content="${h(opts.description)}">
<link rel="canonical" href="${h(canonical)}">
<link rel="alternate" type="application/rss+xml" title="${h(cfg.brand)} feed" href="/feed.xml">
<link rel="stylesheet" href="/assets/style.css">
<meta property="og:site_name" content="${h(cfg.brand)}">
<meta property="og:locale" content="en_GB">
<meta name="twitter:card" content="summary">
<meta name="twitter:title" content="${h(opts.title)}">
<meta name="twitter:description" content="${h(opts.description)}">
<meta property="og:type" content="website">
<meta property="og:title" content="${h(opts.title)}">
<meta property="og:description" content="${h(opts.description)}">
<meta property="og:url" content="${h(canonical)}">
<meta name="color-scheme" content="light dark">
${opts.head ?? ''}
</head>
<body>
<header class="site-header"><div class="wrap">
<a class="brand" href="/">${h(cfg.brand)}</a>
<nav>
<a href="/models/">Models</a>
<a href="/licences/">Licences</a>
<a href="/breaking/">Breaking</a>
<a href="/docs/">Docs</a>
<a href="/#pricing">Pricing</a>
</nav>
</div></header>
<main class="wrap">
${opts.body}
</main>
<footer class="site-footer"><div class="wrap">
<p>${h(cfg.brand)}: signed model-shutdown and licence-change feed for CI. Data is collected from official provider documentation and package registries.</p>
<p><a href="/feed.xml">RSS</a> · <a href="/data/bundle.json">bundle.json</a> · <a href="/data/bundle.sig">bundle.sig</a> · <a href="/data/public-key.pem">public key</a> · <a href="mailto:${h(cfg.supportEmail)}">${h(cfg.supportEmail)}</a></p>
</div></footer>
</body>
</html>
`;
}

export function actionSnippet(cfg: SiteConfig, withKey = false): string {
  const lines = [
    'name: tripwire',
    'on:',
    '  pull_request:',
    '  schedule:',
    "    - cron: '0 7 * * 1'",
    'jobs:',
    '  scan:',
    '    runs-on: ubuntu-latest',
    '    steps:',
    '      - uses: actions/checkout@v4',
    `      - uses: ${cfg.actionRef}`,
  ];
  if (withKey) lines.push('        with:', '          licence-key: ${{ secrets.TRIPWIRE_LICENCE_KEY }}');
  return lines.join('\n');
}
