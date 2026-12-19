import type { SiteConfig } from './config.ts';
import { eventSlug, modelSlug, PROVIDER_LABELS, type SiteData } from './data.ts';

export function xmlEscape(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function rfc822(isoDate: string): string {
  const d = new Date(isoDate.length === 10 ? `${isoDate}T00:00:00Z` : isoDate);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${DAYS[d.getUTCDay()]}, ${pad(d.getUTCDate())} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} GMT`;
}

interface Item {
  title: string;
  link: string;
  guid: string;
  date: string;
  description: string;
  category: string;
}

export function rssFeed(cfg: SiteConfig, data: SiteData): string {
  const items: Item[] = [];
  for (const e of data.deprecations) {
    const link = `${cfg.siteUrl}/models/${modelSlug(e)}/`;
    items.push({
      title: `${e.model_id} (${PROVIDER_LABELS[e.provider] ?? e.provider}) shuts down ${e.shutdown_date}`,
      link,
      guid: `${link}#${e.shutdown_date}`,
      date: e.deprecated_date ?? e.shutdown_date,
      description: `${e.model_id} retires on ${e.shutdown_date}.${e.replacement ? ` Replacement: ${e.replacement}.` : ''} Source: ${e.source_url}`,
      category: 'model-shutdown',
    });
  }
  for (const f of data.licenceFlips) {
    const link = `${cfg.siteUrl}/licences/${eventSlug(f)}/`;
    items.push({
      title: `${f.package} (${f.ecosystem}) licence ${f.from_licence} -> ${f.to_licence} in ${f.to_version}`,
      link,
      guid: `${link}#${f.to_version}`,
      date: f.detected_date,
      description: `${f.package} changed licence from ${f.from_licence} to ${f.to_licence} between ${f.from_version} and ${f.to_version} (${f.severity}).`,
      category: 'licence-change',
    });
  }
  items.sort((a, b) => b.date.localeCompare(a.date) || a.guid.localeCompare(b.guid));
  const body = items
    .map(
      (i) => `    <item>
      <title>${xmlEscape(i.title)}</title>
      <link>${xmlEscape(i.link)}</link>
      <guid isPermaLink="false">${xmlEscape(i.guid)}</guid>
      <pubDate>${rfc822(i.date)}</pubDate>
      <category>${i.category}</category>
      <description>${xmlEscape(i.description)}</description>
    </item>`,
    )
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${xmlEscape(cfg.brand)}: model shutdowns and licence changes</title>
    <link>${xmlEscape(cfg.siteUrl)}/</link>
    <atom:link href="${xmlEscape(cfg.siteUrl)}/feed.xml" rel="self" type="application/rss+xml"/>
    <description>Official model retirement dates and dependency licence changes, from the signed ${xmlEscape(cfg.brand)} feed.</description>
    <language>en</language>
    <lastBuildDate>${rfc822(data.generatedAt)}</lastBuildDate>
${body}
  </channel>
</rss>
`;
}

export function sitemap(cfg: SiteConfig, paths: string[], lastmod: string): string {
  const urls = [...new Set(paths)]
    .filter((p) => p.endsWith('/'))
    .sort()
    .map((p) => `  <url><loc>${xmlEscape(cfg.siteUrl + p)}</loc><lastmod>${lastmod}</lastmod></url>`)
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls}
</urlset>
`;
}

export function robots(cfg: SiteConfig): string {
  return `User-agent: *\nAllow: /\n\nSitemap: ${cfg.siteUrl}/sitemap.xml\n`;
}
