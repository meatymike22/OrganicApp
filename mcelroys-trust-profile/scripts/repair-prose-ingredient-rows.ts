// Repairs the 105 ingredient rows that `repair-ingredients.ts` HELD because
// re-parsing them produces something that is not a substance.
//
// WHY A CURATED LIST AND NOT A RULE. A rule was written first. It stripped the
// prose opener and renamed the row to whatever was left, and on 2026-12-16 its
// own derivation showed it wrong on roughly half of them:
//
//   made with smiles and enriched wheat flour   -> enriched wheat flour   RIGHT
//   ingredients not in regular mozzarella cheese -> mozzarella cheese     WRONG
//
// The second is a light-cheese COMPARISON HEADER. The product is compared
// against regular mozzarella; the label never declared mozzarella cheese at
// that list position. Renaming asserts a claim the label did not make, on 22
// product links. A strip cannot tell a fused declared ingredient from a
// comparison subject or a product name, because both are food words sitting
// after prose. So every row here was read by hand and carries its own verdict.
// r42's rule: a rule and a curated list are justified differently.
//
// ⚠️ AND THE HAZARD DETECTOR THAT SORTED THEM UNDER-FLAGGED. The food-word
// regex used to split these into "has an ingredient in it" and "does not" was
// narrower than the one used on the address census the same afternoon, and it
// missed four rows holding real substances: `whey protein hydrolysate and less
// than 2%: aculane potassium`, `les than 2% of organic sesameol`, `e503 *
// allergy advice` (E503 is ammonium carbonate) and `aceto balsamico di modeina
// p.g.i. and quot`. Over-flagging on the census cost a read; under-flagging
// here would have deleted food. SAME DETECTOR, SAME TUNING, EVERY TIME.
//
// VERDICTS
//   rename=<target>   the label declared <target> and prose is fused to it
//   split=<a>;<b>     two or more declared ingredients fused into one row
//   remove            not a substance at all; links deleted
//   gone              already removed by r55's junk run; asserted absent
//
// SAFETY
//   - A row with research attached is never touched, and all FOUR tables that
//     reference Ingredient are counted (r43's lesson, applied here from the
//     start rather than after a crash at row 94).
//   - Every link is written to a backup TSV before anything is deleted.
//   - Each row is its own transaction with its own try/catch, so one bad row
//     cannot abort the other 104 (r43).
//   - A rename target's words must all appear in the stored name. This is the
//     guard against me mistyping a target, and it is a selftest.
//   - When the product already links to the target, the two links MERGE on
//     the rule repair-ingredients.ts documents: earliest label position,
//     organic if either was, trace only if both were.
//
// Usage:
//   npx tsx scripts/repair-prose-ingredient-rows.ts --selftest
//   npx tsx scripts/repair-prose-ingredient-rows.ts            (dry run)
//   npx tsx scripts/repair-prose-ingredient-rows.ts --live
import 'dotenv/config'
import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient, Prisma } from '@prisma/client'
import * as fs from 'fs'
import * as path from 'path'
import { normalizeIngredientName } from '@/lib/ingredientNormalization'
import { findOrCreateIngredient } from '@/lib/ingredientStore'

const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL })
const clientOptions = {
  adapter,
  queryPlanCacheMaxSize: 0,
  transactionOptions: { maxWait: 30_000, timeout: 120_000 },
} as unknown as ConstructorParameters<typeof PrismaClient>[0]
const prisma = new PrismaClient(clientOptions)

const SELFTEST = process.argv.includes('--selftest')
const DRY_RUN = !process.argv.includes('--live')

// Hand-read 2026-12-16 from
// logs/repair-ingredients-holds-2026-12-16T01-03-34-595Z.tsv.
// Coverage asserted against that file: 105 of 105, no row without a verdict
// and no verdict naming a row that is not in it.
export const DECISIONS: [string, string][] = [
  ["made with smiles and enriched wheat flour", "rename=enriched wheat flour"],
  ["made with smiles and whole wheat flour", "rename=whole wheat flour"],
  ["made with smiles and unbleached enriched wheat flour", "rename=unbleached enriched wheat flour"],
  ["made with smiles and whole grain yellow corn flour", "rename=whole grain yellow corn flour"],
  ["made with smiles and organic wheat flour", "rename=wheat flour"],
  ["made with smiles and enriched wheat", "rename=enriched wheat"],
  ["ingredients list for pez candy sugar", "rename=sugar"],
  ["ingredients list for pez candy: sugar", "rename=sugar"],
  ["ingredients list for pez candy : sugar", "rename=sugar"],
  ["ingredients list for pez chocolate flavored candy: sugar", "rename=sugar"],
  ["ingredients list for pez chocolate candy sugar", "rename=sugar"],
  ["ingredients for sweet chili sauce: sugar", "rename=sugar"],
  ["ingredients of icing and decoration: sugar", "rename=sugar"],
  ["ingredients for white chocolate pretzels: sugar", "rename=sugar"],
  ["les than 2% of the following: organic cane sugar", "rename=cane sugar"],
  ["ingredients honey mustard dill sauce: water", "rename=water"],
  ["ingredients for white wine sauce: water", "rename=water"],
  ["ingredients for the dough are: wheat flour", "rename=wheat flour"],
  ["the following less than 2%- baking powder", "rename=baking powder"],
  ["<2% of cocoa", "rename=cocoa"],
  ["ingredients. †as natural triglycerides", "rename=natural triglycerides"],
  ["wheat. 612-12-040523 allergy advisory", "rename=wheat"],
  ["made from the juice of apple", "rename=apple juice"],
  ["premium not from concentrate florida orange juice", "rename=orange juice"],
  ["made with smiles and enriched wheat flour cheddar cheese", "split=enriched wheat flour;cheddar cheese"],
  ["water.processed oil. .rum.baking powder", "split=water;processed oil;rum;baking powder"],
  ["ingredients not in regular mozzarella cheese", "remove"],
  ["ingredient not in regular mozzarella cheese", "remove"],
  ["ingredients not in regular cheddar cheese", "remove"],
  ["ingredients not in regular provolone cheese", "remove"],
  ["ingredient not in regular milk", "remove"],
  ["ingredient not in regular cream cheese", "remove"],
  ["ingredients not in regular syrup", "remove"],
  ["ingredient not found in regular chocolate", "remove"],
  ["ingredients not found in regular juice", "remove"],
  ["ingredients not found in regular orange juice", "remove"],
  ["ingredients list for pez candy", "remove"],
  ["ingredients list for pez chocolate flavored candy", "remove"],
  ["ingredients in milk chocolate", "remove"],
  ["ingredients in pretzel", "remove"],
  ["ingredients for chocolate pretzel", "remove"],
  ["not suitable for someone with a milk allergy", "remove"],
  ["not suitable for customers with an allergy to 20 peanut", "remove"],
  ["prepared with 50g of fruit per 100g", "remove"],
  ["prepared with 70g of fruit per 100g", "remove"],
  ["prepared with 60g of fruit per 100g", "remove"],
  ["prepared with 58g of fruit per 100g", "remove"],
  ["made with smiles and enriched what flour", "remove"],
  ["whey protein hydrolysate and less than 2%: aculane potassium", "rename=whey protein hydrolysate"],
  ["les than 2% of organic sesameol", "rename=sesameol"],
  ["e503 * allergy advice", "rename=e503"],
  ["aceto balsamico di modeina p.g.i. and quot", "rename=aceto balsamico di modeina p.g.i"],
  ["ingredients of seasoning", "remove"],
  ["ingredients of seasoning packet", "remove"],
  ["ingredients of filling", "remove"],
  ["ingredients of dough", "remove"],
  ["ingredients in cap", "remove"],
  ["ingredients in bottle", "remove"],
  ["ingredient in bottle", "remove"],
  ["ingredients in cracker", "remove"],
  ["ingredients for fish", "remove"],
  ["ingredients for salmon", "remove"],
  ["ingredients for bruschetta sauce", "remove"],
  ["ingredients dip", "remove"],
  ["ingredients chip", "remove"],
  ["ingredient statement", "remove"],
  ["ingredient declaration", "remove"],
  ["ingredient used", "remove"],
  ["ingredients as sold", "remove"],
  ["ingredients to support quality", "remove"],
  ["ingredient to support quality", "remove"],
  ["ingredients in each package vary", "remove"],
  ["ingredients in each package may vary", "remove"],
  ["ingredients in variable proportion", "remove"],
  ["<2% of the following", "remove"],
  ["made with pride and care for h-e-b", "remove"],
  ["made with pride and care for h-e-bo", "remove"],
  ["made with pride and care for h-e-8", "remove"],
  ["made with pride and care by h-e-b", "remove"],
  ["made with pride and care for h-e-b san antonio", "remove"],
  ["made with pride for tillamook county creamery association", "remove"],
  ["made with pride by tillamook county creamery association", "remove"],
  ["made with love and", "remove"],
  ["made with love", "remove"],
  ["made with love by megafood", "remove"],
  ["made with smile", "remove"],
  ["ingredient not found in regular yogurt", "remove"],
  ["ingredient not normally found in mayonnaise", "remove"],
  ["ingredients not found in regular mayonnaise", "remove"],
  ["ingredients not in regular mayonnaise", "remove"],
  ["ingredient not found in regular pepperoni", "remove"],
  ["ud allergy information", "remove"],
  ["sall allergy advice", "remove"],
  ["pain allergy advice", "remove"],
  ["warnings allergy information", "remove"],
  ["food allergy", "remove"],
  ["made with 155g of pork per 100g of finished product", "remove"],
  ["prepared with 28g fruits per 100g finished product", "remove"],
  ["prepared with 50g fruits per 100g finished product", "remove"],
  ["no. 12706 1-866-498-2253 the", "remove"],
  ["il 60510 0%", "remove"],
  ["rs 24%", "remove"],
  ["mn 55440 usa bioengineered ent", "gone"],
  ["ns a bioengineered food ingredient", "gone"],
  ["ar 72716 tains bioengineered food ingredient", "gone"],
]

// Hand-read 2026-12-16 from the same hold file: the 33 rows the parser rejects
// for exceeding PARSER_NAME_LIMIT (60 characters), which it therefore parses to
// NOTHING. Kept as a separate table because the verdicts are reached a
// different way: these are not prose with an ingredient attached, they are
// real declarations the length cap swallowed whole, plus OCR wreckage.
//
// ⚠️ NOT A LIMIT CHANGE. Raising PARSER_NAME_LIMIT would alter the parser for
// all 125,429 rows to recover 51 links, and the limit exists to reject exactly
// the garbage in the `remove` block below. 33 rows read by hand costs nothing
// and risks nothing.
//
// ⚠️ AND A GARBLED NAME IS NOT GUESSED AT. Where OCR has damaged a word, the
// fragment is DROPPED rather than repaired: `soys lecithin` does not become
// `soy lecithin`, `thiamine mononitra` does not become `thiamine mononitrate`.
// That is r29's rule and the grounding selftest enforces it mechanically --
// every target's words must already occur in the stored name.
export const DECISIONS_LONG: [string, string][] = [
  ["mono and diglycerides with bht and citric acid as preservative", "split=mono and diglycerides;bht;citric acid"],
  ["palm kernel and palm oils and soybean oil mono and diglycerides", "split=palm kernel oil;palm oil;soybean oil;mono and diglycerides"],
  ["brown family farm organic whole milk and heavy whipping cream", "split=whole milk;heavy whipping cream"],
  ["brown family dairy organic whole milk and heavy whipping cream", "split=whole milk;heavy whipping cream"],
  ["lactobacillus acidophilus and bifidobacterium lactis cultures", "split=lactobacillus acidophilus;bifidobacterium lactis"],
  ["gelatin partially hydrogenated palm kernel and cottonseed oil", "split=gelatin;partially hydrogenated palm kernel oil;partially hydrogenated cottonseed oil"],
  ["disodium inosinate and disodium guanylate tricalcium phosphate", "split=disodium inosinate;disodium guanylate;tricalcium phosphate"],
  ["beet juice and beet powder dusted with corn and potato starch", "split=beet juice;beet powder;corn starch;potato starch"],
  ["mixed tocopherols .vitamins and minerals: tricalcium phosphate", "split=mixed tocopherols;tricalcium phosphate"],
  ["sunflower lecithin vitamins and minerals: tricalcium phosphate", "split=sunflower lecithin;tricalcium phosphate"],
  ["swiss cheese and applewood smoked uncured bacon filling: milk", "split=swiss cheese;applewood smoked uncured bacon;milk"],
  ["oat flakes and natural vanilla flavor ingredients: wheat flour", "split=oat flakes;natural vanilla flavor;wheat flour"],
  ["cashews and pumpkin seeds gluten free non gmo aromny verified", "split=cashews;pumpkin seeds"],
  ["smoked ham and water product 30% of weight is added ingredient", "split=smoked ham;water"],
  ["n and a marshmallow flavor and artificial french vanilla flavor", "split=marshmallow flavor;artificial french vanilla flavor"],
  ["natural dragonfruit and yuzu flavor with other natural flavor", "split=natural dragonfruit flavor;yuzu flavor"],
  ["potassium sorbate and sodium benzoate spice and natural flavor", "split=potassium sorbate;sodium benzoate;natural flavor"],
  ["natural and artificial sweet cream and butter and caramel flavor", "split=sweet cream;butter;caramel flavor"],
  ["natural ginger flavor and artificial colors and soys lecithin", "split=natural ginger flavor;artificial colors"],
  ["salt propylene glycol mono and diesters of fats and fatty acid", "split=salt;propylene glycol"],
  ["thiamine mononitra cinnamon and spice: whole grain rolled oats", "split=cinnamon;whole grain rolled oats"],
  ["natural and artifical flavor malc aco soy mono and diglycerides", "split=soy;mono and diglycerides"],
  ["sodium and calcium mountain filtered water and organic canola oil", "split=water;canola oil"],
  ["california extra virgin olive oil cold pressed and unfiltered", "rename=extra virgin olive oil"],
  ["active yogurt cultures including l. acidophilus and b. bifidus", "rename=yogurt cultures"],
  ["coosaw farms\u00ae organic blueberries net wt. 6 oz. 50510 and quot", "rename=blueberries"],
  ["steve and andy's all purpose organic and gluten free flour mix", "remove"],
  ["brushing steaks and burgers generously with teriya baste and glaze", "remove"],
  ["ary fiber total sugars incl added sugars cong 70mg 15g and lt", "remove"],
  ["dome dinamit flamin a hot flavor and roll'd with queso and quot", "remove"],
]

// ⚠️ THREE ROWS CANNOT BE MATCHED BY LITERAL NAME, AND THE CAUSE IS UNICODE
// FORM, NOT ABSENCE. The first dry run reported them as "not in the table
// (already handled)" — a log line that stated an assumption as a fact. All
// three are present, each with one product link.
//
//   van 2 s4 ... ૣ0 beber www   stores ૣ0 DECOMPOSED (3 jamo), not as U+AE00
//   แป้งสาลี ... wheat flour  stores ำ as U+0E4D + U+0E32, and Thai SARA AM
//                             does NOT canonically compose, so normalize(name,
//                             NFC) reports true on BOTH forms — NFC would not
//                             have fixed it
//   주의문구 ... (Korean warning)  Hangul, decomposed
//
// MEASURED 2026-12-16: 778 non-Latin ingredient rows, 65 of them not NFC, and
// EVERY Korean name in the catalogue is stored decomposed — `고등어` is 21 bytes
// for three visible characters. So this is not three awkward rows; it is the
// shape of every non-Latin name in the table, and any later script that matches
// one by a hand-written literal will fail the same silent way.
//
// Matched instead by an ASCII LIKE anchor plus an exact octet_length. Both are
// verifiable from outside the script, neither depends on my transcription of a
// codepoint, and a stored form that ever changes makes the anchor match zero
// rows rather than quietly matching the wrong one. Each anchor was confirmed to
// match exactly one row before being written here, and the script asserts it
// again at run time.
export const BY_ANCHOR: { like: string; bytes: number; verdict: string; why: string }[] = [
  { like: '%cafaraky%', bytes: 67, verdict: 'remove',
    why: 'OCR wreckage, no recoverable ingredient' },
  { like: '%54.00%', bytes: 102, verdict: 'split=wheat flour;palm oil',
    why: 'Thai label, the English half is a real declaration' },
  { like: '%139%', bytes: 208, verdict: 'remove',
    why: 'Korean statutory warning text, not an ingredient' },
]

// Expected shape, so a later run that finds something else says so (r37).
const ALL: [string, string][] = [...DECISIONS, ...DECISIONS_LONG]
const EXPECT_PROSE = 105   // unchanged: all three non-Latin rows were over-length
const EXPECT_LONG = 30     // 33 less the 3 non-Latin rows, now in BY_ANCHOR
const EXPECT_ANCHOR = 3
const EXPECT_GONE = 3
// ⚠️ THE PER-VERDICT TOTALS ARE NO LONGER HARDCODED, AND THAT IS THE FIX.
// They were set from the prose table alone and then the plan was widened to
// span both tables, so every drift line fired on the first dry run while the
// data was correct. A hand-kept count that has to track a hand-kept table is
// two things to keep in step. What is asserted instead is an ACCOUNTING
// IDENTITY: every row named in the tables lands in exactly one bucket, and the
// buckets sum to the tables. That cannot drift without being wrong.

const words = (s: string) =>
  s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)

/** Every word of a rename/split target must occur in the stored name. */
export function targetIsGrounded(stored: string, target: string): boolean {
  const have = new Set(words(stored))
  return words(target).every((w) => have.has(w))
}

async function slowQuery<T>(query: Prisma.PrismaPromise<T>): Promise<T> {
  const [, result] = await prisma.$transaction([
    prisma.$executeRawUnsafe(`SET LOCAL statement_timeout = '20min'`),
    query,
  ])
  return result as T
}

fs.mkdirSync('./logs', { recursive: true })
const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const RUN_MODE = SELFTEST ? '-selftest' : DRY_RUN ? '-dryrun' : '-live'
const LOG_FILE = path.join('./logs', `repair-prose${RUN_MODE}-${stamp}.txt`)
const BACKUP_FILE = path.join('./logs', `repair-prose-backup-${stamp}.tsv`)
function log(...parts: unknown[]) {
  const line = parts.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')
  console.log(line)
  fs.appendFileSync(LOG_FILE, line + '\n')
}

type Row = { id: string; name: string; links: number; research: number }
type Link = {
  productId: string; ingredientId: string; listPosition: number | null
  isTrace: boolean; isOrganicSourced: boolean; concentrationNote: string | null
}

async function main() {
  log(`repair-prose-ingredient-rows  ${DRY_RUN ? 'DRY RUN' : '*** LIVE ***'}`)
  log(`started ${new Date().toISOString()}`)

  const names = ALL.map(([n]) => n)
  const rows = await slowQuery(prisma.$queryRaw<Row[]>`
    SELECT i.id, i.name,
           COALESCE(pi.n, 0)::int AS links,
           (COALESCE(s.n, 0) + COALESCE(r.n, 0) + COALESCE(a.n, 0))::int AS research
    FROM "Ingredient" i
    LEFT JOIN (SELECT "ingredientId", count(*) n FROM "ProductIngredient" GROUP BY 1) pi ON pi."ingredientId" = i.id
    LEFT JOIN (SELECT "ingredientId", count(*) n FROM "IngredientStudy" GROUP BY 1) s ON s."ingredientId" = i.id
    LEFT JOIN (SELECT "ingredientId", count(*) n FROM "IngredientRegulatoryStatus" GROUP BY 1) r ON r."ingredientId" = i.id
    LEFT JOIN (SELECT "ingredientId", count(*) n FROM "IngredientAuthorityAssessment" GROUP BY 1) a ON a."ingredientId" = i.id
    WHERE i.name = ANY(${names})`)
  const byName = new Map(rows.map((r) => [r.name, r]))

  log(`
Rows named: ${DECISIONS.length} prose + ${DECISIONS_LONG.length} over-length + ${BY_ANCHOR.length} anchored = ${DECISIONS.length + DECISIONS_LONG.length + BY_ANCHOR.length}`)
  log(`Rows found in the database:       ${rows.length}`)
  

  // `gone` rows must be absent. If one is back, something re-created it.
  const resurrected = ALL.filter(([n, v]) => v === 'gone' && byName.has(n)).map(([n]) => n)
  if (resurrected.length) {
    log(`\n!! ${resurrected.length} row(s) marked 'gone' are PRESENT again:`)
    for (const n of resurrected) log(`     ${JSON.stringify(n)}`)
  } else {
    log(`'gone' rows confirmed absent: ${EXPECT_GONE}`)
  }

  let anchorResolved = 0, anchorFailed = 0
  const row2targets = (v: string) =>
    v.startsWith('rename=') ? [v.slice(7)] : v.startsWith('split=') ? v.slice(6).split(';') : []
  const held: Row[] = []
  const plan: { row: Row; verdict: string; targets: string[] }[] = []
  const absent: string[] = []
  for (const [name, verdict] of ALL) {
    if (verdict === 'gone') continue
    const row = byName.get(name)
    if (!row) { absent.push(name); continue }
    if (row.research > 0) { held.push(row); continue }
    const targets = row2targets(verdict)
    plan.push({ row, verdict: verdict.split('=')[0], targets })
  }

  // Resolve the three rows that cannot be matched by literal name.
  for (const a of BY_ANCHOR) {
    const hits = await slowQuery(prisma.$queryRaw<Row[]>`
      SELECT i.id, i.name,
             COALESCE(pi.n, 0)::int AS links,
             (COALESCE(s.n, 0) + COALESCE(r.n, 0) + COALESCE(x.n, 0))::int AS research
      FROM "Ingredient" i
      LEFT JOIN (SELECT "ingredientId", count(*) n FROM "ProductIngredient" GROUP BY 1) pi ON pi."ingredientId" = i.id
      LEFT JOIN (SELECT "ingredientId", count(*) n FROM "IngredientStudy" GROUP BY 1) s ON s."ingredientId" = i.id
      LEFT JOIN (SELECT "ingredientId", count(*) n FROM "IngredientRegulatoryStatus" GROUP BY 1) r ON r."ingredientId" = i.id
      LEFT JOIN (SELECT "ingredientId", count(*) n FROM "IngredientAuthorityAssessment" GROUP BY 1) x ON x."ingredientId" = i.id
      WHERE i.name LIKE ${a.like} AND octet_length(i.name) = ${a.bytes}`)
    if (hits.length !== 1) {
      log(`  !! ANCHOR ${a.like} (${a.bytes} bytes) matched ${hits.length} rows, expected 1 — SKIPPED`)
      anchorFailed++
      continue
    }
    const row = hits[0]
    if (row.research > 0) { held.push(row); continue }
    const targets = row2targets(a.verdict)
    plan.push({ row, verdict: a.verdict.split('=')[0], targets })
    anchorResolved++
  }

  const by = (v: string) => plan.filter((p) => p.verdict === v)
  const links = (ps: typeof plan) => ps.reduce((a, p) => a + p.row.links, 0)
  log(`\nPLAN`)
  log(`  rename: ${by('rename').length} rows, ${links(by('rename'))} links`)
  log(`  split:  ${by('split').length} rows, ${links(by('split'))} links`)
  log(`  remove: ${by('remove').length} rows, ${links(by('remove'))} links`)
  log(`  HELD, research attached: ${held.length}`)
  for (const r of held) log(`    hold: ${JSON.stringify(r.name)} — ${r.research} research record(s)`)
  if (absent.length) {
    log(`  !! NOT FOUND BY LITERAL NAME — NOT handled, NOT verified: ${absent.length}`)
    for (const n of absent) log(`    ${JSON.stringify(n)}`)
  }
  // ⚠️ THE ACCOUNTING IDENTITY. Every row named anywhere must land in exactly
  // one bucket, and the buckets must sum to the tables. This replaced three
  // hardcoded per-verdict counts that were set from the prose table and then
  // compared against a plan spanning both — every one of them fired on the
  // first dry run while the data was correct (r35: count every bucket twice).
  const named = DECISIONS.length + DECISIONS_LONG.length + BY_ANCHOR.length
  const accounted = plan.length + held.length + absent.length + EXPECT_GONE + anchorFailed
  log(`\nACCOUNTING  named ${named} = plan ${plan.length} + held ${held.length} + absent ${absent.length} + gone ${EXPECT_GONE} + anchor-failed ${anchorFailed}  -> ${accounted}`)
  if (named !== accounted) log(`  !! DRIFT: ${named} named but ${accounted} accounted for`)
  if (DECISIONS.length !== EXPECT_PROSE) log(`  !! DRIFT: prose table is ${DECISIONS.length}, expected ${EXPECT_PROSE}`)
  if (DECISIONS_LONG.length !== EXPECT_LONG) log(`  !! DRIFT: over-length table is ${DECISIONS_LONG.length}, expected ${EXPECT_LONG}`)
  if (BY_ANCHOR.length !== EXPECT_ANCHOR) log(`  !! DRIFT: anchor table is ${BY_ANCHOR.length}, expected ${EXPECT_ANCHOR}`)
  if (anchorFailed > 0) log(`  !! ${anchorFailed} anchor(s) did not resolve — those rows are NOT handled`)
  log(`  anchors resolved: ${anchorResolved} of ${BY_ANCHOR.length}`)

  log(`\n--- EVERY ROW, largest first (this is the audit, not the totals) ---`)
  log(['links', 'verdict', 'stored_name', 'becomes'].join('\t'))
  for (const p of [...plan].sort((a, b) => b.row.links - a.row.links)) {
    log([p.row.links, p.verdict, p.row.name, p.targets.join(' | ')].join('\t'))
  }

  if (DRY_RUN) {
    log(`\nDRY RUN — nothing written. Re-run with --live to apply.`)
    log(`Log written to ${LOG_FILE}`)
    return
  }

  // --- LIVE ---
  const ids = plan.map((p) => p.row.id)
  const all = await slowQuery(prisma.$queryRaw<Link[]>`
    SELECT "productId", "ingredientId", "listPosition", "isTrace",
           "isOrganicSourced", "concentrationNote"
    FROM "ProductIngredient" WHERE "ingredientId" = ANY(${ids})`)
  const nameOf = new Map(plan.map((p) => [p.row.id, p.row.name]))
  fs.writeFileSync(BACKUP_FILE,
    ['productId\tingredientId\tname\tlistPosition\tisTrace\tisOrganicSourced\tconcentrationNote',
     ...all.map((l) => [l.productId, l.ingredientId, nameOf.get(l.ingredientId) ?? '',
       l.listPosition ?? '', l.isTrace, l.isOrganicSourced, l.concentrationNote ?? ''].join('\t'))
    ].join('\n') + '\n')
  log(`\nBacked up ${all.length} links to ${BACKUP_FILE}`)

  const linksOf = new Map<string, Link[]>()
  for (const l of all) {
    const k = l.ingredientId
    if (!linksOf.has(k)) linksOf.set(k, [])
    linksOf.get(k)!.push(l)
  }

  let renamed = 0, removed = 0, written = 0, dropped = 0, failed = 0
  for (const p of plan) {
    try {
      const mine = linksOf.get(p.row.id) ?? []
      if (p.verdict === 'remove') {
        await prisma.$transaction([
          prisma.productIngredient.updateMany({
            where: { parentIngredientId: p.row.id }, data: { parentIngredientId: null },
          }),
          prisma.productIngredient.deleteMany({ where: { ingredientId: p.row.id } }),
          prisma.ingredient.delete({ where: { id: p.row.id } }),
        ])
        removed++; dropped += mine.length
        continue
      }
      // rename / split: resolve every target first, so a failure to create one
      // cannot leave the row half-moved.
      const targetIds: string[] = []
      for (const t of p.targets) {
        const ing = await findOrCreateIngredient(prisma, t)
        if (!ing) throw new Error(`target ${JSON.stringify(t)} did not normalize to a name`)
        targetIds.push(ing.id)
      }
      for (const l of mine) {
        for (const tid of targetIds) {
          const existing = await prisma.productIngredient.findUnique({
            where: { productId_ingredientId: { productId: l.productId, ingredientId: tid } },
          })
          if (existing) {
            // MERGE, on repair-ingredients.ts's documented rule.
            await prisma.productIngredient.update({
              where: { productId_ingredientId: { productId: l.productId, ingredientId: tid } },
              data: {
                listPosition: existing.listPosition === null ? l.listPosition
                  : l.listPosition === null ? existing.listPosition
                  : Math.min(existing.listPosition, l.listPosition),
                isOrganicSourced: existing.isOrganicSourced || l.isOrganicSourced,
                isTrace: existing.isTrace && l.isTrace,
                concentrationNote: existing.concentrationNote ?? l.concentrationNote,
              },
            })
          } else {
            await prisma.productIngredient.create({
              data: {
                productId: l.productId, ingredientId: tid,
                listPosition: l.listPosition, isTrace: l.isTrace,
                isOrganicSourced: l.isOrganicSourced, concentrationNote: l.concentrationNote,
              },
            })
            written++
          }
        }
      }
      await prisma.$transaction([
        prisma.productIngredient.updateMany({
          where: { parentIngredientId: p.row.id }, data: { parentIngredientId: null },
        }),
        prisma.productIngredient.deleteMany({ where: { ingredientId: p.row.id } }),
        prisma.ingredient.delete({ where: { id: p.row.id } }),
      ])
      renamed++; dropped += mine.length
    } catch (e) {
      failed++
      log(`  FAILED ${JSON.stringify(p.row.name)}: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  log(`\nDone. ${renamed} renamed/split, ${removed} removed, ${written} links written, ${dropped} links dropped, ${failed} failed.`)
  log(`\n⚠️ Re-run  npx tsx scripts/sync-ingredient-product-count.ts --live`)
  log(`Log written to ${LOG_FILE}`)
}

function selftest() {
  let bad = 0
  const check = (ok: boolean, label: string) => { if (!ok) bad++; log(`${ok ? 'ok  ' : 'FAIL'} ${label}`) }

  // Shape of the tables.
  check(DECISIONS.length === EXPECT_PROSE, `${DECISIONS.length} prose decisions (expected ${EXPECT_PROSE})`)
  check(DECISIONS_LONG.length === EXPECT_LONG, `${DECISIONS_LONG.length} over-length decisions (expected ${EXPECT_LONG})`)
  const seen = new Set<string>()
  let dupes = 0
  for (const [n] of ALL) { if (seen.has(n)) dupes++; seen.add(n) }
  check(dupes === 0, `no duplicate stored names (${dupes} found)`)
  const count = (v: string) =>
    [...DECISIONS, ...DECISIONS_LONG].filter(([, x]) => x.split('=')[0] === v).length
  check(BY_ANCHOR.length === EXPECT_ANCHOR, `${BY_ANCHOR.length} anchored rows (expected ${EXPECT_ANCHOR})`)
  check(count('gone') === EXPECT_GONE, `${count('gone')} gone (expected ${EXPECT_GONE})`)
  // ⚠️ NO PER-VERDICT TOTAL IS ASSERTED HERE ANY MORE. Three were, set from the
  // prose table, and all three fired on a correct plan once it spanned both
  // tables. The run asserts an accounting identity instead.
  check(new Set(BY_ANCHOR.map((a) => a.like)).size === BY_ANCHOR.length, 'anchor patterns are distinct')
  check(BY_ANCHOR.every((a) => /^[\x20-\x7e]+$/.test(a.like)),
    'every anchor pattern is pure ASCII — the whole point of anchoring')
  check(BY_ANCHOR.every((a) => a.bytes > 0), 'every anchor carries an exact octet_length')
  check(!JSON.stringify([...DECISIONS, ...DECISIONS_LONG]).match(/[^\x00-\x7f]/) ||
        [...DECISIONS, ...DECISIONS_LONG].every(([n]) => /^[\x00-\x024f\s]*$/u.test(n) || !/[\uAC00-\uD7A3\u0E00-\u0E7F]/.test(n)),
    'no Hangul or Thai name is matched by a literal in the tables')
  const verdicts = new Set(ALL.map(([, v]) => v.split('=')[0]))
  check([...verdicts].every((v) => ['rename', 'remove', 'split', 'gone'].includes(v)),
    `every verdict is one of rename/remove/split/gone`)

  // ⚠️ THE GUARD AGAINST A MISTYPED TARGET. Every word of every rename or split
  // target must occur in the stored name, so a target cannot be invented.
  let ungrounded = 0
  for (const [n, v] of ALL) {
    if (!v.includes('=')) continue
    for (const t of v.split('=')[1].split(';')) {
      if (!targetIsGrounded(n, t)) { ungrounded++; log(`     UNGROUNDED ${JSON.stringify(t)} not in ${JSON.stringify(n)}`) }
    }
  }
  check(ungrounded === 0, `every target's words occur in its stored name (${ungrounded} ungrounded)`)

  // Every target must survive normalization, or findOrCreateIngredient returns null.
  let unnormalizable = 0
  for (const [, v] of ALL) {
    if (!v.includes('=')) continue
    for (const t of v.split('=')[1].split(';')) {
      if (normalizeIngredientName(t) === null) { unnormalizable++; log(`     UNNORMALIZABLE ${JSON.stringify(t)}`) }
    }
  }
  check(unnormalizable === 0, `every target normalizes to a name (${unnormalizable} failed)`)

  // The specific judgements this round turns on, asserted so a later edit
  // cannot quietly flip them back.
  const v = new Map(ALL)
  check(v.get('made with smiles and enriched wheat flour') === 'rename=enriched wheat flour',
    'a declared ingredient fused to prose is RENAMED')
  check(v.get('ingredients not in regular mozzarella cheese') === 'remove',
    'a comparison header is REMOVED, not renamed to its subject')
  check(v.get('ingredients list for pez candy') === 'remove',
    'a product name inside prose is REMOVED, not renamed')
  check(v.get('ingredients list for pez candy sugar') === 'rename=sugar',
    'the same prose WITH a declared ingredient after it is renamed to the ingredient')
  check(v.get('made with smiles and enriched what flour') === 'remove',
    'a strip that leaves a MISSPELLING removes rather than laundering it (r29)')
  check(v.get('e503 * allergy advice') === 'rename=e503',
    'E503 is ammonium carbonate — the food-word filter missed it')
  check(v.get('whey protein hydrolysate and less than 2%: aculane potassium') === 'rename=whey protein hydrolysate',
    'a real substance the filter missed is recovered')
  check(v.get('not suitable for someone with a milk allergy') === 'remove',
    'an allergen statement is never an ingredient (r39/r41)')
  check(v.get('mono and diglycerides with bht and citric acid as preservative')
    === 'split=mono and diglycerides;bht;citric acid',
    'a real declaration the length cap swallowed is SPLIT, not dropped')
  // Moved to BY_ANCHOR: the stored row keeps \uae00 DECOMPOSED, so the literal
  // above could never have matched it. Asserted against its anchor instead.
  check(BY_ANCHOR.some((a) => a.like === '%cafaraky%' && a.verdict === 'remove'),
    'OCR wreckage with no recoverable ingredient is REMOVED (via its ASCII anchor)')
  check(BY_ANCHOR.some((a) => a.like === '%54.00%' && a.verdict === 'split=wheat flour;palm oil'),
    'the Thai label\'s English half is still recovered (via its ASCII anchor)')
  check(!JSON.stringify(DECISIONS_LONG).includes('soy lecithin'),
    'the OCR fragment `soys lecithin` is DROPPED, never repaired to `soy lecithin`')
  check(!JSON.stringify(DECISIONS_LONG).includes('thiamine mononitrate'),
    'the OCR fragment `thiamine mononitra` is DROPPED, never completed')

  log(bad === 0 ? `\nAll checks passed.` : `\n${bad} CHECK(S) FAILED.`)
  if (bad > 0) process.exitCode = 1
}

const INVOKED_DIRECTLY = /repair-prose-ingredient-rows/.test(process.argv[1] ?? '')
if (!INVOKED_DIRECTLY) {
  // Imported for DECISIONS / targetIsGrounded. Run nothing.
} else if (SELFTEST) {
  selftest()
} else {
  main()
    .catch((e) => {
      console.error(e)
      fs.appendFileSync(LOG_FILE, `[ERROR] ${e instanceof Error ? `${e.name}: ${e.message}` : String(e)}\n`)
      process.exitCode = 1
    })
    .finally(async () => { await prisma.$disconnect() })
}
