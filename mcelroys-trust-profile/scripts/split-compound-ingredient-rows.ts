// Item 28: split the compound ingredient rows, per Michael's rule.
//
//   "they should be stored as separate ingredients because they are
//    functionally separate ingredients"   (2026-12-14)
//
// The plan comes from scripts/probe-compound-split.ts, which is read-only and
// whose predicate sets this file IMPORTS rather than copies, so the two can
// never drift. Five dry runs: 67 -> 467 -> 401 names as each pass found a
// guard the last one was blind to. Final plan 401 names / 3,561 links.
//
// ⚠️ THIS IS THE FIRST DESTRUCTIVE DATA CHANGE SINCE r49. Every backfill since
// has been insert-only and has leaned on that for its safety argument. A split
// cannot be: the compound's own link has to go, or the product lists three
// things where the label lists two. So this script has the guards an
// insert-only one does not need.
//
// WHAT IT DOES NOT TOUCH: the compound Ingredient ROW. Only its product links
// move. The row is left in place carrying zero links, which is untidy and is
// deliberate - r43's live merge CRASHED AT ROW 94 on
// IngredientRegulatoryStatus_ingredientId_fkey because three of four inbound
// foreign keys had been handled and the fourth was found by the database. A
// compound row can carry studies, assessments and regulatory rows; not
// deleting it means none of those have to be repointed and none can be lost.
// Tidying the orphans is a separate, reversible job.
//
// ⚠️ AND EVERY FIELD ON THE LINK IS CARRIED TO BOTH HALVES. The link, not the
// ingredient, holds isOrganicSourced (the label's "*"), listPosition, isTrace
// and concentrationNote. "milk* and skim milk" and "water and less than .5%
// guar gum" are in the plan, so dropping these would silently discard an
// organic marker and a concentration note on rows that have them.
//
//   npx tsx scripts/split-compound-ingredient-rows.ts --live --floor 25
//   npx tsx scripts/split-compound-ingredient-rows.ts --floor 25   (dry run)
//   npx tsx scripts/split-compound-ingredient-rows.ts --selftest
import 'dotenv/config'
import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient, Prisma } from '@prisma/client'
import * as fs from 'fs'
import * as path from 'path'
import { splitCompoundName } from '@/lib/ingredientParsing'
import { normalizeIngredientName } from '@/lib/ingredientNormalization'
import { findOrCreateIngredient } from '@/lib/ingredientStore'
import { ATTESTED_JUNK } from './backfill-zero-ingredient-products'
import { SPLIT_ARTEFACTS, NOT_A_STANDALONE_SUBSTANCE } from './probe-compound-split'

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
const floorArg = process.argv.indexOf('--floor')
const FLOOR = floorArg === -1 ? null : Number(process.argv[floorArg + 1])

fs.mkdirSync('./logs', { recursive: true })
const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const LOG_FILE = path.join('./logs', `split-compound${DRY_RUN ? '-dryrun' : ''}-${stamp}.txt`)
// ⚠️ THE BACKUP IS A FILE, NOT A TABLE. repair_backup_20261208 needed DDL, and
// DDL never goes through the Supabase MCP (prisma/migrations is tracked). This
// writes every link it is about to change, BEFORE changing it, with every
// column needed to put it back. No DDL, no permission, no stale snapshot.
const BACKUP_FILE = path.join('./logs', `split-compound-BACKUP-${stamp}.tsv`)
function log(line: string) {
  console.log(line)
  fs.appendFileSync(LOG_FILE, line + '\n')
}
let shown = 0
function detail(line: string) {
  if (shown < 25) console.log(line)
  fs.appendFileSync(LOG_FILE, line + '\n')
}

// ⚠️ 401/3561 FIRST, AND THE GUARD CORRECTLY REFUSED. The probe measured those
// at floor 25; then `cookies and cream flavor` went into NEVER_SPLIT, because
// that set is matched against the whole name and so protected the bare flavour
// while letting the "+ flavor" form split into "cookie" + "cream flavor". It
// carried exactly one link, so 401 -> 400 and 3561 -> 3560 and the arithmetic
// closes. The guard did its job: it caught a real change between the plan and
// the write, and the cause was known before anything was written.
const EXPECT_NAMES = 400
const EXPECT_LINKS = 3560

type NameRow = { name: string; links: number }
type LinkRow = {
  productId: string
  ingredientId: string
  name: string
  isOrganicSourced: boolean
  listPosition: number | null
  isTrace: boolean
  concentrationNote: string | null
}

function selftest() {
  let bad = 0
  const KNOWN = new Set(['riboflavin', 'folic acid', 'garlic powder', 'onion powder', 'diglycerides'])
  const known = (n: string) =>
    KNOWN.has(n) && !ATTESTED_JUNK.has(n) && !SPLIT_ARTEFACTS.has(n) &&
    !NOT_A_STANDALONE_SUBSTANCE.has(n)
  const eq = (name: string, want: string[]) => {
    const got = splitCompoundName(name, { isKnownIngredient: known })
    const ok = JSON.stringify(got) === JSON.stringify(want)
    if (!ok) bad++
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${JSON.stringify(name).slice(0, 40)} -> ${JSON.stringify(got)}`)
  }
  eq('riboflavin and folic acid', ['riboflavin', 'folic acid'])
  eq('onion and garlic powder', ['onion powder', 'garlic powder'])
  eq('mono and diglycerides', ['mono and diglycerides'])
  eq('cookies and cream flavor', ['cookies and cream flavor'])
  // ⚠️ The predicate is IMPORTED from the probe, so a drift between the plan
  // and the write is impossible. Asserted, because the whole safety argument
  // rests on the two agreeing.
  const sharesPredicate = NOT_A_STANDALONE_SUBSTANCE.has('mono') && SPLIT_ARTEFACTS.has('roasted sugar')
  if (!sharesPredicate) bad++
  console.log(`${sharesPredicate ? 'ok  ' : 'FAIL'} the probe's refusal sets are the ones in force here`)
  console.log(bad === 0 ? '\nall cases pass' : `\n${bad} FAILURES`)
  if (bad > 0) process.exitCode = 1
}

async function main() {
  log(`log   : ${LOG_FILE}`)
  log(`backup: ${BACKUP_FILE}`)
  log(DRY_RUN ? 'DRY RUN — nothing will be written.' : 'LIVE RUN')
  if (FLOOR === null) {
    log('\nREFUSED: --floor is required. The plan was measured at 25; see')
    log('scripts/probe-compound-split.ts for the ladder it was chosen from.')
    process.exitCode = 1
    return
  }
  log(`--floor ${FLOOR}`)
  log('⚠️ DESTRUCTIVE: this removes the compound link and writes one per half.')
  log('   The compound Ingredient ROW is left in place, so no foreign key to')
  log('   it is ever touched (r43 crashed at row 94 doing otherwise).\n')

  const all = await slowQuery(prisma.$queryRaw<NameRow[]>`
    SELECT i.name, count(pi."productId")::int AS links
    FROM "Ingredient" i
    LEFT JOIN "ProductIngredient" pi ON pi."ingredientId" = i.id
    GROUP BY i.name
  `)
  const attested = new Map<string, number>()
  for (const r of all) attested.set(r.name, r.links)

  const known = (n: string) =>
    !ATTESTED_JUNK.has(n) && !SPLIT_ARTEFACTS.has(n) &&
    !NOT_A_STANDALONE_SUBSTANCE.has(n) && (attested.get(n) ?? 0) >= FLOOR

  const plan = new Map<string, string[]>()
  let plannedLinks = 0
  for (const r of all) {
    if (!/ and | with |\//.test(r.name) || r.links === 0) continue
    const parts = [...new Set(
      splitCompoundName(r.name, { isKnownIngredient: known })
        .map((p) => normalizeIngredientName(p))
        .filter((p): p is string => p !== null),
    )]
    if (parts.length > 1) {
      plan.set(r.name, parts)
      plannedLinks += r.links
    }
  }
  log(`  ${plan.size} names to split, carrying ${plannedLinks} links`)
  if (plan.size !== EXPECT_NAMES || plannedLinks !== EXPECT_LINKS) {
    log(`!! DRIFT — the dry run of 2026-12-15 measured ${EXPECT_NAMES} names and`)
    log(`   ${EXPECT_LINKS} links at floor 25. The corpus or the rules moved;`)
    log(`   STOP and re-read the probe output before continuing.`)
    if (!DRY_RUN) {
      log('   Refusing to write on drift.')
      process.exitCode = 1
      return
    }
  }

  const links = await slowQuery(prisma.$queryRaw<LinkRow[]>`
    SELECT pi."productId", pi."ingredientId", i.name,
           pi."isOrganicSourced", pi."listPosition", pi."isTrace", pi."concentrationNote"
    FROM "ProductIngredient" pi
    JOIN "Ingredient" i ON i.id = pi."ingredientId"
    WHERE i.name = ANY(${[...plan.keys()]})
    ORDER BY pi."productId"
  `)
  log(`  ${links.length} product links fetched`)

  // The backup is written BEFORE anything changes, and it carries every column
  // needed to restore a link exactly.
  const backup = ['productId\tingredientId\tname\tisOrganicSourced\tlistPosition\tisTrace\tconcentrationNote']
  for (const l of links) {
    backup.push([l.productId, l.ingredientId, l.name, l.isOrganicSourced,
                 l.listPosition ?? '', l.isTrace, l.concentrationNote ?? ''].join('\t'))
  }
  fs.writeFileSync(BACKUP_FILE, backup.join('\n') + '\n')
  log(`  backup of all ${links.length} links written BEFORE any change`)

  const idCache = new Map<string, string | null>()
  async function idFor(name: string): Promise<string | null> {
    const hit = idCache.get(name)
    if (hit !== undefined) return hit
    const ing = await findOrCreateIngredient(prisma, name)
    const id = ing ? ing.id : null
    idCache.set(name, id)
    return id
  }

  let moved = 0
  let created = 0
  let removed = 0
  let failed = 0
  const BATCH = 200
  for (let i = 0; i < links.length; i += BATCH) {
    for (const l of links.slice(i, i + BATCH)) {
      // ⚠️ PER-ITEM ISOLATION (r43). One bad row must not abort 3,500 good ones.
      try {
        const parts = plan.get(l.name)
        if (!parts) continue
        const rows = []
        for (const p of parts) {
          const ingredientId = await idFor(p)
          if (ingredientId === null) continue
          rows.push({
            productId: l.productId,
            ingredientId,
            // every field carried from the link being replaced
            isOrganicSourced: l.isOrganicSourced,
            listPosition: l.listPosition,
            isTrace: l.isTrace,
            concentrationNote: l.concentrationNote,
          })
        }
        if (rows.length < 2) {
          log(`SKIP ${l.productId}  ${l.name}  — a half would not resolve`)
          continue
        }
        if (DRY_RUN) {
          moved++
          created += rows.length
          removed++
          if (shown < 25) {
            shown++
            detail(`WOULD ${l.productId}  ${l.name} -> ${parts.join(' + ')}`)
          }
          continue
        }
        await prisma.productIngredient.createMany({ data: rows, skipDuplicates: true })
        await prisma.productIngredient.delete({
          where: { productId_ingredientId: { productId: l.productId, ingredientId: l.ingredientId } },
        })
        moved++
        created += rows.length
        removed++
        shown++
        detail(`MOVED ${l.productId}  ${l.name} -> ${parts.join(' + ')}`)
      } catch (err) {
        failed++
        log(`ERROR ${l.productId} ${l.name}: ${String(err)}`)
        log(String(err instanceof Error ? err.stack : err))
      }
    }
    if ((i + BATCH) % 1000 === 0) log(`  ... ${Math.min(i + BATCH, links.length)}/${links.length}`)
  }

  log('\n--- SUMMARY ---')
  log(`compound names in the plan        : ${plan.size}`)
  log(`${DRY_RUN ? 'links that would move             ' : 'links moved                       '}: ${moved}`)
  log(`${DRY_RUN ? 'links that would be created       ' : 'links created                     '}: ${created}`)
  log(`${DRY_RUN ? 'compound links that would go      ' : 'compound links removed            '}: ${removed}`)
  log(`FAILED (left untouched)           : ${failed}`)
  log(`\nbackup: ${BACKUP_FILE}`)
  log('To reverse: re-create each row in that file and delete the halves it')
  log('names. The compound Ingredient rows were never deleted, so their ids')
  log('in that file are still valid.')
}

const INVOKED_DIRECTLY = /split-compound-ingredient-rows/.test(process.argv[1] ?? '')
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
