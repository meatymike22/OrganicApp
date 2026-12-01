// Can 177,616 photographs be scored for quality, and does the metric work?
//
// ⚠️ THE FETCH COST IS ALREADY KNOWN AND IS NOT RE-MEASURED HERE. The backlog
// said ~8.5 s per image, which is the SUPERSEDED figure from
// runbook-2026-10-21. round-36 corrected it directly: "the CDN is not slow.
// Measured directly, five samples: 0.9-1.2 s, 18-44 KB. One earlier 20.4 s
// sample that looked like degradation was PowerShell cold start." And r30
// fetched all 184,099 of these with ZERO fetch failures. So the question is
// not whether a fetch works.
//
// THREE THINGS THAT ARE NOT KNOWN, in cost order:
//
//   A. DOES OFF RATE-LIMIT CONCURRENCY? r30 and r36 went one at a time. At
//      1 s each, 177,616 images is 52 HOURS sequentially and about 3 at
//      concurrency 20. This single question decides whether the bulk pass is
//      an afternoon or a week.
//
//   B. ⚠️ DOES THE BLUR METRIC DISCRIMINATE ON A 400px THUMBNAIL? Every
//      stored imageUrl is `.400.jpg` — ALREADY DOWNSAMPLED, which compresses
//      the Laplacian range because resizing sharpens apparent edges. If every
//      image scores alike the metric is useless at any fetch speed, and that
//      would be the finding.
//
//   C. What decoding costs, since no image library is installed.
//
// Stage A needs nothing new. Stage B needs a decoder and SKIPS ITSELF with a
// clear message if one is absent, so stage A's answer is never held hostage
// to an install.
//
// ⚠️ OPEN FOOD FACTS IS A NONPROFIT AND WE ALREADY TOOK 184,099 IMAGES FROM
// THEM. This probe fetches at most ~140 and sleeps between levels. Keep it
// that way.
//
// READ-ONLY. No --live, no writes.
//
//   npm install jpeg-js        (only needed for stage B)
//   npx tsx scripts/probe-photo-quality-sizing.ts
import 'dotenv/config'
import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient, Prisma } from '@prisma/client'
import * as fs from 'fs'
import * as path from 'path'
import { fetchImageAsBase64 } from '@/lib/imageFetch'

const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL })
const clientOptions = {
  adapter,
  queryPlanCacheMaxSize: 0,
  transactionOptions: { maxWait: 30_000, timeout: 120_000 },
} as unknown as ConstructorParameters<typeof PrismaClient>[0]
const prisma = new PrismaClient(clientOptions)

async function slowQuery<T>(query: Prisma.PrismaPromise<T>): Promise<T> {
  const [, result] = await prisma.$transaction([
    prisma.$executeRawUnsafe(`SET LOCAL statement_timeout = '20min'`),
    query,
  ])
  return result as T
}

fs.mkdirSync('./logs', { recursive: true })
const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const LOG_FILE = path.join('./logs', `probe-photo-quality-sizing-${stamp}.txt`)
function log(line: string) {
  console.log(line)
  fs.appendFileSync(LOG_FILE, line + '\n')
}

const TOTAL_IMAGES = 177616

// \u26a0\ufe0f THE NUMBER ANY BULK PASS IS ACTUALLY SIZED AGAINST.
// 177,616 published products carry an image, but 2,061 of those images are
// judged non-showable by r30 and already hidden by ProductThumb.tsx:125, so
// paying to re-judge them is paying for pixels no reader sees. Measured
// against the database 2026-11-25:
//   published 401,902 | with an image 177,616 | showable 175,555 | unjudged 0
// \u26a0\ufe0f AND THIS CORRECTS r40: showable photo coverage is 175,555/401,902
// = 43.7%, not 44.2%, and products with no showable photograph are 226,347
// (56.3%), not 224,286. The grid decision in NEXT UP #7 rests on that figure.
const TOTAL_SHOWABLE = 175555
// --save writes the sampled JPEGs to logs/photo-samples/ named by score, so
// the softest and sharpest can be LOOKED AT. logs/ is gitignored.
const SAVE = process.argv.includes('--save')
const SAVE_DIR = path.join('./logs', 'photo-samples')
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

type Row = { id: string; name: string; imageUrl: string; imageKind: string | null }

function pct(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]
}

// ───────────────────────────────────── STAGE A: concurrency
async function stageA(rows: Row[]) {
  log('=== STAGE A — does OFF rate-limit concurrency? ===')
  log('Per-image latency is NOT the question (r36: ~1s). THROUGHPUT is.\n')
  const levels = [1, 5, 15, 30]
  const perLevel = 25
  let offset = 0
  const results: { level: number; wall: number; ok: number; failed: number; perImage: number; bytes: number }[] = []

  for (const level of levels) {
    const batch = rows.slice(offset, offset + perLevel)
    offset += perLevel
    if (batch.length === 0) break

    const t0 = Date.now()
    let ok = 0
    let failed = 0
    let bytes = 0
    const reasons = new Map<string, number>()

    // Hand-rolled pool: `level` workers pulling from one queue.
    let next = 0
    const worker = async () => {
      for (;;) {
        const i = next++
        if (i >= batch.length) return
        const img = await fetchImageAsBase64(batch[i].imageUrl, 20000)
        if (img.ok) {
          ok++
          bytes += Buffer.from(img.base64, 'base64').length
        } else {
          failed++
          reasons.set(img.reason, (reasons.get(img.reason) ?? 0) + 1)
        }
      }
    }
    await Promise.all(Array.from({ length: level }, worker))
    const wall = Date.now() - t0
    const perImage = wall / batch.length
    results.push({ level, wall, ok, failed, perImage, bytes })

    log(`  concurrency ${String(level).padStart(2)}: ${batch.length} images in ${(wall / 1000).toFixed(1)}s` +
        `  = ${perImage.toFixed(0)} ms/image   ok ${ok} failed ${failed}` +
        `  avg ${(bytes / Math.max(1, ok) / 1024).toFixed(0)} KB`)
    for (const [r, n] of reasons) log(`      ${n} x ${r}`)
    // Be a good citizen between levels.
    await sleep(3000)
  }

  log('\n  projected wall-clock for all 177,616:')
  for (const r of results) {
    const hours = (r.perImage * TOTAL_SHOWABLE) / 3_600_000
    log(`    concurrency ${String(r.level).padStart(2)}: ${hours.toFixed(1)} hours`)
  }
  const best = results.reduce((a, b) => (b.perImage < a.perImage ? b : a), results[0])
  const worst = results.reduce((a, b) => (b.perImage > a.perImage ? b : a), results[0])
  log('')
  if (best.level > 1 && best.perImage < worst.perImage * 0.6) {
    log(`  CONCURRENCY HELPS — ${worst.perImage.toFixed(0)} ms/image at ${worst.level} down to ${best.perImage.toFixed(0)} at ${best.level}.`)
  } else {
    log(`  ⚠️ CONCURRENCY DOES NOT HELP MUCH. Best ${best.perImage.toFixed(0)} ms/image at level ${best.level}`)
    log(`  against ${worst.perImage.toFixed(0)} at level ${worst.level}. That reads like a server-side`)
    log(`  limit, and the bulk pass has to be planned around the sequential rate.`)
  }
  if (results.some((r) => r.failed > 0)) {
    log(`  ⚠️ FAILURES APPEARED. Check whether they cluster at the HIGHER levels —`)
    log(`  that is what rate limiting looks like, and it would mean backing off.`)
  }
  return results
}

// ───────────────────────────────────── STAGE B: does the metric work?
type Decoder = (buf: Buffer) => { width: number; height: number; data: Uint8Array } | null

async function loadDecoder(): Promise<Decoder | null> {
  try {
    // ⚠️ THE SPECIFIER IS A VARIABLE ON PURPOSE. A literal `import('jpeg-js')`
    // is a COMPILE-TIME dependency, so tsc fails before the package exists —
    // which defeats the whole point of stage B skipping itself. A non-literal
    // specifier is resolved at runtime only.
    const specifier = 'jpeg-js'
    const mod = (await import(specifier)) as unknown as {
      decode: (b: Buffer, o?: { useTArray?: boolean }) => { width: number; height: number; data: Uint8Array }
    }
    return (buf: Buffer) => {
      try {
        return mod.decode(buf, { useTArray: true })
      } catch {
        return null
      }
    }
  } catch {
    return null
  }
}

/** Variance of the 3x3 Laplacian over luminance. The standard blur measure. */
export function laplacianVariance(gray: Float64Array, w: number, h: number): number {
  const out: number[] = []
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x
      const v = -4 * gray[i] + gray[i - 1] + gray[i + 1] + gray[i - w] + gray[i + w]
      out.push(v)
    }
  }
  if (out.length === 0) return 0
  let mean = 0
  for (const v of out) mean += v
  mean /= out.length
  let varsum = 0
  for (const v of out) varsum += (v - mean) * (v - mean)
  return varsum / out.length
}

async function stageB(rows: Row[]) {
  log('\n=== STAGE B — does the blur metric discriminate on a 400px thumbnail? ===')
  const decode = await loadDecoder()
  if (decode === null) {
    log('  SKIPPED — no JPEG decoder installed.')
    log('  Run `npm install jpeg-js` and re-run to answer this.')
    log('  Stage A above does not depend on it.')
    return
  }
  log('  decoder: jpeg-js (pure JS, no native build)\n')

  const scored: { name: string; kind: string; lap: number; norm: number; mean: number; clipped: number; ms: number; px: number }[] = []
  if (SAVE) {
    fs.mkdirSync(SAVE_DIR, { recursive: true })
    log(`  --save: writing sampled JPEGs to ${SAVE_DIR} so they can be LOOKED AT\n`)
  }
  for (const row of rows.slice(0, 40)) {
    const img = await fetchImageAsBase64(row.imageUrl, 20000)
    if (!img.ok) continue
    const buf = Buffer.from(img.base64, 'base64')
    const t0 = Date.now()
    const raw = decode(buf)
    if (raw === null) continue
    const { width: w, height: h, data } = raw
    const gray = new Float64Array(w * h)
    let sum = 0
    let clipped = 0
    for (let p = 0, g = 0; g < w * h; p += 4, g++) {
      // Rec. 601 luma, which is what OpenCV's COLOR_BGR2GRAY uses.
      const y = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2]
      gray[g] = y
      sum += y
      if (y <= 2 || y >= 253) clipped++
    }
    const lap = laplacianVariance(gray, w, h)
    // ⚠️ THE CONFOUND THIS CORRECTS FOR. Variance of Laplacian measures EDGE
    // ENERGY, so a perfectly sharp photo of a plain white tub scores low and
    // a busy text-covered wrapper scores high. The 2026-11-23 run's softest
    // rows read like plain packaging (Peanut Butter, Mild salsa, Premium
    // Italian Bread) against busy ones (Pocky Matcha Cream, Reeves peanuts),
    // which is package BUSYNESS, not focus. Dividing by the image's own
    // grayscale variance is the standard correction: it asks how much of the
    // contrast present is carried at high frequency.
    let gmean = 0
    for (let g = 0; g < gray.length; g++) gmean += gray[g]
    gmean /= gray.length
    let gvar = 0
    for (let g = 0; g < gray.length; g++) gvar += (gray[g] - gmean) * (gray[g] - gmean)
    gvar /= gray.length
    const norm = gvar > 1 ? lap / gvar : 0
    const ms = Date.now() - t0
    if (SAVE) {
      const slug = row.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 38).replace(/-$/, '')
      fs.writeFileSync(
        path.join(SAVE_DIR, `lap${String(Math.round(lap)).padStart(5, '0')}-n${norm.toFixed(2)}-${slug}.jpg`),
        buf,
      )
    }
    scored.push({
      name: row.name.slice(0, 44),
      kind: row.imageKind ?? '?',
      lap,
      norm,
      mean: sum / (w * h),
      clipped: (100 * clipped) / (w * h),
      ms,
      px: w * h,
    })
    await sleep(120)
  }

  if (scored.length === 0) {
    log('  no images decoded — nothing to report')
    return
  }
  const laps = scored.map((s) => s.lap).sort((a, b) => a - b)
  const decodeMs = scored.map((s) => s.ms).sort((a, b) => a - b)
  log(`  decoded ${scored.length} images`)
  log(`  decode+score cost: median ${pct(decodeMs, 50)} ms, p90 ${pct(decodeMs, 90)} ms`)
  log(`  projected CPU for ${TOTAL_SHOWABLE.toLocaleString()} showable: ${((pct(decodeMs, 50) * TOTAL_SHOWABLE) / 3_600_000).toFixed(1)} hours single-threaded`)
  log('')
  log(`  Laplacian variance: min ${laps[0].toFixed(0)}  p10 ${pct(laps, 10).toFixed(0)}` +
      `  median ${pct(laps, 50).toFixed(0)}  p90 ${pct(laps, 90).toFixed(0)}  max ${laps[laps.length - 1].toFixed(0)}`)
  const spread = laps[laps.length - 1] / Math.max(1, laps[0])
  log(`  spread (max/min): ${spread.toFixed(1)}x`)
  log('')
  if (spread >= 8) {
    log('  THE METRIC DISCRIMINATES. A spread this wide means a threshold can')
    log('  separate soft images from sharp ones. READ THE SOFTEST ROWS BELOW and')
    log('  confirm they really do look bad before any threshold is chosen.')
  } else {
    log('  ⚠️ THE METRIC MAY NOT DISCRIMINATE AT THIS RESOLUTION. A narrow spread')
    log('  on 400px thumbnails would mean blur detection needs a larger variant')
    log('  than the one we store — OFF serves .400 and .full — or that it cannot')
    log('  be done this way at all. THAT WOULD BE THE FINDING, and it would')
    log('  change what NEXT UP #5 is.')
  }
  const norms = scored.map((s) => s.norm).sort((a, b) => a - b)
  log(`  CONTRAST-NORMALISED (lap / grayscale variance), the busyness correction:`)
  log(`    min ${norms[0].toFixed(2)}  p10 ${pct(norms, 10).toFixed(2)}  median ${pct(norms, 50).toFixed(2)}` +
      `  p90 ${pct(norms, 90).toFixed(2)}  max ${norms[norms.length - 1].toFixed(2)}`)

  // ⚠️ DO THE TWO METRICS AGREE? If they rank the images very differently,
  // the raw one was measuring content and not focus — and the disagreement
  // is the evidence, not an inconvenience.
  const byLap = [...scored].sort((a, b) => a.lap - b.lap).map((s) => s.name)
  const byNorm = [...scored].sort((a, b) => a.norm - b.norm).map((s) => s.name)
  const softestLap = new Set(byLap.slice(0, 12))
  const softestNorm = new Set(byNorm.slice(0, 12))
  const agree = [...softestLap].filter((n) => softestNorm.has(n)).length
  log(`    the two metrics agree on ${agree} of the softest 12`)
  if (agree <= 6) {
    log(`    ⚠️ THEY LARGELY DISAGREE. That is the confound showing itself: the raw`)
    log(`    score is ranking by how much detail the PACKAGE has, not by focus.`)
  }

  log('\n  SOFTEST 12 BY RAW SCORE — these should look blurry. If they do not, it is busyness:')
  for (const s of [...scored].sort((a, b) => a.lap - b.lap).slice(0, 12)) {
    log(`    lap ${s.lap.toFixed(0).padStart(6)}  norm ${s.norm.toFixed(2).padStart(6)}` +
        `  mean ${s.mean.toFixed(0).padStart(3)}  clip ${s.clipped.toFixed(1).padStart(5)}%  ${s.name}`)
  }
  log('\n  SOFTEST 12 BY NORMALISED SCORE — compare the two lists:')
  for (const s of [...scored].sort((a, b) => a.norm - b.norm).slice(0, 12)) {
    log(`    lap ${s.lap.toFixed(0).padStart(6)}  norm ${s.norm.toFixed(2).padStart(6)}` +
        `  mean ${s.mean.toFixed(0).padStart(3)}  clip ${s.clipped.toFixed(1).padStart(5)}%  ${s.name}`)
  }
  log('\n  SHARPEST 6 BY RAW SCORE, for contrast:')
  for (const s of [...scored].sort((a, b) => b.lap - a.lap).slice(0, 6)) {
    log(`    lap ${s.lap.toFixed(0).padStart(6)}  norm ${s.norm.toFixed(2).padStart(6)}` +
        `  mean ${s.mean.toFixed(0).padStart(3)}  clip ${s.clipped.toFixed(1).padStart(5)}%  ${s.name}`)
  }
  log('\n  EXPOSURE, same sample: a mean far from ~128 or heavy clipping is the')
  log('  second axis, and it needs no model either.')
  const means = scored.map((s) => s.mean).sort((a, b) => a - b)
  const clips = scored.map((s) => s.clipped).sort((a, b) => a - b)
  log(`    mean luminance: p10 ${pct(means, 10).toFixed(0)}  median ${pct(means, 50).toFixed(0)}  p90 ${pct(means, 90).toFixed(0)}`)
  log(`    clipped pixels: median ${pct(clips, 50).toFixed(1)}%  p90 ${pct(clips, 90).toFixed(1)}%`)
}

async function main() {
  log(`log: ${LOG_FILE}`)
  log('READ-ONLY. Sizes the photo-quality pass; writes nothing.\n')

  // md5(id) gives a stable sample, so two runs are comparable.
  const rows = await slowQuery(prisma.$queryRaw<Row[]>`
    SELECT id, name, "imageUrl", "imageKind"
    FROM "Product"
    WHERE "publicationStatus" = 'published'
      AND "imageUrl" IS NOT NULL
      -- \u26a0\ufe0f THIS FILTER WAS MISSING AND IT CONTAMINATED THE r43 LABEL SET.
      -- 2,061 of the 177,616 products with an image carry one r30 already
      -- judged non-showable (320 barcode, 1,070 nutrition_panel, 429
      -- ingredients_panel, 239 other, 3 unreadable), and
      -- ProductThumb.tsx:125 ALREADY HIDES THEM. Sampling without this
      -- filter draws images no reader ever sees: 2 of the 40 saved JPEGs
      -- are from that hidden population, and a rate read off that sample
      -- over-stated the class by a factor of 3 to 90.
      -- The column was already SELECTed and printed here. Having a value in
      -- hand and not filtering on it is how a sample goes wrong quietly.
      AND "imageKind" = 'package'
    ORDER BY md5(id)
    LIMIT 140
  `)
  log(`  sampled ${rows.length} of ${TOTAL_SHOWABLE} published products with a SHOWABLE photograph`)
  log(`  (177,616 carry an image; 2,061 are judged non-showable and already hidden)`)
  log(`  every stored URL is a .400.jpg from OFF, so no size normalisation is needed\n`)

  // Stage A is answered (2026-11-23: concurrency 10 ~= 4 hours, 0 failures).
  // --skip-a avoids taking another 100 images from a nonprofit's CDN to
  // re-learn it.
  if (process.argv.includes('--skip-a')) {
    log('=== STAGE A — skipped (--skip-a). Measured 2026-11-23: 89 ms/image at')
    log('    concurrency 5, 80 at 15, 77 at 30, 0 failures. ~4 hours at 10. ===\n')
  } else {
    await stageA(rows)
  }
  await stageB(rows.slice(100))

  log('\n--- WHAT THIS DECIDES ---')
  log('Stage A fixes the schedule for the bulk pass.')
  log('Stage B decides whether there IS a bulk pass: a metric that does not')
  log('separate soft from sharp at 400px cannot order search results by photo')
  log('quality, and NEXT UP #5 would have to change rather than proceed.')
  log('Front-versus-back is the third axis and needs a MODEL, not a kernel —')
  log('r30 judged 184,099 images for about $11, so that cost is known.')
  log(`\nlog written to ${LOG_FILE}`)
}

main()
  .catch((err) => {
    log(`FATAL: ${String(err)}`)
    log(String(err instanceof Error ? err.stack : err))
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
