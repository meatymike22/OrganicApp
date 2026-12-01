/**
 * r43b -- CAN ANY FREE KERNEL BEAT VARIANCE-OF-LAPLACIAN ON THESE IMAGES?
 *
 * READ-ONLY. No database. No network. No API key. It reads the 40 JPEGs already
 * saved in logs/photo-samples/ and scores four metrics against the hand labels
 * in data/photo-quality-labels.json.
 *
 * WHY THIS EXISTS
 * ---------------
 * r43 rejected variance-of-Laplacian as the input to photo-first ordering, after
 * READING the images rather than its own summary statistics. It COUNTS edges,
 * and on a 400px packshot edge count is graphic design, not focus:
 *   - a good photo of a flat brown Keto Chow packet landed in the softest decile
 *   - an in-focus-but-shot-on-a-car-seat guacamole tub landed in the top one
 * The contrast normalisation (lap / grayscale variance) was meant to be the
 * busyness correction. Against the labels it fixed exactly one image and broke
 * another, because it only helps when low detail coincides with high GLOBAL
 * contrast -- a white-background studio shot, which is one photo style, not the
 * failure mode.
 *
 * TWO CANDIDATES, AND WHY THERE ARE TWO
 * -------------------------------------
 * A. EDGE-CONDITIONED RATIO
 *      mean(|laplacian|) / mean(|gradient|) over the top P% of pixels by
 *      gradient magnitude.
 *    It MEASURES edges instead of counting them: contrast cancels in the ratio,
 *    and averaging over a fixed FRACTION of pixels means edge count cannot
 *    enter. Selftests 1-5 confirm all three properties.
 *    ⚠️ ONE DOCUMENTED DEGENERACY, and the story behind it is the point. On a
 *    PERFECTLY LINEAR ramp the second derivative is exactly zero in the
 *    interior, so A reads ~0 however sharp the shoulders are. An early version
 *    of selftest 5 used a linear ramp, A scored 0 twice, and that was written up
 *    as "A saturates and has a design flaw". IT DOES NOT. Real defocus is
 *    Gaussian, not linear, and against a Gaussian profile A is monotonic
 *    (selftest 5). The TEST was wrong, not the metric. Selftest 5b now asserts
 *    the degeneracy so it stays a known boundary rather than being rediscovered
 *    as a fault.
 *
 * B. RE-BLUR RESPONSE  (Crete et al., the standard no-reference blur measure)
 *      Blur the image again by a known amount and see how much gradient energy
 *      that destroys. A sharp image loses a lot. An already-blurred one loses
 *      almost nothing, because the damage is done.
 *    This is the better-founded candidate:
 *      - contrast-invariant: it is a ratio of gradient sums
 *      - edge-count-invariant: numerator and denominator run over the same pixels
 *      - MONOTONIC in blur rather than saturating, which is A's defect
 *      - measured per axis, so directional motion blur is caught by taking the
 *        worse of the two
 *
 * ⚠️ THE OUTPUT IS AN ACCURACY, NOT A SPREAD.
 * r43's first lesson: a dynamic range proves the numbers differ, never what they
 * differ ON. The previous probe printed "THE METRIC DISCRIMINATES" on a 14.9x
 * range and was wrong in its own next sentence. So this probe reports WHERE the
 * hand-labelled soft images rank, whether any threshold separates them cleanly,
 * the MARGIN in that threshold, and it NAMES every image the cut gets wrong.
 *
 * ⚠️ AND IT SCORES TWO DIFFERENT QUESTIONS SEPARATELY.
 *   SECTION 2 -- the BLUR axis. Can a threshold flag the genuinely soft images
 *                with no false positives? This is what the RETAKE QUEUE needs.
 *   SECTION 3 -- the USABLE axis. Does the metric ORDER photos the way a reader
 *                would? This is what PHOTO-FIRST ORDERING needs.
 * A metric can pass one and fail the other. Conflating them is how the rejected
 * metric looked acceptable.
 *
 * RUN
 *   cd D:\AppDev\OrganicApp\mcelroys-trust-profile
 *   npx tsx scripts/probe-edge-conditioned-sharpness.ts --selftest
 *   npx tsx scripts/probe-edge-conditioned-sharpness.ts
 */

import * as fs from 'fs'
import * as path from 'path'

// ---------------------------------------------------------------- logging

const LOG_DIR = './logs'
const STAMP = new Date().toISOString().replace(/[:.]/g, '-')
const LOG_PATH = path.join(LOG_DIR, `probe-edge-conditioned-sharpness-${STAMP}.txt`)

if (!fs.existsSync(LOG_DIR)) fs.mkdirSync(LOG_DIR, { recursive: true })

function log(line = '') {
  console.log(line)
  fs.appendFileSync(LOG_PATH, line + '\n')
}

// ---------------------------------------------------------------- decode
//
// ⚠️ NON-LITERAL SPECIFIER ON PURPOSE (r43). A literal import('jpeg-js') is a
// COMPILE-TIME dependency even inside a try block, so tsc fails before the
// package is installed. Keeping the specifier in a variable defers it to runtime.

type Decoded = { data: Uint8Array; width: number; height: number }

async function decodeJpeg(buf: Buffer): Promise<Decoded> {
  const specifier = 'jpeg-js'
  const mod = (await import(specifier)) as {
    decode: (b: Buffer, o?: { useTArray?: boolean }) => Decoded
    default?: { decode: (b: Buffer, o?: { useTArray?: boolean }) => Decoded }
  }
  const decode = mod.decode ?? mod.default?.decode
  if (!decode) throw new Error('jpeg-js exposed no decode()')
  return decode(buf, { useTArray: true })
}

function toGray(d: Decoded): Float64Array {
  const g = new Float64Array(d.width * d.height)
  for (let i = 0, p = 0; i < g.length; i++, p += 4) {
    g[i] = 0.299 * d.data[p] + 0.587 * d.data[p + 1] + 0.114 * d.data[p + 2]
  }
  return g
}

// ---------------------------------------------------------------- metric 1+2

/** The REJECTED metric, kept so every comparison runs on one decode. */
export function laplacianVariance(g: Float64Array, w: number, h: number): number {
  let sum = 0
  let sumSq = 0
  let n = 0
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x
      const v = g[i - w] + g[i + w] + g[i - 1] + g[i + 1] - 4 * g[i]
      sum += v
      sumSq += v * v
      n++
    }
  }
  if (n === 0) return 0
  const mean = sum / n
  return sumSq / n - mean * mean
}

export function grayVariance(g: Float64Array): number {
  let sum = 0
  let sumSq = 0
  for (let i = 0; i < g.length; i++) {
    sum += g[i]
    sumSq += g[i] * g[i]
  }
  const mean = sum / g.length
  return sumSq / g.length - mean * mean
}

// ---------------------------------------------------------------- candidate A

/**
 * CANDIDATE A -- edge-conditioned ratio. See the header for its known
 * saturation. Returns 0 for a blank image, which is correct: no edges means no
 * sharpness to measure, and it must not score high.
 */
export function edgeConditionedSharpness(
  g: Float64Array,
  w: number,
  h: number,
  fraction: number,
): number {
  if (w < 3 || h < 3) return 0

  const n = (w - 2) * (h - 2)
  const grad = new Float64Array(n)
  const lap = new Float64Array(n)

  let k = 0
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++, k++) {
      const i = y * w + x
      const tl = g[i - w - 1], tc = g[i - w], tr = g[i - w + 1]
      const ml = g[i - 1],                    mr = g[i + 1]
      const bl = g[i + w - 1], bc = g[i + w], br = g[i + w + 1]

      const gx = tr + 2 * mr + br - tl - 2 * ml - bl
      const gy = bl + 2 * bc + br - tl - 2 * tc - tr
      grad[k] = Math.hypot(gx, gy)
      lap[k] = Math.abs(tc + bc + ml + mr - 4 * g[i])
    }
  }

  const take = Math.max(1, Math.floor(n * fraction))
  const order = Array.from({ length: n }, (_, i) => i)
  order.sort((a, b) => grad[b] - grad[a])

  let lapSum = 0
  let gradSum = 0
  for (let i = 0; i < take; i++) {
    const idx = order[i]
    lapSum += lap[idx]
    gradSum += grad[idx]
  }

  if (gradSum <= 1e-9) return 0
  return lapSum / gradSum
}

// ---------------------------------------------------------------- candidate B

/** 1D box blur of length `len` along x (horizontal) or y (vertical). */
function boxBlur1D(
  g: Float64Array, w: number, h: number, len: number, horizontal: boolean,
): Float64Array {
  const out = new Float64Array(g.length)
  const r = Math.floor(len / 2)
  if (horizontal) {
    for (let y = 0; y < h; y++) {
      const row = y * w
      for (let x = 0; x < w; x++) {
        let s = 0
        let c = 0
        for (let d = -r; d <= r; d++) {
          const xx = x + d
          if (xx < 0 || xx >= w) continue
          s += g[row + xx]
          c++
        }
        out[row + x] = s / c
      }
    }
  } else {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let s = 0
        let c = 0
        for (let d = -r; d <= r; d++) {
          const yy = y + d
          if (yy < 0 || yy >= h) continue
          s += g[yy * w + x]
          c++
        }
        out[y * w + x] = s / c
      }
    }
  }
  return out
}

/**
 * CANDIDATE B -- re-blur response, per axis.
 *
 * blur = (sum|dI| - sum max(0, |dI| - |dB|)) / sum|dI|   in [0,1], 1 = blurred
 *
 * Sharp image  -> re-blurring destroys a lot, |dB| << |dI|, blur -> 0
 * Blurred image-> re-blurring changes little, |dB| ~ |dI|, blur -> 1
 *
 * Returns SHARPNESS = 1 - max(blur_x, blur_y), so directional motion blur is
 * caught by whichever axis is worse. Higher is sharper, like the others.
 */
export function reblurSharpness(
  g: Float64Array, w: number, h: number, len = 9,
): number {
  if (w < 3 || h < 3) return 0

  const axis = (horizontal: boolean): { blur: number; energy: number } => {
    const b = boxBlur1D(g, w, h, len, horizontal)
    let sumD = 0
    let sumV = 0
    const x0 = horizontal ? 1 : 0
    const y0 = horizontal ? 0 : 1
    for (let y = y0; y < h; y++) {
      for (let x = x0; x < w; x++) {
        const i = y * w + x
        const j = horizontal ? i - 1 : i - w
        const dI = Math.abs(g[i] - g[j])
        const dB = Math.abs(b[i] - b[j])
        sumD += dI
        sumV += Math.max(0, dI - dB)
      }
    }
    if (sumD <= 1e-9) return { blur: 0, energy: 0 }
    return { blur: (sumD - sumV) / sumD, energy: sumD }
  }

  // ⚠️ AN AXIS WITH NO GRADIENT ENERGY CARRIES NO INFORMATION ABOUT BLUR AND
  // MUST BE EXCLUDED, NOT SCORED. The first version returned blur=1 for a flat
  // axis ("flat is maximally blurred"), and because the axes are combined with
  // max(), that single fallback drove every synthetic test image to 0 --
  // caught by selftest 5, not by reasoning. Real photographs vary on both axes
  // so it would never have fired in the corpus, which is exactly what makes it
  // the kind of bug that ships.
  const axes = [axis(true), axis(false)]
  const peak = Math.max(...axes.map((a) => a.energy))
  if (peak <= 1e-9) return 0 // genuinely blank
  const live = axes.filter((a) => a.energy > peak * 0.01)

  // Take the WORST surviving axis, so directional motion blur is caught.
  return 1 - Math.max(...live.map((a) => a.blur))
}

// ---------------------------------------------------------------- labels

type Label = {
  file: string
  lap: number
  norm: number
  blur: 'sharp' | 'soft' | 'blurred'
  exposure: string
  framing: string
  shows: string
  usable: 'yes' | 'marginal' | 'no'
  note: string
  // Added by the 2026-11-25 correction, on the two rows it was possible to
  // join back by name. The other 38 carry no id and cannot be joined at all --
  // see _CORRECTION_2026_11_25 in the labels file.
  imageKind?: string
  servedToReaders?: boolean
  imageUrl?: string
}

// ⚠️ NOT IN data/ -- THAT DIRECTORY IS GITIGNORED (.gitignore:47 '/data/').
// These labels are hand work over 40 images and cannot be regenerated by any
// script; losing them on a fresh clone would mean re-reading every photograph.
// They live beside the only script that reads them, where they are tracked.
const LABELS_PATH = './scripts/photo-quality-labels.json'
const SAMPLES_DIR = path.join('./logs', 'photo-samples')

function softSets(labels: Label[]): { strict: Set<string>; loose: Set<string> } {
  const loose = new Set<string>()
  const strict = new Set<string>()
  for (const l of labels) {
    if (l.blur === 'blurred' || l.blur === 'soft') {
      loose.add(l.file)
      if (!/BORDERLINE/.test(l.note)) strict.add(l.file)
    }
  }
  return { strict, loose }
}

// ---------------------------------------------------------------- scoring

type Scored = { file: string; score: number; label: Label }

/**
 * Do the members of `positive` all sit below every non-member? Reports ranks,
 * whether a clean threshold exists, and NAMES the images on the wrong side of
 * the best achievable cut. A count alone is the thing r43 warned about.
 */
function separability(rows: Scored[], positive: Set<string>) {
  const sorted = [...rows].sort((a, b) => a.score - b.score)
  const ranks: { file: string; rank: number; score: number }[] = []
  sorted.forEach((r, i) => {
    if (positive.has(r.file)) ranks.push({ file: r.file, rank: i + 1, score: r.score })
  })

  const worstSoftRank = ranks.length ? Math.max(...ranks.map((r) => r.rank)) : 0
  const perfect = ranks.length > 0 && worstSoftRank === ranks.length
  const falsePositives = sorted
    .slice(0, worstSoftRank)
    .filter((r) => !positive.has(r.file))

  return { sorted, ranks, perfect, worstSoftRank, falsePositives }
}

/** Spearman rank correlation between a metric and the usable ordering. */
function spearmanAgainstUsable(rows: Scored[]): number {
  const usableRank: Record<string, number> = { no: 0, marginal: 1, yes: 2 }
  const n = rows.length
  if (n < 2) return 0

  const byScore = [...rows].sort((a, b) => a.score - b.score)
  const scoreRank = new Map(byScore.map((r, i) => [r.file, i + 1]))

  const byUsable = [...rows].sort(
    (a, b) => usableRank[a.label.usable] - usableRank[b.label.usable],
  )
  const tierRank = new Map<string, number>()
  let i = 0
  while (i < n) {
    const tier = byUsable[i].label.usable
    let j = i
    while (j < n && byUsable[j].label.usable === tier) j++
    const avg = (i + 1 + j) / 2
    for (let k = i; k < j; k++) tierRank.set(byUsable[k].file, avg)
    i = j
  }

  let num = 0
  let dx = 0
  let dy = 0
  const m = (n + 1) / 2
  for (const r of rows) {
    const a = (scoreRank.get(r.file) ?? 0) - m
    const b = (tierRank.get(r.file) ?? 0) - m
    num += a * b
    dx += a * a
    dy += b * b
  }
  if (dx <= 0 || dy <= 0) return 0
  return num / Math.sqrt(dx * dy)
}

// ---------------------------------------------------------------- selftest

function approx(a: number, b: number, tol: number): boolean {
  return Math.abs(a - b) <= tol
}

function makeImage(w: number, h: number, f: (x: number, y: number) => number): Float64Array {
  const g = new Float64Array(w * h)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) g[y * w + x] = f(x, y)
  return g
}

/** A Gaussian-profile edge of the given sigma -- what real defocus looks like. */
function gaussEdge(w: number, h: number, sigma: number): Float64Array {
  const erfish = (t: number) => Math.tanh(1.2 * t) // smooth, monotone, cheap
  return makeImage(w, h, (x) => 120 + 80 * erfish((x - w / 2) / Math.max(0.6, sigma)))
}

function selftest(): void {
  let pass = 0
  let fail = 0
  const check = (name: string, ok: boolean, detail = '') => {
    if (ok) { pass++; log(`  ok   ${name}`) }
    else { fail++; log(`  FAIL ${name} ${detail}`) }
  }

  log('--- selftest ---')
  const W = 64, H = 64

  // 1. A step edge is sharper than a ramp edge of the same contrast.
  const step = makeImage(W, H, (x) => (x < W / 2 ? 40 : 200))
  const ramp = makeImage(W, H, (x) => {
    const t = Math.min(1, Math.max(0, (x - (W / 2 - 6)) / 12))
    return 40 + t * 160
  })
  check('A: step edge scores above ramp edge',
    edgeConditionedSharpness(step, W, H, 0.02) > edgeConditionedSharpness(ramp, W, H, 0.02))
  check('B: step edge scores above ramp edge',
    reblurSharpness(step, W, H) > reblurSharpness(ramp, W, H))

  // 2. CONTRAST INVARIANCE -- what the normalisation hack tried to buy and did
  //    not. The same edge at 2.5x contrast must score the same.
  const dim = makeImage(W, H, (x) => (x < W / 2 ? 100 : 180))
  const bright = makeImage(W, H, (x) => (x < W / 2 ? 20 : 220))
  check('A: contrast cancels', approx(
    edgeConditionedSharpness(dim, W, H, 0.02),
    edgeConditionedSharpness(bright, W, H, 0.02), 0.02))
  check('B: contrast cancels', approx(
    reblurSharpness(dim, W, H), reblurSharpness(bright, W, H), 0.02))

  // 3. EDGE COUNT MUST NOT ENTER -- THE ACTUAL DEFECT IN r43.
  const oneEdge = makeImage(W, H, (x) => (x < W / 2 ? 40 : 200))
  const manyEdges = makeImage(W, H, (x) => (Math.floor(x / 4) % 2 === 0 ? 40 : 200))
  check('A: edge COUNT does not change the score', approx(
    edgeConditionedSharpness(oneEdge, W, H, 0.02),
    edgeConditionedSharpness(manyEdges, W, H, 0.02), 0.05))
  check('B: edge COUNT does not change the score', approx(
    reblurSharpness(oneEdge, W, H), reblurSharpness(manyEdges, W, H), 0.12))

  // 3b. ...and the REJECTED metric fails exactly here. Assert the failure so it
  //     stays documented rather than being re-derived.
  const vOne = laplacianVariance(oneEdge, W, H)
  const vMany = laplacianVariance(manyEdges, W, H)
  check('variance-of-Laplacian DOES change with edge count (the defect)',
    vMany > vOne * 4, `one=${vOne.toFixed(0)} many=${vMany.toFixed(0)}`)

  // 4. A blank image has no sharpness to measure.
  const blank = makeImage(W, H, () => 128)
  check('A: blank image scores 0', edgeConditionedSharpness(blank, W, H, 0.02) === 0)
  check('B: blank image scores 0', reblurSharpness(blank, W, H) === 0)

  // 5. MONOTONICITY under progressive GAUSSIAN blur -- what real defocus is.
  const sigmas = [0.8, 2, 5]
  const bScores = sigmas.map((s) => reblurSharpness(gaussEdge(W, H, s), W, H))
  check('B: score falls monotonically as the edge widens',
    bScores[0] > bScores[1] && bScores[1] > bScores[2],
    bScores.map((s) => s.toFixed(4)).join(' > '))

  const aScores = sigmas.map((s) => edgeConditionedSharpness(gaussEdge(W, H, s), W, H, 0.02))
  check('A: score falls monotonically as the edge widens',
    aScores[0] > aScores[1] && aScores[1] > aScores[2],
    aScores.map((s) => s.toFixed(4)).join(' > '))

  // 5b. ⚠️ A'S ONE DOCUMENTED DEGENERACY, ASSERTED RATHER THAN DESCRIBED.
  //     On a PERFECTLY LINEAR ramp the second derivative is exactly zero in the
  //     interior, and ranking pixels by maximum gradient lands squarely in that
  //     interior, so A reads ~0 however sharp the shoulders are. Real defocus is
  //     Gaussian, not linear, so this does not fire on photographs -- test 5
  //     above proves A is well-behaved there.
  //     ⚠️ AND THIS IS WHY IT IS WORTH ASSERTING: an earlier version of test 5
  //     used a linear ramp, A scored 0 twice, and that was read as "the metric
  //     saturates and has a design flaw". It does not. The TEST was wrong. A
  //     failing selftest may be catching a wrong expectation -- four times in
  //     r43, and again here.
  const linearRamp = makeImage(W, H, (x) => {
    const t = Math.min(1, Math.max(0, (x - (W / 2 - 7)) / 14))
    return 40 + t * 160
  })
  check('A: degenerates on a perfectly LINEAR ramp (documented, not a defect)',
    edgeConditionedSharpness(linearRamp, W, H, 0.02) < 0.005)

  // 6. separability() must NAME its false positives, not only count them.
  const fake: Scored[] = [
    { file: 'a', score: 1, label: { usable: 'no' } as Label },
    { file: 'b', score: 2, label: { usable: 'yes' } as Label },
    { file: 'c', score: 3, label: { usable: 'yes' } as Label },
  ]
  const sep = separability(fake, new Set(['a', 'c']))
  check('separability reports the intruder by name',
    sep.falsePositives.length === 1 && sep.falsePositives[0].file === 'b')
  check('separability refuses to call a split perfect when it is not', !sep.perfect)

  log(`--- ${pass} passed, ${fail} failed ---`)
  if (fail > 0) {
    log('')
    log('⚠️ A FAILING SELFTEST MAY BE CATCHING A WRONG EXPECTATION, NOT A BUG.')
    log('   That was true four times in r43, and once here it caught a real')
    log('   design flaw in candidate A. Check which before changing code.')
    process.exit(1)
  }
}

// ---------------------------------------------------------------- main

const FRACTIONS = [0.005, 0.02]

async function main() {
  log(`log: ${LOG_PATH}`)
  log('READ-ONLY. No database, no network. Reads saved JPEGs and hand labels.')
  log('')

  if (!fs.existsSync(LABELS_PATH)) {
    log(`!! labels not found at ${LABELS_PATH}`)
    log('   This probe scores against hand labels and refuses to run without them.')
    process.exit(1)
  }
  if (!fs.existsSync(SAMPLES_DIR)) {
    log(`!! sample images not found at ${SAMPLES_DIR}`)
    log('   Re-create them with:')
    log('     npx tsx scripts/probe-photo-quality-sizing.ts --skip-a --save')
    process.exit(1)
  }

  const parsed = JSON.parse(fs.readFileSync(LABELS_PATH, 'utf8')) as { images: Label[] }
  const labels = parsed.images

  log(`=== SECTION 1 -- decode and score ${labels.length} hand-labelled images ===`)

  const grays: { label: Label; g: Float64Array; w: number; h: number }[] = []
  let missing = 0
  for (const l of labels) {
    const p = path.join(SAMPLES_DIR, l.file)
    if (!fs.existsSync(p)) { missing++; log(`  !! missing ${l.file}`); continue }
    const d = await decodeJpeg(fs.readFileSync(p))
    grays.push({ label: l, g: toGray(d), w: d.width, h: d.height })
  }
  log(`  decoded ${grays.length}${missing ? `, ${missing} MISSING` : ''}`)

  // ⚠️ DRIFT CHECK. The stored lap values came from the earlier probe. If this
  // file's laplacianVariance disagrees, the two implementations have diverged
  // and every comparison below is meaningless.
  let drift = 0
  for (const { label, g, w, h } of grays) {
    const v = laplacianVariance(g, w, h)
    if (Math.abs(v - label.lap) > Math.max(25, label.lap * 0.05)) {
      drift++
      log(`  !! DRIFT ${label.file}: stored ${label.lap}, recomputed ${v.toFixed(0)}`)
    }
  }
  log(drift === 0
    ? '  ✓ recomputed Laplacian variance matches the stored values'
    : `  !! ${drift} images disagree -- the implementations have diverged, STOP`)
  log('')

  const { strict, loose } = softSets(labels)
  log(`  hand-labelled soft, strict (${strict.size}):`)
  for (const f of strict) log(`     ${f}`)
  log(`  hand-labelled soft, loose: ${loose.size} (adds the two BORDERLINE rows)`)
  log('')

  type Metric = { name: string; rows: Scored[] }
  const metrics: Metric[] = []

  metrics.push({
    name: 'variance-of-Laplacian (REJECTED in r43)',
    rows: grays.map(({ label, g, w, h }) => ({
      file: label.file, label, score: laplacianVariance(g, w, h),
    })),
  })
  metrics.push({
    name: 'contrast-normalised Laplacian (r43 correction term)',
    rows: grays.map(({ label, g, w, h }) => {
      const gv = grayVariance(g)
      return { file: label.file, label, score: gv > 1 ? laplacianVariance(g, w, h) / gv : 0 }
    }),
  })
  for (const f of FRACTIONS) {
    metrics.push({
      name: `A: edge-conditioned ratio, top ${(f * 100).toFixed(1)}% of pixels`,
      rows: grays.map(({ label, g, w, h }) => ({
        file: label.file, label, score: edgeConditionedSharpness(g, w, h, f),
      })),
    })
  }
  metrics.push({
    name: 'B: re-blur response (the better-founded candidate)',
    rows: grays.map(({ label, g, w, h }) => ({
      file: label.file, label, score: reblurSharpness(g, w, h),
    })),
  })

  // ------------------------------------------------- SECTION 2: the blur axis

  log('=== SECTION 2 -- THE BLUR AXIS: can a threshold flag the soft images? ===')
  log('    What the RETAKE QUEUE needs. A metric passes only if every')
  log('    hand-labelled soft image sits below every sharp one, WITH ROOM IN IT.')
  log('')

  for (const m of metrics) {
    const sep = separability(m.rows, strict)
    const sepLoose = separability(m.rows, loose)
    log(`  ${m.name}`)
    log(`    strict (${strict.size}): soft images rank ${sep.ranks.map((r) => r.rank).join(', ')} of ${m.rows.length}` +
        `  ${sep.perfect ? '✓ CLEAN SPLIT' : `✗ ${sep.falsePositives.length} false positive(s)`}`)
    for (const fp of sep.falsePositives) {
      log(`       would wrongly flag: ${fp.file}  (usable=${fp.label.usable})`)
    }
    log(`    loose  (${loose.size}): soft images rank ${sepLoose.ranks.map((r) => r.rank).join(', ')}` +
        `  ${sepLoose.perfect ? '✓ CLEAN SPLIT' : `✗ ${sepLoose.falsePositives.length} false positive(s)`}`)

    // ⚠️ A CLEAN SPLIT WITH NO ROOM IN IT IS NOT A USABLE THRESHOLD ON 177,616
    // IMAGES. The margin is the whole story.
    const softScores = sep.ranks.map((r) => r.score)
    const sharpScores = sep.sorted.filter((r) => !strict.has(r.file)).map((r) => r.score)
    if (softScores.length && sharpScores.length) {
      const hiSoft = Math.max(...softScores)
      const loSharp = Math.min(...sharpScores)
      const margin = (loSharp - hiSoft) / Math.max(1e-9, Math.abs(hiSoft))
      log(`    margin: worst soft ${hiSoft.toFixed(4)} | best sharp ${loSharp.toFixed(4)}` +
          ` -> ${(margin * 100).toFixed(1)}%` +
          `${margin <= 0 ? '  ⚠️ OVERLAP, NO THRESHOLD EXISTS'
            : margin < 0.25 ? '  ⚠️ RAZOR THIN' : '  ✓ room to place a cut'}`)
    }
    log('')
  }

  // ----------------------------------------------- SECTION 3: the usable axis

  log('=== SECTION 3 -- THE USABLE AXIS: does the metric ORDER photos well? ===')
  log('    What PHOTO-FIRST ORDERING needs, and a DIFFERENT question from')
  log('    section 2. r43 was rejected here, not there.')
  log('')
  for (const m of metrics) {
    const rho = spearmanAgainstUsable(m.rows)
    const verdict = rho >= 0.5 ? 'usable ordering' : rho >= 0.25 ? 'weak' : 'NO ORDERING VALUE'
    log(`  rho ${rho >= 0 ? '+' : ''}${rho.toFixed(3)}  ${verdict.padEnd(18)}  ${m.name}`)
  }
  log('')
  log('    ⚠️ A high rho does not license photo-first ordering by itself. The')
  log('       r43 objection was that the bias CORRELATES WITH BRAND AESTHETIC:')
  log('       flat minimalist packaging is the house style of the clean-label')
  log('       brands this site exists to surface. Read WHICH products land low,')
  log('       not only how high the number is.')
  log('')

  // --------------------------------------------- SECTION 4: beyond any kernel

  log('=== SECTION 4 -- the images no sharpness metric can rescue ===')
  const unusable = labels.filter((x) => x.usable === 'no')
  for (const l of unusable) {
    log(`  lap ${String(l.lap).padStart(5)}  blur=${l.blur.padEnd(7)} shows=${l.shows.padEnd(12)} ${l.file}`)
  }
  const notProduct = labels.filter((x) => x.shows === 'not-product')
  const served = notProduct.filter((x) => x.servedToReaders === true)
  const hidden = notProduct.filter((x) => x.servedToReaders === false)
  log("")
  log(`  ${notProduct.length} of ${labels.length} images do not identify the product.`)
  log("")
  log("  \u26a0\ufe0f AN EARLIER VERSION OF THIS PROBE CALLED THAT A NEW CLASS AND")
  log("     EXTRAPOLATED IT TO ~1,000-30,000 PRODUCTS. RETRACTED 2026-11-25.")
  log("     r30 already named this class and the display rule in")
  log("     ProductThumb.tsx:125 already hides it. Measured in the database:")
  log("       barcode 320 | nutrition_panel 1,070 | ingredients_panel 429")
  log("       other 239 | unreadable 3  ->  2,061 of 177,616, ALREADY HIDDEN")
  log("     The real barcode rate is 0.18%, not the 0.6%-17% that was quoted.")
  log("")
  if (hidden.length) {
    log(`  ${hidden.length} of them is already hidden, and is in this sample only`)
    log("  because the sizing probe failed to filter on imageKind (now fixed):")
    for (const l of hidden) log(`     ${l.file}  imageKind=${l.imageKind}`)
    log("")
  }
  if (served.length) {
    log(`  \u26a0\ufe0f ${served.length} IS STILL SERVED. This is the finding that survived:`)
    for (const l of served) {
      log(`     ${l.file}`)
      log(`       lap ${l.lap}, imageKind=${l.imageKind} -- sharp, correctly exposed,`)
      log("       and it identifies nothing: a crop of the serving-suggestion")
      log("       photography printed on the box, no brand, no product name.")
    }
    log("     r30's own comment gives the mechanism: the 'package' definition was")
    log('     deliberately WIDENED to include "the food itself out of its wrapper",')
    log("     which makes printed food photography indistinguishable from real food.")
    log("     \u26a0\ufe0f ONE observation. The class size is UNMEASURED and must not be")
    log("     extrapolated from this sample -- that is exactly the mistake above.")
  }
  log("")

  log('--- WHAT THIS DECIDES ---')
  log('Section 2 decides whether a FREE kernel can drive the retake queue and')
  log('score contributed photos at upload time. r35 expects 245,959 of those,')
  log('and a model pass costs per photo, every photo, forever.')
  log('Section 3 decides whether anything here can order search results.')
  log('Section 4 is the part no kernel answers and the model pass must.')
  log('')
  log('⚠️ 40 images is a weak sample. Choosing a metric or a top-P fraction by')
  log('   whichever scores best here is tuning against the test set. Every')
  log('   candidate is printed for that reason: a winner is a candidate, not a')
  log('   conclusion, and it earns a bigger labelled sample before it ships.')
  log('')
  log(`log written to ${LOG_PATH}`)
}

const argv = process.argv.slice(2)
if (argv.includes('--selftest')) {
  selftest()
} else {
  main().catch((e) => {
    log('')
    log(`!! FAILED: ${e instanceof Error ? e.message : String(e)}`)
    if (e instanceof Error && e.stack) log(e.stack)
    process.exit(1)
  })
}
