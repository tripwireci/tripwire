import { createPublicKey, verify } from 'node:crypto';
import { writeFileSync, existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildSite } from '../src/build.ts';
import { loadConfig } from '../src/config.ts';
import { renderMarkdown } from '../src/markdown.ts';
import { makeDataDir } from './fixture.ts';

let out: string;
let pages: string[];
const read = (p: string) => readFileSync(join(out, p), 'utf8');

beforeAll(() => {
  out = mkdtempSync(join(tmpdir(), 'tripwire-site-out-'));
  ({ pages } = buildSite({ dataDir: makeDataDir(), outDir: out, config: loadConfig({}) }));
});

describe('site build', () => {
  it('generates the core pages', () => {
    for (const p of ['index.html', 'models/index.html', 'licences/index.html', 'breaking/index.html', 'docs/index.html',
      '404.html', 'feed.xml', 'sitemap.xml', 'robots.txt', 'assets/style.css', '_headers']) {
      expect(existsSync(join(out, p)), p).toBe(true);
    }
  });

  it('includes canonical and social metadata on every page', () => {
    for (const path of pages) {
      const head = read(path.endsWith('/') ? path + 'index.html' : path).split('</head>')[0];
      expect(head, path).toContain('<link rel="canonical" href="');
      expect(head, path).toContain('<meta name="twitter:card" content="summary">');
      for (const field of ['title', 'description']) {
        const value = head.match(new RegExp(`property="og:${field}" content="([^"]+)"`))?.[1];
        expect(value, path).toBeTruthy();
        expect(head, path).toContain(`name="twitter:${field}" content="${value}"`);
      }
    }
  });

  it('publishes structured data for the homepage, datasets, documentation and archives', () => {
    const schema = (path: string) => JSON.parse(
      read(path + 'index.html').match(/<script type="application\/ld\+json">(.*?)<\/script>/s)?.[1] ?? '',
    );
    expect(schema('/')['@type']).toBe('SoftwareApplication');
    for (const path of ['/models/', '/licences/']) {
      expect(schema(path)).toMatchObject([{ '@type': 'Dataset' }, { '@type': 'BreadcrumbList' }]);
    }
    for (const path of pages.filter((p) => p.startsWith('/breaking/'))) {
      expect(schema(path)).toMatchObject([{ '@type': 'CollectionPage' }, { '@type': 'BreadcrumbList' }]);
    }
    expect(schema('/docs/')).toMatchObject([{ '@type': 'TechArticle' }, { '@type': 'FAQPage' }]);
  });

  it('landing page has value prop, live stats, quickstart, pricing and FAQ', () => {
    const html = read('index.html');
    expect(html).toContain('Fail CI before a model shutdown');
    expect(html).toContain('<span class="num">13</span>');
    expect(html).toContain('uses: tripwireci/tripwire@v1');
    expect(html).toContain('licence-key: ${{ secrets.TRIPWIRE_LICENCE_KEY }}');
    for (const s of ['Free Public', '£12/mo', '£39/mo', 'https://buy.stripe.com/dRm00jcXQ9lp1pD36ecQU0i', 'https://buy.stripe.com/6oU3cve1UdBFgkx6iqcQU0j']) {
      expect(html).toContain(s);
    }
    expect(html).toContain('Does my code leave the runner?');
    expect(html).toContain('application/ld+json');
  });

  it('generates one SEO page per model with exact dates and JSON-LD', () => {
    const modelPages = pages.filter((p) => p.startsWith('/models/') && p !== '/models/');
    expect(modelPages.length).toBe(13);
    const html = read('models/openai-gpt-4-32k/index.html');
    expect(html).toContain('<title>gpt-4-32k shutdown date and replacement | Tripwire</title>');
    expect(html).toContain('<time datetime="2025-06-06">2025-06-06</time>');
    expect(html).toContain('<code>gpt-4o</code>');
    expect(html).toContain('https://platform.openai.com/docs/deprecations');
    expect(html).toContain('in 5 days');
    const ld = /<script type="application\/ld\+json">(.*?)<\/script>/s.exec(html)?.[1] ?? '';
    const parsed = JSON.parse(ld);
    expect(parsed[0]['@type']).toBe('TechArticle');
    expect(parsed[1].mainEntity[0].acceptedAnswer.text).toContain('2025-06-06');
    expect(existsSync(join(out, 'models/aws-bedrock-anthropic-claude-v2-1/index.html'))).toBe(true);
  });

  it('generates licence pages per package', () => {
    const html = read('licences/npm-tw-canary-gridkit/index.html');
    expect(html).toContain('<code>MIT</code> -&gt; <code>BUSL-1.1</code>');
    expect(html).toContain('&gt;= 3.0.0');
    expect(existsSync(join(out, 'licences/crates-tw-canary-vector/index.html'))).toBe(true);
    expect(existsSync(join(out, 'licences/pypi-tw-canary-queue/index.html'))).toBe(true);
  });

  it('generates monthly breaking pages', () => {
    const html = read('breaking/2025-07/index.html');
    expect(html).toContain('What breaks in July 2025');
    expect(html).toContain('gpt-4.5-preview');
    expect(html).toContain('claude-3-sonnet-20240229');
    expect(read('breaking/2025-05/index.html')).toContain('tw-canary-gridkit');
    expect(read('breaking/index.html')).toContain('/breaking/2024-01/');
  });

  it('docs cover setup, rule codes, signatures, private repos and FAQ', () => {
    const html = read('docs/index.html');
    for (const id of ['getting-started', 'rule-codes', 'tw001', 'tw101', 'tw900', 'signature-verification', 'private-repositories', 'billing', 'faq']) {
      expect(html, id).toContain(`id="${id}"`);
    }
    expect(html).toContain('crypto.verify');
  });

  it('writes a valid RSS 2.0 feed', () => {
    const xml = read('feed.xml');
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(xml).toContain('<rss version="2.0"');
    expect((xml.match(/<item>/g) ?? []).length).toBe(18);
    expect(xml).toContain('<title>gpt-4-32k (OpenAI) shuts down 2025-06-06</title>');
    expect(xml).toMatch(/<pubDate>\w{3}, \d{2} \w{3} \d{4} 00:00:00 GMT<\/pubDate>/);
    expect(xml).toContain('-&gt; BUSL-1.1');
  });

  it('writes sitemap and robots', () => {
    const xml = read('sitemap.xml');
    expect(xml).toContain('<loc>https://tripwireci.com/models/openai-gpt-4-32k/</loc>');
    expect(xml).toContain('<lastmod>2025-06-01</lastmod>');
    expect(xml).not.toContain('404.html');
    expect(read('robots.txt')).toContain('Sitemap: https://tripwireci.com/sitemap.xml');
  });

  it('copies a verifiable signed bundle into /data/', () => {
    const data = readFileSync(join(out, 'data/bundle.json'));
    const sig = Buffer.from(read('data/bundle.sig').trim(), 'base64');
    const key = createPublicKey(read('data/public-key.pem'));
    expect(verify(null, data, key, sig)).toBe(true);
  });

  it('is deterministic', () => {
    const again = mkdtempSync(join(tmpdir(), 'tripwire-site-again-'));
    const dataDir = makeDataDir();
    buildSite({ dataDir, outDir: again, config: loadConfig({}) });
    expect(readFileSync(join(again, 'models/openai-gpt-4-32k/index.html'), 'utf8')).toBe(read('models/openai-gpt-4-32k/index.html'));
    expect(readFileSync(join(again, 'feed.xml'), 'utf8')).toBe(read('feed.xml'));
  });

  it('overrides the production domain in rendered docs', () => {
    const cfg = loadConfig({ TRIPWIRE_DOMAIN: 'example.dev' });
    expect(cfg.siteUrl).toBe('https://example.dev');
    expect(cfg.apiUrl).toBe('https://api.example.dev');
    const dir = mkdtempSync(join(tmpdir(), 'tripwire-site-domain-'));
    buildSite({ dataDir: makeDataDir(), outDir: dir, config: cfg });
    const docs = readFileSync(join(dir, 'docs/index.html'), 'utf8');
    expect(docs).toContain('https://api.example.dev/verify');
    expect(docs).not.toContain('tripwireci.com');
  });
});

describe('markdown renderer', () => {
  it('renders the subset we use', () => {
    const html = renderMarkdown('# Title\n\nText with `code` and **bold** and [link](/x).\n\n- a\n- b\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n```sh\necho <hi>\n```');
    expect(html).toContain('<h1 id="title">Title</h1>');
    expect(html).toContain('<code>code</code>');
    expect(html).toContain('<strong>bold</strong>');
    expect(html).toContain('<a href="/x">link</a>');
    expect(html).toContain('<ul><li>a</li><li>b</li></ul>');
    expect(html).toContain('<td>1</td>');
    expect(html).toContain('echo &lt;hi&gt;');
  });
});

it('links event pages from history, RSS and sitemap and includes empty calendar months', () => {
  const path = '/licences/npm-tw-canary-gridkit/3.0.0/';
  for (const file of ['feed.xml', 'sitemap.xml', 'licences/npm-tw-canary-gridkit/index.html', 'licences/index.html'])
    expect(read(file)).toContain(path);
  expect(read(path + 'index.html')).toContain('https://tripwireci.com' + path);
  const now = new Date();
  for (const offset of [0, 1]) {
    const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset)).toISOString().slice(0, 7);
    expect(pages).toContain('/breaking/' + month + '/');
  }
  expect(read('index.html')).toContain('oldest source verification 2025-06-01T03:00:00Z');
});

it('ignores unsigned side files and fails closed on a bad signature', () => {
  const dataDir = makeDataDir();
  const outDir = mkdtempSync(join(tmpdir(), 'signed-'));
  writeFileSync(join(dataDir, 'deprecations.json'), 'invalid');
  buildSite({ dataDir, outDir });
  expect(JSON.parse(readFileSync(join(outDir, 'data/deprecations.json'), 'utf8')).entries).toHaveLength(13);
  writeFileSync(join(dataDir, 'bundle.sig'), 'bad');
  expect(() => buildSite({ dataDir, outDir })).toThrow(/signature/);
});

it('resolves past replacements on model pages while preserving the original signed recommendation', () => {
  const outDir = mkdtempSync(join(tmpdir(), 'chain-'));
  buildSite({ dataDir: makeDataDir(true), outDir });
  const html = readFileSync(join(outDir, 'models/openai-gpt-4-32k/index.html'), 'utf8');
  expect(html).toContain('recommended replacement is <code>gpt-3.5-turbo-instruct</code>');
  const raw = JSON.parse(readFileSync(join(outDir, 'data/deprecations.json'), 'utf8'));
  expect(raw.entries[1].replacement).toBe('text-davinci-003');
});

it('lists the Action and feed URLs in llms.txt', () => {
  const content = read('llms.txt');
  expect(content).toContain('uses: tripwireci/tripwire@v1');
  for (const file of ['bundle.json', 'bundle.sig', 'deprecations.json', 'licence-flips.json', 'public-key.pem']) {
    expect(content).toContain(loadConfig({}).apiUrl + '/feed/' + file);
  }
});
