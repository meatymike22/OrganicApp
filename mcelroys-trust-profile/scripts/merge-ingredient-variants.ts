// Folds a misspelled ingredient row into its correctly-spelled twin.
//
// WHY A SEPARATE SCRIPT FROM repair-ingredients.ts. That one re-parses every
// stored name through the current normalizer and moves whatever the rules now
// produce. It cannot reach these, because a typo is not a parse problem:
// "potasium bromate" normalises to "potasium bromate". Each pair below is a
// human identification of one substance spelled two ways, so the list is
// hard-coded, short, and justified row by row — the CURATED_BRAND precedent
// from r33, for the same reason: the automated premise does not exist.
//
// Found 2026-11-16 by reading all 37 ingredients that carry a Prop 65
// assessment. r24's own lesson, applied to r24's output: read the match list,
// not the match count.
//
// ⚠️ THE OTHER 20 MALFORMED ROWS ARE NOT HERE AND MUST NOT BE ADDED.
// "malted barley flour potassium bromate" and
// "lactase natural flavors nitrous oxide sea salt disodium" are COMPOUND
// rows: several ingredients stored as one. Their assessments are correct —
// those products really do contain potassium bromate and nitrous oxide — so
// the fix is splitting the row (item 28), not merging it into one of its
// parts. Merging would silently delete the other ingredients.
//
// Usage (PowerShell, from mcelroys-trust-profile):
//   npx tsx scripts/merge-ingredient-variants.ts          (dry run)
//   npx tsx scripts/merge-ingredient-variants.ts --live
import 'dotenv/config'
import { PrismaClient } from '@prisma/client'
import { PrismaPg } from '@prisma/adapter-pg'
import fs from 'node:fs'
import path from 'node:path'

const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL })
const prisma = new PrismaClient({
  adapter,
  queryPlanCacheMaxSize: 0,
  transactionOptions: { maxWait: 30_000, timeout: 120_000 },
} as unknown as ConstructorParameters<typeof PrismaClient>[0])

const DRY_RUN = !process.argv.includes('--live')

fs.mkdirSync('./logs', { recursive: true })
const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const LOG_FILE = path.join('./logs', `merge-ingredient-variants${DRY_RUN ? '-dryrun' : ''}-${stamp}.txt`)
function log(line: string) {
  console.log(line)
  fs.appendFileSync(LOG_FILE, line + '\n')
}

// Each pair is one substance, spelled two ways. The note is the evidence.
const PAIRS: { loser: string; winner: string; why: string }[] = [
  { loser: 'potasium bromate', winner: 'potassium bromate',
    why: 'single-letter typo; both carry OEHHA cancer, substance "Bromate", CAS 15541-45-4' },
  { loser: 'carbon-monoxide', winner: 'carbon monoxide',
    why: 'hyphen for space; both carry OEHHA developmental toxicity, CAS 630-08-0' },
  { loser: "o'phenylphenol", winner: 'o-phenylphenol',
    why: 'apostrophe for hyphen; both carry OEHHA cancer, CAS 90-43-7' },
  { loser: 'butylated hydroxyanisole e320', winner: 'butylated hydroxyanisole',
    why: 'name with its E-number appended; both carry OEHHA cancer, CAS 25013-16-5' },
]

// ⚠️ DELIBERATELY NOT INCLUDED: `bromate`. It is a fragment, and OEHHA lists
// bromate salts separately — potassium bromate (7758-01-2) and sodium bromate
// among them. Guessing which would attach a cancer listing to the wrong
// substance, which is the exact failure the r24 guard list exists to prevent.

async function main() {
  log(`log: ${LOG_FILE}`)
  log(DRY_RUN ? 'DRY RUN — nothing will be written. Re-run with --live to apply.' : 'LIVE RUN')

  let merged = 0
  let linksMoved = 0
  let linksCollapsed = 0
  let assessmentsDropped = 0
  let refused = 0

  for (const pair of PAIRS) {
    log(`\n=== ${JSON.stringify(pair.loser)} -> ${JSON.stringify(pair.winner)}`)
    log(`    ${pair.why}`)

    const loser = await prisma.ingredient.findUnique({ where: { name: pair.loser } })
    const winner = await prisma.ingredient.findUnique({ where: { name: pair.winner } })
    if (loser === null || winner === null) {
      log(`    SKIP — ${loser === null ? 'loser' : 'winner'} row not found (already merged?)`)
      continue
    }

    // Anything attached that this script does not know how to move is a stop,
    // not a warning. Research on a row is the one thing that must never be
    // silently discarded (r38: a human correction and real research get their
    // own columns precisely so a re-run cannot undo them).
    const studies = await prisma.ingredientStudy.count({ where: { ingredientId: loser.id } })
    const asParent = await prisma.productIngredient.count({ where: { parentIngredientId: loser.id } })
    if (studies > 0 || asParent > 0) {
      refused++
      log(`    REFUSED — loser carries ${studies} studies and is parent of ${asParent} links.`)
      log('    Moving those is a different job than a spelling merge. Left untouched.')
      continue
    }

    // RE-VERIFY THE DUPLICATION HERE rather than trusting the query that
    // justified the pair. An assessment on the loser that the winner does not
    // already hold is information, and dropping it would lose a real listing.
    const la = await prisma.ingredientAuthorityAssessment.findMany({ where: { ingredientId: loser.id } })
    const wa = await prisma.ingredientAuthorityAssessment.findMany({ where: { ingredientId: winner.id } })
    const key = (a: { authority: string; classificationCode: string; substanceName: string | null; casNumber: string | null }) =>
      [a.authority, a.classificationCode, a.substanceName ?? '', a.casNumber ?? ''].join('|')
    const winnerKeys = new Set(wa.map(key))
    const orphans = la.filter((a) => !winnerKeys.has(key(a)))
    if (orphans.length > 0) {
      refused++
      log(`    REFUSED — ${orphans.length} assessment(s) on the loser are NOT on the winner:`)
      for (const a of orphans) log(`      ${a.authority} ${a.classificationCode} ${a.substanceName} ${a.casNumber}`)
      log('    Merging would delete a real listing. Left untouched.')
      continue
    }
    log(`    ${la.length} assessment(s) on the loser, all duplicates of the winner's — safe to drop`)

    const loserLinks = await prisma.productIngredient.findMany({ where: { ingredientId: loser.id } })
    const winnerProductIds = new Set(
      (await prisma.productIngredient.findMany({
        where: { ingredientId: winner.id, productId: { in: loserLinks.map((l) => l.productId) } },
        select: { productId: true },
      })).map((l) => l.productId)
    )
    const toMove = loserLinks.filter((l) => !winnerProductIds.has(l.productId))
    const toCollapse = loserLinks.filter((l) => winnerProductIds.has(l.productId))
    log(`    links: ${loserLinks.length} total — ${toMove.length} repoint, ${toCollapse.length} collapse (product already links to the winner)`)

    if (!DRY_RUN) {
      await prisma.$transaction([
        // A collapsing link is dropped rather than merged field-by-field: the
        // winner's row already represents this substance on that product, and
        // these losers carry no organic marking, position or note worth
        // preserving (checked in the dry run before this ran).
        prisma.productIngredient.deleteMany({
          where: { ingredientId: loser.id, productId: { in: toCollapse.map((l) => l.productId) } },
        }),
        prisma.productIngredient.updateMany({
          where: { ingredientId: loser.id },
          data: { ingredientId: winner.id },
        }),
        prisma.ingredientAuthorityAssessment.deleteMany({ where: { ingredientId: loser.id } }),
        prisma.ingredient.delete({ where: { id: loser.id } }),
      ])
    }

    merged++
    linksMoved += toMove.length
    linksCollapsed += toCollapse.length
    assessmentsDropped += la.length
    log(`    ${DRY_RUN ? 'WOULD MERGE' : 'MERGED'}`)
  }

  log('\n--- SUMMARY ---')
  log(`pairs ${DRY_RUN ? 'to merge' : 'merged'}        : ${merged} of ${PAIRS.length}`)
  log(`refused for review      : ${refused}`)
  log(`product links repointed : ${linksMoved}`)
  log(`duplicate links dropped : ${linksCollapsed}`)
  log(`duplicate assessments   : ${assessmentsDropped}`)
  log(`\nlog written to ${LOG_FILE}`)
}

main()
  .catch((e) => {
    const msg = e instanceof Error ? `${e.name}: ${e.message}\n${e.stack ?? ''}` : String(e)
    fs.appendFileSync(LOG_FILE, `[ERROR] ${msg}\n`)
    console.error(e)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
