// Item 28: the compound ingredient names, against Michael's rule.
//
//   "they should be stored as separate ingredients because they are
//    functionally separate ingredients"   (2026-12-14)
//
// 11,635 names across 42,531 product links contain " and ", " with " or a
// slash. It has been the largest open item on the backlog since r38 and was
// recorded as "blocked on offTaxonomyId".
//
// ⚠️ IT WAS NEVER BLOCKED ON offTaxonomyId. splitCompoundName() in
// src/lib/ingredientParsing.ts ALREADY implements Michael's rule, in detail,
// and has since before r38: it splits only when BOTH halves are known
// ingredients, and it already protects
//
//   mono and diglycerides          isMonoDi, explicitly
//   potassium sorbate and sorbic acid   a compound takes no shared ending
//   colby and monterey jack cheese      TWO_WORD_NAMES
//   dried cranberries and apple juice   a descriptive modifier carries onto
//                                       one word only
//   fully hydrogenated vegetable oils and salt   processing terms only carry
//                                                onto things they can process
//   anything in NEVER_SPLIT
//
// What was broken is the PREDICATE. repair-ingredients.ts calls it with
// `isKnownIngredient: (n) => known.has(n)` — "does this name exist in the
// Ingredient table" — and that table is contaminated. Measured 2026-12-14:
//
//   quot 456 · boneless 151 · citric 83 · chicago 68 · frito-lay 68
//   dist 67 · love 39 · chip 30 · used 29 · food 10
//
// With `food` counting as a known ingredient, "X and food" splits. So the
// rule has been right and its definition of "known" has been wrong, and
// r49's 84 held "distributes a modifier" rows are the symptom.
//
// This probe swaps in a CORROBORATED predicate — attested at least FLOOR
// times in the catalogue, and not in the measured junk list — and reports
// what the existing splitter then does. It changes no rule and writes
// nothing.
//
// ⚠️ A SPLIT IS DESTRUCTIVE, UNLIKE EVERY BACKFILL SINCE r49. The compound's
// own link has to go, or the product lists three things where the label
// lists two. So this probe reports links REMOVED as prominently as links
// CREATED, and whatever runs live afterwards needs a fresh backup — the
// insert-only argument that carried r52 and r53 does not apply here.
//
// READ-ONLY. There is no --live and no write path of any kind.
//
//   npx tsx scripts/probe-compound-split.ts
//   npx tsx scripts/probe-compound-split.ts --floor 25
//   npx tsx scripts/probe-compound-split.ts --selftest
import 'dotenv/config'
import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient, Prisma } from '@prisma/client'
import * as fs from 'fs'
import * as path from 'path'
import { splitCompoundName } from '@/lib/ingredientParsing'
import { normalizeIngredientName } from '@/lib/ingredientNormalization'
// Imported, not retyped (r37). Safe to import now: that script's entrypoint is
// guarded on its own filename, which it was not when r53 found the hazard.
import { ATTESTED_JUNK } from './backfill-zero-ingredient-products'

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

const floorArg = process.argv.indexOf('--floor')
const FLOOR = floorArg === -1 ? 25 : Number(process.argv[floorArg + 1])
const LADDER = [1, 3, 10, 25, 50, 100]

fs.mkdirSync('./logs', { recursive: true })
const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const LOG_FILE = path.join('./logs', `probe-compound-split-${stamp}.txt`)
const PLAN_FILE = path.join('./logs', `probe-compound-split-plan-${stamp}.tsv`)
function log(line: string) {
  console.log(line)
  fs.appendFileSync(LOG_FILE, line + '\n')
}

const EXPECT_COMPOUND_NAMES = 11635

// NAMES A PREVIOUS BAD SPLIT CREATED, WHICH NOW AUTHORISE MORE OF THE SAME.
// This is a limit on the corroboration floor r53 shipped and it needs saying
// plainly: a floor asks "does the corpus know this name?", and the corpus
// contains our own past mistakes. Measured 2026-12-14, all above floor 25:
//
//   peanuts oil 59 / other color 57 / chicken broth flavor 42
//   partially hydrogenated oil 38 / turmeric juice 36
//   roasted sugar 8 / cocoa flavor 3 / whey flour 3 / ral flavor 3
//
// r49 named the small ones as artefacts of an earlier split. Each one votes
// for creating more of itself, so a floor alone can never converge.
//
// SEPARATE FROM ATTESTED_JUNK ON PURPOSE. Those are names that are never an
// ingredient anywhere. These must never be the OUTPUT OF A SPLIT, which is a
// narrower claim - "partially hydrogenated oil" is a phrase a label can
// genuinely carry, and refusing it everywhere would be overreach. Folding it
// into the predicate stops it being manufactured without stopping it being read.
export const SPLIT_ARTEFACTS = new Set([
  'roasted sugar', 'turmeric juice', 'peanuts oil', 'chicken broth flavor',
  'partially hydrogenated oil', 'other color', 'cocoa flavor', 'whey flour',
  'ral flavor',
])

// A BARE WORD THAT MEANS NOTHING ON ITS OWN, AND WHY FREQUENCY CANNOT FIND IT.
//
// Change 3 let a single-word first half authorise a split whenever the
// catalogue knew it. That is right for `riboflavin and folic acid` and wrong
// for `sweet and condensed milk`. The obvious fix was a higher floor for bare
// words. Measured 2026-12-14, it is dead:
//
//   leavening  8160      iron        8087
//   flavoring  5554      milkfat     2375
//   mono       5425      thiamin     1560
//   cultures   3588      tbhq        1242
//
// `mono` is attested more than milkfat, thiamin and tbhq COMBINED - the exact
// three r38 said should split. The distributions interleave, so there is no
// threshold. r43: a clean split with no margin is not a threshold, and this
// one is not even clean.
//
// ⚠️ AND THE COST OF A WRONG SPLIT HERE IS NOT NEW JUNK. Both halves must pass
// known(), so every half already exists with 25+ links and NO NEW INGREDIENT
// ROW IS EVER CREATED. The cost is destroyed readability:
//
//   "black and red raspberry juice concentrate"
//     -> black + red raspberry juice concentrate
//        the black raspberry is simply gone, and the compound was legible
//
// So this list REFUSES a split, which leaves the compound whole and loses
// nothing a reader could already see. A miss is a split not made.
//
// Grouped by why each one is here, because an unexplained list grows:
export const NOT_A_STANDALONE_SUBSTANCE = new Set([
  // Functional classes - 21 CFR 101.22 names the class, the ingredient is
  // declared separately. "Preservative" is a job, not a substance.
  'preservative', 'preservatives', 'stabilizer', 'stabilizers', 'emulsifier',
  'emulsifiers', 'coloring', 'colorings', 'color', 'antioxidant', 'antioxidants',
  'leavening', 'cultures', 'culture', 'seasoning', 'seasonings', 'flavoring',
  'flavorings', 'flavor', 'thickener', 'humectant', 'enzyme', 'enzymes',
  // Adjectives and processing words that describe the NEXT word
  'modified', 'whole', 'pasteurized', 'granular', 'granulated', 'sweet',
  'natural', 'naturals', 'artificial', 'fresh', 'dried', 'liquid', 'raw',
  // Bare colour words - "black and red raspberry" is one fruit pair
  'black', 'yellow', 'red', 'green', 'blue', 'white', 'purple',
  // Truncations of a longer name, each measured in the catalogue
  'mono', 'fat', 'sodium', 'calcium', 'mononitrate', 'bean', 'gel', 'herbs',
  'spice', 'diphosphate', 'monoglyceride', 'monoglycerides', 'tocopherols',
  // OCR typos sitting above the floor
  'slat', 'coco', 'tumeric', 'xantham gum', 'xanthum gum',
  // ⚠️ MEASURED 2026-12-16, IN THE REPAIR DRY RUN THAT FOLLOWED THE
  // PREDICATE FIX. The fix closed the artefact loop — no name on
  // SPLIT_ARTEFACTS reappeared — and the plan still proposed writing these as
  // split halves, because each already EXISTS as a row with 3+ uses and the
  // output gate asks only whether a half is attested. Artefacts of past bad
  // splits are one source of a junk name; the import is the other, and
  // subtracting the first does nothing about the second.
  // Links each carried in that plan are in the comments.
  'tbho',                    // OCR of tbhq (2)
  'paprica',                 // OCR of paprika (1)
  'xantan gum',              // third spelling of xanthan gum (1)
  'methycellulose',          // OCR of methylcellulose (1)
  'carboximethylcellulose',  // OCR of carboxymethylcellulose (1)
  'vanillan',                // OCR of vanillin (1)
  'yeat',                    // singular of 'yeats', itself OCR of yeast (1)
  '_soy_',                   // OFF underscore markup, not a name (1)
  'nature',                  // OCR of 'natural' in "nature and artificial flavor" (1)
  // Bare structural or category words, same class as the adjectives above
  'peel', 'flower', 'seafood',
  // "and other natural flavors" is real 21 CFR 101.22 label language, and the
  // trailing fragment is still not a substance. Same shape as 'other color',
  // which sits in SPLIT_ARTEFACTS because a split created it; these two came
  // off the label, so they belong here instead.
  'other natural flavor', 'other artificial flavor',
  // A claim, not an ingredient - decision #10: a free-from or non-GMO tag is
  // stored as a CLAIM. It must never authorise anything.
  'non-gmo', 'organic', 'kosher', 'halal',
])

function selftest() {
  let bad = 0
  // A fixed, generous known-set so these cases test the RULE, not the corpus.
  const KNOWN = new Set([
    'garlic powder', 'onion powder', 'palm oil', 'palm kernel oil',
    'chamomile extract', 'rosemary extract', 'natural flavor',
    'artificial flavor', 'lactic acid', 'citric acid', 'diglycerides',
    'sorbic acid', 'potassium sorbate', 'salt', 'vegetable oil',
    'cheddar cheese', 'monterey jack cheese', 'colby cheese', 'soy protein',
    'corn protein', 'milkfat', 'nonfat milk', 'pasteurized milk',
    'pasteurized cream', 'cream', 'milk', 'apple juice',
    // ⚠️ SINGULAR. My first fixture said 'dried cranberries' and the case
    // failed — the splitter looks names up through normalizeIngredientName,
    // which singularises, so it was asking for 'dried cranberry' and my set
    // only held the plural. The CODE WAS RIGHT AND THE FIXTURE WAS WRONG,
    // third instance of that in this project. The real predicate reads the
    // catalogue, whose names are already normalised, so only a hand-written
    // fixture can make this mistake.
    'dried cranberry',
  ])
  const known = (n: string) => KNOWN.has(n)
  const eq = (name: string, want: string[]) => {
    const got = splitCompoundName(name, { isKnownIngredient: known })
    const ok = JSON.stringify(got) === JSON.stringify(want)
    if (!ok) bad++
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${JSON.stringify(name).slice(0, 44)} -> ${JSON.stringify(got)}`)
    if (!ok) console.log(`      want ${JSON.stringify(want)}`)
  }
  // ⚠️ THE CASE MICHAEL ASKED ME TO SANITY-CHECK. 7,077 links ride on it.
  eq('mono and diglycerides', ['mono and diglycerides'])
  eq('vegetable mono and diglycerides', ['vegetable mono and diglycerides'])
  // Splits his rule wants.
  eq('garlic and onion powder', ['garlic powder', 'onion powder'])
  eq('palm and palm kernel oil', ['palm oil', 'palm kernel oil'])
  eq('chamomile and rosemary extract', ['chamomile extract', 'rosemary extract'])
  eq('natural and artificial flavor', ['natural flavor', 'artificial flavor'])
  eq('lactic and citric acid', ['lactic acid', 'citric acid'])
  // Protections that must hold.
  eq('potassium sorbate and sorbic acid', ['potassium sorbate', 'sorbic acid'])
  eq('colby and monterey jack cheese', ['colby cheese', 'monterey jack cheese'])
  // ⚠️ The requirement here is written in splitCompoundName's own comment:
  // this must NOT become "dried apple juice". Splitting is fine; carrying
  // the modifier across is not. Asserted both ways.
  eq('dried cranberries and apple juice', ['dried cranberries', 'apple juice'])
  const dca = splitCompoundName('dried cranberries and apple juice', { isKnownIngredient: known })
  const noCarry = !dca.some((p) => /dried apple/i.test(p))
  if (!noCarry) bad++
  console.log(`${noCarry ? 'ok  ' : 'FAIL'} the modifier does not carry: ${JSON.stringify(dca)}`)
  // ⚠️ AND A HALF THAT IS NOT A KNOWN INGREDIENT KEEPS THE NAME WHOLE. This is
  // the entire mechanism of Michael's rule, so it is asserted directly.
  eq('sodium benzoate and unobtainium', ['sodium benzoate and unobtainium'])
  // ⚠️ THE r38 CASES MUST STILL SPLIT. These are what change 3 was for, and
  // the refusal list must not take them back.
  const KNOWN2 = new Set([...KNOWN, 'riboflavin', 'folic acid', 'tbhq', 'milkfat',
                          'nonfat milk', 'thiamin', 'bht', 'bha', 'iron', 'pectin'])
  const known2 = (n: string) => KNOWN2.has(n) && !NOT_A_STANDALONE_SUBSTANCE.has(n)
  const eq2 = (name: string, want: string[]) => {
    const got = splitCompoundName(name, { isKnownIngredient: known2 })
    const ok = JSON.stringify(got) === JSON.stringify(want)
    if (!ok) bad++
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${JSON.stringify(name).slice(0, 40)} -> ${JSON.stringify(got)}`)
    if (!ok) console.log(`      want ${JSON.stringify(want)}`)
  }
  eq2('riboflavin and folic acid', ['riboflavin', 'folic acid'])
  eq2('tbhq and citric acid', ['tbhq', 'citric acid'])
  eq2('milkfat and nonfat milk', ['milkfat', 'nonfat milk'])
  eq2('bht and citric acid', ['bht', 'citric acid'])
  // ⚠️ AND THE ONES THE REFUSAL LIST MUST KEEP WHOLE, each from the dry run.
  eq2('sweet and condensed milk', ['sweet and condensed milk'])
  eq2('whole and enriched flour', ['whole and enriched flour'])
  eq2('mono and tapioca flour', ['mono and tapioca flour'])
  eq2('modified and ascorbic acid', ['modified and ascorbic acid'])
  eq2('slat and citric acid', ['slat and citric acid'])
  eq2('non-gmo and organic rice milk', ['non-gmo and organic rice milk'])
  console.log(bad === 0 ? '\nall cases pass' : `\n${bad} FAILURES`)
  if (bad > 0) process.exitCode = 1
}

type Row = { name: string; links: number }

async function main() {
  log(`log : ${LOG_FILE}`)
  log(`plan: ${PLAN_FILE}`)
  log('READ-ONLY. No --live, no write path.')
  log(`corroboration floor: ${FLOOR}\n`)

  // Attestation for EVERY ingredient name. 125,470 rows of name + count is
  // small; the predicate needs all of them because a half can be any name.
  const all = await slowQuery(prisma.$queryRaw<Row[]>`
    SELECT i.name, count(pi."productId")::int AS links
    FROM "Ingredient" i
    LEFT JOIN "ProductIngredient" pi ON pi."ingredientId" = i.id
    GROUP BY i.name
  `)
  const attested = new Map<string, number>()
  for (const r of all) attested.set(r.name, r.links)
  log(`  ${attested.size} ingredient names in the catalogue`)

  // ⚠️ THE CORRECTED PREDICATE. "Known" now means corroborated, not merely
  // present. Without the junk filter, `food` (10), `boneless` (151) and
  // `quot` (456) all authorise a split.
  const known = (n: string) =>
    !ATTESTED_JUNK.has(n) && !SPLIT_ARTEFACTS.has(n) &&
    !NOT_A_STANDALONE_SUBSTANCE.has(n) && (attested.get(n) ?? 0) >= FLOOR

  const compounds = all
    .filter((r) => / and | with |\//.test(r.name) && r.links > 0)
    .sort((a, b) => b.links - a.links)
  log(`  ${compounds.length} compound names carrying ${compounds.reduce((s, r) => s + r.links, 0)} links`)
  if (compounds.length !== EXPECT_COMPOUND_NAMES) {
    log(`  (r38 measured ${EXPECT_COMPOUND_NAMES} names / 42,531 links; this`)
    log(`   predicate also requires links > 0, so a difference is expected.)`)
  }

  const planRows: string[] = ['links\told_name\tnew_names']
  let splitNames = 0
  let splitLinks = 0
  let wholeNames = 0
  let wholeLinks = 0
  const byPieces = new Map<number, number>()
  const shown: Row[] = []
  const wholeShown: Row[] = []

  for (const r of compounds) {
    const parts = splitCompoundName(r.name, { isKnownIngredient: known })
      .map((p) => normalizeIngredientName(p))
      .filter((p): p is string => p !== null)
    const distinct = [...new Set(parts)]
    if (distinct.length > 1) {
      splitNames++
      splitLinks += r.links
      byPieces.set(distinct.length, (byPieces.get(distinct.length) ?? 0) + 1)
      planRows.push(`${r.links}\t${r.name}\t${distinct.join(' | ')}`)
      if (shown.length < 45) shown.push(r)
    } else {
      wholeNames++
      wholeLinks += r.links
      if (wholeShown.length < 25 && r.links >= 100) wholeShown.push(r)
    }
  }
  fs.writeFileSync(PLAN_FILE, planRows.join('\n') + '\n')

  log('\n--- WHAT THE EXISTING SPLITTER DOES WITH A CORRECTED PREDICATE ---')
  log(`compound names that would SPLIT   : ${splitNames}`)
  log(`  their product links             : ${splitLinks}   <- REMOVED, and replaced`)
  log(`compound names that stay WHOLE    : ${wholeNames}`)
  log(`  their product links             : ${wholeLinks}`)
  log(`\n⚠️ THE SPLIT LINKS ARE DELETIONS. Each one removes the compound row's`)
  log(`   link and writes one per half. This is the first destructive data`)
  log(`   change since r49 and it needs a FRESH backup before it runs live.`)

  log('\nby how many pieces a name splits into:')
  for (const [n, c] of [...byPieces.entries()].sort((a, b) => a[0] - b[0])) {
    log(`  ${String(c).padStart(6)} names -> ${n} pieces`)
  }

  log('\nthe 45 biggest splits by product links:')
  for (const r of shown) {
    const parts = [...new Set(splitCompoundName(r.name, { isKnownIngredient: known })
      .map((p) => normalizeIngredientName(p)).filter(Boolean))]
    log(`  ${String(r.links).padStart(6)}  ${r.name}`)
    log(`          -> ${parts.join('  +  ')}`)
  }

  log('\nnames the splitter LEAVES WHOLE, at 100+ links (the protections working):')
  for (const r of wholeShown) log(`  ${String(r.links).padStart(6)}  ${r.name}`)

  // ⚠️ THE LONG TAIL IS THE AUDIT, NOT THE TOP OF THE LIST (r53). The top-40
  // list there was spotless while ~1,000 of 8,000 links were wrong, because
  // every error occurred once. A split is destructive, so this matters more
  // here than it did there.
  const tail = compounds.filter((r) => {
    const parts = new Set(splitCompoundName(r.name, { isKnownIngredient: known })
      .map((p) => normalizeIngredientName(p)).filter(Boolean))
    return parts.size > 1 && r.links <= 2
  })
  log(`\n⚠️ THE LONG TAIL — splits on names carrying 1-2 links (${tail.length}).`)
  log(`   This is where r53's errors hid. Read it, not the totals.`)
  for (const r of tail.slice(0, 60)) {
    const parts = [...new Set(splitCompoundName(r.name, { isKnownIngredient: known })
      .map((p) => normalizeIngredientName(p)).filter(Boolean))]
    log(`  ${String(r.links).padStart(3)}  ${r.name}`)
    log(`       -> ${parts.join('  +  ')}`)
  }
  if (tail.length > 60) log(`  ... and ${tail.length - 60} more, all in the plan TSV`)

  log('\n--- THE SAME QUESTION AT EVERY FLOOR ---')
  log('  floor   names split   links moved   names left whole')
  for (const f of LADDER) {
    const k = (n: string) => !ATTESTED_JUNK.has(n) && !SPLIT_ARTEFACTS.has(n) &&
      !NOT_A_STANDALONE_SUBSTANCE.has(n) && (attested.get(n) ?? 0) >= f
    let ns = 0
    let ls = 0
    for (const r of compounds) {
      const parts = new Set(splitCompoundName(r.name, { isKnownIngredient: k })
        .map((p) => normalizeIngredientName(p)).filter(Boolean))
      if (parts.size > 1) { ns++; ls += r.links }
    }
    log(`  ${String(f).padStart(5)}   ${String(ns).padStart(10)}   ${String(ls).padStart(11)}   ${String(compounds.length - ns).padStart(16)}`)
  }

  log('')
  log('HOW TO READ THIS:')
  log('  1. Every split must be two things a label would list separately.')
  log('     "garlic powder + onion powder" yes. Anything where one half is')
  log('     not a substance means the predicate is still too loose.')
  log('  2. The WHOLE list is the safety evidence — mono and diglycerides,')
  log('     and anything else that is one named thing, must appear there.')
  log('  3. The long tail is the audit. r53 shipped ~1,000 wrong links past')
  log('     a spotless top-40 because every error occurred exactly once.')
  log(`\nfull plan written to ${PLAN_FILE}`)
  log(`log written to ${LOG_FILE}`)
}

// Guarded on its own filename from the start (r53).
const INVOKED_DIRECTLY = /probe-compound-split/.test(process.argv[1] ?? '')
if (!INVOKED_DIRECTLY) {
  // imported; run nothing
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
