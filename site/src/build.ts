import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, REPO_ROOT, type SiteConfig } from './config.ts';
import { loadData, licenceSlug, type LicenceFlipEntry, type SiteData } from './data.ts';
import { robots, rssFeed, sitemap } from './feeds.ts';
import { renderMarkdown, type Heading } from './markdown.ts';
import {
  breakingIndex,
  breakingMonth,
  docsPage,
  landingPage,
  licencePage,
  licencesIndex,
  modelPage,
  modelsIndex,
  monthsOf,
  notFoundPage,
  type Page,
} from './pages.ts';

const SRC_DIR = dirname(fileURLToPath(import.meta.url));

export const DOC_ORDER = [
  'getting-started.md',
  'rules.md',
  'signature-verification.md',
  'private-repositories.md',
  'billing.md',
  'faq.md',
];

export interface BuildOptions {
  dataDir: string;
  outDir: string;
  docsDir?: string;
  config?: SiteConfig;
}

/** Apply configuration to both legacy and production docs. */
function localise(text: string, cfg: SiteConfig): string {
  return text
    .replace(/https:\/\/api\.(?:tripwire\.example|tripwireci\.com)/g, cfg.apiUrl)
    .replace(/https:\/\/(?:tripwire\.example|tripwireci\.com)/g, cfg.siteUrl)
    .replace(/support@(?:tripwire\.example|tripwireci\.com)/g, cfg.supportEmail)
    .replace(/(?:tripwire-example\/tripwire-action|tripwireci\/tripwire)@v1/g, cfg.actionRef);
}

function renderDocs(docsDir: string, cfg: SiteConfig): { html: string; toc: Heading[]; faq: string; docsFaq: string } {
  const headings: Heading[] = [];
  const parts: string[] = [];
  let faq = '';
  let docsFaq = '';
  const files = existsSync(docsDir) ? readdirSync(docsDir).filter((f) => f.endsWith('.md')) : [];
  const ordered = [...DOC_ORDER.filter((f) => files.includes(f)), ...files.filter((f) => !DOC_ORDER.includes(f)).sort()];
  for (const f of ordered) {
    const md = localise(readFileSync(join(docsDir, f), 'utf8'), cfg);
    const section = renderMarkdown(md, headings);
    if (f === 'faq.md') docsFaq = section;
    parts.push(`<section class="doc">${section}</section>`);
    if (f === 'faq.md') faq = renderMarkdown(md.replace(/^#\s.*$/m, '').replace(/^##\s/gm, '### '));
  }
  return { html: parts.join('\n'), toc: headings.filter((x) => x.level === 1), faq, docsFaq };
}

function writePage(outDir: string, page: Page): string {
  const file = page.path.endsWith('/') ? join(outDir, page.path, 'index.html') : join(outDir, page.path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, page.html);
  return file;
}

export function buildPages(cfg: SiteConfig, data: SiteData, docsDir: string): Page[] {
  const docs = renderDocs(docsDir, cfg);
  const pages: Page[] = [
    landingPage(cfg, data, docs.faq),
    modelsIndex(cfg, data),
    licencesIndex(cfg, data),
    breakingIndex(cfg, data),
    docsPage(cfg, docs.html, docs.toc, docs.docsFaq),
    notFoundPage(cfg),
  ];
  const seenModels = new Set<string>();
  for (const e of data.deprecations) {
    const page = modelPage(cfg, data, e);
    if (seenModels.has(page.path)) continue;
    seenModels.add(page.path);
    pages.push(page);
  }
  const byPkg = new Map<string, LicenceFlipEntry[]>();
  for (const f of data.licenceFlips) byPkg.set(licenceSlug(f), [...(byPkg.get(licenceSlug(f)) ?? []), f]);
  for (const flips of byPkg.values()) pages.push(licencePage(cfg, data, flips));
  for (const flip of data.licenceFlips) pages.push(licencePage(cfg, data, [flip], true));
  for (const m of monthsOf(data)) pages.push(breakingMonth(cfg, data, m));
  return pages;
}

export function buildSite(opts: BuildOptions): { pages: string[]; outDir: string } {
  const cfg = opts.config ?? loadConfig();
  const data = loadData(opts.dataDir);
  const outDir = resolve(opts.outDir);
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });

  const pages = buildPages(cfg, data, opts.docsDir ?? join(REPO_ROOT, 'docs'));
  for (const p of pages) writePage(outDir, p);

  mkdirSync(join(outDir, 'assets'), { recursive: true });
  copyFileSync(join(SRC_DIR, 'style.css'), join(outDir, 'assets', 'style.css'));
  for (const file of readdirSync(join(SRC_DIR, '../assets-root'))) {
    copyFileSync(join(SRC_DIR, '../assets-root', file), join(outDir, file));
  }
  writeFileSync(join(outDir, 'llms.txt'), `# Tripwire

Tripwire warns in CI before an LLM model ID reaches its published shutdown date.
It also warns when a pinned dependency version is at or past a published licence change on npm, PyPI or crates.io.

GitHub Action: \`uses: ${cfg.actionRef}\`

## Documentation

- [Docs](${cfg.siteUrl}/docs/)
- [Signature verification](${cfg.siteUrl}/docs/#signature-verification)
- [Models](${cfg.siteUrl}/models/)
- [Licences](${cfg.siteUrl}/licences/)

## Signed feeds

- [Bundle](${cfg.apiUrl}/feed/bundle.json)
- [Signature](${cfg.apiUrl}/feed/bundle.sig)
- [Model deprecations](${cfg.apiUrl}/feed/deprecations.json)
- [Licence changes](${cfg.apiUrl}/feed/licence-flips.json)
- [Public key](${cfg.apiUrl}/feed/public-key.pem)
- [Public key copy](${cfg.siteUrl}/data/public-key.pem)

## Updates

- [Sitemap](${cfg.siteUrl}/sitemap.xml)
- [RSS](${cfg.siteUrl}/feed.xml)

Support: ${cfg.supportEmail}
`);


  writeFileSync(join(outDir, 'feed.xml'), rssFeed(cfg, data));
  writeFileSync(join(outDir, 'sitemap.xml'), sitemap(cfg, pages.map((p) => p.path), data.generatedAt.slice(0, 10)));
  writeFileSync(join(outDir, 'robots.txt'), robots(cfg));
  writeFileSync(
    join(outDir, '_headers'),
    [
      '/*',
      '  X-Content-Type-Options: nosniff',
      '  Referrer-Policy: strict-origin-when-cross-origin',
      "  Content-Security-Policy: default-src 'self'; style-src 'self'; script-src 'none'; img-src 'self' data:",
      '/data/*',
      '  Access-Control-Allow-Origin: *',
      '  Cache-Control: public, max-age=300',
      '',
    ].join('\n'),
  );

  const dataOut = join(outDir, 'data');
  mkdirSync(dataOut, { recursive: true });
  writeFileSync(join(dataOut, 'bundle.json'), data.files.bundle);
  writeFileSync(join(dataOut, 'bundle.sig'), data.files.sig);
  if (data.files.publicKeyPem) writeFileSync(join(dataOut, 'public-key.pem'), data.files.publicKeyPem);
  if (data.files.publicKeyHex) writeFileSync(join(dataOut, 'public-key.hex'), data.files.publicKeyHex);
  const { schema_version, generated_at, last_verified, seed_providers, deprecations, licence_flips } =
    JSON.parse(data.files.bundle.toString('utf8'));
  writeFileSync(join(dataOut, 'deprecations.json'), JSON.stringify({
    schema_version, generated_at, last_verified, seed_providers, entries: deprecations,
  }, null, 2));
  writeFileSync(join(dataOut, 'licence-flips.json'), JSON.stringify({
    schema_version, generated_at, last_verified: last_verified.licence_flips ?? null, entries: licence_flips,
  }, null, 2));
  const heartbeat = join(opts.dataDir, 'heartbeat.json');
  if (existsSync(heartbeat)) copyFileSync(heartbeat, join(dataOut, 'heartbeat.json'));
  return { pages: pages.map((p) => p.path), outDir };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dataDir = resolve(process.env.TRIPWIRE_DATA_DIR ?? join(REPO_ROOT, 'data'));
  const outDir = resolve(process.env.TRIPWIRE_OUT_DIR ?? join(REPO_ROOT, 'site', 'public'));
  const { pages } = buildSite({ dataDir, outDir });
  console.log(`site: built ${pages.length} pages into ${outDir}`);
}
