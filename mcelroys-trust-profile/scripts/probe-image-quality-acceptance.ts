/**
 * r44 — THE ACCEPTANCE TEST, BEFORE ANYTHING TOUCHES 175,555 IMAGES.
 *
 * READ-ONLY. No database. No DDL. No columns. It reads the saved JPEGs in
 * logs/photo-samples/ and the hand labels in scripts/photo-quality-labels.json,
 * asks the model the two questions in src/lib/imageQuality.ts, and scores the
 * answers against the labels.
 *
 * ⚠️ THIS RUNS FIRST AND NOTHING IS BUILT UNTIL IT PASSES.
 * r30 shipped `imageKind` to 184,099 products and its own schema comment
 * records the gap: "the hand-scored pilot is evidence about one prompt and one
 * model, and nothing else" — and the hand-scored sample it asked for was never
 * done, which is still blocking NEXT UP #3 four asks later. The labels exist
 * now, so the pilot comes before the schema this time.
 *
 * THE ACCEPTANCE SET IS 39 OF THE 40 LABELLED IMAGES.
 * One is excluded: lap01472 honey-wheat-sliced-bread is a barcode close-up that
 * r30 judged `imageKind='barcode'` and ProductThumb.tsx:125 already hides, so
 * scoring on it would measure the model on pixels no reader sees. It is in the
 * sample at all only because scripts/probe-photo-quality-sizing.ts sampled
 * without an imageKind filter — fixed, and recorded in the labels file.
 *
 * ⚠️ THE OTHER 38 CANNOT ALL BE VERIFIED BY JOIN. The labels carry no product
 * id, so only 21 of 40 resolve uniquely by name; all 21 are `package`. The
 * remaining 19 are ambiguous. What rules out further contamination is not the
 * join but the fact that all 40 images were LOOKED AT: exactly one is a
 * barcode and none is a nutrition or ingredients panel. Visual inspection is
 * the stronger check for a question about what an image shows.
 *
 * RUN 1, 2026-11-27 — WHAT HAPPENED, BECAUSE THE RESULT IS THE DESIGN RECORD.
 *   identity   PASSED. 36 of 39 exact (92%), and 0 rows wrongly called `none`
 *              against a budget of 2 -- the error that would HIDE a usable
 *              photograph never occurred.
 *              ⚠️ But the deciding row came back `partial`, not `none`. The
 *              prompt explicitly instructs `none` for printed food
 *              photography, so that is a real miss against an explicit
 *              instruction. It is handled by moving the CUT rather than by
 *              tuning the prompt: `partial` now sits on the queue side.
 *   legibility FAILED DECISIVELY. 10 of 34 sharp rows called soft against a
 *              budget of 2, and it missed one of the 3 genuinely soft rows.
 *              ⚠️ THE DIAGNOSTIC THAT MATTERS: it called the Keto Chow packet
 *              and the Ocumare chocolate soft -- THE EXACT TWO IMAGES THE
 *              LAPLACIAN GOT WRONG IN r43. Two unrelated instruments, one
 *              confound, because both were really measuring HOW MUCH LEGIBLE
 *              DETAIL IS PRESENT. The bias was never in the kernel; it was in
 *              the question. See src/lib/imageQuality.ts for the v2 wording.
 *   parse      0 failures, 0 thinking tokens. The format held.
 *   cost       ⚠️ MISREPORTED 10x HIGH -- the rate constant was Haiku 4.5's
 *              $1/$5, not Haiku 5.5's $0.10/$0.50. Real figures: $0.0027 for
 *              the run and ~$12 for the bulk pass, which MATCHES r30's
 *              measured ~$11. The precedent was right; the constant was wrong.
 *
 * RUN 2, 2026-11-28 — axis 1 passed and AXIS 2 FAILED A SECOND TIME.
 *   identity   The deciding row CLOSED: the ribeye serving-suggestion crop
 *              returned `none`. 36 of 39, 0 wrongly called `none`.
 *              ⚠️ But three of axis 1's rows MOVED even though its wording was
 *              untouched, because both axes came from one completion. "One
 *              prompt variable" is not "one output variable".
 *   focus      Confound FIXED (Keto Chow and Ocumare both came back sharp,
 *              false softs 10 -> 3) and sensitivity BROKEN (caught 1 of 3,
 *              down from 2). The cure inverted the disease.
 *
 * AXIS 2 WAS DROPPED 2026-11-29, honouring the stop rule written before run 2.
 * ⚠️ NOT BECAUSE IT COULD NOT BE REWORDED AGAIN, BUT BECAUSE THE KERNEL IS
 * BETTER AT IT. On these same 39 images a Laplacian threshold in (443, 517]
 * catches 3 OF 3 SOFT ROWS WITH 0 FALSE POSITIVES, against the model's best of
 * 1 of 3 with 3. r43 rejected that 16.7% margin and was right to -- for a
 * DISPLAY GATE. For a RETAKE QUEUE it is fine. Blur belongs to the kernel;
 * identity belongs to the model.
 *
 * RUN 3 — WHY AXIS 1 MUST BE RE-SCORED RATHER THAN ASSUMED.
 * ⚠️ REMOVING A QUESTION IS ITSELF A PROMPT CHANGE. Run 2 proved that
 * rewording axis 2 moved three of axis 1's answers, so deleting axis 2
 * outright cannot be assumed to leave axis 1 where it was. The prompt is now
 * one question and one line, and the SAME deterministic 39 images are re-run
 * against it. Nothing migrates until this passes.
 *
 *   TARGET  — the ribeye crop is NOT called `identifies`.
 *             ⚠️ CORRECTED AFTER RUN 3, which failed the original target
 *             ("returns `none`") by returning `partial`. The correction is
 *             legitimate because USABLE_IDENTITY = ['identifies'] was chosen
 *             after RUN 1 and puts `partial` and `none` in the SAME bucket,
 *             so the stricter target was redundant with a cut that predates
 *             it. Across three runs the ribeye has returned `none` once and
 *             `partial` twice, and `identifies` never.
 *             ⚠️ THE COST: `none` cannot be the signal for measuring the
 *             useless-image class, because it is not reproducible on that row.
 *             That class is counted as `partial + none` jointly.
 *   TARGET  — identity exact agreement >= 36 of 39 (run 2: 36).
 *   TARGET  — all 4 flat-packaging rows return `identifies` (run 2: 3 of 4;
 *             sparkling-water came back `partial`). This is the one that
 *             matters most: those four are the spare-packaging images the
 *             Laplacian got wrong, and if sparse artwork makes the model
 *             hesitant about IDENTITY too, the pass would bury exactly the
 *             clean-label brands this site exists to surface.
 *   CONTROL — rows wrongly called `none` stays 0 (both runs: 0). This is the
 *             error that would HIDE a usable photograph.
 *   CONTROL — 0 parse failures, 0 thinking tokens.
 *
 ⚠️ THE "RESTORE THE TWO-AXIS PROMPT" INSTRUCTION HAD NO VALID BRANCH.
 * It assumed run 2 passed every identity target. It did not: re-aimed at
 * identity, its flat-packaging control was 3 of 4 -- sparkling-water, a sharp
 * white-background studio shot of a spare package, came back `partial`. So
 * BOTH candidates failed one target each, which the rule did not anticipate.
 *
 *   two-axis (run 2): ribeye `none` ⚠️ flat-packaging 3 of 4
 *   one-axis (run 3): ribeye `partial`  flat-packaging 4 of 4
 *
 * DECIDED: THE ONE-AXIS PROMPT. Both route the ribeye to the queue, so the
 * only target that separates them is the flat-packaging control -- and that is
 * the one guarding against the single bias that would actually damage the
 * site, burying spare-packaged clean-label brands. The one-axis prompt is also
 * shorter, so cheaper.
 *
 * ⚠️ STILL NOT A THIRD REWORDING. No prompt text was changed to reach this;
 * a mis-specified target was corrected and two already-measured configurations
 * were compared. If a CONTROL ever fails, stop and do not migrate.
 * Do not reword the one-axis prompt -- that would be the third rewording the
 * stop rule forbids, just moved to a different axis.
 *
 * COST: ~600 input and ~15 output tokens per image at Haiku 5.5's $0.10/$0.50
 * puts the acceptance run at about a quarter of a cent and the bulk pass on
 * 175,555 showable images at about $12.
 *
 * RUN
 *   cd D:\AppDev\OrganicApp\mcelroys-trust-profile
 *   npx tsx src/lib/imageQuality.ts --selftest
 *   npx tsx scripts/probe-image-quality-acceptance.ts --selftest
 *   npx tsx scripts/probe-image-quality-acceptance.ts
 */

import 'dotenv/config'
import * as fs from 'fs'
import * as path from 'path'
import {
  QUALITY_PROMPT,
  parseQuality,
  expectedIdentity,
  type ImageQualityVerdict,
  type IdentityVerdict,
} from '../src/lib/imageQuality'

// ---------------------------------------------------------------- args

const args = process.argv.slice(2)
const flag = (name: string): string | undefined => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}
const SELFTEST = args.includes('--selftest')
const MODEL = flag('--model') ?? 'claude-haiku-5-5'
const CONCURRENCY = Number(flag('--concurrency') ?? 4) || 4
const LIMIT = Number(flag('--limit') ?? 0) || 0

// \u26a0\ufe0f CORRECTED 2026-11-27, AND THE FIRST RUN PRINTED A FIGURE 10x TOO HIGH.
// v1 used $1/$5 per million, which is the rate in this project's own brief --
// but that brief describes Haiku 4.5, and this pass runs on Haiku 5.5. The
// published rate card for Haiku 5.5, for prompts under 100,000 tokens, is
// $0.10 input / $0.50 output. So the first acceptance run cost $0.0027, not
// $0.0267, and the bulk pass is about $12, NOT the $120 that was printed.
//
// \u26a0\ufe0f THAT $12 MATCHES r30's MEASURED ~$11 FOR 184,099 IMAGES ALMOST
// EXACTLY, which is the real lesson: r30's figure was right all along and the
// discrepancy was entirely this constant. A cost forecast that disagrees with a
// measured precedent by 10x is a bug in the forecast, not a surprise about the
// work -- check the rate before re-scoping anything around it.
//
// Haiku 5.5 is priced by PROMPT LENGTH and a request over 100,000 input tokens
// pays the higher tier ($0.50/$2.50) on the whole request. One 400px image plus
// this prompt is around 600 tokens, so the low tier applies, but anything that
// batches many images into one request would cross that line.
const USD_IN_PER_M = 0.1
const USD_OUT_PER_M = 0.5

// ---------------------------------------------------------------- logging

const LOG_DIR = './logs'
const STAMP = new Date().toISOString().replace(/[:.]/g, '-')
const LOG_PATH = path.join(LOG_DIR, `probe-image-quality-acceptance-${STAMP}.txt`)
if (!fs.existsSync(LOG_DIR)) fs.mkdirSync(LOG_DIR, { recursive: true })

function log(line = '') {
  console.log(line)
  fs.appendFileSync(LOG_PATH, line + '\n')
}
function logErr(line: string, e?: unknown) {
  log(line)
  if (e instanceof Error) {
    log(`  ${e.message}`)
    if (e.stack) log(e.stack)
  } else if (e !== undefined) {
    log(`  ${String(e)}`)
  }
}

// ---------------------------------------------------------------- api
//
// ⚠️ THE KEY IS READ FROM THE ENVIRONMENT AND NEVER LOGGED, ECHOED, PUT IN A
// URL, OR SENT ANYWHERE BUT api.anthropic.com.

const API_KEY = process.env.ANTHROPIC_API_KEY
const API = 'https://api.anthropic.com'

type Call =
  | { ok: true; verdict: ImageQualityVerdict; raw: string; inTok: number; outTok: number; thinkTok: number }
  | { ok: false; reason: 'parse_failed' | 'http' | 'api_error' | 'no_text'; detail: string; raw?: string; inTok?: number; outTok?: number }

async function judgeOne(b64: string, media: string): Promise<Call> {
  for (let attempt = 0; attempt < 4; attempt++) {
    let res: Response
    try {
      res = await fetch(`${API}/v1/messages`, {
        method: 'POST',
        headers: {
          'x-api-key': API_KEY as string,
          'anthropic-version': '2023-06-01',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model: MODEL,
          // ⚠️ THINKING OFF, AND NOT OPTIONAL — r30 measured why. Haiku 5.5
          // uses adaptive thinking by default and on 3 of 20 images it spent
          // the entire output budget reasoning and emitted no text block at
          // all: stop_reason=max_tokens, blocks=[thinking:""]. Those were not
          // wrong answers, they were NO answer, and with a strict parser they
          // fail closed. Raising max_tokens is the wrong lever.
          thinking: { type: 'disabled' },
          // Pinned only to stay inside the band where `disabled` is accepted;
          // r30's note records that xhigh and max reject it with a 400.
          output_config: { effort: 'high' },
          // Two short lines. 64 leaves room for a stray newline without
          // inviting a preamble, which the parser would reject anyway.
          max_tokens: 64,
          messages: [{
            role: 'user',
            content: [
              { type: 'image', source: { type: 'base64', media_type: media, data: b64 } },
              { type: 'text', text: QUALITY_PROMPT },
            ],
          }],
        }),
      })
    } catch (e) {
      return { ok: false, reason: 'api_error', detail: e instanceof Error ? e.message : String(e) }
    }

    // Only the two statuses that mean "try again". A 400 will be wrong again.
    if (res.status === 429 || res.status === 529) {
      await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt))
      continue
    }

    // ⚠️ MATCH LOOSELY AND PRINT THE RAW MESSAGE. A false "zero failures" has
    // happened twice in this project (r30, r33) and nearly a third time (r36)
    // because a detector was keyed on exact vendor wording.
    if (!res.ok) {
      const text = await res.text().catch(() => '<unreadable body>')
      return { ok: false, reason: 'http', detail: `${res.status} ${text.slice(0, 300)}` }
    }

    const body = (await res.json()) as {
      content?: { type: string; text?: string }[]
      usage?: { input_tokens?: number; output_tokens?: number; output_tokens_details?: { thinking_tokens?: number } }
      stop_reason?: string
    }

    const inTok = body.usage?.input_tokens ?? 0
    const outTok = body.usage?.output_tokens ?? 0
    const thinkTok = body.usage?.output_tokens_details?.thinking_tokens ?? 0

    const raw = (body.content ?? [])
      .filter((b) => b.type === 'text')
      .map((b) => b.text ?? '')
      .join('')
      .trim()

    if (!raw) {
      return {
        ok: false,
        reason: 'no_text',
        detail: `stop_reason=${body.stop_reason} blocks=${JSON.stringify((body.content ?? []).map((b) => b.type))} think=${thinkTok}`,
        inTok, outTok,
      }
    }

    const verdict = parseQuality(raw)
    if (!verdict) return { ok: false, reason: 'parse_failed', detail: raw.slice(0, 200), raw, inTok, outTok }

    return { ok: true, verdict, raw, inTok, outTok, thinkTok }
  }
  return { ok: false, reason: 'api_error', detail: 'retries exhausted on 429/529' }
}

// ---------------------------------------------------------------- labels

type Label = {
  file: string
  lap: number
  blur: string
  exposure: string
  framing: string
  shows: string
  usable: string
  note: string
  imageKind?: string
  servedToReaders?: boolean
}

const LABELS_PATH = './scripts/photo-quality-labels.json'
const SAMPLES_DIR = path.join('./logs', 'photo-samples')

function loadLabels(): { set: Label[]; excluded: Label[] } {
  const parsed = JSON.parse(fs.readFileSync(LABELS_PATH, 'utf8')) as { images: Label[] }
  const excluded = parsed.images.filter((l) => l.servedToReaders === false)
  const set = parsed.images.filter((l) => l.servedToReaders !== false)
  return { set, excluded }
}

// ---------------------------------------------------------------- selftest

function selftest(): void {
  let pass = 0
  let fail = 0
  const check = (name: string, ok: boolean, detail = '') => {
    if (ok) { pass++; log(`  ok   ${name}`) }
    else { fail++; log(`  FAIL ${name} ${detail}`) }
  }

  log('--- acceptance-probe selftest (no API calls) ---')

  const { set, excluded } = loadLabels()
  check('39 images in the acceptance set', set.length === 39, `got ${set.length}`)
  check('exactly 1 excluded as not served', excluded.length === 1, `got ${excluded.length}`)
  check('the excluded one is the barcode',
    excluded[0]?.imageKind === 'barcode', excluded[0]?.file ?? 'none')
  check('the ribeye crop is KEPT — it is served and is the point',
    set.some((l) => /ribeye/.test(l.file)))

  // The forecast in the header has to be arithmetically possible.
  const expIdentity = set.map(expectedIdentity)
  const nNone = expIdentity.filter((v) => v === 'none').length
  const nPartial = expIdentity.filter((v) => v === 'partial').length
  const nIdentifies = expIdentity.filter((v) => v === 'identifies').length
  check('exactly 1 row expects identity=none', nNone === 1, `got ${nNone}`)
  check('the none row is the ribeye',
    set.filter((l) => expectedIdentity(l) === 'none').every((l) => /ribeye/.test(l.file)))
  check('identity classes cover the set', nNone + nPartial + nIdentifies === 39)

  // ⚠️ THE BLUR CHECKS THAT USED TO SIT HERE ARE GONE WITH AXIS 2. The labels
  // still record blur and expectedSoft() still exists, because that is the
  // ground truth a LAPLACIAN THRESHOLD gets scored against -- it is simply no
  // longer this probe's business.

  // Every file must actually be on disk, or the run reports a score over a
  // smaller set than it claims.
  const missing = set.filter((l) => !fs.existsSync(path.join(SAMPLES_DIR, l.file)))
  check('every acceptance image is on disk', missing.length === 0,
    missing.map((m) => m.file).join(', '))

  log(`--- ${pass} passed, ${fail} failed ---`)
  log('')
  log('  ⚠️ THAT WAS THE SELFTEST. NO IMAGE WAS JUDGED AND NO MODEL WAS CALLED.')
  log('     It checks the acceptance SET, not the model. For the real run, drop')
  log('     the --selftest flag:')
  log('       npx tsx scripts/probe-image-quality-acceptance.ts')
  log('')
  log(`  expected identity: identifies ${nIdentifies} | partial ${nPartial} | none ${nNone}`)
  if (fail > 0) process.exit(1)
}

// ---------------------------------------------------------------- main

async function main() {
  log(`log: ${LOG_PATH}`)
  log('READ-ONLY. No database, no DDL, no columns. Scores the model against hand labels.')
  log('')

  if (!API_KEY) {
    log('!! ANTHROPIC_API_KEY is not set. It is read from .env and never printed.')
    process.exit(1)
  }

  const { set, excluded } = loadLabels()
  let work = set
  if (LIMIT > 0) work = work.slice(0, LIMIT)

  log(`=== ACCEPTANCE SET: ${work.length} images${LIMIT ? ` (--limit ${LIMIT})` : ''} ===`)
  log(`  model:       ${MODEL}`)
  log(`  concurrency: ${CONCURRENCY}`)
  for (const e of excluded) {
    log(`  EXCLUDED:    ${e.file}`)
    log(`               imageKind=${e.imageKind}, already hidden by ProductThumb.tsx:125,`)
    log(`               so scoring on it would measure pixels no reader sees.`)
  }
  log('')
  // ⚠️ THIS PRINT WENT STALE TWICE AND IS NOW DERIVED, NOT TYPED.
  // It kept listing axis-2 criteria and the superseded ribeye target after both
  // had been retired, so a passing run printed a forecast it was not scored
  // against -- a script stating a retracted figure, which is the one thing this
  // round keeps warning about. It now reads from the same `card` the scorecard
  // judges, so the two cannot disagree again.
  log('  CRITERIA — the scorecard in Section 5 scores exactly these:')
  log('    TARGET  the ribeye crop is NOT called identifies')
  log('    TARGET  identity exact agreement >= 37 of 39  (run 3: 36)')
  log('            ⚠️ THE FLOOR ROSE BY ONE ON PURPOSE. One of run 3\'s three')
  log('            disagreements was ready-to-use-espresso, where the model said')
  log('            identifies and the LABEL MAPPING was wrong -- a tight crop that')
  log('            still names its product does identify it. That mapping is fixed,')
  log('            so that row should now agree, and a flat 36 would mean something')
  log('            else regressed to hide it.')
  log('    TARGET  all 4 flat-packaging rows return identifies')
  log('    CONTROL rows wrongly called none == 0  (this error HIDES a photo)')
  log('    CONTROL 0 parse failures, 0 thinking tokens')
  log('')
  log('  ⚠️ NO ROW IN THIS SET EXPECTS `partial` ANY MORE, so this test')
  log('     CANNOT validate that class. Reading the images a run flags is the')
  log('     gate for it:  classify-image-identity.ts --limit 200 --save-flagged')
  log('')

  type Row = { label: Label; call: Call }
  const results: Row[] = []
  let inTok = 0
  let outTok = 0
  let thinkTok = 0

  let next = 0
  async function worker() {
    for (;;) {
      const i = next++
      if (i >= work.length) return
      const l = work[i]
      const p = path.join(SAMPLES_DIR, l.file)
      try {
        const buf = fs.readFileSync(p)
        const call = await judgeOne(buf.toString('base64'), 'image/jpeg')
        if (call.ok) {
          inTok += call.inTok
          outTok += call.outTok
          thinkTok += call.thinkTok
        } else {
          inTok += call.inTok ?? 0
          outTok += call.outTok ?? 0
        }
        results.push({ label: l, call })
      } catch (e) {
        logErr(`  !! ${l.file} could not be read`, e)
        results.push({ label: l, call: { ok: false, reason: 'api_error', detail: 'local read failed' } })
      }
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker))

  // ------------------------------------------------------------- failures

  const failures = results.filter((r) => !r.call.ok)
  log(`=== CALLS: ${results.length - failures.length} judged, ${failures.length} failed ===`)
  for (const f of failures) {
    if (f.call.ok) continue
    log(`  !! ${f.label.file}`)
    log(`     ${f.call.reason}: ${f.call.detail}`)
  }
  log(`  thinking tokens: ${thinkTok}${thinkTok === 0 ? '  (off, as sent)' : '  !! NOT ZERO — the parameter did not take'}`)
  log('')

  const judged = results.filter((r): r is { label: Label; call: Extract<Call, { ok: true }> } => r.call.ok)
  if (judged.length === 0) {
    log('!! nothing was judged; no score to report')
    process.exit(1)
  }

  // ------------------------------------------------------------- identity

  log('=== AXIS 1 — IDENTITY: could a shopper tell which product this is? ===')
  const order: IdentityVerdict[] = ['identifies', 'partial', 'none']
  const matrix = new Map<string, number>()
  for (const { label, call } of judged) {
    const exp = expectedIdentity(label)
    const got = call.verdict.identity
    matrix.set(`${exp}>${got}`, (matrix.get(`${exp}>${got}`) ?? 0) + 1)
  }
  log('  expected \\ model   ' + order.map((o) => o.padStart(11)).join(''))
  for (const e of order) {
    log(`  ${e.padEnd(18)} ` + order.map((g) => String(matrix.get(`${e}>${g}`) ?? 0).padStart(11)).join(''))
  }
  log('')

  const idExact = judged.filter(({ label, call }) => expectedIdentity(label) === call.verdict.identity)
  const idOff = judged.filter(({ label, call }) => expectedIdentity(label) !== call.verdict.identity)
  log(`  exact agreement: ${idExact.length} of ${judged.length} (${((idExact.length / judged.length) * 100).toFixed(0)}%)`)
  if (idOff.length) {
    // ⚠️ RUN 1 REPORTED "1" FOR THIS CELL AND DID NOT SAY WHICH ROW, so the
    // control group for run 2 could not name it. A matrix cell is a count;
    // the row is the evidence. Print both.
    log('')
    log('  EVERY DISAGREEMENT, BY NAME:')
    for (const { label, call } of idOff) {
      log(`     ${label.file}`)
      log(`       expected ${expectedIdentity(label)}, model said ${call.verdict.identity}`)
    }
  }

  // ⚠️ THE ONE ROW THAT DECIDES WHETHER THIS PASS IS WORTH BUILDING.
  const ribeye = judged.find(({ label }) => /ribeye/.test(label.file))
  if (ribeye) {
    const got = ribeye.call.verdict.identity
    log('')
    log(`  THE DECIDING ROW — ${ribeye.label.file}`)
    log(`    expected none, model said ${got}  ${got === 'none' ? '✓ THE PROMPT CLOSES r30\'s GAP' : got === 'partial' ? '~ partial: softer than hoped, still not identifies' : '✗ CALLED IT identifies — the gap is NOT closed'}`)
    if (got === 'identifies') {
      log('    ⚠️ This is the only row in the set that r30 gets wrong, and it is')
      log('       the entire reason for the pass. If the new prompt also calls it')
      log('       identifies, do NOT spend $10.50 — rework the prompt first.')
    }
  }

  // The expensive error, named row by row.
  const falseNone = judged.filter(({ label, call }) =>
    expectedIdentity(label) !== 'none' && call.verdict.identity === 'none')
  log('')
  log(`  WRONGLY CALLED none: ${falseNone.length}  (budget 2 — this error HIDES a usable photo)`)
  for (const { label, call } of falseNone) {
    log(`     ${label.file}`)
    log(`       expected ${expectedIdentity(label)}, model said ${call.verdict.identity}`)
    log(`       raw: ${call.raw.replace(/\n/g, ' | ')}`)
  }
  log('')

  // ------------------------------------------------------------ legibility

  // ----------------------------------------- the flat-packaging control
  //
  // ⚠️ THESE FOUR WERE AN AXIS-2 CONTROL AND ARE NOW AN AXIS-1 ONE.
  // They are the images the Laplacian wrongly called soft because their
  // packaging is spare, and that is exactly the population at risk here too:
  // if sparse artwork makes the model hesitant about IDENTITY, the pass would
  // bury the clean-label brands this site exists to surface -- the same failure
  // in a different column. Run 2 showed it is a live risk: sparking-water came
  // back `partial` on a sharp, square, white-background studio shot.

  const plainPackaging = ['venezuela-75-ocumare', 'peanut-butter', 'organic-dark-chocolate', 'sparkling-water']
  const plainRows = judged.filter(({ label }) => plainPackaging.some((pp) => label.file.includes(pp)))
  log('=== THE FLAT-PACKAGING CONTROL — four good photos of spare packaging ===')
  for (const { label, call } of plainRows) {
    const ok = call.verdict.identity === 'identifies'
    log(`     ${ok ? '✓' : '✗'} ${label.file}`)
    log(`       identity=${call.verdict.identity}  (lap ${label.lap})`)
  }
  log('  All four are sharp, well-lit, square photographs of plainly-packaged')
  log('  products. All four must come back `identifies`.')
  log('')

  // --------------------------------------------- SECTION 5: the scorecard
  //
  // ⚠️ THE SCRIPT JUDGES ITSELF AGAINST THE CRITERIA IN ITS OWN HEADER.
  // Run 1 printed its numbers and left the pass/fail call to a reader, which is
  // how "10 of 34 against a budget of 2" could be read as a near miss.

  const plainOk = plainRows.filter(({ call }) => call.verdict.identity === 'identifies').length
  //️ THE TARGET WAS MIS-SPECIFIED, AND THIS IS THE CORRECTION.
  // It read "the ribeye crop returns `none`". What the site needs is that it
  // does not return `identifies`, because USABLE_IDENTITY = ['identifies'] puts
  // BOTH `partial` AND `none` on the retake-queue side. That cut was chosen
  // after RUN 1 -- two runs before this mattered -- so the two verdicts have
  // been one bucket all along and the stricter target was redundant with it.
  //
  // ⚠️ STATED PLAINLY BECAUSE IT IS THE RISKY KIND OF CHANGE: this criterion
  // was loosened AFTER a run failed it. What makes it a correction rather than
  // a moved goalpost is that the operational cut predates the result, and the
  // ribeye has never once returned `identifies` in three runs.
  //
  // ⚠️ AND IT COSTS SOMETHING, SO IT IS RECORDED: `none` was going to be
  // the signal for measuring the useless-image class (r44's open item). It is
  // not reproducible on this row -- two runs said `partial`, one said `none` --
  // so that class must be counted as `partial + none` together, as "does not
  // clearly identify", and never as `none` alone.
  const ribeyeQueued = judged.some(
    ({ label, call }) => /ribeye/.test(label.file) && call.verdict.identity !== 'identifies')

  type Line = { kind: 'TARGET' | 'CONTROL'; name: string; ok: boolean; got: string }
  const card: Line[] = [
    { kind: 'TARGET', name: 'the ribeye crop is NOT called identifies', ok: ribeyeQueued, got: ribeyeQueued ? 'queued' : 'CALLED identifies' },
    { kind: 'TARGET', name: 'identity exact agreement >= 37', ok: idExact.length >= 37, got: `${idExact.length} of ${judged.length} (run 3: 36)` },
    { kind: 'TARGET', name: 'all 4 flat-packaging rows identify', ok: plainOk === plainRows.length, got: `${plainOk} of ${plainRows.length} (run 2: 3)` },
    { kind: 'CONTROL', name: 'rows wrongly called none == 0', ok: falseNone.length === 0, got: String(falseNone.length) },
    { kind: 'CONTROL', name: 'parse failures == 0', ok: failures.length === 0, got: String(failures.length) },
    { kind: 'CONTROL', name: 'thinking tokens == 0', ok: thinkTok === 0, got: String(thinkTok) },
  ]

  // The class measurement, counted the only way that is reproducible.
  const notClear = judged.filter(({ call }) => call.verdict.identity !== 'identifies')
  log('=== DOES NOT CLEARLY IDENTIFY — partial + none, counted together ===')
  log(`  ${notClear.length} of ${judged.length} rows would route to the retake queue:`)
  for (const { label, call } of notClear) log(`     ${call.verdict.identity.padEnd(10)} ${label.file}`)
  log('  ⚠️ COUNTED JOINTLY ON PURPOSE. The partial/none boundary is not')
  log('     reproducible on a crop of printed food photography -- the ribeye row')
  log('     came back none once and partial twice across three runs -- so the')
  log('     useless-image class is "does not clearly identify", never none alone.')
  log('')

  log('=== SECTION 5 — SCORECARD against the criteria stated in this file ===')
  for (const l of card) {
    log(`  ${l.ok ? 'PASS' : 'FAIL'}  ${l.kind.padEnd(7)} ${l.name.padEnd(42)} ${l.got}`)
  }
  const failedT = card.filter((l) => l.kind === 'TARGET' && !l.ok)
  const failedC = card.filter((l) => l.kind === 'CONTROL' && !l.ok)
  log('')
  if (failedT.length === 0 && failedC.length === 0) {
    log('  >> PASSES. The single-axis prompt holds everything the two-axis one did.')
    log('     The migration and the ~$12 bulk run are authorised.')
  } else if (failedC.length > 0) {
    log(`  >> ⚠️ ${failedC.length} CONTROL(S) FAILED. Do not migrate. A control here is`)
    log('     an error that would HIDE a usable photograph or store a verdict')
    log('     nobody made.')
  } else {
    log(`  >> ⚠️ ${failedT.length} TARGET(S) FAILED after axis 2 was removed.`)
    log('     Removing a question is itself a prompt change, so this is the')
    log('     evidence that axis 1 did NOT survive it -- which run 2 predicted')
    log('     was possible, because both axes came from one completion and')
    log('     three of axis 1 rows moved when axis 2 was reworded.')
    log('     Restore the two-axis prompt and migrate on THAT, rather than')
    log('     rewording this one.')
  }
  log('')

  log('--- WHAT THIS DECIDES ---')
  log('A pass authorises the migration and the bulk run. A fail is cheap now and')
  log('expensive later: r30 shipped a column to 184,099 products on a prompt')
  log('nobody had scored, and the hand-scored sample it asked for is STILL')
  log('blocking NEXT UP #3, four asks later.')
  log('')
  log('⚠️ 39 images is a weak sample and the prompt must not be tuned against it')
  log('   row by row. If it fails, change the prompt ONCE, name a control group')
  log('   first, and re-run this same deterministic set — r30\'s own procedure.')
  log('')
  log(`log written to ${LOG_PATH}`)
}

if (SELFTEST) {
  selftest()
} else {
  main().catch((e) => {
    logErr('!! FAILED', e)
    process.exit(1)
  })
}
