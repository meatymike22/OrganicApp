// Would the EPA CTX API close the CAS gap the local CSV could not?
//
// r41 measured the FDAFOODSUBS CSV on disk: 3,128 records, every one with a
// CASRN, public domain. EXACT-NAME MATCH REACHED 13.8% OF LINKS (405 of
// 127,268 rows) — below the 30% threshold stated before that probe. It was
// banked rather than dropped because the MISSES ARE NAMING STYLE, not
// absence:
//
//   salt         -> Sodium chloride
//   niacin       -> Nicotinic acid
//   soy lecithin -> Lecithin
//
// So 13.8% is a FLOOR, and synonyms are what close it. That is the premise
// this probe exists to test, and it is testable in twelve requests.
//
// ⚠️ SECTION 1 IS A KILL CRITERION, STATED BEFORE THE RUN. Twelve names that
// FAILED the local exact match are sent one at a time and the answers are
// printed in full. If fewer than six resolve to a CASRN, the API does not
// know our vocabulary either, the premise is wrong, and NOTHING ELSE SHOULD
// BE BUILT ON IT. The scale pass is skipped automatically in that case.
//
// Only if it survives does section 2 measure the real rate, weighted by
// product links, against the 13.8% floor.
//
// ⚠️ THE API KEY IS READ FROM THE ENVIRONMENT AND NEVER PRINTED, LOGGED OR
// ECHOED — not in a URL, not in an error, not in the log file. The same rule
// as ANTHROPIC_API_KEY.
//
// READ-ONLY. It writes nothing to the database and has no --live.
//
//   npx tsx scripts/probe-ctx-cas-match.ts
//   npx tsx scripts/probe-ctx-cas-match.ts --limit 400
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
const LOG_FILE = path.join('./logs', `probe-ctx-cas-match-${stamp}.txt`)
function log(line: string) {
  console.log(line)
  fs.appendFileSync(LOG_FILE, line + '\n')
}

// The twelve names section 1 tests. Each one is a real ingredient we hold in
// quantity, and each FAILED the local exact-name match in r41.
const KILL_SET = [
  'salt', 'niacin', 'soy lecithin', 'sugar', 'citric acid', 'vitamin c',
  'baking soda', 'cream of tartar', 'red 40', 'xanthan gum',
  'vitamin e', 'corn starch',
]
const KILL_THRESHOLD = 6

// Field names taken from the OpenAPI spec's ChemicalBatchSearchResult and
// ChemicalSearchAll schemas, NOT from memory. `searchValue` is the echo of
// the input; `searchName` is the kind of name that matched (approved name,
// synonym, …). ⚠️ THE FIRST VERSION OF THIS PROBE KEYED ON `searchWord`,
// WHICH EXISTS IN NEITHER SCHEMA, so every key was the empty string and the
// run reported 0 of 1200 matched — a completely believable number.
type Hit = {
  dtxsid?: string
  casrn?: string
  preferredName?: string
  searchValue?: string
  searchName?: string
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
let notFound = 0
let httpErrors = 0

// Every call goes through here so the key lives in exactly one place and
// cannot reach a log line. On failure the STATUS and the PATH are reported,
// never the headers.
async function ctx(pathname: string, body?: string): Promise<unknown | null> {
  const url = `${BASE}${pathname}`
  try {
    const res = await fetch(url, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        'x-api-key': API_KEY as string,
        accept: 'application/json',
        ...(body === undefined ? {} : { 'content-type': 'text/plain' }),
      },
      ...(body === undefined ? {} : { body }),
    })
    if (res.status === 400) {
      // The spec defines 400 on this endpoint as "Data not found" — an
      // ABSENCE, not a malformed request. Counted, not reported as a failure.
      notFound++
      return null
    }
    if (!res.ok) {
      httpErrors++
      log(`  HTTP ${res.status} on ${pathname.slice(0, 70)}`)
      return null
    }
    return (await res.json()) as unknown
  } catch (err) {
    log(`  FETCH FAILED on ${pathname.slice(0, 70)}: ${String(err)}`)
    log(String(err instanceof Error ? err.stack : err))
    return null
  }
}

function firstHitWithCas(payload: unknown): Hit | null {
  const list = Array.isArray(payload) ? payload : payload === null ? [] : [payload]
  for (const row of list as Hit[]) {
    if (row && typeof row.casrn === 'string' && row.casrn.length > 0) return row
  }
  return null
}

async function section1(): Promise<boolean> {
  log('--- SECTION 1: THE KILL CRITERION ---')
  log('Twelve names that FAILED the local exact match. Each answer printed in')
  log(`full. Fewer than ${KILL_THRESHOLD} resolving to a CASRN means the premise is wrong.\n`)
  let resolved = 0
  for (const name of KILL_SET) {
    const payload = await ctx(`/chemical/search/equal/${encodeURIComponent(name)}`)
    const hit = firstHitWithCas(payload)
    if (hit) {
      resolved++
      log(`  ok    ${name.padEnd(18)} -> ${String(hit.preferredName ?? '?').padEnd(34)} CAS ${hit.casrn}`)
    } else {
      log(`  MISS  ${name.padEnd(18)} -> nothing with a CASRN`)
    }
    await sleep(250)
  }
  log(`\n  resolved ${resolved} of ${KILL_SET.length} (threshold ${KILL_THRESHOLD})`)
  const pass = resolved >= KILL_THRESHOLD
  log(pass
    ? '  PREMISE HOLDS — the API knows names the local CSV did not.'
    : '  ⛔ PREMISE FAILS — the API does not know our vocabulary either.\n' +
      '  Do not build the CAS backbone on this. Record the number and stop.')
  return pass
}

async function section2() {
  log('\n--- SECTION 2: THE REAL RATE, WEIGHTED BY PRODUCT LINKS ---')
  const ours = await slowQuery(prisma.$queryRaw<{ name: string; links: bigint }[]>`
    SELECT i.name, count(pi."productId") AS links
    FROM "Ingredient" i
    JOIN "ProductIngredient" pi ON pi."ingredientId" = i.id
    GROUP BY i.name
    ORDER BY count(pi."productId") DESC
    LIMIT ${LIMIT}
  `)
  const totalLinks = await slowQuery(
    prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM "ProductIngredient"`,
  )
  const allLinks = Number(totalLinks[0].n)
  const sampleLinks = ours.reduce((a, r) => a + Number(r.links), 0)
  log(`  top ${ours.length} ingredient names cover ${sampleLinks} of ${allLinks} links` +
      ` (${((100 * sampleLinks) / allLinks).toFixed(1)}%)`)

  // ⚠️ ONE REQUEST PER NAME, DELIBERATELY, AND THE BATCH IS NOT USED.
  // The POST batch takes 200 values at once, but the spec gives its body as
  // "a plain string" under content type application/json, which does not say
  // whether that means raw EOL-separated text or a JSON-encoded string. The
  // first version guessed text/plain, got an empty array back, and
  // Array.isArray([]) accepted it as a successful batch — reporting 0 of 1200
  // matched, which looked exactly like a real finding about the API.
  //
  // Section 1 PROVED the GET form works on ten of twelve names. So the
  // measurement uses the call that is known to work rather than the one that
  // would be faster: 1,200 sequential requests is about four minutes, and a
  // measurement whose method is uncertain is worth nothing at any speed.
  let matchedNames = 0
  let matchedLinks = 0
  const unmatched: { name: string; links: number }[] = []
  const examples: string[] = []

  for (let i = 0; i < ours.length; i++) {
    const r = ours[i]
    const payload = await ctx(`/chemical/search/equal/${encodeURIComponent(r.name)}`)
    const hit = firstHitWithCas(payload)
    if (hit) {
      matchedNames++
      matchedLinks += Number(r.links)
      if (examples.length < 25 && (hit.preferredName ?? '').toLowerCase() !== r.name.toLowerCase()) {
        examples.push(
          `  ${r.name.padEnd(26)} -> ${String(hit.preferredName ?? '?').padEnd(30)} CAS ${hit.casrn}`,
        )
      }
    } else {
      unmatched.push({ name: r.name, links: Number(r.links) })
    }
    await sleep(150)
    if ((i + 1) % 200 === 0) {
      log(`  ... ${i + 1}/${ours.length}  matched ${matchedNames} names / ${matchedLinks} links`)
    }
  }

  log(`\n  names matched            : ${matchedNames} of ${ours.length}`)
  log(`  LINKS matched            : ${matchedLinks} of ${allLinks}` +
      `  (${((100 * matchedLinks) / allLinks).toFixed(1)}% of the catalogue)`)
  log(`  r41 local CSV floor      : 13.8%`)
  log(`  within this sample       : ${((100 * matchedLinks) / sampleLinks).toFixed(1)}%`)
  log(`  "data not found" (400)   : ${notFound}`)
  log(`  other HTTP errors        : ${httpErrors}`)

  log('\n  SYNONYM RESOLUTIONS — our name on the left, theirs on the right.')
  log('  THIS is what the local CSV could not do, and it is the whole premise.')
  for (const e of examples) log(e)

  log('\n  THE BIGGEST NAMES STILL UNMATCHED — read these, do not just count them.')
  log('  A real substance here is a synonym gap worth one more lookup; a junk')
  log('  name here is the OCR class and belongs to a different problem.')
  for (const u of unmatched.sort((a, b) => b.links - a.links).slice(0, 40)) {
    log(`  ${String(u.links).padStart(7)}  ${u.name}`)
  }
}

async function main() {
  log(`log: ${LOG_FILE}`)
  log('READ-ONLY. Writes nothing to the database.\n')
  if (!API_KEY) {
    log('⛔ CTX_API_KEY is not set.')
    log('Add a line to mcelroys-trust-profile/.env (gitignored):')
    log('    CTX_API_KEY=<the key>')
    log('Nothing else is needed, and the key is never printed by this script.')
    process.exitCode = 1
    return
  }
  const pass = await section1()
  if (!pass) {
    log('\nStopping before the scale pass, by the stated kill criterion.')
    return
  }
  await section2()
  log(`\nlog written to ${LOG_FILE}`)
}

main()
  .catch((err) => {
    log(`FATAL: ${String(err)}`)
    log(String(err instanceof Error ? err.stack : err))
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
