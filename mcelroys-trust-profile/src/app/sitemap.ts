import type { MetadataRoute } from 'next'
import { AISLES } from '@/lib/aisles'

// THE SITEMAP, AND WHAT IT DELIBERATELY LEAVES OUT.
//
// `public/robots.txt` carried "No Sitemap: line yet" from the day it was
// written, with the reason in claude/runbook-serving-and-caching.md: a sitemap
// helps a crawler find all 543,633 pages FASTER, and that runbook exists
// because an uncached crawl of this site took the database down. Its condition
// for revisiting was "now that ISR is confirmed ... watch a day of real
// traffic first". ISR is confirmed and the site has served real traffic since
// 2026-11-12, so the condition is met.
//
// ⚠️ IT STILL DOES NOT LIST THE 401,902 PRODUCT PAGES. The runbook's worry was
// never that a sitemap is wrong; it was volume. A crawler reaches a product
// through search and through internal links at its own pace, which is the
// behaviour that has been safe for three weeks. What a sitemap adds that
// nothing else does is the HUBS — the pages that have no inbound link from
// anywhere, because nothing on the internet points at this site yet.
//
// So: the static pages, and the eleven aisles. Bounded, finite, and each one
// a page a person would actually want to land on. Widening this to products
// is a decision to make after watching what these do, not before.
export default function sitemap(): MetadataRoute.Sitemap {
  const base = 'https://www.rootify.app'
  const now = new Date()

  // The hubs. /review/phrases is deliberately absent: it calls notFound() when
  // NODE_ENV is production, so listing it would advertise a 404.
  const hubs: { path: string; priority: number; freq: MetadataRoute.Sitemap[number]['changeFrequency'] }[] = [
    { path: '/', priority: 1.0, freq: 'weekly' },
    { path: '/search', priority: 0.9, freq: 'daily' },
    { path: '/companies', priority: 0.8, freq: 'weekly' },
    { path: '/ingredients', priority: 0.8, freq: 'weekly' },
    // How we source is the most important text on the site, and the one most
    // likely to be read by someone deciding whether to trust it.
    { path: '/sourcing', priority: 0.7, freq: 'monthly' },
    { path: '/faq', priority: 0.6, freq: 'monthly' },
    { path: '/corrections', priority: 0.5, freq: 'monthly' },
    { path: '/contact', priority: 0.4, freq: 'yearly' },
    { path: '/disclaimer', priority: 0.3, freq: 'yearly' },
    { path: '/privacy', priority: 0.3, freq: 'yearly' },
    { path: '/terms', priority: 0.3, freq: 'yearly' },
  ]

  // ⚠️ THE AISLES WERE UNCRAWLABLE UNTIL TODAY, AND NOBODY HAD NOTICED.
  // Every aisle is `/search?aisle=<q>`, and robots.txt said `Disallow:
  // /search?` — which blocks the site's entire primary browse affordance. The
  // rule was written to stop an UNBOUNDED filtered-search space; the aisle
  // space is eleven URLs. robots.txt now allows `?aisle=` ahead of that
  // Disallow, and these are the eleven.
  const aisles = AISLES.map((a) => ({
    url: `${base}/search?aisle=${encodeURIComponent(a.q)}`,
    lastModified: now,
    changeFrequency: 'weekly' as const,
    priority: 0.7,
  }))

  return [
    ...hubs.map((h) => ({
      url: `${base}${h.path}`,
      lastModified: now,
      changeFrequency: h.freq,
      priority: h.priority,
    })),
    ...aisles,
  ]
}
