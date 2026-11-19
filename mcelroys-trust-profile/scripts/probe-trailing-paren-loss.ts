// Measure what the trailing-full-stop defect cost, by RUNNING THE REAL PARSER.
//
// The defect: a compound ingredient that ended the declaration and was
// followed by '.' had `after` === '.', which the mid-name-synonym branch read
// as more name — so `inside` was discarded as a synonym and every
// sub-ingredient of the last compound on the label was lost.
//
//   "Enriched flour (wheat flour, niacin, iron)."   -> 1 name, 3 LOST
//   "Enriched flour (wheat flour, niacin, iron)"    -> 4 names, correct
//
// 28,602 published products (12.2%) end that way. BUT A SQL PROXY IS NOT A
// MEASUREMENT OF A CODE PATH (r38: 2,727 in SQL vs 845 from the real path),
// so this runs parseIngredientsText over real stored declarations.
//
// ⚠️ WHY THERE IS A CONTROL COHORT. Comparing a fresh parse against the
// stored rows conflates EVERY parser change since each product was imported
// — that is exactly what made r39's first backfill propose deleting sugar,
// salt and natural flavor. So two cohorts are measured:
//
//   TREATMENT  declaration ends ')' then '.'   <- the fix changes these
//   CONTROL    declaration ends ')', no period <- the fix cannot change these
//
// Parser evolution hits both equally. The DIFFERENCE between their
// missing-name rates is the trailing-period effect, and nothing else.
//
// ⚠ NO BACKSLASH REGEX IN SQL INSIDE A TEMPLATE LITERAL. The first version
// of this file wrote '\\)[[:space:]]*\\.[[:space:]]*$'; the template literal
// ate the backslashes and Postgres received a bare unescaped ')', failing
// with "parentheses () not balanced". The project's standing rule already
// said this — '\\s+' arrives as 's+' — and it was followed for the
// whitespace and forgotten for the punctuation. Bracket expressions [)] and
// [.] cannot be eaten, so they are used throughout instead.
//
// READ-ONLY. There is no --live.
//
//   npx tsx scripts/probe-trailing-paren-loss.ts
//   npx tsx scripts/probe-trailing-paren-loss.ts --sample 400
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

async function slowQuery<T>(query: Prisma.PrismaPromise<T>): Promise<T> {
  const [, result] = await prisma.$transaction([
    prisma.$executeRawUnsafe(`SET LOCAL statement_timeout = '20min'`),
    query,
  ])
  return result as T
}

const sampleArg = process.argv.indexOf('--sample')
const SAMPLE = sampleArg === -1 ? 1500 : Number(process.argv[sampleArg + 1])

fs.mkdirSync('./logs', { recursive: true })
const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const LOG_FILE = path.join('./logs', `probe-trailing-paren-loss-${stamp}.txt`)
function log(line: string) {
  console.log(line)
  fs.appendFileSync(LOG_FILE, line + '\n')
}
const CONSOLE_SAMPLE = 20
let shown = 0
function detail(line: string) {
  if (shown < CONSOLE_SAMPLE) console.log(line)
  fs.appendFileSync(LOG_FILE, line + '\n')
}

// Measured 2026-11-17. A later run that prints !! DRIFT is telling you the
// corpus moved and these figures are stale, not that the probe is broken.
const EXPECT_TREATMENT = 28602
const EXPECT_CONTROL = 8333

type Row = { id: string; name: string; ingredientsTextRaw: string }

type CohortResult = {
  label: string
  products: number
  withMissing: number
  missingNames: number
  tally: Map<string, number>
  // STORED BUT NOT PARSED — what a REPLACE would delete. The fix itself is
  // purely additive, so this should come out roughly EQUAL in both cohorts;
  // a treatment excess would mean the fix removes something unintended.
  withExtra: number
  extraNames: number
  extraTally: Map<string, number>
}

async function runCohort(label: string, rows: Row[]): Promise<CohortResult> {
  const res: CohortResult = {
    label,
    products: rows.length,
    withMissing: 0,
    missingNames: 0,
    tally: new Map(),
    withExtra: 0,
    extraNames: 0,
    extraTally: new Map(),
  }

  // STORED NAMES ARE FETCHED IN BATCHES, not per product. The first version
  // wrapped each product's link query in slowQuery(), which opens a
  // transaction with SET LOCAL — 3,000 transactions to read 3,000 short
  // lists. One query per 400 products instead; the per-product query was
  // never at risk of the 30 s timeout, only the cohort scans are.
  const BATCH = 400
  const storedByProduct = new Map<string, Set<string>>()
  for (let i = 0; i < rows.length; i += BATCH) {
    const ids = rows.slice(i, i + BATCH).map((r) => r.id)
    try {
      const links = await prisma.productIngredient.findMany({
        where: { productId: { in: ids } },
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
      log(`ERROR ${label} batch at ${i}: ${String(err)}`)
      log(String(err instanceof Error ? err.stack : err))
    }
  }

  for (const row of rows) {
    try {
      const parsed = new Set(parseIngredientsText(row.ingredientsTextRaw).map((p) => p.name))
      const stored = storedByProduct.get(row.id) ?? new Set<string>()
      const missing = [...parsed].filter((n) => !stored.has(n))
      const extra = [...stored].filter((n) => !parsed.has(n))
      if (extra.length > 0) {
        res.withExtra++
        res.extraNames += extra.length
        for (const n of extra) res.extraTally.set(n, (res.extraTally.get(n) ?? 0) + 1)
      }
      if (missing.length === 0) continue
      res.withMissing++
      res.missingNames += missing.length
      for (const n of missing) res.tally.set(n, (res.tally.get(n) ?? 0) + 1)
      if (label === 'TREATMENT') {
        shown++
        detail(`MISSING ${row.id}  ${row.name}`)
        detail(`        raw tail: ...${row.ingredientsTextRaw.slice(-90)}`)
        detail(`        ${missing.length} not stored: ${JSON.stringify(missing.slice(0, 12))}`)
      }
    } catch (err) {
      // ⚠ A SCRIPT THAT ONLY console.errors LOSES ITS OWN FAILURE (r39).
      log(`ERROR ${label} ${row.id}: ${String(err)}`)
      log(String(err instanceof Error ? err.stack : err))
    }
  }
  return res
}

function report(r: CohortResult) {
  const perProduct = r.products === 0 ? 0 : r.missingNames / r.products
  log(`\n--- ${r.label} ---`)
  log(`products sampled                 : ${r.products}`)
  log(`products missing >=1 parsed name : ${r.withMissing}` +
      ` (${r.products ? ((100 * r.withMissing) / r.products).toFixed(1) : '0'}%)`)
  log(`names not stored, total          : ${r.missingNames}`)
  log(`names not stored, per product    : ${perProduct.toFixed(3)}`)
  const top = [...r.tally.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25)
  if (top.length > 0) {
    log(`top names the parser produces but the database does not hold:`)
    for (const [n, c] of top) log(`  ${String(c).padStart(6)}  ${n}`)
  }

  const extraPer = r.products === 0 ? 0 : r.extraNames / r.products
  log(`\n  WOULD BE DELETED BY A REPLACE (stored, no longer parsed)`)
  log(`  products with >=1 such name    : ${r.withExtra}` +
      ` (${r.products ? ((100 * r.withExtra) / r.products).toFixed(1) : '0'}%)`)
  log(`  names, total                   : ${r.extraNames}`)
  log(`  names, per product             : ${extraPer.toFixed(3)}`)
  const topX = [...r.extraTally.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20)
  for (const [n, c] of topX) log(`    ${String(c).padStart(6)}  ${n}`)
  return { perProduct, extraPer }
}

async function main() {
  log(`log: ${LOG_FILE}`)
  log('READ-ONLY. Measures the trailing-full-stop defect with the real parser.\n')

  const counts = await slowQuery(prisma.$queryRaw<{ treatment: bigint; control: bigint }[]>`
    SELECT
      count(*) FILTER (WHERE "ingredientsTextRaw" ~ '[)][[:space:]]*[.][[:space:]]*$') AS treatment,
      count(*) FILTER (WHERE "ingredientsTextRaw" ~ '[)][[:space:]]*$')               AS control
    FROM "Product"
    WHERE "publicationStatus" = 'published' AND "ingredientsTextRaw" IS NOT NULL
  `)
  const t = Number(counts[0].treatment)
  const c = Number(counts[0].control)
  log(`cohort sizes: treatment ${t}, control ${c}`)
  if (t !== EXPECT_TREATMENT || c !== EXPECT_CONTROL) {
    log(`!! DRIFT — expected treatment ${EXPECT_TREATMENT}, control ${EXPECT_CONTROL}`)
  }

  // md5(id) gives a stable pseudo-random sample, so two runs compare.
  const treatment = await slowQuery(prisma.$queryRaw<Row[]>`
    SELECT id, name, "ingredientsTextRaw"
    FROM "Product"
    WHERE "publicationStatus" = 'published'
      AND "ingredientsTextRaw" ~ '[)][[:space:]]*[.][[:space:]]*$'
    ORDER BY md5(id) LIMIT ${SAMPLE}
  `)
  const control = await slowQuery(prisma.$queryRaw<Row[]>`
    SELECT id, name, "ingredientsTextRaw"
    FROM "Product"
    WHERE "publicationStatus" = 'published'
      AND "ingredientsTextRaw" ~ '[)][[:space:]]*$'
    ORDER BY md5(id) LIMIT ${SAMPLE}
  `)
  log(`sampled ${treatment.length} treatment, ${control.length} control\n`)

  const tr = await runCohort('TREATMENT', treatment)
  const cr = await runCohort('CONTROL', control)
  const t2 = report(tr)
  const c2 = report(cr)
  const tPer = t2.perProduct
  const cPer = c2.perProduct

  log('\n--- WHAT THIS MEANS ---')
  log(`treatment ${tPer.toFixed(3)} missing names per product`)
  log(`control   ${cPer.toFixed(3)} missing names per product`)
  log(`difference ${(tPer - cPer).toFixed(3)} per product, attributable to the trailing full stop`)
  log(`projected over ${t} treatment products: ${Math.round((tPer - cPer) * t)} ingredient links`)
  log('')
  log('The CONTROL rate is the floor: those products cannot be affected by')
  log('this defect, so whatever they are missing is older parser evolution and')
  log('belongs to a different question. Only the DIFFERENCE justifies a')
  log('backfill, and a backfill over 28,602 products is a full-table operation')
  log('that needs a window (see the r24 outage).')
  log(`\nlog written to ${LOG_FILE}`)
}

main()
  .catch((err) => {
    log(`FATAL: ${String(err)}`)
    log(String(err instanceof Error ? err.stack : err))
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
