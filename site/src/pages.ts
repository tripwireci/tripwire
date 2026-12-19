import type { SiteConfig } from './config.ts';
import {
  ECOSYSTEM_LABELS,
  PROVIDER_LABELS,
  licenceSlug, eventSlug,
  modelSlug,
  type DeprecationEntry,
  type LicenceFlipEntry,
  type SiteData,
} from './data.ts';
import { actionSnippet, daysBetween, h, humanDate, jsonLd, layout, monthName } from './html.ts';

export interface Page {
  path: string; // URL path, ending in "/" for index pages
  html: string;
}

function provider(p: string): string {
  return PROVIDER_LABELS[p] ?? p;
}

function relative(today: string, date: string): string {
  const d = daysBetween(today, date);
  if (d === 0) return 'today';
  if (d < 0) return `${-d} day${d === -1 ? '' : 's'} ago`;
  return `in ${d} day${d === 1 ? '' : 's'}`;
}

function status(today: string, e: DeprecationEntry): { label: string; cls: string } {
  const d = daysBetween(today, e.shutdown_date);
  if (d <= 0) return { label: 'Shut down', cls: 'st-error' };
  if (d <= 30) return { label: 'Shutting down soon', cls: 'st-warn' };
  if (d <= 90) return { label: 'Scheduled', cls: 'st-warn' };
  return { label: 'Announced', cls: 'st-info' };
}

function modelRows(entries: DeprecationEntry[], today: string): string {
  return entries
    .map((e) => {
      const st = status(today, e);
      return `<tr>
<td><a href="/models/${modelSlug(e)}/"><code>${h(e.model_id)}</code></a></td>
<td>${h(provider(e.provider))}</td>
<td><time datetime="${e.shutdown_date}">${e.shutdown_date}</time></td>
<td>${e.replacement ? `<code>${h(e.replacement)}</code>` : '<span class="muted">none listed</span>'}</td>
<td><span class="status ${st.cls}">${st.label}</span></td>
</tr>`;
    })
    .join('\n');
}

const MODEL_TABLE_HEAD =
  '<thead><tr><th>Model ID</th><th>Provider</th><th>Shutdown</th><th>Replacement</th><th>Status</th></tr></thead>';

function flipRows(entries: LicenceFlipEntry[]): string {
  return entries
    .map(
      (e) => `<tr>
<td><a href="/licences/${eventSlug(e)}/"><code>${h(e.package)}</code></a></td>
<td>${h(ECOSYSTEM_LABELS[e.ecosystem] ?? e.ecosystem)}</td>
<td><code>${h(e.from_version)}</code> to <code>${h(e.to_version)}</code></td>
<td><code>${h(e.from_licence)}</code> -&gt; <code>${h(e.to_licence)}</code></td>
<td><span class="status sev-${e.severity}">${e.severity}</span></td>
<td><time datetime="${e.detected_date}">${e.detected_date}</time></td>
</tr>`,
    )
    .join('\n');
}

const FLIP_TABLE_HEAD =
  '<thead><tr><th>Package</th><th>Ecosystem</th><th>Versions</th><th>Licence change</th><th>Severity</th><th>Detected</th></tr></thead>';

// ------------------------------------------------------------------ landing

export function landingPage(cfg: SiteConfig, data: SiteData, faqHtml: string): Page {
  const today = data.generatedAt.slice(0, 10);
  const upcoming = data.deprecations.filter((e) => daysBetween(today, e.shutdown_date) > 0);
  const providers = new Set(data.deprecations.map((e) => e.provider)).size;
  const next = upcoming[0];
  const verified = Object.values(data.lastVerified).sort()[0] ?? 'unknown';

  const body = `
<section class="hero">
<h1>Fail CI before a model shutdown or a licence change breaks production.</h1>
<p class="lede">${h(cfg.brand)} is a GitHub Action backed by a signed feed of official model retirement dates across seven providers and licence changes across npm, PyPI and crates.io. It scans your code and lockfiles on your own runner. Your code never leaves CI.</p>
<p class="cta"><a class="button" href="#quickstart">Add to a workflow</a> <a class="button ghost" href="/docs/">Read the docs</a></p>
</section>

<section class="stats" aria-label="Live feed">
<div><span class="num">${data.deprecations.length}</span><span class="lbl">model retirements tracked</span></div>
<div><span class="num">${providers}</span><span class="lbl">providers</span></div>
<div><span class="num">${data.licenceFlips.length}</span><span class="lbl">licence changes recorded</span></div>
<div><span class="num">${next ? h(next.shutdown_date) : 'none'}</span><span class="lbl">next shutdown${next ? `: <code>${h(next.model_id)}</code>` : ''}</span></div>
</section>
<p class="muted small">Feed generated ${h(data.generatedAt)}, oldest source verification ${h(verified)}. Ed25519 signed.</p>

<section id="quickstart">
<h2>Quickstart</h2>
<p>Add one step. Public repositories need no key.</p>
<pre><code class="language-yaml">${h(actionSnippet(cfg))}</code></pre>
<p>For private repositories, add your licence key as a secret:</p>
<pre><code class="language-yaml">${h(actionSnippet(cfg, true))}</code></pre>
</section>

<section id="how">
<h2>How it works</h2>
<ol class="steps">
<li><strong>Download.</strong> The Action fetches <code>bundle.json</code> and its detached <code>bundle.sig</code>. Nothing is uploaded.</li>
<li><strong>Verify.</strong> The Ed25519 signature is checked against the public key pinned in the Action release before any data is parsed. An invalid signature fails the job.</li>
<li><strong>Scan locally.</strong> Source and config files are matched against exact retired model IDs, and pinned versions in lockfiles are checked against recorded licence changes.</li>
<li><strong>Report.</strong> Errors for models past shutdown, warnings at 90, 30 and 7 days with the replacement model, inline annotations, and a job summary.</li>
</ol>
</section>

<section>
<h2>Upcoming shutdowns</h2>
${upcoming.length ? `<div class="table-wrap"><table>${MODEL_TABLE_HEAD}<tbody>${modelRows(upcoming.slice(0, 8), today)}</tbody></table></div>` : '<p class="muted">No upcoming shutdowns in the feed.</p>'}
<p><a href="/models/">All tracked models</a> · <a href="/breaking/">What breaks each month</a></p>
</section>

<section id="pricing">
<h2>Pricing</h2>
<div class="pricing">
<div class="plan">
<h3>${h(cfg.plans.free.label)}</h3>
<p class="price">${h(cfg.plans.free.price)}</p>
<ul><li>Unlimited public repositories</li><li>Full signed feed</li><li>Annotations and job summary</li></ul>
<a class="button ghost" href="#quickstart">Get started</a>
</div>
<div class="plan featured">
<h3>${h(cfg.plans.solo.label)}</h3>
<p class="price">${h(cfg.plans.solo.price)}</p>
<ul><li>Up to ${cfg.plans.solo.repoLimit} private repositories</li><li>Everything in Free</li><li>Email support</li></ul>
<a class="button" href="${h(cfg.checkout.solo)}">Subscribe</a>
</div>
<div class="plan">
<h3>${h(cfg.plans.team.label)}</h3>
<p class="price">${h(cfg.plans.team.price)}</p>
<ul><li>Up to ${cfg.plans.team.repoLimit} private repositories</li><li>Raw JSON feed API</li><li>Priority email support</li></ul>
<a class="button" href="${h(cfg.checkout.team)}">Subscribe</a>
</div>
</div>
<p class="muted small">Prices in GBP. Cancel any time. Full refund within ${cfg.refundWindowDays} days, no questions asked.</p>
</section>

<section id="faq">
<h2>FAQ</h2>
${faqHtml}
</section>`;

  const ld = jsonLd({
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name: cfg.brand,
    applicationCategory: 'DeveloperApplication',
    operatingSystem: 'GitHub Actions',
    url: cfg.siteUrl,
    offers: [
      { '@type': 'Offer', name: cfg.plans.free.label, price: '0', priceCurrency: 'GBP' },
      { '@type': 'Offer', name: cfg.plans.solo.label, price: '12', priceCurrency: 'GBP' },
      { '@type': 'Offer', name: cfg.plans.team.label, price: '39', priceCurrency: 'GBP' },
    ],
  });
  return {
    path: '/',
    html: layout(cfg, {
      title: `${cfg.brand}: model shutdown and licence change checks for CI`,
      description:
        'A GitHub Action and signed feed that fails CI before an LLM model shutdown or a dependency licence change breaks production. Runs on your runner.',
      path: '/',
      body,
      head: ld,
    }),
  };
}

// ------------------------------------------------------------------ models

function breadcrumbs(cfg: SiteConfig, ...trail: [string, string][]) {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [[cfg.brand, '/'], ...trail].map(([name, path], i) => ({
      '@type': 'ListItem', position: i + 1, name, item: cfg.siteUrl + path,
    })),
  };
}

function datasetHead(cfg: SiteConfig, data: SiteData, path: string, name: string, description: string, file: string) {
  return jsonLd([
    {
      '@context': 'https://schema.org',
      '@type': 'Dataset',
      name: `${cfg.brand} ${name}`,
      description,
      url: cfg.siteUrl + path,
      creator: { '@type': 'Organization', name: cfg.brand },
      dateModified: data.generatedAt.slice(0, 10),
      distribution: [cfg.apiUrl + '/feed/', cfg.siteUrl + '/data/'].map((base) => ({
        '@type': 'DataDownload', contentUrl: base + file, encodingFormat: 'application/json',
      })),
    },
    breadcrumbs(cfg, [name, path]),
  ]);
}

export function modelsIndex(cfg: SiteConfig, data: SiteData): Page {
  const today = data.generatedAt.slice(0, 10);
  const byProvider = new Map<string, DeprecationEntry[]>();
  for (const e of data.deprecations) byProvider.set(e.provider, [...(byProvider.get(e.provider) ?? []), e]);
  const sections = [...byProvider.entries()]
    .sort(([a], [b]) => provider(a).localeCompare(provider(b)))
    .map(
      ([p, list]) => `<h2 id="${h(p)}">${h(provider(p))}</h2>
<div class="table-wrap"><table>${MODEL_TABLE_HEAD}<tbody>${modelRows(list, today)}</tbody></table></div>`,
    )
    .join('\n');
  const description = `Official shutdown and retirement dates for ${data.deprecations.length} model IDs, with replacements where available.`;
  return {
    path: '/models/',
    html: layout(cfg, {
      title: `Model shutdown dates and replacements | ${cfg.brand}`,
      description,
      head: datasetHead(cfg, data, '/models/', 'model shutdown dates', description, 'deprecations.json'),
      path: '/models/',
      body: `<h1>Model shutdown dates</h1>
<p class="lede">Every model ID with a published retirement date, taken from official provider documentation. Status is relative to ${humanDate(today)}.</p>
${data.seedProviders?.length ? `<p>Seed data pending verification for ${data.seedProviders.map((p) => h(provider(p))).join(', ')}. These dates are excluded from the feed.</p>` : ''}
${sections}`,
    }),
  };
}

export function modelPage(cfg: SiteConfig, data: SiteData, e: DeprecationEntry): Page {
  const today = data.generatedAt.slice(0, 10);
  const slug = modelSlug(e);
  const path = `/models/${slug}/`;
  const st = status(today, e);
  const past = daysBetween(today, e.shutdown_date) <= 0;
  const title = `${e.model_id} shutdown date and replacement`;
  const replacement = e.replacement
    ? `The recommended replacement is <code>${h(e.replacement)}</code>.`
    : 'For alternatives, see provider migration guide.';
  const siblings = data.deprecations.filter((x) => x.provider === e.provider && x.model_id !== e.model_id).slice(0, 12);
  const summary = `${e.model_id} (${provider(e.provider)}) ${past ? 'was shut down' : 'shuts down'} on ${humanDate(e.shutdown_date)}.${e.replacement ? ` Replacement: ${e.replacement}.` : ''}`;

  const body = `
<nav class="crumbs"><a href="/models/">Models</a> / <a href="/models/#${h(e.provider)}">${h(provider(e.provider))}</a></nav>
<h1><code>${h(e.model_id)}</code> shutdown date and replacement</h1>
<p class="lede"><code>${h(e.model_id)}</code> from ${h(provider(e.provider))} ${past ? 'was retired on' : 'is scheduled to be retired on'} <strong>${humanDate(e.shutdown_date)}</strong> (${relative(today, e.shutdown_date)}). ${replacement}</p>
<dl class="facts">
<dt>Status</dt><dd><span class="status ${st.cls}">${st.label}</span></dd>
<dt>Provider</dt><dd>${h(provider(e.provider))}</dd>
<dt>Model ID</dt><dd><code>${h(e.model_id)}</code></dd>
<dt>Shutdown date</dt><dd><time datetime="${e.shutdown_date}">${e.shutdown_date}</time></dd>
<dt>Deprecation announced</dt><dd>${e.deprecated_date ? `<time datetime="${e.deprecated_date}">${e.deprecated_date}</time>` : '<span class="muted">not stated</span>'}</dd>
<dt>Replacement</dt><dd>${e.replacement ? `<code>${h(e.replacement)}</code>` : '<span class="muted">none listed</span>'}</dd>
<dt>Source</dt><dd><a href="${h(e.source_url)}" rel="nofollow noopener">${h(e.source_url)}</a></dd>
${e.notes ? `<dt>Notes</dt><dd>${h(e.notes)}</dd>` : ''}
</dl>

<h2>Find every reference in CI</h2>
<p>Add this workflow and ${h(cfg.brand)} will flag <code>${h(e.model_id)}</code> anywhere in your source or config, with a warning 90, 30 and 7 days ahead and an error once the date passes.</p>
<pre><code class="language-yaml">${h(actionSnippet(cfg))}</code></pre>

<h2>Migration checklist</h2>
<ol>
<li>Search for <code>${h(e.model_id)}</code> in code, configuration, environment files and infrastructure templates.</li>
<li>${e.replacement ? `Switch to <code>${h(e.replacement)}</code> and re-run your evaluation suite.` : 'Choose a current model from the provider documentation and re-run your evaluation suite.'}</li>
<li>Check token limits, pricing and response format differences in the provider release notes.</li>
<li>Keep the Action in CI so a later retirement does not slip through.</li>
</ol>

${siblings.length ? `<h2>Other ${h(provider(e.provider))} retirements</h2><ul class="cols">${siblings.map((s) => `<li><a href="/models/${modelSlug(s)}/"><code>${h(s.model_id)}</code></a> <span class="muted">${s.shutdown_date}</span></li>`).join('')}</ul>` : ''}`;

  const ld = jsonLd([
    {
      '@context': 'https://schema.org',
      '@type': 'TechArticle',
      headline: title,
      description: summary,
      datePublished: e.deprecated_date ?? data.generatedAt.slice(0, 10),
      dateModified: data.generatedAt.slice(0, 10),
      about: { '@type': 'SoftwareApplication', name: e.model_id, provider: { '@type': 'Organization', name: provider(e.provider) } },
      isBasedOn: e.source_url,
      url: `${cfg.siteUrl}${path}`,
      publisher: { '@type': 'Organization', name: cfg.brand, url: cfg.siteUrl },
    },
    {
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: [
        {
          '@type': 'Question',
          name: `When does ${e.model_id} shut down?`,
          acceptedAnswer: { '@type': 'Answer', text: `${e.model_id} shuts down on ${e.shutdown_date}.` },
        },
        {
          '@type': 'Question',
          name: `What replaces ${e.model_id}?`,
          acceptedAnswer: {
            '@type': 'Answer',
            text: e.replacement ? `${provider(e.provider)} recommends ${e.replacement}.` : 'No direct replacement is listed.',
          },
        },
      ],
    },
    {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Models', item: `${cfg.siteUrl}/models/` },
        { '@type': 'ListItem', position: 2, name: e.model_id, item: `${cfg.siteUrl}${path}` },
      ],
    },
  ]);
  return { path, html: layout(cfg, { title: `${title} | ${cfg.brand}`, description: summary, path, body, head: ld }) };
}

// ------------------------------------------------------------------ licences

export function licencesIndex(cfg: SiteConfig, data: SiteData): Page {
  const table = data.licenceFlips.length
    ? `<div class="table-wrap"><table>${FLIP_TABLE_HEAD}<tbody>${flipRows(data.licenceFlips)}</tbody></table></div>`
    : '<p class="muted">No licence changes recorded yet.</p>';
  const description = 'Packages on npm, PyPI and crates.io whose licence changed between versions, with exact versions and SPDX identifiers.';
  return {
    path: '/licences/',
    html: layout(cfg, {
      title: `Dependency licence changes | ${cfg.brand}`,
      description,
      head: datasetHead(cfg, data, '/licences/', 'dependency licence changes', description, 'licence-flips.json'),
      path: '/licences/',
      body: `<h1>Dependency licence changes</h1>
<p class="lede">Packages whose declared SPDX licence changed between consecutive releases, detected from registry metadata. High severity means a move from a permissive licence to copyleft, source-available or proprietary terms.</p>
${table}`,
    }),
  };
}

export function licencePage(cfg: SiteConfig, data: SiteData, flips: LicenceFlipEntry[], event = false): Page {
  const first = flips[0];
  const path = `/licences/${event ? eventSlug(first) : licenceSlug(first)}/`;
  const latest = [...flips].sort((a, b) => b.detected_date.localeCompare(a.detected_date))[0];
  const eco = ECOSYSTEM_LABELS[first.ecosystem] ?? first.ecosystem;
  const title = event
    ? `${first.package} ${latest.to_version} licence change: ${latest.from_licence} to ${latest.to_licence}`
    : `${first.package} licence history on ${eco}`;
  const summary = `${first.package} (${eco}) changed its licence from ${latest.from_licence} to ${latest.to_licence} in version ${latest.to_version}. The last version under ${latest.from_licence} is ${latest.from_version}.`;
  const body = `
<nav class="crumbs"><a href="/licences/">Licences</a> / ${h(eco)} ${event ? `/ <a href="/licences/${licenceSlug(first)}/">Package history</a>` : ''}</nav>
<h1><code>${h(first.package)}</code> licence ${event ? 'change in ' + h(first.to_version) : 'history'}</h1>
${latest.notes ? `<p>${h(latest.notes)}</p>` : ''}
<p class="lede">${h(summary)}</p>
<div class="table-wrap"><table>${FLIP_TABLE_HEAD}<tbody>${flipRows(flips)}</tbody></table></div>
<dl class="facts">
<dt>Ecosystem</dt><dd>${h(eco)}</dd>
<dt>Affected versions</dt><dd><code>&gt;= ${h(latest.to_version)}</code></dd>
<dt>Last version under previous licence</dt><dd><code>${h(latest.from_version)}</code></dd>
<dt>Severity</dt><dd><span class="status sev-${latest.severity}">${latest.severity}</span></dd>
<dt>Source</dt><dd><a href="${h(latest.source_url)}" rel="nofollow noopener">${h(latest.source_url)}</a></dd>
</dl>
<h2>What to do</h2>
<ol>
<li>Check whether your lockfiles resolve <code>${h(first.package)}</code> at <code>${h(latest.to_version)}</code> or later.</li>
<li>Review the new licence terms with whoever owns licence compliance for your organisation.</li>
<li>If the new terms do not work for you, pin to <code>${h(latest.from_version)}</code> or move to an alternative.</li>
</ol>
<p>${h(cfg.brand)} flags this automatically when a pinned version crosses the change:</p>
<pre><code class="language-yaml">${h(actionSnippet(cfg))}</code></pre>`;
  const ld = jsonLd({
    '@context': 'https://schema.org',
    '@type': 'TechArticle',
    headline: title,
    description: summary,
    datePublished: latest.detected_date,
    url: `${cfg.siteUrl}${path}`,
    isBasedOn: latest.source_url,
    publisher: { '@type': 'Organization', name: cfg.brand, url: cfg.siteUrl },
  });
  return { path, html: layout(cfg, { title: `${title} | ${cfg.brand}`, description: summary, path, body, head: ld }) };
}

// ------------------------------------------------------------------ breaking

export function monthsOf(data: SiteData): string[] {
  const now = new Date();
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  const months = new Set([now, next].map(d => d.toISOString().slice(0, 7)));
  for (const e of data.deprecations) months.add(e.shutdown_date.slice(0, 7));
  for (const f of data.licenceFlips) months.add(f.detected_date.slice(0, 7));
  return [...months].sort().reverse();
}

export function breakingIndex(cfg: SiteConfig, data: SiteData): Page {
  const items = monthsOf(data)
    .map((m) => {
      const d = data.deprecations.filter((e) => e.shutdown_date.startsWith(m)).length;
      const l = data.licenceFlips.filter((f) => f.detected_date.startsWith(m)).length;
      return `<li><a href="/breaking/${m}/">What breaks in ${monthName(m)}</a> <span class="muted">${d} model shutdown${d === 1 ? '' : 's'}, ${l} licence change${l === 1 ? '' : 's'}</span></li>`;
    })
    .join('\n');
  return {
    path: '/breaking/',
    html: layout(cfg, {
      title: `What breaks each month | ${cfg.brand}`,
      description: 'Monthly calendar of model shutdowns and dependency licence changes.',
      path: '/breaking/',
      head: jsonLd([
        { '@context': 'https://schema.org', '@type': 'CollectionPage', name: 'What breaks each month', url: cfg.siteUrl + '/breaking/' },
        breadcrumbs(cfg, ['Breaking', '/breaking/']),
      ]),
      body: `<h1>What breaks each month</h1><ul class="months">${items}</ul>`,
    }),
  };
}

export function breakingMonth(cfg: SiteConfig, data: SiteData, month: string): Page {
  const today = data.generatedAt.slice(0, 10);
  const deps = data.deprecations.filter((e) => e.shutdown_date.startsWith(month));
  const flips = data.licenceFlips.filter((f) => f.detected_date.startsWith(month));
  const name = monthName(month);
  const path = `/breaking/${month}/`;
  const body = `
<nav class="crumbs"><a href="/breaking/">Breaking</a> / ${h(name)}</nav>
<h1>What breaks in ${h(name)}</h1>
<p class="lede">${deps.length} model shutdown${deps.length === 1 ? '' : 's'} and ${flips.length} dependency licence change${flips.length === 1 ? '' : 's'} in ${h(name)}.</p>
<h2>Model shutdowns</h2>
${deps.length ? `<div class="table-wrap"><table>${MODEL_TABLE_HEAD}<tbody>${modelRows(deps, today)}</tbody></table></div>` : '<p class="muted">None.</p>'}
<h2>Licence changes</h2>
${flips.length ? `<div class="table-wrap"><table>${FLIP_TABLE_HEAD}<tbody>${flipRows(flips)}</tbody></table></div>` : '<p class="muted">None.</p>'}`;
  return {
    path,
    html: layout(cfg, {
      title: `What breaks in ${name}: model shutdowns and licence changes | ${cfg.brand}`,
      description: `Model retirements and dependency licence changes in ${name}.`,
      path,
      head: jsonLd([
        { '@context': 'https://schema.org', '@type': 'CollectionPage', name: `What breaks in ${name}`, url: cfg.siteUrl + path },
        breadcrumbs(cfg, ['Breaking', '/breaking/'], [name, path]),
      ]),
      body,
    }),
  };
}

// ------------------------------------------------------------------ docs

export function docsPage(cfg: SiteConfig, docsHtml: string, toc: { id: string; text: string }[], faqHtml: string): Page {
  const plainText = (html: string) => html.replace(/<[^>]+>/g, '')
    .replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'").replaceAll('&amp;', '&');
  const questions = Array.from(faqHtml.matchAll(/<h2 [^>]*>(.*?)<\/h2>\s*<p>(.*?)<\/p>/g),
    ([, question, answer]) => ({
      '@type': 'Question', name: plainText(question),
      acceptedAnswer: { '@type': 'Answer', text: plainText(answer) },
    }));
  const article = {
    '@context': 'https://schema.org', '@type': 'TechArticle',
    headline: `${cfg.brand} documentation`, url: cfg.siteUrl + '/docs/',
  };
  return {
    path: '/docs/',
    html: layout(cfg, {
      title: `Documentation | ${cfg.brand}`,
      description: 'Set up the Action, understand rule codes, verify the Ed25519 feed signature and use licence keys on private repositories.',
      path: '/docs/',
      head: jsonLd(questions.length ? [article, {
        '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: questions,
      }] : article),
      body: `<div class="docs"><aside class="toc"><ul>${toc.map((t) => `<li><a href="#${t.id}">${h(t.text.replace(/`/g, ''))}</a></li>`).join('')}</ul></aside><article>${docsHtml}</article></div>`,
    }),
  };
}

export function notFoundPage(cfg: SiteConfig): Page {
  return {
    path: '/404.html',
    html: layout(cfg, {
      title: `Not found | ${cfg.brand}`,
      description: 'Page not found.',
      path: '/404.html',
      body: '<h1>Not found</h1><p>That page does not exist. Try the <a href="/models/">model list</a> or the <a href="/docs/">docs</a>.</p>',
    }),
  };
}
