// Restore the sub-ingredients a trailing full stop deleted.
//
//   "Enriched flour (wheat flour, niacin, iron)."  stored 1 name, lost 3
//
// 28,602 published products (12.2%) end that way. The parser is fixed (r42);
// their stored rows are not. Measured with the real parser against a control
// cohort: 2.167 names per product, ~61,990 links.
//
// ⚠️ THIS SCRIPT NEVER DELETES. src/lib/ingredientStore.ts's
// replaceProductIngredients deleteMany()s before it createMany()s, so using it
// here would make this a FULL REPARSE — applying every parser change since
// each product was imported, in both directions, on 28,602 products at once.
// r39's backfill did its damage through what it REMOVED, not what it added,
// and the control cohort shows parser drift is real on products this defect
// cannot even touch. So links are only ever INSERTED.
//
// ⚠️ AND ADD-ONLY IS NOT ENOUGH ON ITS OWN. A naive "insert everything the
// parser now produces" would also insert that same drift — the control
// cohort's 0.493 names per product, mostly compound-name splitting
// ("natural and artificial flavor"), which is item 28 and has never been
// reviewed. So the rule is surgical, and it is r39's rule inverted:
//
//   ADD a name iff it is produced by THE TRAILING PARENTHETICAL
//   and is not already stored.
//
// r39 removed a name iff the STATEMENT produced it and the DECLARATION did
// not. Same shape: name the construct responsible, and let nothing else in.
//
// ---------------------------------------------------------------------------
// r52: --statement-tail
//
// r51 taught the parser that a bioengineering disclosure is a STATEMENT, not
// an ingredient. Stripping it exposes a trailing parenthetical the raw text
// never ended with, so this script's own cohort predicate could not see it:
//
//   raw         "... MINERAL O COLORS (RED 40, BLUE 1, YELLOW 5)
//                and Bioengineered Food Products."     <- does NOT end in ").'
//   declaration "... MINERAL O COLORS (RED 40, BLUE 1, YELLOW 5)"  <- DOES
//
// That product (Xky8z4XbJAQN) stored `mineral o color` and lost all three
// colours. ⚠️ NOTHING ABOUT THE REPAIR RULE CHANGES — the authorising set is
// still "names the trailing bracket itself produces", and this is still
// INSERT-ONLY. Only the SQL that CHOOSES candidates moves, and it moves to
// the r51 defect and nothing else. The default path and its 28,602 tripwire
// are untouched, so the proven r42 run stays byte-for-byte reproducible.
//
// ⚠️ A WIDER CLASS EXISTS AND IS DELIBERATELY NOT RUN HERE: 2,549 published
// products close a bracket and then carry SOME trailing statement
// ("Contains:", "Distributed by", "Manufactured in"). Measured 2026-12-09.
// That is its own round with its own dry run, not a flag on this one.
// ---------------------------------------------------------------------------
//
//   npx tsx scripts/backfill-trailing-paren-subingredients.ts          (dry run)
//   npx tsx scripts/backfill-trailing-paren-subingredients.ts --live
//   npx tsx scripts/backfill-trailing-paren-subingredients.ts --live --limit 200
//   npx tsx scripts/backfill-trailing-paren-subingredients.ts --statement-tail
//   npx tsx scripts/backfill-trailing-paren-subingredients.ts --statement-tail --live
import 'dotenv/config'
import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient, Prisma } from '@prisma/client'
import * as fs from 'fs'
import * as path from 'path'
import { parseIngredientsText, extractLabelStatements } from '@/lib/ingredientParsing'
import { findOrCreateIngredient } from '@/lib/ingredientStore'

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

// r52. Selects the cohort whose DECLARATION ends in a bracket because r51
// stripped a bioengineering disclosure off the end of the RAW text.
const STATEMENT_TAIL = process.argv.includes('--statement-tail')

// A TRIPWIRE FOR A RUNAWAY, NOT A FILTER — and the first value was a filter.
// At 25 it refused 191 products, and READING THEM showed every one was a
// legitimate seasoning bracket: "Seasoning (salt, sugar, garlic powder, …)"
// at the end of a snack label, 26-45 names, all real sub-ingredients. The
// observed distribution is smooth and tops out at 71 (a Sausage Wrap whose
// outer bracket nests several components), with nothing beyond it.
//
// So the cap moves to 120: above every real case measured, low enough to
// catch a bracket that has swallowed an entire declaration. r33's lesson —
// stop tuning and go read the survivors — applied to my own guess.
const MAX_ADDS_PER_PRODUCT = 120

fs.mkdirSync('./logs', { recursive: true })
const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const LOG_FILE = path.join(
  './logs',
  `backfill-trailing-paren${STATEMENT_TAIL ? '-statement-tail' : ''}${DRY_RUN ? '-dryrun' : ''}-${stamp}.txt`,
)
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

// ⚠️ ONE TRIPWIRE PER COHORT. A single shared figure would print `!! DRIFT`
// on every --statement-tail run and be ignored, which is how a tripwire dies.
// 28,602 is r42's measured cohort, unchanged since 2026-11-18.
// 374 is the r51 cohort measured 2026-12-09: published, mentions
// bioengineering, and does NOT already end in ')' then '.'. Of those, 86 close
// a bracket within 120 characters of the end, so the repair count is bounded
// well below the selection count and most rows will fall out as `noBracket`.
const EXPECT_COHORT_TRAILING_DOT = 28602
const EXPECT_COHORT_STATEMENT_TAIL = 374
const EXPECT_COHORT = STATEMENT_TAIL
  ? EXPECT_COHORT_STATEMENT_TAIL
  : EXPECT_COHORT_TRAILING_DOT

type Row = { id: string; name: string; ingredientsTextRaw: string }

// The contents of the LAST balanced parenthetical in a declaration, or null.
// Scans backwards from the final ')' counting depth, so a nested bracket
// ("flour (wheat flour (bleached), niacin)") returns the whole outer group.
export function trailingParentheticalContents(declaration: string): string | null {
  const trimmed = declaration.replace(/[\s.]+$/, '')
  if (!trimmed.endsWith(')')) return null
  let depth = 0
  for (let i = trimmed.length - 1; i >= 0; i--) {
    const ch = trimmed[i]
    if (ch === ')') depth++
    else if (ch === '(') {
      depth--
      if (depth === 0) return trimmed.slice(i + 1, trimmed.length - 1)
    }
  }
  return null
}

// ⚠️ THE SECOND GUARD, AND THE DRY RUN IS WHY IT EXISTS (r52, 2026-12-09).
//
// The authorising set above was built for an ENRICHMENT bracket, where every
// name in it is an atom: "(wheat flour, niacin, reduced iron)". It does not
// hold when the bracket CONTAINS A COMPOUND PHRASE, because then the compound
// is a name the bracket genuinely produces and the set admits it:
//
//   bracket  "... chamomile and rosemary extracts"
//   candidate "chamomile and rosemary extract"
//   STORED    "chamomile extract" + "rosemary extract"      <- already there
//
// `!stored.has(p.name)` compares the EXACT STRING, so it passes, and the
// product ends up with THREE rows for one label phrase. The first
// --statement-tail dry run proposed 10 repairs and FIVE were this, with no
// exceptions: "natural and artificial flavor" twice (over stored
// "natural flavor" + "artificial flavor"), "pasteurized milk and cream" over
// "pasteurized milk" + "pasteurized cream", "sorbitol and isomalt" over
// "sorbitol" + "isomalt", and the chamomile case above.
//
// ⚠️ THIS SCRIPT'S OWN HEADER NAMES "natural and artificial flavor" AS THE
// DRIFT TO KEEP OUT, and the authorising set was the thing meant to keep it
// out. It did, for 28,602 products. It stops doing so the moment the compound
// is inside the bracket rather than outside it. A guard can be correct for
// the cohort it was written against and void one cohort over (r42).
//
// So: a candidate containing " and " or "/" is refused when the product
// ALREADY STORES a name built from a subset of the candidate's own words.
// Order-free, and it needs no `isKnownIngredient` set — which matters,
// because that set is contaminated (r49: it contains "love", "chip", "used",
// "food"). Here contamination could only cause MORE refusals, and a missed
// repair leaves the state we are already in.
//
// ⚠️ IT REFUSES, IT DOES NOT SPLIT. Whether "chamomile and rosemary extract"
// SHOULD be two rows is item 28 and is Michael's open decision — these exact
// names are sitting in r51's hold file under "distributes a modifier". This
// guard's only job is to stop this script pre-empting that decision by
// writing a third row while the question is open.
const COMPOUND_MARKER = /(?:\sand\s|\/)/
function tokensOf(name: string): string[] {
  return (name.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? []).filter((t) => t !== 'and' && t !== 'or')
}
export function compoundAlreadyRepresented(
  candidate: string,
  stored: Iterable<string>,
): string | null {
  if (!COMPOUND_MARKER.test(candidate)) return null
  const mine = new Set(tokensOf(candidate))
  if (mine.size === 0) return null
  for (const other of stored) {
    const theirs = tokensOf(other)
    if (theirs.length === 0 || theirs.length >= mine.size) continue
    if (theirs.every((t) => mine.has(t))) return other
  }
  return null
}

// --------------------------------------------------------------- selftest
//   npx tsx scripts/backfill-trailing-paren-subingredients.ts --selftest
//
// This function AUTHORISES every insert this script makes, so it is tested
// before it is trusted — the r41 lesson that the thing deciding what may be
// written deserves its own cases.
function selftest() {
  let bad = 0
  const eq = (input: string, want: string | null) => {
    const got = trailingParentheticalContents(input)
    const ok = got === want
    if (!ok) bad++
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${JSON.stringify(input).slice(0, 62)}`)
    if (!ok) console.log(`      got ${JSON.stringify(got)} want ${JSON.stringify(want)}`)
  }
  // The case the whole round is about.
  eq('Enriched flour (wheat flour, niacin, iron).', 'wheat flour, niacin, iron')
  eq('Enriched flour (wheat flour, niacin, iron)', 'wheat flour, niacin, iron')
  eq('Enriched flour (wheat flour, niacin, iron).  ', 'wheat flour, niacin, iron')
  // NESTED: the OUTER group is what belongs to the trailing ingredient.
  eq('Flour (wheat flour (bleached), niacin).', 'wheat flour (bleached), niacin')
  // Not at the end — this script must not touch it.
  eq('Flour (wheat), sugar.', null)
  eq('water, sugar.', null)
  // Unbalanced, from OCR. Returning null leaves the product alone, which is
  // the safe direction: a missed repair is the state we are already in.
  eq('Flour wheat, niacin).', null)
  // ⚠️ MY FIRST EXPECTATION HERE WAS null AND IT WAS WRONG. The STRING is
  // unbalanced, but the TRAILING GROUP '(wheat)' is not, and that group is
  // what this function is asked for. It is safe because a name only reaches
  // an insert if the REAL parser produces it too — the bracket authorises,
  // it does not invent. Third wrong expectation caught by a selftest today.
  eq('Flour ((wheat).', 'wheat')
  // A bracket that is the whole declaration still reads correctly.
  eq('(wheat flour, niacin).', 'wheat flour, niacin')
  // ⚠️ r52 — THE CASE --statement-tail EXISTS FOR. This is Xky8z4XbJAQN's
  // declaration AFTER r51 strips the disclosure. The RAW text ends
  // "...(RED 40, BLUE 1, YELLOW 5) and Bioengineered Food Products." and this
  // function must never be handed that; it is handed the declaration, and the
  // declaration ends in the bracket. If r51's strip ever regresses, the
  // disclosure comes back on the end and this case returns null.
  eq(
    'MADE OF: CORN SYRUP, SUGAR, MINERAL O COLORS (RED 40, BLUE 1, YELLOW 5)',
    'RED 40, BLUE 1, YELLOW 5',
  )
  // And the trailing statement itself must NOT look like a bracket to it.
  eq('MINERAL O COLORS (RED 40, BLUE 1) and Bioengineered Food Products.', null)
  console.log(bad === 0 ? '\ntrailingParentheticalContents: all cases pass' : `\n${bad} FAILURES`)

  // ⚠️ compoundAlreadyRepresented AUTHORISES A REFUSAL, so it is tested too.
  // Every "covered" case below is a real row from the first --statement-tail
  // dry run, with the stored names taken from the database.
  let bad2 = 0
  const cov = (candidate: string, stored: string[], want: string | null) => {
    const got = compoundAlreadyRepresented(candidate, stored)
    const ok = got === want
    if (!ok) bad2++
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${JSON.stringify(candidate).slice(0, 44)}`)
    if (!ok) console.log(`      got ${JSON.stringify(got)} want ${JSON.stringify(want)}`)
  }
  // The five the dry run proposed. All five must be refused.
  cov('natural and artificial flavor', ['natural flavor', 'artificial flavor'], 'natural flavor')
  cov('pasteurized milk and cream', ['pasteurized milk', 'pasteurized cream'], 'pasteurized milk')
  cov('chamomile and rosemary extract', ['chamomile extract', 'rosemary extract'], 'chamomile extract')
  cov('sorbitol and isomalt', ['sorbitol', 'isomalt'], 'sorbitol')
  cov('natural and artificial flavor', ['anhydrous milk fat', 'natural flavor'], 'natural flavor')
  // The five it proposed that are CORRECT. None may be refused.
  cov('red 40', ['blue 1', 'yellow 5'], null)
  cov('thiamine mononitrate', ['niacin', 'reduced iron'], null)
  cov('sugar', ['spices', 'soybean oil'], null)
  cov('titanium dioxide', ['red 40', 'yellow 6'], null)
  cov('thiamine hydrochloride', ['sodium ascorbate', 'potassium citrate'], null)
  // A compound with nothing of it stored is NOT refused — this guard is about
  // duplication, not about compounds.
  cov('natural and artificial flavor', ['sugar', 'water'], null)
  // ⚠️ A STORED NAME EQUAL IN LENGTH IS NOT A SUBSET-SHORTER NAME. Without the
  // strict `<` the candidate would refuse itself the moment it is stored, and
  // `!stored.has()` has already handled that case.
  cov('natural and artificial flavor', ['natural artificial flavor'], null)
  // Word order must not matter: the label writes the modifier first, the
  // stored split writes it wherever the distribution put it.
  cov('dehydrated onion and garlic', ['garlic dehydrated'], 'garlic dehydrated')
  // A slash compound is the same shape.
  cov('cottonseed and /or soybean oil', ['soybean oil'], 'soybean oil')
  // ⚠️ AND ONE DELIBERATE MISSED REPAIR, RECORDED AS INTENDED BEHAVIOUR.
  // "mono and diglycerides" is ONE emulsifier on 7,077 links and must never be
  // split — but if a product already stores "diglycerides" alone, this guard
  // refuses to add the full name. That is a repair not made, which leaves the
  // state we are already in; writing a second row would not.
  cov('mono and diglycerides', ['diglycerides'], 'diglycerides')
  console.log(bad2 === 0 ? 'compoundAlreadyRepresented: all cases pass' : `${bad2} FAILURES`)

  if (bad + bad2 > 0) process.exitCode = 1
}

// ⚠️ GUARDED ENTRYPOINT. This script WRITES and it EXPORTS functions, which
// is the combination that made merge-ingredient-spelling-variants.ts a
// live-write hazard the moment r53 imported one of its rules: an unguarded
// `if (--selftest) {...} else { main() }` runs main() ON IMPORT, and DRY_RUN
// is read from the IMPORTER's argv, so an importer passing --live ran that
// script live. Nothing imports this file today. The guard is here so that
// whatever imports it tomorrow cannot fire it. (r44 wrote this rule for the
// --selftest half; the else half is the one that writes.)
const INVOKED_DIRECTLY = /backfill-trailing-paren-subingredients/.test(process.argv[1] ?? '')

if (!INVOKED_DIRECTLY) {
  // Imported for its exported helpers. Run nothing.
} else if (process.argv.includes('--selftest')) {
  selftest()
} else {

async function main() {
  log(`log: ${LOG_FILE}`)
  log(DRY_RUN ? 'DRY RUN — nothing will be written. Re-run with --live.' : 'LIVE RUN')
  log('INSERTS ONLY. This script contains no delete of any kind.\n')

  // ⚠️ TWO SEPARATE QUERIES, NOT ONE WITH AN INTERPOLATED PREDICATE.
  // $queryRaw is a tagged template: a ${} inside it becomes a BOUND PARAMETER,
  // so a predicate spliced in that way arrives as a quoted string and matches
  // nothing. Prisma.raw would work and would also put a SQL fragment behind a
  // runtime flag. Two literal queries cost four lines and cannot do either.
  const candidates = STATEMENT_TAIL
    ? await slowQuery(prisma.$queryRaw<Row[]>`
        SELECT id, name, "ingredientsTextRaw"
        FROM "Product"
        WHERE "publicationStatus" = 'published'
          AND "ingredientsTextRaw" ~* 'bioengineer'
          AND "ingredientsTextRaw" !~ '[)][[:space:]]*[.][[:space:]]*$'
        ORDER BY id
      `)
    : await slowQuery(prisma.$queryRaw<Row[]>`
        SELECT id, name, "ingredientsTextRaw"
        FROM "Product"
        WHERE "publicationStatus" = 'published'
          AND "ingredientsTextRaw" ~ '[)][[:space:]]*[.][[:space:]]*$'
        ORDER BY id
      `)
  log(
    STATEMENT_TAIL
      ? `  ${candidates.length} products mention bioengineering and do NOT end with ')' then '.'`
      : `  ${candidates.length} products end with ')' then '.'`,
  )
  if (candidates.length !== EXPECT_COHORT) {
    log(`!! DRIFT — expected ${EXPECT_COHORT}. The corpus moved; figures below are new.`)
  }

  const slice = LIMIT === null ? candidates : candidates.slice(0, LIMIT)
  if (LIMIT !== null) log(`  --limit ${LIMIT}: processing the first ${slice.length}`)

  let unchanged = 0
  let repaired = 0
  let linksAdded = 0
  let refused = 0
  let noBracket = 0
  let bracketNoNames = 0
  let bracketNoNamesShown = 0
  // ⚠️ ITS OWN COUNTER, NOT FOLDED INTO `refused`. r29: a counter keyed on the
  // first matching branch reports precedence, not causation — and these two
  // refusals mean completely different things. `refused` is a runaway bracket;
  // this is a decision that belongs to a human and is not this script's.
  let compoundRefused = 0
  let compoundRefusedShown = 0
  // ⚠️ AND A PER-PRODUCT COUNTER BESIDE THE PER-LINK ONE. The first run with
  // this guard reported `already complete: 27` where the previous run said 22,
  // because a product whose ONLY candidate was refused falls through to
  // `toAdd.length === 0` and lands in `unchanged`. The buckets still summed to
  // the cohort, so no number was false — but "already complete" was labelling
  // five products that were not complete, they were refused. r29 again: a
  // counter keyed on the first matching branch reports precedence, not cause.
  let compoundOnlyProducts = 0
  const addedByName = new Map<string, number>()
  const BATCH = 400

  // ⚠️ RESOLVE EACH INGREDIENT NAME ONCE PER RUN, NOT ONCE PER LINK. 55,958
  // links across ~9,200 products draw on only a few thousand DISTINCT names —
  // "salt" alone is 1,500 of them. Calling findOrCreateIngredient per link
  // would be ~56,000 upserts against a database whose last outage (r24) came
  // from exactly this kind of volume. A memo collapses it by more than ten
  // times WITHOUT reimplementing the helper, so classification and
  // normalisation stay in one place (r37: read the module, don't duplicate it).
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
    const storedByProduct = new Map<string, Set<string>>()
    // One INSERT per batch of products rather than one per product.
    const pendingRows: Prisma.ProductIngredientCreateManyInput[] = []
    try {
      const links = await prisma.productIngredient.findMany({
        where: { productId: { in: batch.map((r) => r.id) } },
        select: { productId: true, ingredient: { select: { name: true } } },
      })
      for (const l of links) {
        let set = storedByProduct.get(l.productId)
        if (set === undefined) {
          set = new Set<string>()
          storedByProduct.set(l.productId, set)
        }
        set.add(l.ingredient.name)
      }
    } catch (err) {
      log(`ERROR batch at ${i}: ${String(err)}`)
      log(String(err instanceof Error ? err.stack : err))
      continue
    }

    for (const row of batch) {
      try {
        const declaration = extractLabelStatements(row.ingredientsTextRaw).declaration
        const inner = trailingParentheticalContents(declaration)
        if (inner === null) {
          noBracket++
          continue
        }
        // THE AUTHORISING SET: names the trailing bracket itself produces.
        const fromBracket = new Set(
          parseIngredientsText(inner, { skipLabelStatements: true }).map((p) => p.name),
        )
        if (fromBracket.size === 0) {
          // ⚠️ THIS WAS THE SAME COUNTER AS "no bracket" AND THEY ARE NOT THE
          // SAME THING — r29: a counter keyed on the first matching branch
          // reports precedence, not causation. A trailing bracket that yields
          // no NAMES is a note, a percentage or a function rather than a
          // sub-ingredient list: meanings #3, #5 and #8 in
          // claude/ingredient-parenthetical-classification.md. Correctly
          // skipped, but it has to be counted and SAMPLED separately or the
          // skip rate cannot be read.
          bracketNoNames++
          if (bracketNoNamesShown < 20) {
            bracketNoNamesShown++
            log(`NONAMES ${row.id}  bracket: ${inner.slice(0, 90)}`)
          }
          continue
        }

        const parsed = parseIngredientsText(row.ingredientsTextRaw)
        const stored = storedByProduct.get(row.id) ?? new Set<string>()
        const candidates = parsed.filter((p) => fromBracket.has(p.name) && !stored.has(p.name))

        const toAdd = []
        let compoundHere = false
        for (const p of candidates) {
          const covered = compoundAlreadyRepresented(p.name, stored)
          if (covered !== null) {
            compoundRefused++
            compoundHere = true
            if (compoundRefusedShown < 20) {
              compoundRefusedShown++
              log(`COMPOUND ${row.id}  ${row.name}`)
              log(`        would add "${p.name}" but "${covered}" is already stored`)
            }
            continue
          }
          toAdd.push(p)
        }

        if (toAdd.length === 0) {
          if (compoundHere) compoundOnlyProducts++
          else unchanged++
          continue
        }
        if (toAdd.length > MAX_ADDS_PER_PRODUCT) {
          refused++
          log(`REFUSE ${row.id}  ${row.name}`)
          log(`        ${toAdd.length} names from one bracket — needs a human`)
          log(`        tail: ...${row.ingredientsTextRaw.slice(-110)}`)
          continue
        }

        for (const p of toAdd) addedByName.set(p.name, (addedByName.get(p.name) ?? 0) + 1)
        linksAdded += toAdd.length
        repaired++
        shown++
        detail(`${DRY_RUN ? 'WOULD' : 'ADDED'} ${row.id}  ${row.name}`)
        detail(`        bracket: ${inner.slice(0, 110)}`)
        detail(`        +${toAdd.length}: ${JSON.stringify(toAdd.map((p) => p.name))}`)

        if (!DRY_RUN) {
          for (const p of toAdd) {
            const ingredientId = await resolveIngredientId(p.name)
            if (ingredientId === null) continue
            pendingRows.push({
              productId: row.id,
              ingredientId,
              isOrganicSourced: p.isOrganicSourced,
              listPosition: p.listPosition,
              isTrace: p.isTrace,
              concentrationNote: p.concentrationNote,
            })
          }
        }
      } catch (err) {
        log(`ERROR ${row.id}: ${String(err)}`)
        log(String(err instanceof Error ? err.stack : err))
      }
    }
    // skipDuplicates: a name may already be linked under a row this product
    // shares with another parsed alias. A collision is a no-op, never an
    // error and never an overwrite — which also makes this script RESUMABLE:
    // re-running after an interruption finds the written products "already
    // complete" and carries on.
    if (pendingRows.length > 0) {
      try {
        await prisma.productIngredient.createMany({ data: pendingRows, skipDuplicates: true })
      } catch (err) {
        log(`ERROR insert for batch at ${i} (${pendingRows.length} rows): ${String(err)}`)
        log(String(err instanceof Error ? err.stack : err))
      }
    }
    if ((i + BATCH) % 4000 === 0) {
      log(`  ... ${Math.min(i + BATCH, slice.length)}/${slice.length}` +
          `  (${ingredientIdCache.size} distinct names resolved)`)
    }
  }

  log('\n--- SUMMARY ---')
  log(`products in cohort                 : ${slice.length}`)
  log(`no trailing parenthetical          : ${noBracket}`)
  log(`bracket present, yields no names   : ${bracketNoNames}   (note/percentage/function)`)
  log(`already complete                   : ${unchanged}`)
  log(`${DRY_RUN ? 'would repair                       ' : 'repaired                           '}: ${repaired}`)
  log(`${DRY_RUN ? 'links to add                       ' : 'links added                        '}: ${linksAdded}`)
  log(`refused (>${MAX_ADDS_PER_PRODUCT} from one bracket)        : ${refused}`)
  log(`refused, compound already stored   : ${compoundRefused} links across ${compoundOnlyProducts} products   (item 28, a human's call)`)

  const top = [...addedByName.entries()].sort((a, b) => b[1] - a[1]).slice(0, 40)
  if (top.length > 0) {
    log(`\nlinks added, by ingredient (top 40):`)
    for (const [n, c] of top) log(`  ${String(c).padStart(6)}  ${n}`)
  }
  log('')
  log('EVERY NAME ABOVE SHOULD BE SOMETHING THAT BELONGS INSIDE A BRACKET AT')
  log('THE END OF A LABEL — an enrichment vitamin, a colour, a seasoning, a')
  log('sub-ingredient of a compound. A name that could only come from the MAIN')
  log('list means the bracket extraction is wrong, and nothing should be')
  log('written until that is understood.')
  log(`\nlog written to ${LOG_FILE}`)
}

main()
  .catch((err) => {
    log(`FATAL: ${String(err)}`)
    log(String(err instanceof Error ? err.stack : err))
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
}
