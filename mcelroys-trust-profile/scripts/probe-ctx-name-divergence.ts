// Find the CAS matches that are probably WRONG, so a refusal rule can be
// built from evidence instead of from my assumptions.
//
// The 2026-11-19 run resolved 353 of 1,200 names, 42.5% of catalogue links.
// Three of the 25 readable resolutions were the wrong substance, and the
// colour probe then found four more. ⚠️ THOSE ERRORS DO NOT LOOK ALIKE, and
// no single test finds them:
//
//   turmeric              -> Curcumin                   a CONSTITUENT of the food
//   cochineal extract     -> Carminic acid              same shape
//   ascorbic acid         -> DL-Ascorbic acid           wrong STEREOISOMER
//   monocalcium phosphate -> Calcium hydrogen phosphate  a DIFFERENT SALT
//   blue 1                -> "Blue 1" 1341-88-4          wrong of TWO hits
//   red 3                 -> "Red 3"  1342-25-2          wrong of TWO hits
//
// So this prints three buckets, one per class, and NONE OF THEM IS A VERDICT.
// Word overlap alone cannot judge a match: `salt` -> Sodium chloride and
// `dextrose` -> D-Glucose share no words and are both CORRECT, while
// `turmeric` -> Curcumin shares none and is wrong. These are ROUTERS, not
// rules — r38's lesson, that a signal useless as a rule can be excellent at
// deciding which rows a human should read.
//
// ⚠️ WHY THERE IS NO HAND-WRITTEN FOOD LEXICON HERE. The refusal rule wants
// to know "is our name a whole food". Writing that list from memory —
// turmeric, paprika, garlic, ginger… — is how r33's productBrand was built,
// and it was ~15,900 wrong against ~600 right. The list comes out of bucket
// A after reading it.
//
// READ-ONLY. No --live. The key is read from CTX_API_KEY and never printed.
//
//   npx tsx scripts/probe-ctx-name-divergence.ts
//   npx tsx scripts/probe-ctx-name-divergence.ts --limit 300
import 'dotenv/config'
import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient, Prisma } from '@prisma/client'
import * as fs from 'fs'
import * as path from 'path'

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

const limitArg = process.argv.indexOf('--limit')
const LIMIT = limitArg === -1 ? 1200 : Number(process.argv[limitArg + 1])

const API_KEY = process.env.CTX_API_KEY
const BASE = 'https://comptox.epa.gov/ctx-api'

fs.mkdirSync('./logs', { recursive: true })
const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const LOG_FILE = path.join('./logs', `probe-ctx-name-divergence-${stamp}.txt`)
function log(line: string) {
  console.log(line)
  fs.appendFileSync(LOG_FILE, line + '\n')
}

type Hit = { dtxsid?: string; casrn?: string; preferredName?: string }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
let notFound = 0
let httpErrors = 0

async function ctx(word: string): Promise<Hit[] | null> {
  try {
    const res = await fetch(`${BASE}/chemical/search/equal/${encodeURIComponent(word)}`, {
      headers: { 'x-api-key': API_KEY as string, accept: 'application/json' },
    })
    if (res.status === 400) { notFound++; return [] }
    if (!res.ok) { httpErrors++; log(`  HTTP ${res.status} for ${JSON.stringify(word)}`); return null }
    const payload = (await res.json()) as unknown
    return (Array.isArray(payload) ? payload : [payload]) as Hit[]
  } catch (err) {
    log(`  FETCH FAILED for ${JSON.stringify(word)}: ${String(err)}`)
    log(String(err instanceof Error ? err.stack : err))
    return null
  }
}

// Tokens for the overlap test. Punctuation becomes space so "DL-Ascorbic"
// splits, and a tiny stop list drops words that carry no identity.
const STOP = new Set(['of', 'and', 'the', 'acid', 'salt', 'oil', 'powder', 'extract'])
export function tokens(name: string): Set<string> {
  return new Set(
    name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(' ')
      .filter((t) => t.length > 2 && !STOP.has(t)),
  )
}

// ⚠️ Bucket C: a qualifier the REGISTRY adds that our name does not have.
// This is r24's RESTRICTIVE_QUALIFIER idea pointed at the registry instead of
// at OEHHA. `ascorbic acid` -> `DL-Ascorbic acid` differs by one prefix and
// is a different substance; food vitamin C is the L- isomer, 50-81-7.
const FORM_QUALIFIER =
  /\b(dl|[ld]|alpha|beta|gamma|delta|cis|trans|meta|ortho|para|anhydrous|hydrated|monohydrate|dihydrate|technical|native|racemic|iso|n|sec|tert)\b/gi

export function addedQualifiers(ours: string, theirs: string): string[] {
  const oursHas = new Set((ours.toLowerCase().match(FORM_QUALIFIER) ?? []).map((s) => s.toLowerCase()))
  const out: string[] = []
  for (const m of theirs.toLowerCase().match(FORM_QUALIFIER) ?? []) {
    const q = m.toLowerCase()
    if (!oursHas.has(q) && !out.includes(q)) out.push(q)
  }
  return out
}

type Row = { name: string; links: bigint }

async function main() {
  log(`log: ${LOG_FILE}`)
  log('READ-ONLY. Three buckets of SUSPECT matches, for hand review.')
  log('None of them is a verdict — they decide which rows a human reads.\n')
  if (!API_KEY) {
    log('⛔ CTX_API_KEY is not set. Add it to mcelroys-trust-profile/.env')
    process.exitCode = 1
    return
  }

  const ours = await slowQuery(prisma.$queryRaw<Row[]>`
    SELECT i.name, count(pi."productId") AS links
    FROM "Ingredient" i
    JOIN "ProductIngredient" pi ON pi."ingredientId" = i.id
    GROUP BY i.name
    ORDER BY count(pi."productId") DESC
    LIMIT ${LIMIT}
  `)
  log(`  ${ours.length} names, by product links`)

  const noOverlap: { name: string; links: number; theirs: string; cas: string; dtxsid: string }[] = []
  const multiHit: { name: string; links: number; hits: Hit[] }[] = []
  const qualifier: { name: string; links: number; theirs: string; cas: string; added: string[] }[] = []
  let resolved = 0
  let contained = 0

  for (let i = 0; i < ours.length; i++) {
    const r = ours[i]
    const links = Number(r.links)
    const hits = await ctx(r.name)
    await sleep(150)
    if (hits === null) continue
    const withCas = hits.filter((h) => typeof h.casrn === 'string' && h.casrn.length > 0)
    if (withCas.length === 0) continue
    resolved++

    // Bucket B — more than one DISTINCT CASRN. Taking the first is what made
    // `blue 1` resolve to 1341-88-4 instead of 3844-45-9.
    const distinctCas = new Set(withCas.map((h) => h.casrn as string))
    if (distinctCas.size > 1) multiHit.push({ name: r.name, links, hits: withCas })

    const first = withCas[0]
    const theirs = first.preferredName ?? ''
    const ot = tokens(r.name)
    const tt = tokens(theirs)
    const shared = [...ot].filter((t) => tt.has(t))

    if (shared.length === 0) {
      // Bucket A — no shared identity word. Holds BOTH the food/constituent
      // errors and plenty of correct chemical-name resolutions.
      noOverlap.push({ name: r.name, links, theirs, cas: first.casrn as string, dtxsid: first.dtxsid ?? '' })
    } else {
      contained++
      // Bucket C — shares words AND the registry adds a form qualifier.
      const added = addedQualifiers(r.name, theirs)
      if (added.length > 0) {
        qualifier.push({ name: r.name, links, theirs, cas: first.casrn as string, added })
      }
    }
    if ((i + 1) % 200 === 0) log(`  ... ${i + 1}/${ours.length}  resolved ${resolved}`)
  }

  log(`\n  resolved with a CASRN : ${resolved} of ${ours.length}`)
  log(`  "data not found"      : ${notFound}`)
  log(`  other HTTP errors     : ${httpErrors}`)

  log(`\n=== BUCKET A — the registry's name shares NO identity word with ours`)
  log(`    ${noOverlap.length} names. THE FOOD/CONSTITUENT ERRORS LIVE HERE, and so do`)
  log(`    many correct matches: salt -> Sodium chloride and dextrose -> D-Glucose`)
  log(`    share nothing and are right. READ THEM; the refusal list comes from this.`)
  log(`    A FOOD on the left and a single COMPOUND on the right is the turmeric shape.`)
  for (const x of noOverlap.sort((a, b) => b.links - a.links)) {
    log(`  ${String(x.links).padStart(7)}  ${x.name.padEnd(30)} -> ${x.theirs.padEnd(38)} ${x.cas}`)
  }

  log(`\n=== BUCKET B — MORE THAN ONE distinct CASRN for one name`)
  log(`    ${multiHit.length} names. Taking the first hit is how \`blue 1\` got 1341-88-4`)
  log(`    instead of 3844-45-9. Every one of these needs the registry spelling`)
  log(`    checked before any CAS is stored.`)
  for (const x of multiHit.sort((a, b) => b.links - a.links)) {
    log(`  ${String(x.links).padStart(7)}  ${x.name}`)
    for (const h of x.hits.slice(0, 4)) {
      log(`           -> ${String(h.preferredName ?? '?').padEnd(38)} ${h.casrn}`)
    }
  }

  log(`\n=== BUCKET C — the registry adds a FORM qualifier ours does not have`)
  log(`    ${qualifier.length} names. r24's RESTRICTIVE_QUALIFIER idea aimed at the`)
  log(`    registry. \`ascorbic acid\` -> \`DL-Ascorbic acid\` differs by one prefix`)
  log(`    and is a different substance — food vitamin C is the L- isomer, 50-81-7.`)
  for (const x of qualifier.sort((a, b) => b.links - a.links)) {
    log(`  ${String(x.links).padStart(7)}  ${x.name.padEnd(30)} -> ${x.theirs.padEnd(38)} ${x.cas}   adds: ${x.added.join(', ')}`)
  }

  log(`\n--- SUMMARY ---`)
  log(`resolved                       : ${resolved}`)
  log(`  A: no shared identity word   : ${noOverlap.length}`)
  log(`  B: several distinct CASRNs   : ${multiHit.length}`)
  log(`  C: registry adds a qualifier : ${qualifier.length}`)
  log(`  shared a word, no qualifier  : ${contained - qualifier.length}`)
  log('')
  log('⚠️ THE BUCKETS OVERLAP, so these do not sum to `resolved`. A name can')
  log('have several CASRNs AND no shared word.')
  log('')
  log('The 42.5% figure from 2026-11-19 counted a name as matched when the')
  log('FIRST hit carried a CASRN. Bucket B is the part of that figure which')
  log('was never a single answer at all.')
  log(`\nlog written to ${LOG_FILE}`)
}

// ⚠️ ENTRYPOINT GUARD. Importing from this file must not run it: an
// importer's argv decides DRY_RUN/--live, so an unguarded entrypoint lets an
// unrelated --live run fire this one too (found in
// merge-ingredient-spelling-variants.ts, 2026-12-14). Read-only today, but the
// guard costs nothing and the next edit may not be read-only.
const INVOKED_DIRECTLY = /probe-ctx-name-divergence/.test(process.argv[1] ?? '')
if (!INVOKED_DIRECTLY) {
  // Imported for its exported predicates. Run nothing.
} else if (process.argv.includes('--selftest')) {
  let bad = 0
  const t = (label: string, ok: boolean) => { if (!ok) bad++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}`) }
  // Overlap: the correct matches that share nothing must still land in A, so
  // bucket A is explicitly NOT a verdict.
  t('salt / Sodium chloride share no identity word',
    [...tokens('salt')].filter((x) => tokens('Sodium chloride').has(x)).length === 0)
  t('turmeric / Curcumin share no identity word',
    [...tokens('turmeric')].filter((x) => tokens('Curcumin').has(x)).length === 0)
  t('corn starch / Starch DO share one',
    [...tokens('corn starch')].filter((x) => tokens('Starch').has(x)).length === 1)
  // "acid" is a stop word, so these overlap on "ascorbic" alone.
  t('ascorbic acid / DL-Ascorbic acid share "ascorbic"',
    [...tokens('ascorbic acid')].filter((x) => tokens('DL-Ascorbic acid').has(x)).length === 1)
  // Bucket C: the prefix is the whole difference.
  t('DL- is detected as an added qualifier',
    addedQualifiers('ascorbic acid', 'DL-Ascorbic acid').includes('dl'))
  t('no qualifier added when both carry it',
    addedQualifiers('beta carotene', 'beta-Carotene').length === 0)
  t('native is detected', addedQualifiers('carrageenan', 'Carrageenan, native').includes('native'))
  console.log(bad === 0 ? '\nname-divergence: all cases pass' : `\n${bad} FAILURES`)
  if (bad > 0) process.exitCode = 1
} else {
  main()
    .catch((err) => {
      log(`FATAL: ${String(err)}`)
      log(String(err instanceof Error ? err.stack : err))
      process.exitCode = 1
    })
    .finally(() => prisma.$disconnect())
}
