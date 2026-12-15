// Give the published products that HAVE a source ingredient list and NO
// ingredients their ingredients.
//
// Measured 2026-12-10 by scripts/probe-zero-ingredient-cohort.ts:
//
//   1,741 published products with raw text and 0 ingredient links
//   9,096 names the parser would produce over them
//     400 products the parser finds nothing in
//      14 products where ingredientCheckedAt is SET and the list is empty
//
// "Cheese danish" carries 877 characters of "enriched flour (wheat flour,
// malted barley flour, niacin)" and shows a reader nothing.
//
// ⚠️ WHY THIS CAN BE INSERT-ONLY BY CONSTRUCTION, WHICH IS THE WHOLE REASON
// IT IS SAFE AT ALL. repair-allergen-statement-rows.ts documents a wholesale
// re-parse as a known-bad instrument: a dry run over 7,467 products proposed
// removing 13,830 links including real sugar (125), natural flavor (118),
// salt (117) and citric acid (86). THAT HAZARD LIVES ENTIRELY IN THE DIFF -
// in deleting a stored link because a fresh parse no longer produces it.
// Every product in this cohort has ZERO stored links, so there is nothing to
// diff and nothing to delete. This script contains no delete of any kind.
//
// ⚠️ AND INSERT-ONLY IS NOT THE SAME AS SAFE. Add-only means a script cannot
// DESTROY data; it says nothing about whether what it writes is right. The
// probe proved that an unguarded add of those 9,096 names would put 196 wrong
// ones on live pages. So there are five guards, and every one of them comes
// from a row in the probe's own output rather than from imagination:
//
//   137  a component heading, not a substance   crust (50), filling (23)
//    44  a dosage fused into the name           vitamin a800 ug (Centrum)
//    14  a non-English allergen statement       nao contem gluten
//     1  an OCR word fragment                   gredients, crobial
//     -  a product whose raw text is a PANEL     no declaration opener at all
//
// ⚠️ THE NON-ENGLISH ONE IS THE NEGATION CLASS AGAIN, NINTH INSTANCE. r39 and
// r41 built the statement separation in ENGLISH ONLY. The probe's Doce de
// Leite came back with `contem leite`, `contem lactose` and `nao contem
// gluten` AS INGREDIENTS - so a product declaring itself gluten-free would
// have reported as CONTAINING gluten. The cohort is therefore English only
// until that separation speaks another language; 66 products wait.
//
// ⚠️ AND NAMES ARE CANONICALISED THROUGH r43's FDA SPELLING TABLE BEFORE
// INSERT. findOrCreateIngredient runs normalizeIngredientName, which does NOT
// apply it. Without this the cohort writes 138 links to `thiamine
// mononitrate` - the spelling r43 RETIRED, having chosen `thiamin
// mononitrate` because "FDA spelling beats 5,301 extra links" - alongside 67
// to the canonical one, re-creating the exact duplicate pair that merge
// removed. A backfill must not undo a previous round.
//
//   npx tsx scripts/backfill-zero-ingredient-products.ts --live
//   npx tsx scripts/backfill-zero-ingredient-products.ts            (dry run)
//   npx tsx scripts/backfill-zero-ingredient-products.ts --limit 200
//   npx tsx scripts/backfill-zero-ingredient-products.ts --selftest
import 'dotenv/config'
import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient, Prisma } from '@prisma/client'
import * as fs from 'fs'
import * as path from 'path'
import { parseIngredientsText } from '@/lib/ingredientParsing'
import { findOrCreateIngredient } from '@/lib/ingredientStore'
// ⚠️ IMPORTED, NOT REIMPLEMENTED (r37, and r52 got caught doing it in a
// throwaway probe). fdaSpelling carries a CFR citation per substitution and
// seven of its eight must fire INSIDE words while exactly one must not.
import { fdaSpelling, punctuationKey } from './merge-ingredient-spelling-variants'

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

const DRY_RUN = !process.argv.includes('--live')
const limitArg = process.argv.indexOf('--limit')
const LIMIT = limitArg === -1 ? null : Number(process.argv[limitArg + 1])

// A TRIPWIRE FOR A RUNAWAY, NOT A FILTER (r42's lesson, and its cap moved
// 25 -> 120 only after all 191 refusals were READ). The largest real
// declaration the probe saw was 35 names; a multivitamin can legitimately
// run far past that, so the cap sits where only a parse that has swallowed
// something unrelated can reach it.
const MAX_ADDS_PER_PRODUCT = 120

// ⚠️ THE FIRST VALUE WAS 1675 AND FIRED !! DRIFT FOR NO REASON. That came
// from the probe, whose cohort is `disclosure IN ('unchecked','disclosed')`;
// this script filters on no disclosure status at all, so it also picks up 11
// products carrying some other status with raw text and no links — the same
// defect wearing a different label. SECOND TIME IN ONE DAY a tripwire was
// measured against a different population than the query selects (the probe's
// was the first). Measured on THIS predicate, 2026-12-10.
const EXPECT_COHORT = 1686

// ⚠️ THE CORROBORATION FLOOR, AND IT IS THE GUARD THE FIRST DRY RUN PROVED
// WAS MISSING.
//
// That run proposed 1,249 products and 8,000 links, and its top-40 name list
// was spotless — every entry a vitamin, a flour or a salt. The junk was all in
// the tail: of 2,631 distinct names, 1,983 appeared EXACTLY ONCE, and reading
// those showed fused strings ("apples and calcium ascorbate", "peanut
// cottonseed soy bean salt"), OCR wreckage ("potas gredient", "cheese duture",
// "carragreenan"), non-substances ("j kg", "alergico", "pudding mix") and
// Portuguese and Hungarian names in a cohort that asked for English.
//
// ⚠️ A TOP-40 FREQUENCY LIST CANNOT AUDIT A COHORT WHOSE ERRORS ARE ALL
// UNIQUE. r42's backfill was auditable that way because its additions were
// repeated colours and vitamins. Here each error occurs once and the aggregate
// stays clean while ~1,000 of 8,000 links are wrong.
//
// So the test is corroboration by the corpus, and the justification is what
// this script is FOR: it is not discovering ingredients, it is restoring links
// for lists that failed to parse. A name that hundreds of other products
// already declare is attested. A string that appears nowhere among the
// catalogue's existing links is far likelier to be OCR debris than a new food.
//
// ⚠️ IT IS A FLOOR ON EXISTING CATALOGUE LINKS, NOT ON OCCURRENCES IN THE
// PLAN. Those are completely different numbers and conflating them would throw
// away real rare ingredients: `durum wheat`, `oat milk` and `celery seed` each
// appear ONCE in the plan and are attested hundreds of times in the catalogue.
//
// ⚠️ AND IT CANNOT BE PICKED BEFORE IT IS MEASURED (r33: stop tuning and go
// read the survivors). A dry run with no --floor reports what every candidate
// threshold would keep and drop, and prints the names each one would newly
// admit, so the value is chosen from the rows. --live REQUIRES an explicit
// --floor; there is no default, because a default here is a guess that looks
// like a measurement.
const floorArg = process.argv.indexOf('--floor')
const FLOOR = floorArg === -1 ? null : Number(process.argv[floorArg + 1])
const FLOOR_LADDER = [1, 3, 5, 10, 25, 50, 100, 250]

fs.mkdirSync('./logs', { recursive: true })
const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const LOG_FILE = path.join('./logs', `backfill-zero-ingredient${DRY_RUN ? '-dryrun' : ''}-${stamp}.txt`)
const HOLD_FILE = path.join('./logs', `backfill-zero-ingredient-holds-${stamp}.tsv`)
function log(line: string) {
  console.log(line)
  fs.appendFileSync(LOG_FILE, line + '\n')
}
const CONSOLE_SAMPLE = 25
let shown = 0
function detail(line: string) {
  if (shown < CONSOLE_SAMPLE) console.log(line)
  fs.appendFileSync(LOG_FILE, line + '\n')
}

// ------------------------------------------------------------- the guards
// Each one is measured. See the header for what it caught and how often.

const COMPONENT_HEADING = new Set([
  'crust', 'filling', 'sauce', 'topping', 'coating', 'glaze', 'base', 'dough',
  'mix', 'pizza dough mix', 'cake mix', 'ice cream mix', 'ice cream', 'seasoning',
  'cajun seasoning', 'stabilizer', 'mezcla', 'each of the following', 'cookie',
  'batter', 'cream filling', 'icing', 'marinade', 'breading', 'cheese sauce',
])

const DOSAGE_FUSED = /\d+(?:[.,]\d+)?\s*(?:mg|mcg|μg|µg|g|kg|ml|l|kcal|kj|iu|%)\b/i

const FOREIGN_STATEMENT =
  // ⚠️ `peut contenir` WAS MISSING AND IS ATTESTED 20 TIMES — French "may
  // contain", already stored as an ingredient on 20 live products. A
  // corroboration floor can never catch a statement that is ALREADY in the
  // catalogue, which is why this list has to be right rather than backstopped.
  /^(?:n[aã]o\s+)?(?:cont[eé][mn]|contiene|contient|enth[aä]lt|bevat|zawiera|indeholder|innehåller|sis[aä]lt[aä][aä]|senza|sin|sans|ohne|zonder|bez|may\s+contain|pode\s+conter|puede\s+contener|peut\s+contenir|kan\s+bevatten|kann\s+enthalten)\b/i

const OCR_FRAGMENT = /^(?:gredients?|crobial|edients?|redients?|dients?|tains?|ains?)$/i

// ⚠️ A SINGLE INGREDIENT NAME NEVER CONTAINS A LIST DELIMITER, AND THE FIRST
// LADDER RUN IS WHERE THIS BECAME OBVIOUS. Of 3,279 distinct names in the
// plan, 1,527 were attested nowhere in the catalogue, and reading them showed
// a large share were not weak names at all — they were WHOLE SUB-LISTS stored
// as one name, because the splitter failed outright on that product:
//
//   "water, fish protein"
//   "sunflower seed, sea salt"
//   "iron ferric orthophosphate , niacin, thiamin"
//   "wheat flour, niacin, reduced iron, thiamin mononitrate"
//   "brown sugar, corn syrup, popcorn, sugar, water, coconut oil"
//   "peanuts. canola oil, cajun seasoning"
//   "steviol glycosides evitamins and minerals: potassium citrate"
//
// This needs no corroboration floor and no judgement: a comma, a semicolon or
// a colon inside a name is positive evidence the name is several names.
//
// ⚠️ A FULL-STOP RULE WAS WRITTEN HERE AND THEN DROPPED, AND THE REASON IS
// WORTH KEEPING. /[a-z]{2}\.\s+\S/ catches "peanuts. canola oil" — but it
// also catches `no. 5` and `vit. a`, which r41 and r42 BOTH turned on keeping
// whole, and `red no. 40` is a real FD&C declaration form. Narrowing it to a
// following letter saves `no. 5` and still eats `vit. a`; saving that needs an
// abbreviation allowlist. And it buys almost nothing: every full-stop case the
// ladder run actually produced ("peanuts. canola oil, cajun seasoning") also
// contains a comma and is caught below. A rule that needs an allowlist to
// avoid destroying real colour names, in exchange for no measured gain, is not
// worth having — r38: when a fix needs a third patch, the rule is wrong.
const LIST_DELIMITER_INSIDE = /[,;:]/

// ⚠️ JUNK THAT IS ALREADY ATTESTED, WHICH IS THE ONE THING A CORROBORATION
// FLOOR CANNOT CATCH. The floor asks "does the catalogue know this name?" and
// these are names the catalogue knows and should not. r49 documented the set
// as contaminated; the ladder run then showed exactly how it leaks:
//
//   colored with  249      so   49      size  49      pota  44
//   lactic         40      gar  19      wat    8      omg    8      unknown  8
//
// Every one clears a floor of 25 or 100 and every one is debris — a process
// phrase, a truncated word, or an OCR scrap. Without this list the backfill
// would take junk that is already on 49 product pages and put it on more,
// which is strictly worse than leaving the cohort empty.
//
// ⚠️ IT IS A CURATED LIST AND IT MUST STAY SHORT (r33's rule for
// CURATED_BRAND). Each entry earns its place by being read in a dry run, not
// by pattern. A name that is merely RARE belongs to the floor, not here.
export const ATTESTED_JUNK = new Set([
  // process phrases, not substances
  'colored with', 'fried in vegetable oil', 'coated with caramel color',
  'to stabilize color', 'added to stabilize color', 'used as a preservative',
  // truncated or OCR-scrambled words
  'so', 'pota', 'lactic', 'citric', 'gar', 'wat', 'ud', 'sall', 'omg',
  'unknown', 'isolate', 'carragreenan', 'calgium phosphate', 'cheese duture',
  'potas gredient', 'crobial enzyme', 'thaimine mononitrate',
  // packaging and label furniture
  'size', 'center', 'roll', 'can', 'net wt', 'j kg',
  // r49's measured junk rows, which this script must never propagate
  'love', 'chip', 'used', 'dip', 'food', 'pain', 'smile', 'smiles',
  'declaration', 'statement', 'warning',
  // ⚠️ ADDED AFTER r53 WROTE `boneless` TO A LIVE PAGE. Every entry below was
  // ALREADY MEASURED in the backlog or in r41's refusal census, and I wrote
  // the list above from the ladder output without checking either. Counts
  // measured 2026-12-14. CHECK THE BACKLOG FOR KNOWN JUNK BEFORE WRITING A
  // JUNK LIST — the work was done and I redid half of it badly.
  'boneless', 'skinless',                      // r37, adjectives: 151 + 4
  'quot',                                      // item 24, HTML entity: 456
  'citric', 'ferrous', 'isolate',              // truncated compounds: 83/20/24
  // r41's census — the ingredient table holds mailing addresses
  'chicago', 'frito-lay', 'dist', 'san antonio', 'plano', 'batavia', 'aldi',
  'info', 'il 60510', 'sold exclusively by', 'brought to you by',
  'kraft heinz foods company chicago', 'box 705 midtown station ny',
])

// ⚠️ AND WHAT IS DELIBERATELY *NOT* IN THAT LIST, because the first draft of
// this comment had them in it and that would have been wrong:
//
//   cheese sauce 289 · strawberry filling 101 · hard cooked egg 96
//   bbq sauce 82 · mashed potato 80 · raspberry filling 79 · soy crisp 217
//
// Those look like component headings and are not. A label reading
// "CHEESE SAUCE (water, cheddar cheese, ...)" declares cheese sauce AS an
// ingredient and then decomposes it — meaning #1 in
// claude/ingredient-parenthetical-classification.md — and r42's whole
// backfill exists to recover the children WITHOUT deleting the parent.
// Only the bare structural word is junk: `sauce`, `filling`, `base`,
// `coating`, `crust`. `nut` (218), `noodle` (230) and `eau` (95) are also
// left out: generic or non-English is not the same as junk, and refusing a
// real food is the error this list must not make.

export function refusalFor(name: string): string | null {
  if (ATTESTED_JUNK.has(name)) return 'a known junk name the floor cannot catch'
  if (LIST_DELIMITER_INSIDE.test(name)) return 'several names in one — the splitter failed'
  if (COMPONENT_HEADING.has(name)) return 'component heading, not a substance'
  if (DOSAGE_FUSED.test(name)) return 'a dosage is fused into the name'
  if (FOREIGN_STATEMENT.test(name)) return 'a non-English allergen statement'
  if (OCR_FRAGMENT.test(name)) return 'an OCR word fragment'
  return null
}

// ⚠️ THE PRODUCT-LEVEL GUARD, AND IT IS THE ONE THAT MATTERS MOST.
// The probe found products whose entire ingredientsTextRaw is a NUTRITION
// PANEL and which still yield plausible-looking names: Original Whipped
// Dressing is 588 characters of "total fat 3,5g 4% saturated fat 0,5g" and
// the parser returns TEN names from it. A vitamin or a mineral is both a
// panel word and a real ingredient, so no name-level test can separate them.
//
// The question that can be answered is whether the text is an ingredient
// DECLARATION at all. A declaration opener is positive evidence that it is;
// panel markers are positive evidence that it is not. With markers and no
// opener there is no basis for reading any of it as an ingredient list, so
// the whole product is held for a human rather than partly believed.
const DECLARATION_OPENER =
  /\b(?:ingredients?|ingredientes|made\s+(?:of|with|from)|prepared\s+with|contains)\b\s*:/i
const PANEL_MARKER =
  /(?:%\s*(?:daily\s+value|dv)\b|serving\s+size|servings?\s+per|amount\s+per\s+serving|total\s+fat|saturated\s+fat|trans\s+fat|calories\b|cholesterol|dietary\s+fiber|added\s+sugars)/i

export function panelShaped(raw: string): boolean {
  if (DECLARATION_OPENER.test(raw)) return false
  return PANEL_MARKER.test(raw)
}

type Row = {
  id: string
  name: string | null
  disclosure: string | null
  lang: string | null
  raw: string
}

// --------------------------------------------------------------- selftest
function selftest() {
  let bad = 0
  const ref = (name: string, want: string | null) => {
    const got = refusalFor(name)
    const ok = got === want
    if (!ok) bad++
    console.log(`${ok ? 'ok  ' : 'FAIL'} refuse ${JSON.stringify(name).slice(0, 38)} -> ${got ?? 'allowed'}`)
    if (!ok) console.log(`      want ${want ?? 'allowed'}`)
  }
  // Refused: every one is a name the probe actually produced.
  ref('crust', 'component heading, not a substance')
  ref('filling', 'component heading, not a substance')
  ref('pizza dough mix', 'component heading, not a substance')
  ref('each of the following', 'component heading, not a substance')
  ref('vitamin a800 μg', 'a dosage is fused into the name')
  ref('vitamin b1 1.7 mg', 'a dosage is fused into the name')
  ref('net wt 18oz -poids net 510g', 'a dosage is fused into the name')
  ref('contem leite', 'a non-English allergen statement')
  ref('nao contem gluten', 'a non-English allergen statement')
  ref('contiene derivados de leche y soja', 'a non-English allergen statement')
  ref('gredients', 'an OCR word fragment')
  ref('crobial', 'an OCR word fragment')
  // Allowed: the top of the probe's list, and the whole point of the round.
  for (const n of ['folic acid', 'riboflavin', 'niacin', 'thiamin mononitrate',
                   'wheat flour', 'malted barley flour', 'reduced iron', 'salt',
                   'sugar', 'water', 'cheese cultures', 'soy lecithin',
                   'enriched wheat flour', 'ferrous sulfate', 'milk chocolate']) {
    ref(n, null)
  }
  // ⚠️ AND THE NEAR MISSES. A real ingredient can contain a letter sequence a
  // fragment test matches, and a real ingredient can be named after a part.
  // ⚠️ THE SPLITTER-FAILURE RULE, and every refused case is a name the first
  // ladder run actually produced and would have written.
  ref('water, fish protein', 'several names in one — the splitter failed')
  ref('sunflower seed, sea salt', 'several names in one — the splitter failed')
  ref('iron ferric orthophosphate , niacin, thiamin', 'several names in one — the splitter failed')
  ref('brown sugar, corn syrup, popcorn, sugar, water, coconut oil', 'several names in one — the splitter failed')
  ref('steviol glycosides evitamins and minerals: potassium citrate', 'several names in one — the splitter failed')
  ref('peanuts. canola oil, cajun seasoning', 'several names in one — the splitter failed')
  // ⚠️ AND THE NAMES A FULL-STOP RULE WOULD HAVE DESTROYED, asserted here so
  // nobody adds that rule back without meeting them first.
  ref('red no. 40', null)
  ref('vit. a', null)
  ref('l. acidophilus', null)
  ref('tuber aestivum vitt.', null)
  ref('u.s.a.', null)
  // The French statement that a floor can never catch, since it is attested 20x.
  ref('peut contenir', 'a non-English allergen statement')
  ref('kan bevatten', 'a non-English allergen statement')
  // ⚠️ THE ATTESTED-JUNK LIST. These all clear a floor of 25 and must still go.
  ref('colored with', 'a known junk name the floor cannot catch')
  ref('so', 'a known junk name the floor cannot catch')
  ref('size', 'a known junk name the floor cannot catch')
  ref('pota', 'a known junk name the floor cannot catch')
  ref('love', 'a known junk name the floor cannot catch')
  ref('chip', 'a known junk name the floor cannot catch')
  // ⚠️ AND THE REAL FOODS THEY SIT NEXT TO. `pain` is French for bread and is
  // in the list because r49 measured it as a statement residue on 7 products —
  // but a compound naming it must survive, and so must every near neighbour of
  // a truncated entry.
  ref('pain de mie', null)
  ref('lactic acid', null)
  ref('citric acid', null)
  ref('garlic', null)
  ref('water', null)
  ref('rolled oats', null)
  ref('canola oil', null)
  ref('soy', null)
  ref('food starch', null)
  ref('plantains', null)
  ref('curtains', null)
  ref('ice cream cone', null)
  ref('sinigang mix', null)

  const ps = (raw: string, want: boolean, why: string) => {
    const got = panelShaped(raw)
    const ok = got === want
    if (!ok) bad++
    console.log(`${ok ? 'ok  ' : 'FAIL'} panel=${got} ${why}`)
  }
  // A panel with no declaration opener: hold the whole product.
  ps('ition cs amount/serving % daily value total fat 3,5g 4%', true, 'panel, no opener')
  ps('Nutrition F About 5 servings per contain Serving size 3/4 cup', true, 'panel, no opener')
  ps('vitamin d 0.1mcg 0% potassium 160mg 4%', false, 'no panel marker and no opener - not panel-shaped')
  // ⚠️ A DECLARATION THAT ALSO CARRIES PANEL TEXT IS NOT HELD. OCR routinely
  // runs the two together, and the opener is what settles it.
  ps('INGREDIENTS: wheat flour, sugar. Serving size 2 cookies. Total fat 3g', false, 'opener present')
  ps('MADE OF: corn syrup, sugar. 120 calories per serving', false, 'opener present')
  ps('enriched flour (wheat flour, niacin), sugar, salt.', false, 'plain declaration')

  // ⚠️ AND THE CANONICALISATION, because without it this script undoes r43.
  const sp = (from: string, to: string) => {
    const got = fdaSpelling(from)
    const ok = got === to
    if (!ok) bad++
    console.log(`${ok ? 'ok  ' : 'FAIL'} spelling ${from} -> ${got}`)
    if (!ok) console.log(`      want ${to}`)
  }
  const pk = (from: string, to: string) => {
    const got = punctuationKey(from)
    const ok = got === to
    if (!ok) bad++
    console.log(`${ok ? 'ok  ' : 'FAIL'} punctKey ${from} -> ${got}`)
    if (!ok) console.log(`      want ${to}`)
  }
  pk('beta-carotene', 'beta carotene')
  pk('beta carotene', 'beta carotene')
  sp('thiamine mononitrate', 'thiamin mononitrate')
  sp('thiamin mononitrate', 'thiamin mononitrate')
  sp('riboflavin', 'riboflavin')
  sp('folic acid', 'folic acid')

  console.log(bad === 0 ? '\nall cases pass' : `\n${bad} FAILURES`)
  if (bad > 0) process.exitCode = 1
}

async function main() {
  log(`log  : ${LOG_FILE}`)
  log(`holds: ${HOLD_FILE}`)
  log(DRY_RUN ? 'DRY RUN — nothing will be written. Re-run with --live.' : 'LIVE RUN')
  log('INSERTS ONLY. This script contains no delete of any kind.')
  log(FLOOR === null ? 'NO --floor: reporting only.' : `--floor ${FLOOR}`)
  if (!DRY_RUN && FLOOR === null) {
    log('')
    log('REFUSED: --live requires an explicit --floor. The first dry run showed')
    log('that ~1,000 of 8,000 links with no floor are OCR debris, fused strings')
    log('and non-English names. Run without --live to see the ladder.')
    process.exitCode = 1
    return
  }
  log('')

  const candidates = await slowQuery(prisma.$queryRaw<Row[]>`
    SELECT p.id,
           p.name,
           p."ingredientDisclosureStatus" AS disclosure,
           p."ingredientsTextLang"        AS lang,
           p."ingredientsTextRaw"         AS raw
    FROM "Product" p
    WHERE p."publicationStatus" = 'published'
      AND p."ingredientsTextRaw" IS NOT NULL
      AND (p."ingredientsTextLang" = 'en' OR p."ingredientsTextLang" IS NULL)
      AND NOT EXISTS (
        SELECT 1 FROM "ProductIngredient" pi WHERE pi."productId" = p.id
      )
    ORDER BY p.id
  `)
  log(`  ${candidates.length} published English products with raw text and 0 ingredients`)
  if (candidates.length !== EXPECT_COHORT) {
    log(`!! DRIFT — expected ${EXPECT_COHORT}, measured 2026-12-10 on the same`)
    log(`   predicate. The corpus moved; every figure below is new.`)
  }

  const slice = LIMIT === null ? candidates : candidates.slice(0, LIMIT)
  if (LIMIT !== null) log(`  --limit ${LIMIT}: processing the first ${slice.length}`)

  // ⚠️ ONE QUERY FOR THE WHOLE PLAN, NOT ONE PER NAME. r42's lesson: ~56,000
  // per-link upserts is the shape that caused the r24 outage. This asks the
  // catalogue once for how well-attested every name in the plan already is.
  async function attestationFor(names: string[]): Promise<Map<string, number>> {
    const out = new Map<string, number>()
    const CHUNK = 2000
    for (let i = 0; i < names.length; i += CHUNK) {
      const slice = names.slice(i, i + CHUNK)
      const rows = await slowQuery(prisma.$queryRaw<{ name: string; links: bigint }[]>`
        SELECT i.name, count(pi."productId") AS links
        FROM "Ingredient" i
        LEFT JOIN "ProductIngredient" pi ON pi."ingredientId" = i.id
        WHERE i.name = ANY(${slice})
        GROUP BY i.name
      `)
      for (const r of rows) out.set(r.name, Number(r.links))
    }
    return out
  }

  let repaired = 0
  let linksAdded = 0
  let heldPanel = 0
  let heldNoNames = 0
  let heldAllRefused = 0
  let refusedOverCap = 0
  let canonicalised = 0
  let punctuationRescued = 0
  const refusalsByReason = new Map<string, number>()
  const addedByName = new Map<string, number>()
  const holdRows: string[] = ['reason\tproduct_id\tproduct_name\tnames_found\traw_head']
  // ⚠️ PHASE 1 IS READ-ONLY AND BUILDS THE WHOLE PLAN BEFORE ANYTHING IS
  // WRITTEN. The corroboration floor needs catalogue-wide attestation for every
  // name in the plan, which cannot be known until the plan is complete, so the
  // write cannot live in the parsing loop. Splitting it also means a --live run
  // reports the same ladder a dry run does before it writes a single row.
  type PlanItem = {
    name: string
    isOrganicSourced: boolean
    listPosition: number | null
    isTrace: boolean
    concentrationNote: string | null
  }
  const plan: { row: Row; items: PlanItem[] }[] = []
  const BATCH = 400

  const ingredientIdCache = new Map<string, string | null>()
  async function resolveIngredientId(name: string): Promise<string | null> {
    const hit = ingredientIdCache.get(name)
    if (hit !== undefined) return hit
    const ingredient = await findOrCreateIngredient(prisma, name)
    const id = ingredient ? ingredient.id : null
    ingredientIdCache.set(name, id)
    return id
  }

  for (let i = 0; i < slice.length; i += BATCH) {
    const batch = slice.slice(i, i + BATCH)
    for (const row of batch) {
      try {
        const head = row.raw.replace(/\s+/g, ' ').slice(0, 120)

        if (panelShaped(row.raw)) {
          heldPanel++
          holdRows.push(`panel text, no declaration opener\t${row.id}\t${row.name ?? ''}\t\t${head}`)
          continue
        }

        const parsed = parseIngredientsText(row.raw)
        if (parsed.length === 0) {
          heldNoNames++
          holdRows.push(`parser finds nothing\t${row.id}\t${row.name ?? ''}\t0\t${head}`)
          continue
        }

        const toAdd = []
        for (const p of parsed) {
          const why = refusalFor(p.name)
          if (why !== null) {
            refusalsByReason.set(why, (refusalsByReason.get(why) ?? 0) + 1)
            continue
          }
          // ⚠️ CANONICALISE HERE, NOT AT MATCH TIME. The parser's name is what
          // the label says; the stored name is what r43 decided it is called.
          const canonical = fdaSpelling(p.name)
          if (canonical !== p.name) canonicalised++
          toAdd.push({ ...p, name: canonical })
        }

        if (toAdd.length === 0) {
          // ⚠️ ITS OWN COUNTER. A product where every name was refused is not
          // the same as one the parser found nothing in, and folding them
          // together would report precedence rather than cause (r29).
          heldAllRefused++
          holdRows.push(`every name refused\t${row.id}\t${row.name ?? ''}\t${parsed.length}\t${head}`)
          continue
        }
        if (toAdd.length > MAX_ADDS_PER_PRODUCT) {
          refusedOverCap++
          holdRows.push(`over the ${MAX_ADDS_PER_PRODUCT} cap\t${row.id}\t${row.name ?? ''}\t${toAdd.length}\t${head}`)
          continue
        }

        plan.push({ row, items: toAdd })
        // ⚠️ NO PER-PRODUCT LINE HERE. It used to print
        // `ADDED <id> <name> +7` with the names at THIS point — before the
        // corroboration floor had run — so a live log said ADDED for names
        // the floor then refused. Doce de Leite printed seven and wrote zero.
        // The summary was right and the detail lines were a lie, which in a
        // project whose rule is "the dry run tally IS the audit" is the kind
        // of line that gets believed six rounds later. It now prints in phase
        // 2, after the floor, where it can only report what was written.
        for (const p of toAdd) addedByName.set(p.name, (addedByName.get(p.name) ?? 0) + 1)
        linksAdded += toAdd.length
        repaired++

      } catch (err) {
        log(`ERROR ${row.id}: ${String(err)}`)
        log(String(err instanceof Error ? err.stack : err))
      }
    }

    if ((i + BATCH) % 2000 === 0) {
      log(`  ... ${Math.min(i + BATCH, slice.length)}/${slice.length}`)
    }
  }

  fs.writeFileSync(HOLD_FILE, holdRows.join('\n') + '\n')

  log('\n--- SUMMARY ---')
  log(`products in cohort                      : ${slice.length}`)
  log(`held: raw text is a panel, no opener    : ${heldPanel}`)
  log(`held: parser finds nothing              : ${heldNoNames}`)
  log(`held: every name refused                : ${heldAllRefused}`)
  log(`held: over the ${MAX_ADDS_PER_PRODUCT} cap                   : ${refusedOverCap}`)
  log(`products in the PLAN, before the floor  : ${repaired}`)
  log(`names in the PLAN, before the floor     : ${linksAdded}`)
  log(`  ⚠️ those two are the plan, NOT the result. The floor runs after them`)
  log(`     and the written figures are under WITH THE FLOOR APPLIED below.`)
  log(`names canonicalised by the FDA table    : ${canonicalised}`)
  log(`holds written to ${HOLD_FILE}`)

  log('\nnames refused, by reason:')
  if (refusalsByReason.size === 0) log('  none')
  for (const [why, c] of [...refusalsByReason.entries()].sort((a, b) => b[1] - a[1])) {
    log(`  ${String(c).padStart(6)}  ${why}`)
  }

  log('\nlinks added, by ingredient (top 40):')
  for (const [n, c] of [...addedByName.entries()].sort((a, b) => b[1] - a[1]).slice(0, 40)) {
    log(`  ${String(c).padStart(6)}  ${n}`)
  }

  // ---------------------------------------------------- the corroboration pass
  const distinct = [...new Set(plan.flatMap((p) => p.items.map((it) => it.name)))]
  // ⚠️ ASK ABOUT THE PUNCTUATION VARIANT TOO, OR THE FLOOR DROPS REAL FOOD
  // OVER A HYPHEN. `beta-carotene` is attested NOWHERE because the catalogue
  // holds `beta carotene`, and r43 already decided those are one ingredient —
  // punctuationKey is its own rule, exported, with selftests. A name is
  // credited with its variant's attestation, and the variant is only consulted
  // when the name itself is unknown, so this can only ADMIT, never refuse.
  const variants = new Map<string, string>()
  for (const n of distinct) {
    const key = punctuationKey(n)
    if (key !== n) variants.set(n, key)
  }
  const attested = await attestationFor([...distinct, ...new Set(variants.values())])
  for (const [n, key] of variants) {
    if (!attested.has(n) && attested.has(key)) {
      attested.set(n, attested.get(key) ?? 0)
      punctuationRescued++
    }
  }
  log(`\nnames credited via a punctuation variant (r43's key) : ${punctuationRescued}`)
  log(`\n--- CORROBORATION ---`)
  log(`distinct names in the plan : ${distinct.length}`)
  const unknown = distinct.filter((n) => !attested.has(n))
  log(`names the catalogue has never seen at all : ${unknown.length}`)
  log('\nwhat each floor would keep, if --floor were set to it:')
  log('  floor   names kept   names dropped   links kept   products kept')
  for (const f of FLOOR_LADDER) {
    const keep = new Set(distinct.filter((n) => (attested.get(n) ?? 0) >= f))
    let links = 0
    let prods = 0
    for (const p of plan) {
      const k = p.items.filter((it) => keep.has(it.name)).length
      links += k
      if (k > 0) prods++
    }
    log(`  ${String(f).padStart(5)}   ${String(keep.size).padStart(10)}   ` +
        `${String(distinct.length - keep.size).padStart(13)}   ` +
        `${String(links).padStart(10)}   ${String(prods).padStart(13)}`)
  }
  // ⚠️ AND THE ROWS, BECAUSE THE LADDER IS A COUNT AND A COUNT IS NOT AN AUDIT.
  // These are the names each step DOWN newly admits — the ones whose fate the
  // choice between two adjacent floors actually decides.
  for (let li = FLOOR_LADDER.length - 1; li > 0; li--) {
    const hi = FLOOR_LADDER[li]
    const lo = FLOOR_LADDER[li - 1]
    const band = distinct
      .filter((n) => (attested.get(n) ?? 0) >= lo && (attested.get(n) ?? 0) < hi)
      .sort((a, b) => (attested.get(b) ?? 0) - (attested.get(a) ?? 0))
    if (band.length === 0) continue
    log(`\n  names attested ${lo}-${hi - 1} times — admitted by floor ${lo}, refused by ${hi} (${band.length}):`)
    for (const n of band.slice(0, 40)) log(`    ${String(attested.get(n) ?? 0).padStart(5)}  ${n}`)
    if (band.length > 40) log(`    ... and ${band.length - 40} more`)
  }
  const never = unknown.slice(0, 60)
  if (never.length > 0) {
    log(`\n  NEVER ATTESTED — no existing link anywhere (${unknown.length}, showing ${never.length}):`)
    for (const n of never) log(`    ${n}`)
  }
  if (FLOOR === null) {
    log('\n⚠️ NO --floor GIVEN, SO NOTHING WAS WRITTEN AND NOTHING WOULD BE.')
    log('Read the bands above, pick the floor from the rows, and pass it')
    log('explicitly. --live without --floor is refused.')
  } else {
    const keep = new Set(distinct.filter((n) => (attested.get(n) ?? 0) >= FLOOR))
    let floored = 0
    let flooredProducts = 0
    let wroteLinks = 0
    let wroteProducts = 0
    const WBATCH = 400
    for (let i = 0; i < plan.length; i += WBATCH) {
      const pendingRows: {
        productId: string
        ingredientId: string
        isOrganicSourced: boolean
        listPosition: number | null
        isTrace: boolean
        concentrationNote: string | null
      }[] = []
      for (const p of plan.slice(i, i + WBATCH)) {
        const kept = p.items.filter((it) => keep.has(it.name))
        floored += p.items.length - kept.length
        if (kept.length === 0) {
          flooredProducts++
          holdRows.push(
            `every name below the floor of ${FLOOR}\t${p.row.id}\t${p.row.name ?? ''}` +
            `\t${p.items.length}\t${p.items.map((it) => it.name).join(' | ').slice(0, 160)}`,
          )
          continue
        }
        wroteProducts++
        wroteLinks += kept.length
        shown++
        detail(`${DRY_RUN ? 'WOULD' : 'ADDED'} ${p.row.id}  ${(p.row.name ?? '?').slice(0, 44)}  +${kept.length}`)
        detail(`        ${kept.slice(0, 14).map((it) => it.name).join(', ')}`)
        if (kept.length < p.items.length) {
          detail(`        (floor refused ${p.items.length - kept.length}: ` +
                 `${p.items.filter((it) => !keep.has(it.name)).slice(0, 8).map((it) => it.name).join(', ')})`)
        }
        if (DRY_RUN) continue
        for (const it of kept) {
          const ingredientId = await resolveIngredientId(it.name)
          if (ingredientId === null) continue
          pendingRows.push({
            productId: p.row.id,
            ingredientId,
            isOrganicSourced: it.isOrganicSourced,
            listPosition: it.listPosition,
            isTrace: it.isTrace,
            concentrationNote: it.concentrationNote,
          })
        }
      }
      // skipDuplicates: a collision is a no-op, never an error and never an
      // overwrite, which also makes this script RESUMABLE after an interruption.
      if (pendingRows.length > 0) {
        try {
          await prisma.productIngredient.createMany({ data: pendingRows, skipDuplicates: true })
        } catch (err) {
          log(`ERROR insert for batch at ${i} (${pendingRows.length} rows): ${String(err)}`)
          log(String(err instanceof Error ? err.stack : err))
        }
      }
    }
    log(`\n--- WITH THE FLOOR OF ${FLOOR} APPLIED ---`)
    log(`names refused by the floor            : ${floored}`)
    log(`products left with nothing by the floor: ${flooredProducts}`)
    log(`${DRY_RUN ? 'products that would be repaired       ' : 'products repaired                     '}: ${wroteProducts}`)
    log(`${DRY_RUN ? 'links that would be written           ' : 'links written                         '}: ${wroteLinks}`)
    fs.writeFileSync(HOLD_FILE, holdRows.join('\n') + '\n')
  }

  log('')
  log('EVERY NAME ABOVE MUST BE SOMETHING THAT BELONGS IN AN INGREDIENT LIST.')
  log('A panel word, a measurement, an address or a component heading there')
  log('means a guard is wrong and nothing should be written until that is')
  log('understood. The dry run tally IS the audit; its total is not (r39).')
  log(`\nlog written to ${LOG_FILE}`)
}

// ⚠️ GUARDED ENTRYPOINT. This script WRITES and it EXPORTS functions, which
// is the combination that made merge-ingredient-spelling-variants.ts a
// live-write hazard the moment r53 imported one of its rules: an unguarded
// `if (--selftest) {...} else { main() }` runs main() ON IMPORT, and DRY_RUN
// is read from the IMPORTER's argv, so an importer passing --live ran that
// script live. Nothing imports this file today. The guard is here so that
// whatever imports it tomorrow cannot fire it. (r44 wrote this rule for the
// --selftest half; the else half is the one that writes.)
const INVOKED_DIRECTLY = /backfill-zero-ingredient-products/.test(process.argv[1] ?? '')

if (!INVOKED_DIRECTLY) {
  // Imported for its exported helpers. Run nothing.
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
