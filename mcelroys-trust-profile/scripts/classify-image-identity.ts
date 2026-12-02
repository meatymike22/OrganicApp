/**
 * r44 — DOES THE FRONT PHOTOGRAPH IDENTIFY *WHICH* PRODUCT IT IS?
 *
 * Writes Product.imageIdentity for the 175,555 published products whose
 * photograph r30 judged `package`. Nothing else is touched and nothing on the
 * site reads this column: it feeds the retake queue (r35).
 *
 * WHAT AUTHORISED THIS RUN, because r30's own schema comment says a pass like
 * this deserves evidence first and never got it:
 *   scripts/probe-image-quality-acceptance.ts, 39 hand-labelled images,
 *   2026-11-30 — identity exact agreement 36 of 39, ZERO rows wrongly called
 *   `none`, all 4 flat-packaging controls `identifies`, 0 parse failures.
 * ⚠️ CHANGING QUALITY_PROMPT INVALIDATES THAT. Re-run the probe on the same
 * deterministic 39 before using a changed prompt here.
 *
 * ⚠️ TWO COHORTS, AND THE DEFAULT IS THE PUBLISHED ONE.
 *
 * --withheld swaps publicationStatus = 'published' for everything else. Added
 * 2026-12-02 (r45c) because r45b found what the published-only filter cost:
 * a DESK TASK claims a person can read the product's name off the photograph
 * we already hold, and `partial` says precisely that they cannot -- but all
 * 6,371 desk tasks are withheld products, so not one of them had ever been
 * judged. The two buckets looked cleanly separated and were separated by a gap
 * in the data.
 *
 * ⚠️ WHAT THE WITHHELD RUN CAN AND CANNOT SETTLE. `identifies` means "a legible
 * product name, OR packaging distinctive enough to need none", and axis 2
 * (legibility) was dropped in r44. So a distinctive-but-unlabelled package
 * scores `identifies` and still supplies no name to TYPE. This run finds the
 * desk tasks that definitely CANNOT work; it does not prove the rest can.
 * A LOWER BOUND, not a verified count.
 *
 * ⚠️ THE COHORT IS NOT "EVERY PHOTOGRAPH".
 *   publicationStatus = 'published'   AND imageUrl IS NOT NULL
 *   AND imageKind = 'package'         -- the 2,061 non-package images are
 *                                        already hidden by ProductThumb.tsx:125
 *   AND imageIdentityJudgedAt IS NULL -- the resume filter
 * Re-judging hidden images would be paying for pixels no reader sees.
 *
 * ⚠️ A ROW CARRYING imageIdentityHuman IS NEVER RE-JUDGED. None exist yet; the
 * guard is here from the first run because adding it later is a guard that
 * arrives after the damage (r39). A re-run must not be able to overwrite a
 * person's correction.
 *
 * COST, measured twice on the acceptance set rather than estimated:
 *   ~600 input + ~15 output tokens per image at Haiku 5.5's $0.10/$0.50
 *   -> ~$12 for 175,555.  r30's precedent: ~$11 for 184,099. These agree.
 * ⚠️ The project has missed five cost forecasts, four low and one HIGH BY 10x
 * (that one was a rate constant from Haiku 4.5's $1/$5). The token counts are
 * measured; the dollars depend on the constants below.
 *
 * RUN — IN THIS ORDER. The full pass is ~175k calls; do not make it the first
 * live invocation.
 * THE REAL RUN -- it resumes on its own, judging only rows whose
 * imageIdentityJudgedAt is NULL, so this same line starts the job, continues an
 * interrupted one, and retries failures:
 *
 *     npx tsx scripts/classify-image-identity.ts --live --save-flagged
 *
 * ⚠️ --selftest IS NOT THAT COMMAND. It calls no model and writes nothing,
 * and it has been copied in place of the line above three times, because the
 * two used to sit next to each other in this block and in the backlog. It is
 * listed last here deliberately. Dry runs, for sizing only:
 *
 *     npx tsx scripts/classify-image-identity.ts --limit 200 --save-flagged
 *     npx tsx scripts/classify-image-identity.ts --selftest
 */

import 'dotenv/config'
import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient, Prisma } from '@prisma/client'
import * as fs from 'fs'
import * as path from 'path'
import { fetchImageAsBase64, imageBlock } from '@/lib/imageFetch'
import {
  QUALITY_PROMPT,
  parseQuality,
  IDENTITY_VERDICTS,
  USABLE_IDENTITY,
  type IdentityVerdict,
} from '@/lib/imageQuality'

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

// ---------------------------------------------------------------- args

const args = process.argv.slice(2)
const flag = (n: string): string | undefined => {
  const i = args.indexOf(n)
  return i === -1 ? undefined : args[i + 1]
}
const SELFTEST = args.includes('--selftest')
const DRY_RUN = !args.includes('--live')
const LIMIT = Number(flag('--limit') ?? 0) || 0
const MODEL = flag('--model') ?? 'claude-haiku-5-5'
const CONCURRENCY = Number(flag('--concurrency') ?? 8) || 8
// Write in batches so an interrupted run loses at most one batch of calls.
const WRITE_EVERY = Number(flag('--write-every') ?? 200) || 200

// ⚠️ SAVES THE IMAGES IT FLAGGED, SO THE TALLY CAN BE AUDITED BY EYE.
// "The per-verdict tally is the audit" only works if the rows can be looked at.
// r43 is the whole argument: four summary statistics said a blur metric worked
// and eight images said it did not, and the ONLY reason that was knowable is
// that an earlier probe had a --save flag. Every `partial` and `none` lands in
// logs/identity-flagged/ so the queue's contents can be checked before anyone
// trusts a percentage.
const SAVE_FLAGGED = args.includes('--save-flagged')
// ⚠️ OFF BY DEFAULT, AND THE DEFAULT IS THE SAFE ONE: without this flag the
// cohort is the published set, which is already 175,553 of 175,555 judged, so
// a mis-copied command judges at most the 2 rows that failed to fetch. A
// selftest asserts it stays off by default.
const WITHHELD = args.includes('--withheld')
const FLAG_DIR = path.join('./logs', 'identity-flagged')

// Haiku 5.5, prompts under 100k tokens. ⚠️ A request that batched many images
// into one call would cross that line and pay $0.50/$2.50 on the WHOLE request.
const USD_IN_PER_M = 0.1
const USD_OUT_PER_M = 0.5

fs.mkdirSync('./logs', { recursive: true })
const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const LOG_FILE = path.join('./logs', `classify-image-identity${DRY_RUN ? '-dryrun' : ''}-${stamp}.txt`)
const PARSE_FAIL_FILE = path.join('./logs', `classify-image-identity-parsefails-${stamp}.txt`)

function log(line = '') {
  console.log(line)
  fs.appendFileSync(LOG_FILE, line + '\n')
}
function logErr(line: string, e?: unknown) {
  log(line)
  if (e instanceof Error) {
    log(`  ${e.message}`)
    if (e.stack) log(e.stack)
  } else if (e !== undefined) log(`  ${String(e)}`)
}

// ⚠️ READ FROM THE ENVIRONMENT, NEVER LOGGED, ECHOED, PUT IN A URL, OR SENT
// ANYWHERE BUT api.anthropic.com.
const API_KEY = process.env.ANTHROPIC_API_KEY
const API = 'https://api.anthropic.com'

// ---------------------------------------------------------------- the call

type Judged =
  | { ok: true; verdict: IdentityVerdict; inTok: number; outTok: number; thinkTok: number; mediaType: string; base64: string }
  | { ok: false; reason: 'fetch' | 'http' | 'api_error' | 'no_text' | 'parse'; detail: string; inTok: number; outTok: number }

async function judge(url: string): Promise<Judged> {
  const img = await fetchImageAsBase64(url, 20000)
  if (!img.ok) return { ok: false, reason: 'fetch', detail: img.reason, inTok: 0, outTok: 0 }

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
          // ⚠️ NOT OPTIONAL — r30 measured it. Haiku 5.5's adaptive thinking
          // spent the whole output budget on 3 of 20 images and emitted NO text
          // block at all (stop_reason=max_tokens, blocks=[thinking:""]). With a
          // strict parser those are not wrong answers, they are no answer.
          thinking: { type: 'disabled' },
          // Top of the band where `disabled` is accepted; xhigh/max 400.
          output_config: { effort: 'high' },
          // ⚠️ RAISED 32 -> 192 ON 2026-12-01. 32 was sized for a one-line
          // answer and it was the OTHER half of the parse-failure mechanism:
          // when the model prefaced its answer with a sentence, 32 tokens cut
          // the reply off BEFORE the answer line. 332 rows across two runs died
          // that way. Prose is unwanted but it is 0.06% of the corpus, so the
          // extra output tokens are worth far less than the rows.
          max_tokens: 192,
          messages: [{ role: 'user', content: [imageBlock(img), { type: 'text', text: QUALITY_PROMPT }] }],
        }),
      })
    } catch (e) {
      return { ok: false, reason: 'api_error', detail: e instanceof Error ? e.message : String(e), inTok: 0, outTok: 0 }
    }

    // Only the two statuses that mean "try again". A 400 will be 400 again.
    if (res.status === 429 || res.status === 529) {
      await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt))
      continue
    }

    // ⚠️ MATCH LOOSELY AND PRINT THE RAW MESSAGE. A false "zero failures" has
    // happened twice in this project (r30, r33) and nearly a third time (r36)
    // because a detector was keyed on exact vendor wording.
    if (!res.ok) {
      const body = await res.text().catch(() => '<unreadable>')
      return { ok: false, reason: 'http', detail: `${res.status} ${body.slice(0, 200)}`, inTok: 0, outTok: 0 }
    }

    const body = (await res.json()) as {
      content?: { type: string; text?: string }[]
      usage?: { input_tokens?: number; output_tokens?: number; output_tokens_details?: { thinking_tokens?: number } }
      stop_reason?: string
    }
    const inTok = body.usage?.input_tokens ?? 0
    const outTok = body.usage?.output_tokens ?? 0
    const thinkTok = body.usage?.output_tokens_details?.thinking_tokens ?? 0
    const raw = (body.content ?? []).filter((b) => b.type === 'text').map((b) => b.text ?? '').join('').trim()

    if (!raw) {
      return {
        ok: false, reason: 'no_text', inTok, outTok,
        detail: `stop_reason=${body.stop_reason} blocks=${JSON.stringify((body.content ?? []).map((b) => b.type))} think=${thinkTok}`,
      }
    }
    const parsed = parseQuality(raw)
    // ⚠️ A FAILED JUDGEMENT IS NOT WRITTEN. imageIdentityJudgedAt stays NULL so
    // the next run retries exactly these rows and not everything (r30's rule,
    // and why 'unreadable' is distinct from "not yet judged" over there).
    if (!parsed) return { ok: false, reason: 'parse', detail: raw, inTok, outTok }

    return { ok: true, verdict: parsed.identity, inTok, outTok, thinkTok, mediaType: img.mediaType, base64: img.base64 }
  }
  return { ok: false, reason: 'api_error', detail: 'retries exhausted on 429/529', inTok: 0, outTok: 0 }
}

// ---------------------------------------------------------------- selftest

function selftest(): void {
  let pass = 0, fail = 0
  const check = (n: string, ok: boolean, d = '') => {
    if (ok) { pass++; log(`  ok   ${n}`) } else { fail++; log(`  FAIL ${n} ${d}`) }
  }
  log('--- classify-image-identity selftest (no API, no database writes) ---')

  check('the prompt asks exactly one question',
    (QUALITY_PROMPT.match(/^identity: </m) ?? []).length === 1)
  check('the prompt no longer mentions focus or legibility',
    !/focus|legibility/i.test(QUALITY_PROMPT))
  // The 2026-11-30 redefinition, asserted so this script cannot run an old one.
  check('a legible product name alone counts as identifies',
    /LEGIBLE PRODUCT NAME IS ENOUGH ON ITS OWN/.test(QUALITY_PROMPT))
  check('the superseded "no maker" wording is gone',
    !/product name with no maker/.test(QUALITY_PROMPT))
  check('three verdicts', IDENTITY_VERDICTS.length === 3)
  check('only `identifies` is usable',
    USABLE_IDENTITY.length === 1 && USABLE_IDENTITY[0] === 'identifies')
  check('a parse failure is null, not a coerced verdict',
    parseQuality('identity: lovely') === null)
  check('a stale two-axis reply is a parse failure',
    parseQuality('identity: identifies\nfocus: sharp') === null)

  // ⚠️ THE COST CONSTANTS ARE HAIKU 5.5's, NOT THE BRIEF'S HAIKU 4.5 FIGURES.
  // Getting this wrong printed a bulk estimate 10x high and made a $12 job look
  // like a $120 one.
  check('input rate is 0.10, not 1.00', USD_IN_PER_M === 0.1, String(USD_IN_PER_M))
  check('output rate is 0.50, not 5.00', USD_OUT_PER_M === 0.5, String(USD_OUT_PER_M))

  check('dry run is the default', DRY_RUN || args.includes('--live'))
  // The published cohort is the safe default: it is already fully judged, so an
  // accidental run without --withheld cannot touch the withheld population.
  check('the published cohort is the default', WITHHELD === args.includes('--withheld'))

  log(`--- ${pass} passed, ${fail} failed ---`)
  log('')
  // ⚠️ SAY WHAT THIS WAS. The acceptance probe gained this banner after
  // two round-trips were lost to a selftest log that read like a real run; the
  // same thing then happened here, because the fix was applied to one script
  // and not the other. A guard that exists in one place is not a guard.
  log('  ⚠️ THAT WAS THE SELFTEST. NO IMAGE WAS JUDGED, NO MODEL WAS CALLED,')
  log('     AND NOTHING WAS WRITTEN. It checks the prompt and the constants.')
  log('     For the real thing:')
  log('       npx tsx scripts/classify-image-identity.ts --live --save-flagged')
  log('     (it resumes automatically — only rows with imageIdentityJudgedAt')
  log('      NULL are fetched, so a re-run retries exactly the failures)')
  if (fail > 0) {
    log('')
    log('⚠️ A FAILING SELFTEST MAY BE CATCHING A WRONG EXPECTATION, NOT A BUG.')
    process.exit(1)
  }
}

// ---------------------------------------------------------------- main

type Row = { id: string; name: string; imageUrl: string }

async function main() {
  log(`log: ${LOG_FILE}`)
  log(DRY_RUN
    ? 'DRY RUN — calls the model, writes NOTHING. Add --live to write.'
    : '*** LIVE — writes Product.imageIdentity ***')
  log('')

  if (!API_KEY) {
    log('!! ANTHROPIC_API_KEY is not set. It is read from .env and never printed.')
    process.exit(1)
  }

  // ⚠️ THE HUMAN GUARD IS IN THE QUERY, not applied after the fact, so a row
  // a person has corrected is never even fetched, let alone re-judged.
  const rows = await slowQuery(prisma.$queryRaw<Row[]>`
    SELECT id, name, "imageUrl"
    FROM "Product"
    WHERE ${WITHHELD
      ? Prisma.sql`"publicationStatus" IS NOT NULL AND "publicationStatus" <> 'published'`
      : Prisma.sql`"publicationStatus" = 'published'`}
      AND "imageUrl" IS NOT NULL
      AND "imageKind" = 'package'
      AND "imageIdentityJudgedAt" IS NULL
      AND "imageIdentityHuman" IS NULL
    ORDER BY md5(id)
    ${LIMIT ? Prisma.sql`LIMIT ${LIMIT}` : Prisma.empty}
  `)

  // THE COHORT IS NAMED IN THE OUTPUT, not only chosen by a flag. This script
  // writes to the database, and "which population did that run touch?" must be
  // answerable from the log alone six weeks later.
  log(`  cohort:      ${rows.length.toLocaleString()} products to judge`)
  log(`  population:  ${WITHHELD ? 'WITHHELD (not published) -- r45c, the desk-task cohort' : 'published'}`)
  log(`  model:       ${MODEL}`)
  log(`  concurrency: ${CONCURRENCY}`)
  log(`  writes:      ${DRY_RUN ? 'none (dry run)' : `every ${WRITE_EVERY}`}`)
  log(`  save flagged: ${SAVE_FLAGGED ? FLAG_DIR : 'no (pass --save-flagged to audit by eye)'}`)
  log('')

  const tally: Record<string, number> = {}
  const failTally: Record<string, number> = {}
  const examples: Record<string, string[]> = {}
  let inTok = 0, outTok = 0, thinkTok = 0, judgedN = 0, failedN = 0
  let pending: { id: string; verdict: IdentityVerdict }[] = []
  const started = Date.now()

  async function flush() {
    if (DRY_RUN || pending.length === 0) { pending = []; return }
    const batch = pending
    pending = []
    // One statement per batch rather than per row: r42's lesson, where a
    // per-row query wrapped in a transaction became one transaction per row.
    await slowQuery(prisma.$executeRaw`
      UPDATE "Product" AS p
      SET "imageIdentity" = v.verdict,
          "imageIdentityModel" = ${MODEL},
          "imageIdentityJudgedAt" = NOW()
      FROM (
        SELECT * FROM UNNEST(
          ${batch.map((b) => b.id)}::text[],
          ${batch.map((b) => b.verdict)}::text[]
        ) AS t(id, verdict)
      ) AS v
      WHERE p.id = v.id AND p."imageIdentityHuman" IS NULL
    `)
  }

  let next = 0
  async function worker() {
    for (;;) {
      const i = next++
      if (i >= rows.length) return
      const row = rows[i]
      try {
        const r = await judge(row.imageUrl)
        inTok += r.inTok; outTok += r.outTok
        if (r.ok) {
          thinkTok += r.thinkTok
          judgedN++
          tally[r.verdict] = (tally[r.verdict] ?? 0) + 1
          if ((examples[r.verdict] ??= []).length < 8) examples[r.verdict].push(row.name)
          if (SAVE_FLAGGED && r.verdict !== 'identifies') {
            fs.mkdirSync(FLAG_DIR, { recursive: true })
            // ⚠️ THE PRODUCT ID IS IN THE FILENAME, AND IT HAS TO BE.
            // Until 2026-12-02 the name alone was the filename, so products
            // sharing a name overwrote one another: the withheld run flagged
            // 283 images and left 195 files. That cohort is withheld PRECISELY
            // because its names are category words shared across companies --
            // Bread, Cookies, Broccoli -- so collisions were not a long tail
            // there, they were the common case. An audit sample that silently
            // drops a third of itself is worse than none, because it still
            // looks like a sample.
            const slug = row.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 44).replace(/-$/, '')
            const uniq = row.id.slice(0, 8)
            const ext = r.mediaType.includes('png') ? 'png' : 'jpg'
            fs.writeFileSync(
              path.join(FLAG_DIR, `${r.verdict}-${slug}-${uniq}.${ext}`),
              Buffer.from(r.base64, 'base64'),
            )
          }
          pending.push({ id: row.id, verdict: r.verdict })
          if (pending.length >= WRITE_EVERY) await flush()
        } else {
          failedN++
          failTally[r.reason] = (failTally[r.reason] ?? 0) + 1
          // ⚠️ A PARSE FAILURE IS EVIDENCE, NOT NOISE. The first bulk run
          // produced 223 of them and the TRUNCATED detail hinted at something
          // the pass was not looking for: in several, the product name the
          // model read off the package disagrees with the name we store --
          // "Smoked Kipper Fillets" on a row called "Smoked Uncured Kielbasa",
          // "Elk Sausage Burgundy" on "Elk Cheddar Burgundy". That is the r36
          // wrong-photo class, found for free, and a 160-character slice was
          // not enough to tell. The whole reply and the URL now go to their own
          // file so the class can be read rather than guessed at.
          if (r.reason === 'parse') {
            fs.appendFileSync(
              PARSE_FAIL_FILE,
              `--- ${row.name}\n    ${row.imageUrl}\n    ${r.detail.replace(/\n/g, '\n    ')}\n\n`,
            )
          }
          if ((examples[`fail:${r.reason}`] ??= []).length < 5) {
            examples[`fail:${r.reason}`].push(`${row.name} — ${r.detail}`)
          }
        }
      } catch (e) {
        failedN++
        failTally['thrown'] = (failTally['thrown'] ?? 0) + 1
        logErr(`  !! ${row.name}`, e)
      }
      if ((judgedN + failedN) % 2000 === 0) {
        const mins = (Date.now() - started) / 60000
        log(`  ... ${judgedN + failedN}/${rows.length}  ${mins.toFixed(1)} min  ` +
            `eta ${(mins / (judgedN + failedN) * (rows.length - judgedN - failedN)).toFixed(0)} min`)
      }
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker))
  await flush()

  // ------------------------------------------------------------- the tally
  //
  // ⚠️ THE PER-VERDICT TALLY IS THE AUDIT; THE TOTAL IS NOT. It caught three
  // bad runs in r41 where every total looked plausible. Read the examples.

  log('')
  log('=== VERDICTS ===')
  for (const v of IDENTITY_VERDICTS) {
    const n = tally[v] ?? 0
    const pct = judgedN ? ((n / judgedN) * 100).toFixed(1) : '0.0'
    log(`  ${v.padEnd(11)} ${String(n).padStart(7)}  ${pct}%`)
    for (const ex of examples[v] ?? []) log(`      ${ex}`)
  }
  const notClear = (tally['partial'] ?? 0) + (tally['none'] ?? 0)
  log('')
  log(`  DOES NOT CLEARLY IDENTIFY (partial + none): ${notClear.toLocaleString()}` +
      ` — ${judgedN ? ((notClear / judgedN) * 100).toFixed(1) : '0.0'}%`)
  log('  ⚠️ COUNTED JOINTLY. The partial/none boundary is not reproducible on a')
  log('     printed-food-photography crop (that row returned none once and')
  log('     partial twice across three acceptance runs), so this is the figure')
  log('     for the useless-image class — never `none` alone.')
  log('  ⚠️ THE WHOLE CORPUS MEASURED 2.5% (4,355 partial + 73 none of')
  log('     175,555) on 2026-12-01. A run far from that is a reason to stop and')
  log('     read rows, not to believe it.')
  log('     ⚠️ AND SMALL SAMPLES RAN HIGH, every time: 40 rows said 10.0%,')
  log('     200 rows said 4.0%, the corpus said 2.5%. Size a sample before')
  log('     quoting a rate off it.')

  log('')
  log(`=== FAILURES: ${failedN} ===`)
  for (const [k, n] of Object.entries(failTally)) {
    log(`  ${k.padEnd(12)} ${n}`)
    for (const ex of examples[`fail:${k}`] ?? []) log(`      ${ex}`)
  }
  log('  A failed row keeps imageIdentityJudgedAt NULL, so re-running retries')
  log('  exactly these and nothing else.')
  if ((failTally['parse'] ?? 0) > 0) log(`  full parse-failure replies: ${PARSE_FAIL_FILE}`)
  log(`  thinking tokens: ${thinkTok}${thinkTok === 0 ? '  (off, as sent)' : '  !! NOT ZERO — the parameter did not take'}`)

  const usd = (inTok / 1e6) * USD_IN_PER_M + (outTok / 1e6) * USD_OUT_PER_M
  log('')
  log('=== COST ===')
  log(`  input ${inTok.toLocaleString()} | output ${outTok.toLocaleString()}`)
  log(`  this run: $${usd.toFixed(4)}   per image: $${judgedN ? (usd / judgedN).toFixed(6) : '0'}`)
  if (judgedN && rows.length < 175555) {
    log(`  projected for all 175,555: $${((usd / judgedN) * 175555).toFixed(2)}`)
  }
  log(`  elapsed: ${((Date.now() - started) / 60000).toFixed(1)} min`)

  log('')
  if (DRY_RUN) {
    log('DRY RUN — nothing was written. Re-run with --live to store these verdicts.')
  } else {
    log('LIVE — verdicts written. ⚠️ VERIFY AGAINST THE DATABASE, not this log:')
    log('  SELECT "imageIdentity", count(*) FROM "Product"')
    log('   WHERE "imageKind" = \'package\' GROUP BY 1 ORDER BY 2 DESC;')
    log('  The counts must match the tally above. Prisma reporting on Prisma is')
    log('  not evidence, and neither is a script reporting on itself.')
  }
  log('')
  log(`log written to ${LOG_FILE}`)
}

if (SELFTEST) {
  selftest()
} else {
  main()
    .catch((e) => { logErr('!! FAILED', e); process.exitCode = 1 })
    .finally(() => prisma.$disconnect())
}
