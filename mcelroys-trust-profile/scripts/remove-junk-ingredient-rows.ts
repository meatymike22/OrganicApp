// Removes INGREDIENT ROWS THAT ARE NOT INGREDIENTS, and their product links.
//
// WHY THIS IS A SEPARATE SCRIPT FROM THE REPAIR. repair-ingredients.ts
// re-parses a stored name and moves its links to whatever the parser now
// returns. That is the right tool when the name contains an ingredient. These
// rows do not contain one at all: `quot` is an HTML entity, `il 60510` is a
// postcode, `net wt` is packaging, `love` is marketing. There is nothing to
// re-parse and nowhere to move the links to, so they are deleted.
//
// ⚠️ THE LIST IS IMPORTED, NOT COPIED. ATTESTED_JUNK lives in
// backfill-zero-ingredient-products.ts, where it REFUSES these names on
// insert. Every name on it has already been measured and judged, in r41's
// census, r49's junk measurement, or the 2026-12-14 backlog check that
// followed r53 writing `boneless` to a live page. Copying it here would let
// the two lists drift, which is r37's rule and the reason r54's writer imports
// its predicate from the probe. A selftest below asserts the import is live.
//
// ⚠️ TWO SETS THAT LOOK LIKE REMOVAL LISTS AND ARE NOT. This was nearly the
// bug in this round.
//
//   NOT_A_STANDALONE_SUBSTANCE (probe-compound-split.ts) stops a name
//   AUTHORISING A SPLIT. It holds `spice`, `cultures`, `enzymes`, `flavor`,
//   `seasoning`. Those are legal declared ingredients — 21 CFR 101.22
//   expressly permits declaring spices collectively as "spices" — so a label
//   reading "SALT, SPICES, GARLIC" states `spices` as a real ingredient.
//   Deleting those rows would destroy label information we correctly hold.
//
//   COMPONENT_HEADING (backfill-zero-ingredient-products.ts) stops a heading
//   being INVENTED as an ingredient when a product has none. It holds
//   `cheese sauce` and `ice cream`, and that file's own comment says why they
//   are legitimate: "CHEESE SAUCE (water, cheddar cheese, ...)" declares
//   cheese sauce AS an ingredient and then decomposes it.
//
// Both answer "may this name be created or trusted?". This script answers
// "is this stored row a substance at all?". Same-shaped sets, different
// questions. Only ATTESTED_JUNK answers the second one.
//
// Usage:
//   npx tsx scripts/remove-junk-ingredient-rows.ts --selftest
//   npx tsx scripts/remove-junk-ingredient-rows.ts --census   (read-only survey)
//   npx tsx scripts/remove-junk-ingredient-rows.ts            (dry run — the plan)
//   npx tsx scripts/remove-junk-ingredient-rows.ts --live     (applies it)
import 'dotenv/config'
import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient, Prisma } from '@prisma/client'
import * as fs from 'fs'
import * as path from 'path'
import { ATTESTED_JUNK } from './backfill-zero-ingredient-products'

const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL })
const clientOptions = {
  adapter,
  queryPlanCacheMaxSize: 0,
  transactionOptions: { maxWait: 30_000, timeout: 120_000 },
} as unknown as ConstructorParameters<typeof PrismaClient>[0]
const prisma = new PrismaClient(clientOptions)

const DRY_RUN = !process.argv.includes('--live')
const CENSUS = process.argv.includes('--census')

async function slowQuery<T>(query: Prisma.PrismaPromise<T>): Promise<T> {
  const [, result] = await prisma.$transaction([
    prisma.$executeRawUnsafe(`SET LOCAL statement_timeout = '20min'`),
    query,
  ])
  return result as T
}

// A DISCLOSURE SENTENCE, NEVER AN INGREDIENT. r51 established this: the
// "bioengineered food" text is a disclosure required by 7 CFR 66 and is not a
// substance. The parser strips it on insert as of r51, so nothing legitimate
// can match this any more; what remains are the 3 rows r51 verified and left,
// each already published and each judged removable in that round's write-up.
// A pattern rather than three literal names because the stored forms are
// OCR-mangled ("mn 55440 usa bioengineered ent", "ar 72716 tains ...") and a
// name I transcribed by hand from a log is a name I can get wrong.
const BIOENGINEERING = /bioengineer/i

export function isRemovableJunk(name: string): boolean {
  return ATTESTED_JUNK.has(name) || BIOENGINEERING.test(name)
}

// CANDIDATES FOR A HUMAN TO READ, NEVER REMOVED BY THIS SCRIPT. r41's census
// put the address cohort at 2,123 links, and ATTESTED_JUNK enumerates only the
// thirteen names that census happened to name. The rest are still in the
// table. These patterns FIND them for review; the removal list stays explicit,
// because a pattern that deletes is how `<X> color` would have taken out
// `caramel color` at 13,788 links (r52, measured and rejected).
const ADDRESS_SHAPED: [RegExp, string][] = [
  [/\b[a-z]{2}\s+\d{5}(?:-\d{4})?\b/i, 'state + ZIP'],
  [/\bp\.?\s?o\.?\s*box\b/i, 'PO box'],
  [/\b(?:distributed|manufactured|imported|packed)\s+(?:by|for|in)\b/i, 'distribution phrase'],
  [/\b(?:inc|llc|ltd|corp|co)\.?$/i, 'company suffix'],
  [/\bwww\.|\.com\b|\bhttps?:/i, 'URL'],
  [/\b1[\s-]?8\d{2}[\s-]?\d{3}[\s-]?\d{4}\b/, 'phone number'],
]

function addressReason(name: string): string | null {
  for (const [re, why] of ADDRESS_SHAPED) if (re.test(name)) return why
  return null
}

// --- LOGGING ---
fs.mkdirSync('./logs', { recursive: true })
const stamp = new Date().toISOString().replace(/[:.]/g, '-')
// A SELFTEST IS ITS OWN MODE, not a dry run (see the note in
// repair-ingredients.ts — same defect, found the same afternoon).
const SELFTEST = process.argv.includes('--selftest')
const mode = SELFTEST ? '-selftest' : CENSUS ? '-census' : DRY_RUN ? '-dryrun' : '-live'
const LOG_FILE = path.join('./logs', `remove-junk${mode}-${stamp}.txt`)
const BACKUP_FILE = path.join('./logs', `remove-junk-backup-${stamp}.tsv`)
function log(...parts: unknown[]) {
  const line = parts.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')
  console.log(line)
  fs.appendFileSync(LOG_FILE, line + '\n')
}

type Row = { id: string; name: string; links: number; products: number; research: number }

async function load(): Promise<Row[]> {
  return slowQuery(prisma.$queryRaw<Row[]>`
    SELECT i.id, i.name,
           COALESCE(pi.n, 0)::int AS links,
           COALESCE(pi.p, 0)::int AS products,
           (COALESCE(s.n, 0) + COALESCE(r.n, 0) + COALESCE(a.n, 0))::int AS research
    FROM "Ingredient" i
    LEFT JOIN (SELECT "ingredientId", count(*) n, count(DISTINCT "productId") p
               FROM "ProductIngredient" GROUP BY 1) pi ON pi."ingredientId" = i.id
    LEFT JOIN (SELECT "ingredientId", count(*) n FROM "IngredientStudy" GROUP BY 1) s ON s."ingredientId" = i.id
    LEFT JOIN (SELECT "ingredientId", count(*) n FROM "IngredientRegulatoryStatus" GROUP BY 1) r ON r."ingredientId" = i.id
    LEFT JOIN (SELECT "ingredientId", count(*) n FROM "IngredientAuthorityAssessment" GROUP BY 1) a ON a."ingredientId" = i.id`)
}

async function census(rows: Row[]) {
  log(`\n=== CENSUS (read-only). ${rows.length.toLocaleString()} ingredient rows. ===\n`)

  const hits = rows.filter((r) => isRemovableJunk(r.name)).sort((x, y) => y.links - x.links)
  const live = hits.filter((r) => r.links > 0)
  log(`ON THE REMOVAL LIST AND STILL PRESENT: ${hits.length} rows, ${live.length} with live links`)
  log(`  links to remove: ${hits.reduce((a, r) => a + r.links, 0).toLocaleString()}`)
  log(`  products affected: ${hits.reduce((a, r) => a + r.products, 0).toLocaleString()}`)
  log(`  BLOCKED by research: ${hits.filter((r) => r.research > 0).length}`)
  log('')
  log(['name', 'links', 'products', 'research', 'why'].join('\t'))
  for (const r of hits) {
    const why = ATTESTED_JUNK.has(r.name) ? 'attested junk' : 'bioengineering disclosure'
    log([r.name, r.links, r.products, r.research, why].join('\t'))
  }

  // Names on the list that are already gone — proof the list is not stale.
  const present = new Set(rows.map((r) => r.name))
  const absent = [...ATTESTED_JUNK].filter((n) => !present.has(n))
  log(`\nON THE LIST, NO LONGER IN THE TABLE: ${absent.length}`)
  if (absent.length) log('  ' + absent.join(', '))

  // The unenumerated address cohort.
  const addr = rows
    .filter((r) => r.links > 0 && !isRemovableJunk(r.name) && addressReason(r.name))
    .sort((x, y) => y.links - x.links)
  log(`\n=== ADDRESS-SHAPED, NOT ON THE LIST — FOR REVIEW, NOT REMOVED ===`)
  log(`${addr.length} rows, ${addr.reduce((a, r) => a + r.links, 0).toLocaleString()} links`)
  log(`(r41's census put the whole address cohort at 2,123 links; ATTESTED_JUNK`)
  log(` enumerates 13 of those names. Read this table, then the confirmed names`)
  log(` get added to ATTESTED_JUNK where the insert path refuses them too.)`)
  log('')
  log(['name', 'links', 'products', 'research', 'shape'].join('\t'))
  for (const r of addr.slice(0, 200)) {
    log([r.name, r.links, r.products, r.research, addressReason(r.name)].join('\t'))
  }
  if (addr.length > 200) log(`... ${addr.length - 200} more, see the TSV`)
  fs.writeFileSync(
    BACKUP_FILE.replace('-backup-', '-address-candidates-'),
    ['name\tlinks\tproducts\tresearch\tshape', ...addr.map((r) => [r.name, r.links, r.products, r.research, addressReason(r.name)].join('\t'))].join('\n') + '\n'
  )
  log(`\nFull candidate list: ${BACKUP_FILE.replace('-backup-', '-address-candidates-')}`)
}

async function main() {
  log(`remove-junk-ingredient-rows  ${CENSUS ? 'CENSUS' : DRY_RUN ? 'DRY RUN' : '*** LIVE ***'}`)
  log(`started ${new Date().toISOString()}`)
  const rows = await load()

  if (CENSUS) {
    await census(rows)
    log(`\nLog written to ${LOG_FILE}`)
    return
  }

  const all = rows.filter((r) => isRemovableJunk(r.name))
  const held = all.filter((r) => r.research > 0)
  const plan = all.filter((r) => r.research === 0 && r.links > 0)
  const emptyRows = all.filter((r) => r.research === 0 && r.links === 0)

  log(`\nRows on the removal list: ${all.length}`)
  log(`  with links, removable:   ${plan.length}  (${plan.reduce((a, r) => a + r.links, 0).toLocaleString()} links)`)
  log(`  already linkless:        ${emptyRows.length}  (row deleted, nothing else to do)`)
  log(`  HELD, research attached: ${held.length}`)
  for (const r of held) log(`    hold: ${JSON.stringify(r.name)} — ${r.research} research record(s), ${r.links} links`)

  if (plan.length === 0 && emptyRows.length === 0) {
    log('\nNothing to do.')
    return
  }

  log('')
  log(['name', 'links', 'products'].join('\t'))
  for (const r of [...plan].sort((x, y) => y.links - x.links)) log([r.name, r.links, r.products].join('\t'))

  if (DRY_RUN) {
    log(`\nDRY RUN — nothing written. Re-run with --live to apply.`)
    log(`Log written to ${LOG_FILE}`)
    return
  }

  // --- LIVE ---
  // Back up every link before touching anything, same as r54's writer.
  const ids = plan.map((r) => r.id)
  const links = await slowQuery(prisma.$queryRaw<{ productId: string; ingredientId: string; listPosition: number | null; isTrace: boolean; isOrganicSourced: boolean; concentrationNote: string | null }[]>`
    SELECT "productId", "ingredientId", "listPosition", "isTrace", "isOrganicSourced", "concentrationNote"
    FROM "ProductIngredient" WHERE "ingredientId" = ANY(${ids})`)
  const byId = new Map(plan.map((r) => [r.id, r.name]))
  fs.writeFileSync(
    BACKUP_FILE,
    ['productId\tingredientId\tname\tlistPosition\tisTrace\tisOrganicSourced\tconcentrationNote',
     ...links.map((l) => [l.productId, l.ingredientId, byId.get(l.ingredientId) ?? '', l.listPosition ?? '', l.isTrace, l.isOrganicSourced, l.concentrationNote ?? ''].join('\t'))].join('\n') + '\n'
  )
  log(`\nBacked up ${links.length.toLocaleString()} links to ${BACKUP_FILE}`)

  let removedLinks = 0, removedRows = 0, failed = 0
  for (const r of [...plan, ...emptyRows]) {
    try {
      await prisma.$transaction([
        // A child row naming this pair as its parent would be left dangling.
        // The renderer treats an unresolvable parent as top-level, so this is
        // belt and braces, but a dangling pointer is a silent data bug and the
        // schema's own comment says so.
        prisma.productIngredient.updateMany({
          where: { parentIngredientId: r.id },
          data: { parentIngredientId: null },
        }),
        prisma.productIngredient.deleteMany({ where: { ingredientId: r.id } }),
        prisma.ingredient.delete({ where: { id: r.id } }),
      ])
      removedLinks += r.links
      removedRows++
    } catch (e) {
      failed++
      log(`  FAILED ${JSON.stringify(r.name)}: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  log(`\nDone. ${removedRows} rows deleted, ${removedLinks.toLocaleString()} product links removed, ${failed} failed.`)
  log(`\n⚠️ Ingredient.productCount is denormalised — re-run`)
  log(`   npx tsx scripts/sync-ingredient-product-count.ts`)
  log(`   so the related-products seed does not read stale rarity.`)
  log(`Log written to ${LOG_FILE}`)
}

function selftest() {
  let bad = 0
  const check = (ok: boolean, label: string) => { if (!ok) bad++; log(`${ok ? 'ok  ' : 'FAIL'} ${label}`) }

  // THE IMPORT IS LIVE. If ATTESTED_JUNK is ever copied into this file instead
  // of imported, these names drift silently and this check is the tripwire.
  check(ATTESTED_JUNK.has('quot'), 'ATTESTED_JUNK imported, not copied (quot present)')
  check(ATTESTED_JUNK.has('il 60510'), 'ATTESTED_JUNK imported, not copied (il 60510 present)')
  check(ATTESTED_JUNK.size > 40, `ATTESTED_JUNK has ${ATTESTED_JUNK.size} entries, not a stub`)

  // Removable.
  for (const n of ['quot', 'love', 'chip', 'used', 'dip', 'food', 'pain', 'sall', 'ud',
                   'il 60510', 'net wt', 'boneless', 'skinless', 'chicago', 'frito-lay',
                   'box 705 midtown station ny', 'mn 55440 usa bioengineered ent',
                   'ns a bioengineered food ingredient']) {
    check(isRemovableJunk(n), `removable: ${JSON.stringify(n)}`)
  }

  // ⚠️ NOT REMOVABLE, and these are the cases that make the round safe.
  // Every name here sits in NOT_A_STANDALONE_SUBSTANCE or COMPONENT_HEADING,
  // which this script deliberately does not read. If someone wires either set
  // into isRemovableJunk, these flip and the round stops.
  for (const n of ['spice', 'spices', 'cultures', 'enzymes', 'seasoning', 'flavor',
                   'natural flavor', 'cheese sauce', 'ice cream', 'organic', 'black',
                   'caramel color', 'artificial color', 'sugar', 'salt', 'water',
                   'red 40', 'mono and diglycerides', 'nut', 'noodle', 'eau',
                   'strawberry filling', 'hard cooked egg', 'mashed potato']) {
    check(!isRemovableJunk(n), `KEPT, not junk: ${JSON.stringify(n)}`)
  }

  // The address patterns find candidates without removing them.
  for (const n of ['batavia il 60510', 'p.o. box 705', 'distributed by kraft heinz',
                   'acme foods inc', 'www.example.com', '1-800-555-1212']) {
    check(addressReason(n) !== null, `address-shaped (review only): ${JSON.stringify(n)}`)
  }
  for (const n of ['sugar', 'red 40', 'cocoa butter', 'vitamin b12', 'blue 1']) {
    check(addressReason(n) === null, `not address-shaped: ${JSON.stringify(n)}`)
  }
  // A candidate is NOT a removal.
  check(!isRemovableJunk('acme foods inc'), 'address-shaped alone does not make it removable')

  log(bad === 0 ? `\nAll checks passed.` : `\n${bad} CHECK(S) FAILED.`)
  if (bad > 0) process.exitCode = 1
}

const INVOKED_DIRECTLY = /remove-junk-ingredient-rows/.test(process.argv[1] ?? '')
if (!INVOKED_DIRECTLY) {
  // Imported for isRemovableJunk. Run nothing.
} else if (process.argv.includes('--selftest')) {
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
