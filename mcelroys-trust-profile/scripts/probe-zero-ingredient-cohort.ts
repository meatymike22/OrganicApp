// What the parser would make of the products that have a source ingredient
// list and no ingredients at all.
//
// r51's verification pass asked a narrow question - did any product lose its
// last ingredient? - and found this instead:
//
//   published, not_disclosed, 0 ingredients   137,150   (137,137 have NO raw
//                                                        text: honest, the
//                                                        page says so)
//   published, unchecked,     0 ingredients     1,868   (1,178 with raw >200)
//   published, disclosed,     0 ingredients        12   (    5 with raw >200)
//
// The 1,178 are the hole: the source gave us a full ingredient list, the
// product is PUBLISHED, and the page shows nothing. "Cheese danish" carries
// 877 characters of "enriched flour (wheat flour, malted barley flour, ...)"
// and zero parsed rows.
//
// The 12 are worse in kind: ingredientDisclosureStatus = 'disclosed' is the
// page asserting the source disclosed its ingredients, and r32's rule is that
// 'disclosed' is PERMISSION TO CLAIM ABSENCE. Over an empty list.
//
// ⚠️ WHY A RE-PARSE IS SAFE HERE AND IS NOT SAFE IN GENERAL.
// repair-allergen-statement-rows.ts documents a wholesale re-parse as a
// known-bad instrument: a dry run over 7,467 products proposed removing
// 13,830 links, among them real sugar (125), natural flavor (118), salt
// (117), citric acid (86). THAT HAZARD LIVES ENTIRELY IN THE DIFF - in
// deciding to delete a stored link because a fresh parse no longer produces
// it. Against a product with ZERO stored links there is nothing to diff and
// nothing to delete. The operation is structurally add-only, the way r42's
// backfill was add-only by construction rather than by care.
//
// THIS SCRIPT IS READ-ONLY. It has no --live and writes nothing.
//
//   npx tsx scripts/probe-zero-ingredient-cohort.ts
//   npx tsx scripts/probe-zero-ingredient-cohort.ts --selftest
import 'dotenv/config'
import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient, Prisma } from '@prisma/client'
import * as fs from 'fs'
import * as path from 'path'
import { parseIngredientsText } from '@/lib/ingredientParsing'

const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL })
const clientOptions = {
  adapter,
  queryPlanCacheMaxSize: 0,
  transactionOptions: { maxWait: 30_000, timeout: 120_000 },
} as unknown as ConstructorParameters<typeof PrismaClient>[0]
const prisma = new PrismaClient(clientOptions)

// ⚠️ THE MCP PATH TIMED OUT TWICE ON THIS QUERY at the 30s statement_timeout,
// and this project's last outage (r24) came from sweeping full tables without
// a window. The anti-join plus detoasting ingredientsTextRaw needs the same
// 20-minute window every other heavy read in this repo uses.
async function slowQuery<T>(query: Prisma.PrismaPromise<T>): Promise<T> {
  const [, result] = await prisma.$transaction([
    prisma.$executeRawUnsafe(`SET LOCAL statement_timeout = '20min'`),
    query,
  ])
  return result as T
}

fs.mkdirSync('./logs', { recursive: true })
const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const LOG_FILE = path.join('./logs', `probe-zero-ingredient-cohort-${stamp}.txt`)
function log(line: string) {
  console.log(line)
  fs.appendFileSync(LOG_FILE, line + '\n')
}

// ⚠️ THE FIRST VALUES HERE WERE 1868 AND 12 AND THEY FIRED !! DRIFT ON RUN 1
// FOR NO REASON. Those came from a query that counted zero-ingredient products
// REGARDLESS of whether they had raw text; this one requires raw text. 1,868
// minus the 138 with no raw text is 1,730, and 12 minus 1 is 11 — the
// difference reconciles exactly and nothing moved. A tripwire measured against
// a different population than the query selects fires every run and is then
// ignored, which is how a tripwire dies. Measured 2026-12-10, same population
// as the query below.
const EXPECT_UNCHECKED = 1730
const EXPECT_DISCLOSED = 11

type Row = {
  id: string
  name: string | null
  disclosure: string | null
  everChecked: boolean
  lang: string | null
  rawLen: number
  raw: string
}

// --------------------------------------------------------------- selftest
// The only logic this probe adds is how it BUCKETS a parse result. Everything
// that decides what an ingredient is comes from the real parser, which has its
// own 167 cases. So the selftest covers the buckets and nothing else - a probe
// that re-tests its imports is testing the wrong thing (r37).
// ⚠️ FOUR REFUSAL TESTS, AND EVERY ONE COMES FROM A ROW IN RUN 1's OUTPUT.
// Run 1 proved the parser would produce 9,096 names over this cohort, and that
// a blanket add of them is NOT safe. Add-only prevents DESTROYING data; it does
// not make what it writes correct. These count what an unguarded add would put
// on a page. They are counters here and nothing else — no script writes yet.

// A component heading is the LABEL OF A SUB-LIST, not a substance:
// "CRUST: enriched flour, water" or "FILLING: sugar, cocoa". Run 1 would have
// added `crust` to 50 products and `filling` to 23. Same family as r41's
// "ingredients honey mustard dill sauce: water" holds.
const COMPONENT_HEADING = new Set([
  'crust', 'filling', 'sauce', 'topping', 'coating', 'glaze', 'base', 'dough',
  'mix', 'pizza dough mix', 'cake mix', 'ice cream mix', 'ice cream', 'seasoning',
  'cajun seasoning', 'stabilizer', 'mezcla', 'each of the following', 'cookie',
  'batter', 'cream filling', 'icing', 'marinade', 'breading', 'cheese sauce',
])

// A dosage fused into the name. Run 1: Centrum came back as
// `vitamin a800 μg`, `vitamin b1 1.7 mg`, `vitamin c80 mg`. The amount is panel
// data and the name is unusable with it attached.
const DOSAGE_FUSED = /\d+(?:[.,]\d+)?\s*(?:mg|mcg|μg|µg|g|kg|ml|l|kcal|kj|iu|%)\b/i

// ⚠️ A NON-ENGLISH ALLERGEN STATEMENT READ AS AN INGREDIENT. r39 and r41 built
// the statement separation in ENGLISH ONLY, and 66 products in this cohort are
// not English. Run 1's Doce de Leite came back with `contem leite`,
// `contem lactose` and `nao contem gluten` as INGREDIENTS. The last one is the
// negation class again — a product declaring itself gluten-free would report as
// CONTAINING gluten. NINTH instance of that class.
const FOREIGN_STATEMENT =
  /^(?:n[aã]o\s+)?(?:cont[eé][mn]|contiene|contient|enth[aä]lt|bevat|zawiera|indeholder|innehåller|sis[aä]lt[aä][aä]|senza|sin|sans|ohne|zonder|bez|may\s+contain|pode\s+conter|puede\s+contener)\b/i

// A name that is only a word fragment OCR left behind: `gredients`, `crobial`.
const OCR_FRAGMENT = /^(?:gredients?|crobial|edients?|redients?|dients?|tains?|ains?)$/i

function classifyRefusal(name: string): string | null {
  if (COMPONENT_HEADING.has(name)) return 'component heading, not a substance'
  if (DOSAGE_FUSED.test(name)) return 'a dosage is fused into the name'
  if (FOREIGN_STATEMENT.test(name)) return 'a non-English allergen statement'
  if (OCR_FRAGMENT.test(name)) return 'an OCR word fragment'
  return null
}

// ⚠️ AND THE SOURCE FIELD CONTAINS AI OUTPUT. Run 1 found a product whose
// entire ingredientsTextRaw is a chat reply: "It appears that the text provided
// is incomplete or possibly a mistake. Could you please provide the full
// ingredient list that you would like to clean..." That is somebody's LLM
// cleaning step writing its own refusal into a source data field, and it is in
// our copy of it. Counted so the class gets a size rather than an anecdote.
const LLM_REFUSAL =
  /(?:could you please provide|it appears that the text provided|i'm sorry|as an ai|i cannot|please provide the (?:full|complete))/i

function bucketOf(n: number): string {
  if (n === 0) return '0 names - the parser genuinely finds nothing'
  if (n <= 2) return '1-2 names'
  if (n <= 5) return '3-5 names'
  if (n <= 10) return '6-10 names'
  if (n <= 25) return '11-25 names'
  return '26+ names'
}

function selftest() {
  let bad = 0
  const eq = (n: number, want: string) => {
    const got = bucketOf(n)
    const ok = got === want
    if (!ok) bad++
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${n} -> ${got}`)
    if (!ok) console.log(`      want ${want}`)
  }
  eq(0, '0 names - the parser genuinely finds nothing')
  eq(1, '1-2 names')
  eq(2, '1-2 names')
  eq(3, '3-5 names')
  eq(5, '3-5 names')
  eq(6, '6-10 names')
  eq(10, '6-10 names')
  eq(11, '11-25 names')
  eq(25, '11-25 names')
  eq(26, '26+ names')
  eq(400, '26+ names')
  // And the parser itself, on one real row from this cohort, so a broken
  // import fails here rather than producing a confident zero later.
  const names = parseIngredientsText(
    'enriched flour (wheat flour, malted barley flour, niacin), sugar, salt.',
  ).map((p) => p.name)
  const okParse = names.includes('wheat flour') && names.includes('sugar')
  if (!okParse) bad++
  console.log(`${okParse ? 'ok  ' : 'FAIL'} parser reachable: ${JSON.stringify(names)}`)

  // ⚠️ classifyRefusal AUTHORISES A REFUSAL, so it gets its own cases (r52).
  // Every "refused" case below is a name run 1 actually produced.
  const cr = (name: string, want: string | null) => {
    const got = classifyRefusal(name)
    const ok = (got === null) === (want === null) && (want === null || got === want)
    if (!ok) bad++
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${JSON.stringify(name).slice(0, 40)} -> ${got ?? 'allowed'}`)
    if (!ok) console.log(`      want ${want ?? 'allowed'}`)
  }
  cr('crust', 'component heading, not a substance')
  cr('filling', 'component heading, not a substance')
  cr('pizza dough mix', 'component heading, not a substance')
  cr('vitamin a800 \u03bcg', 'a dosage is fused into the name')
  cr('vitamin b1 1.7 mg', 'a dosage is fused into the name')
  cr('contem leite', 'a non-English allergen statement')
  cr('nao contem gluten', 'a non-English allergen statement')
  cr('n\u00e3o cont\u00e9m gl\u00faten', 'a non-English allergen statement')
  cr('gredients', 'an OCR word fragment')
  cr('crobial', 'an OCR word fragment')
  // ⚠️ AND THE NAMES THAT MUST SURVIVE. These are the top of run 1's list and
  // the whole reason to do this at all; a refusal test that eats them is worse
  // than no refusal test.
  cr('folic acid', null)
  cr('riboflavin', null)
  cr('niacin', null)
  cr('thiamine mononitrate', null)
  cr('wheat flour', null)
  cr('malted barley flour', null)
  cr('reduced iron', null)
  cr('salt', null)
  cr('sugar', null)
  cr('water', null)
  cr('cheese cultures', null)
  cr('soy lecithin', null)
  // ⚠️ AND THREE THAT LOOK LIKE THEY SHOULD TRIP AND MUST NOT. A real
  // ingredient can contain a letter sequence a fragment test matches, and a
  // real ingredient can be named after a component.
  cr('plantains', null)
  cr('curtains', null)
  cr('ice cream cone', null)
  console.log(bad === 0 ? '\nall cases pass' : `\n${bad} FAILURES`)
  if (bad > 0) process.exitCode = 1
}

async function main() {
  log(`log: ${LOG_FILE}`)
  log('READ-ONLY. This probe has no --live and writes nothing.\n')

  const rows = await slowQuery(prisma.$queryRaw<Row[]>`
    SELECT p.id,
           p.name,
           p."ingredientDisclosureStatus"            AS disclosure,
           (p."ingredientCheckedAt" IS NOT NULL)     AS "everChecked",
           p."ingredientsTextLang"                   AS lang,
           length(p."ingredientsTextRaw")            AS "rawLen",
           p."ingredientsTextRaw"                    AS raw
    FROM "Product" p
    WHERE p."publicationStatus" = 'published'
      AND p."ingredientDisclosureStatus" IN ('unchecked', 'disclosed')
      AND p."ingredientsTextRaw" IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM "ProductIngredient" pi WHERE pi."productId" = p.id
      )
    ORDER BY p.id
  `)

  const unchecked = rows.filter((r) => r.disclosure === 'unchecked').length
  const disclosed = rows.filter((r) => r.disclosure === 'disclosed').length
  log(`  ${rows.length} published products with raw text and 0 ingredients`)
  log(`    unchecked : ${unchecked}`)
  log(`    disclosed : ${disclosed}`)
  if (unchecked !== EXPECT_UNCHECKED || disclosed !== EXPECT_DISCLOSED) {
    log(`!! DRIFT - expected ${EXPECT_UNCHECKED} unchecked and ${EXPECT_DISCLOSED}`)
    log(`   disclosed (both include rows with no raw text, so these are`)
    log(`   upper bounds). The corpus moved; figures below are new.`)
  }

  const buckets = new Map<string, number>()
  const namesByFreq = new Map<string, number>()
  const refusalsByReason = new Map<string, number>()
  const refusedNames = new Map<string, number>()
  let llmRefusalRows = 0
  let llmShown = 0
  let cleanProducts = 0
  let cleanNames = 0
  let foreignProducts = 0
  const langs = new Map<string, number>()
  const neverChecked = { yes: 0, no: 0 }
  let totalNames = 0
  let zeroNames = 0
  let zeroShown = 0
  const disclosedRows: Row[] = []
  // ⚠️ SEPARATE SAMPLES FOR SEPARATE QUESTIONS. One sample of "interesting
  // rows" would be chosen by whichever branch matched first and would report
  // precedence, not cause (r29).
  let richShown = 0

  for (const r of rows) {
    if (r.disclosure === 'disclosed') disclosedRows.push(r)
    langs.set(r.lang ?? '(null)', (langs.get(r.lang ?? '(null)') ?? 0) + 1)
    if (r.everChecked) neverChecked.no++
    else neverChecked.yes++

    if (LLM_REFUSAL.test(r.raw)) {
      llmRefusalRows++
      if (llmShown < 12) {
        llmShown++
        log(`AI-TEXT ${r.id}  ${(r.name ?? '?').slice(0, 40)}  (raw ${r.rawLen})`)
        log(`        ${r.raw.replace(/\s+/g, ' ').slice(0, 140)}`)
      }
    }
    if ((r.lang ?? 'en') !== 'en') foreignProducts++

    const names = parseIngredientsText(r.raw).map((p) => p.name)
    let refusedHere = 0
    for (const n of names) {
      const why = classifyRefusal(n)
      if (why !== null) {
        refusedHere++
        refusalsByReason.set(why, (refusalsByReason.get(why) ?? 0) + 1)
        refusedNames.set(n, (refusedNames.get(n) ?? 0) + 1)
      }
    }
    // ⚠️ A PRODUCT IS ONLY "CLEAN" IF NOTHING IT PRODUCES IS REFUSED AND IT IS
    // ENGLISH. Counting refused NAMES and clean PRODUCTS as one number would
    // report precedence, not cause (r29) — one bad name in thirty is a
    // different situation from thirty bad names.
    if (refusedHere === 0 && names.length > 0 && (r.lang ?? 'en') === 'en') {
      cleanProducts++
      cleanNames += names.length
    }
    totalNames += names.length
    const b = bucketOf(names.length)
    buckets.set(b, (buckets.get(b) ?? 0) + 1)
    for (const n of names) namesByFreq.set(n, (namesByFreq.get(n) ?? 0) + 1)

    if (names.length === 0) {
      zeroNames++
      if (zeroShown < 25) {
        zeroShown++
        log(`ZERO  ${r.id}  ${(r.name ?? '?').slice(0, 44)}  (raw ${r.rawLen})`)
        log(`      ${r.raw.replace(/\s+/g, ' ').slice(0, 150)}`)
      }
    } else if (names.length >= 10 && richShown < 20) {
      richShown++
      log(`RICH  ${r.id}  ${(r.name ?? '?').slice(0, 44)}  -> ${names.length} names`)
      log(`      ${names.slice(0, 12).join(', ')}`)
    }
  }

  log('\n--- SUMMARY ---')
  log(`products                            : ${rows.length}`)
  log(`names the parser would produce      : ${totalNames}`)
  log(`products the parser finds nothing in: ${zeroNames}`)
  log(`ingredientCheckedAt is NULL         : ${neverChecked.yes}`)
  log(`ingredientCheckedAt is SET          : ${neverChecked.no}   <- checked, and still empty`)

  log('\nby how many names a re-parse would recover:')
  for (const b of ['0 names - the parser genuinely finds nothing', '1-2 names', '3-5 names',
                   '6-10 names', '11-25 names', '26+ names']) {
    if (buckets.has(b)) log(`  ${String(buckets.get(b)).padStart(6)}  ${b}`)
  }

  log('\n⚠️ WHAT AN UNGUARDED ADD WOULD ALSO WRITE:')
  if (refusalsByReason.size === 0) {
    log('  nothing — no name tripped a refusal test')
  } else {
    for (const [why, c] of [...refusalsByReason.entries()].sort((a, b) => b[1] - a[1])) {
      log(`  ${String(c).padStart(6)}  ${why}`)
    }
    log('\n  the refused names themselves (top 25):')
    for (const [n, c] of [...refusedNames.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25)) {
      log(`  ${String(c).padStart(6)}  ${n}`)
    }
  }
  log(`\nraw text that is AI OUTPUT, not label data : ${llmRefusalRows} products`)
  log('\n⚠️ THE SUB-COHORT THAT IS ACTUALLY SAFE TO ADD:')
  log(`  products, English, >=1 name, nothing refused : ${cleanProducts}`)
  log(`  names they would add                         : ${cleanNames}`)
  log(`  non-English products in the cohort           : ${foreignProducts}`)
  log('  ⚠️ STILL A PROPOSAL, NOT A CLEARANCE. Read the top-40 name list above')
  log('  before any of it is written: a panel word, an address or a')
  log('  measurement in there means the parse is wrong (r41).')

  log('\nby ingredientsTextLang:')
  for (const [l, c] of [...langs.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12)) {
    log(`  ${String(c).padStart(6)}  ${l}`)
  }

  log('\nthe names a re-parse would add most often (top 40):')
  for (const [n, c] of [...namesByFreq.entries()].sort((a, b) => b[1] - a[1]).slice(0, 40)) {
    log(`  ${String(c).padStart(6)}  ${n}`)
  }

  log(`\nALL ${disclosedRows.length} ROWS MARKED 'disclosed' WITH NO INGREDIENTS.`)
  log(`'disclosed' is the page asserting the source disclosed its ingredients,`)
  log(`and r32's rule is that 'disclosed' is PERMISSION TO CLAIM ABSENCE. Every`)
  log(`one of these is that claim over an empty list, so read all of them.`)
  for (const r of disclosedRows) {
    const names = parseIngredientsText(r.raw).map((p) => p.name)
    log(`  ${r.id}  ${(r.name ?? '?').slice(0, 40)}  raw ${r.rawLen} -> ${names.length} names`)
    log(`      ${r.raw.replace(/\s+/g, ' ').slice(0, 130)}`)
  }

  log('')
  log('WHAT TO READ THIS FOR:')
  log('  1. The "0 names" bucket is the honest floor - raw text that is a')
  log('     nutrition panel, an address block or OCR wreckage. Those products')
  log('     are correctly empty and their status should become not_disclosed,')
  log('     not stay unchecked.')
  log('  2. Every name in the top-40 list must be something that belongs in an')
  log('     ingredient list. A panel word, an address or a measurement there')
  log('     means the parse is wrong and nothing should be written.')
  log('  3. ingredientCheckedAt SET with 0 ingredients is the sharper defect:')
  log('     something ran, decided, and wrote nothing.')
  log(`\nlog written to ${LOG_FILE}`)
}

// ⚠️ ENTRYPOINT GUARD. Importing from this file must not run it: an
// importer's argv decides DRY_RUN/--live, so an unguarded entrypoint lets an
// unrelated --live run fire this one too (found in
// merge-ingredient-spelling-variants.ts, 2026-12-14). Read-only today, but the
// guard costs nothing and the next edit may not be read-only.
const INVOKED_DIRECTLY = /probe-zero-ingredient-cohort/.test(process.argv[1] ?? '')
if (!INVOKED_DIRECTLY) {
  // Imported for its exported predicates. Run nothing.
} else if (process.argv.includes('--selftest')) {
  selftest()
} else {
  main()
    .catch((err) => {
      log(`FATAL: ${String(err)}`)
      log(String(err instanceof Error ? err.stack : err))
      process.exitCode = 1
    })
    .finally(() => prisma.$disconnect())
}
