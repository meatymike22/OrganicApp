// READ-ONLY. Would attaching CAS numbers from the EPA's FDAFOODSUBS export
// actually reach our ingredients? Measured before anything is built.
//
// WHY THIS IS A PROBE AND NOT AN INGEST. The project has called CAS numbers
// "the real fix for this whole class" three times -- every false match in the
// r24 Prop 65 round was a string-matching error, and `pumpernickel` contains
// `nickel`. So a CAS backbone is obviously worth having IF it lands on the
// ingredients we actually hold. That is the open question, and there is a
// specific reason to doubt it: the export carries ONE preferred name per
// substance, in CAS-index style -- "Oils, savory, summer", not "summer savory
// oil" -- and no synonym column. Our names come off food labels.
//
// ⚠️ THE DECIDING NUMBER IS NOT "HOW MANY OF THEIR 3,128 WE MATCH". It is what
// share of our ingredient-to-product LINKS would gain a CAS number, because an
// identifier on `natural flavor` (82,691 products) is worth more than one on
// four hundred substances nobody's label mentions. Both are printed; the
// weighted one is the one to read.
//
// Matching runs through the REAL normalizeIngredientName, the same function
// that produced every stored Ingredient.name. Comparing raw export strings to
// normalized stored names would understate the overlap and would be the same
// mistake as sizing a code path in SQL (r38/r39).
//
// Usage (PowerShell, from mcelroys-trust-profile):
//   npx tsx scripts/probe-cas-match.ts
import 'dotenv/config'
import { PrismaClient, Prisma } from '@prisma/client'
import { PrismaPg } from '@prisma/adapter-pg'
import { parse } from 'csv-parse/sync'
import fs from 'node:fs'
import path from 'node:path'
import { normalizeIngredientName } from '../src/lib/ingredientNormalization'

const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL })
const prisma = new PrismaClient({ adapter, queryPlanCacheMaxSize: 0 } as unknown as ConstructorParameters<typeof PrismaClient>[0])

const CSV = process.argv[2] ?? path.join('data', 'Chemical List FDAFOODSUBS-2026-11-16.csv')

fs.mkdirSync('./logs', { recursive: true })
const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const LOG_FILE = path.join('./logs', `probe-cas-match-${stamp}.txt`)
function log(line: string) {
  console.log(line)
  fs.appendFileSync(LOG_FILE, line + '\n')
}

async function slowQuery<T>(query: Prisma.PrismaPromise<T>): Promise<T> {
  const [, result] = await prisma.$transaction([
    prisma.$executeRawUnsafe(`SET LOCAL statement_timeout = '20min'`),
    query,
  ])
  return result as T
}

type Row = Record<string, string>

async function main() {
  log(`log: ${LOG_FILE}`)
  log(`csv: ${CSV}`)

  // bom: true strips the BOM the export leads with, which would otherwise
  // make the first column key "﻿DTXSID" and silently read as absent.
  const records = parse(fs.readFileSync(CSV), {
    columns: true,
    bom: true,
    skip_empty_lines: true,
    relax_column_count: true,
  }) as Row[]
  log(`\n${records.length.toLocaleString()} records in the export`)

  const withCas = records.filter((r) => (r.CASRN ?? '').trim() !== '')
  log(`  with a CASRN: ${withCas.length.toLocaleString()}`)

  // normalized preferred name -> CASRN
  const byName = new Map<string, { cas: string; preferred: string }>()
  let unnormalisable = 0
  for (const r of withCas) {
    const preferred = (r['PREFERRED NAME'] ?? '').trim()
    if (preferred === '') continue
    const n = normalizeIngredientName(preferred)
    if (n === null) { unnormalisable++; continue }
    if (!byName.has(n)) byName.set(n, { cas: r.CASRN.trim(), preferred })
  }
  log(`  distinct normalised names: ${byName.size.toLocaleString()}`)
  log(`  names the normaliser rejects: ${unnormalisable.toLocaleString()}`)

  // Our ingredients, with how far each one reaches.
  const ours = await slowQuery(prisma.$queryRaw<{ name: string; links: bigint }[]>`
    SELECT i.name, COALESCE(pi.n, 0) AS links
      FROM "Ingredient" i
      LEFT JOIN (SELECT "ingredientId", count(*) n FROM "ProductIngredient" GROUP BY 1) pi
             ON pi."ingredientId" = i.id`)
  const totalLinks = ours.reduce((n, r) => n + Number(r.links), 0)
  log(`\n${ours.length.toLocaleString()} ingredient rows, ${totalLinks.toLocaleString()} product links`)

  const matched = ours.filter((r) => byName.has(r.name))
  const matchedLinks = matched.reduce((n, r) => n + Number(r.links), 0)

  log('\n--- COVERAGE OF OUR CATALOGUE ---')
  log(`  ingredient rows gaining a CAS : ${matched.length.toLocaleString()} of ${ours.length.toLocaleString()} (${((matched.length / ours.length) * 100).toFixed(1)}%)`)
  log(`  PRODUCT LINKS COVERED         : ${matchedLinks.toLocaleString()} of ${totalLinks.toLocaleString()} (${((matchedLinks / totalLinks) * 100).toFixed(1)}%)   <-- the deciding number`)

  log('\n--- COVERAGE OF THEIR LIST ---')
  const theirsMatched = new Set(matched.map((r) => r.name))
  log(`  export names we hold: ${theirsMatched.size.toLocaleString()} of ${byName.size.toLocaleString()} (${((theirsMatched.size / byName.size) * 100).toFixed(1)}%)`)

  const top = [...ours].sort((a, b) => Number(b.links) - Number(a.links))
  log('\n--- THE 30 WIDEST-REACHING INGREDIENTS, AND WHETHER THEY GAIN A CAS ---')
  log('  (this is what the percentage above actually means in practice)')
  for (const r of top.slice(0, 30)) {
    const hit = byName.get(r.name)
    log(`  ${hit ? 'CAS ' + hit.cas.padEnd(13) : '--'.padEnd(17)} ${String(Number(r.links)).padStart(7)}  ${r.name}`)
  }

  log('\n--- THE 25 WIDEST-REACHING INGREDIENTS WITH NO MATCH ---')
  log('  (what a CAS backbone would still not reach)')
  for (const r of top.filter((x) => !byName.has(x.name)).slice(0, 25)) {
    log(`  ${String(Number(r.links)).padStart(7)}  ${r.name}`)
  }

  log('\n--- 15 EXPORT NAMES WE DO NOT HOLD ---')
  log('  (reading these says whether the misses are a naming-style problem)')
  for (const [n, v] of [...byName.entries()].filter(([n]) => !theirsMatched.has(n)).slice(0, 15)) {
    log(`  ${v.cas.padEnd(14)} ${v.preferred}`)
  }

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
