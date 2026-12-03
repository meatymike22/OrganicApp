/**
 * FDA Substances Added to Food — READ-ONLY probe. No --live, no writes, no DDL.
 *
 * Parses the inventory, asserts the figures measured on 2026-12-02, classifies
 * every citation, and measures what the join would actually reach across the
 * WHOLE ingredient catalogue rather than a head sample.
 *
 *   npx tsx scripts/probe-fda-substances.ts
 *   npx tsx scripts/probe-fda-substances.ts --selftest
 *
 * The file is not in git (data/ is gitignored) and is re-downloadable:
 *   https://www.hfpappexternal.fda.gov/scripts/fdcc/cfc/XMLService.cfm?method=downloadxls&set=FoodSubstances
 * ⚠️ Neither the container nor the device shell can fetch it — the proxy
 * returns 403 on CONNECT — so it is downloaded by hand into data/.
 */
import 'dotenv/config'
import fs from 'node:fs'
import path from 'node:path'
import { parse } from 'csv-parse/sync'
import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient } from '@prisma/client'
import {
  buildSubstance, decodeCp1252, findHeaderRow, isPlaceholderId, matchKey,
  presentableCitations, selftest, sourceRevision, unwrapExcelT,
  type CitationKind, type FdaSubstance,
} from '@/lib/fdaSubstances'

const args = process.argv.slice(2)
const SELFTEST = args.includes('--selftest')
const FILE = args.find((a) => !a.startsWith('--')) ?? './data/FoodSubstances.csv'

const LOG_DIR = './logs'
fs.mkdirSync(LOG_DIR, { recursive: true })
const LOG_FILE = path.join(LOG_DIR, `probe-fda-substances-${new Date().toISOString().replace(/[:.]/g, '-')}.txt`)
const lines: string[] = []
const log = (s = '') => { console.log(s); lines.push(s) }
const flush = () => fs.writeFileSync(LOG_FILE, lines.join('\n') + '\n')

// ⚠️ ASSERT MEASURED FIGURES INSIDE THE PROBE (r37) so a later run prints
// !! DRIFT rather than quietly describing a different file. The pin is the
// edition, not a date we chose — r24's revision gate.
const EXPECT = {
  revision: '9/8/2026',
  rows: 3970,
  // ⚠️ 690, NOT 691, AND THE DIFFERENCE IS A REAL SUBSTANCE.
  // The first hand-measurement of this file used startswith('977') and got
  // 691. The strict shape /^977\d{3}-\d{2}-\d$/ gets 690. The row between
  // them is 97766-50-2 SHELLAC WAX — a genuine CAS Registry Number that
  // happens to begin 977. Under the loose rule it would have been discarded
  // as an FDA placeholder and dropped from the join, and shellac is what
  // confectioner's glaze is made of: 2,657 of our products carry that name.
  // Updated deliberately after reading the row, not to make the assert pass.
  placeholderIds: 690,
  realCasrns: 3278,
  blankIds: 2,
  nlfg: 8,
  delisted: 8,
  distinctEffects: 42,
}

function assertFigure(what: string, got: number | string, want: number | string) {
  const ok = got === want
  log(`  ${ok ? 'ok  ' : '!! DRIFT'} ${what.padEnd(34)} ${String(got).padStart(7)}${ok ? '' : `   expected ${want}`}`)
  return ok
}

async function main() {
  if (SELFTEST) {
    log('--- fdaSubstances selftest (no file, no database) ---')
    const ok = selftest(log)
    log('')
    log('  ⚠️ THAT WAS THE SELFTEST. No file was read and no database touched.')
    log('     For the real thing:  npx tsx scripts/probe-fda-substances.ts')
    flush()
    if (!ok) process.exitCode = 1
    return
  }

  if (!fs.existsSync(FILE)) {
    log(`!! ${FILE} not found.`)
    log('   Download it by hand (neither shell can reach FDA through the proxy):')
    log('   https://www.hfpappexternal.fda.gov/scripts/fdcc/cfc/XMLService.cfm?method=downloadxls&set=FoodSubstances')
    flush()
    process.exitCode = 1
    return
  }

  // ⚠️ cp1252, NOT utf-8. Reading as utf-8 throws on byte 0x92; reading as
  // latin1 silently yields a control character that looks like data.
  const text = decodeCp1252(fs.readFileSync(FILE))
  // ⚠️ relax_quotes IS REQUIRED, AND THE STRICT PARSER WAS RIGHT TO COMPLAIN.
  // FDA's "Excel web format" export wraps values in Excel's T() function and
  // leaves the field unquoted: =T("4547"). RFC 4180 says a non-quoted field
  // must not contain a quote, so csv-parse throws INVALID_OPENING_QUOTE on
  // field 32 of the first data row. Python's csv module accepts the same file
  // without a murmur.
  //
  // TWO PARSERS DISAGREED AND THE STRICTER ONE WAS CORRECT — the file really
  // is malformed. relax_quotes tells csv-parse to read those quotes as
  // literal characters, which is what unwrapExcelT() then strips. Noted
  // rather than silently switched, because "the other parser was happy" is
  // how a lossy read gets adopted (r24: a format conversion can silently drop
  // semantics).
  const rows: string[][] = parse(text, {
    relax_column_count: true,
    relax_quotes: true,
    skip_empty_lines: false,
    bom: true,
  })

  log(`FDA Substances Added to Food — ${FILE}`)
  log('')
  const rev = sourceRevision(rows)
  const hdrAt = findHeaderRow(rows)
  log('===== THE FILE =====')
  let clean = true
  clean = assertFigure('source revision', rev ?? '(none)', EXPECT.revision) && clean
  if (hdrAt < 0) { log('  !! no header row found'); flush(); process.exitCode = 1; return }
  log(`  header row index                   ${String(hdrAt).padStart(7)}`)

  const headers = rows[hdrAt].map((h) => unwrapExcelT(h).trim())
  const data = rows.slice(hdrAt + 1).filter((r) => r.length === headers.length)
  const subs: FdaSubstance[] = data.map((r) => buildSubstance(Object.fromEntries(headers.map((h, i) => [h, r[i] ?? ''])), headers))

  clean = assertFigure('data rows', subs.length, EXPECT.rows) && clean
  clean = assertFigure('977-series placeholder ids', subs.filter((s) => isPlaceholderId(s.rawId)).length, EXPECT.placeholderIds) && clean
  clean = assertFigure('real CASRNs', subs.filter((s) => s.casrn).length, EXPECT.realCasrns) && clean
  clean = assertFigure('blank ids', subs.filter((s) => !s.rawId).length, EXPECT.blankIds) && clean
  clean = assertFigure('no longer FEMA GRAS', subs.filter((s) => s.flags.includes('no_longer_fema_gras')).length, EXPECT.nlfg) && clean
  clean = assertFigure('delisted', subs.filter((s) => s.flags.includes('delisted')).length, EXPECT.delisted) && clean
  const effects = new Set(subs.flatMap((s) => s.effects))
  clean = assertFigure('distinct technical effects', effects.size, EXPECT.distinctEffects) && clean

  // ⚠️ TWO ENCODINGS OF ONE FACT, CROSS-CHECKED RATHER THAN TRUSTED.
  // NLFG appears as a name suffix AND in the FEMA status column. If they ever
  // disagree, one of them is being parsed wrong.
  const bySuffix = subs.filter((s) => /--\s*NLFG\s*$/i.test(s.rawName)).length
  const byColumn = subs.filter((s) => s.flags.includes('no_longer_fema_gras')).length
  log(`  ${bySuffix === byColumn ? 'ok  ' : '!! '} NLFG: ${bySuffix} by name suffix, ${byColumn} after merging the status column`)

  log('')
  log('===== CITATIONS, CLASSIFIED =====')
  const kinds = new Map<CitationKind, number>()
  for (const s of subs) for (const c of s.citations) kinds.set(c.kind, (kinds.get(c.kind) ?? 0) + 1)
  for (const [k, n] of [...kinds.entries()].sort((a, b) => b[1] - a[1])) {
    log(`  ${k.padEnd(16)} ${String(n).padStart(6)}`)
  }
  const withContact = subs.filter((s) => s.citations.some((c) => c.kind === 'food_contact')).length
  const onlyContact = subs.filter((s) => s.citations.length > 0 && s.citations.every((c) => c.kind === 'food_contact')).length
  log('')
  log(`  substances carrying ANY food-contact citation   ${String(withContact).padStart(5)}`)
  log(`  substances whose citations are ONLY food-contact ${String(onlyContact).padStart(4)}`)
  log('  ⚠️ Those are packaging and processing-surface regulations. Printing')
  log('     them on an ingredient page would state something true about a')
  log('     rubber article and false about the food.')

  log('')
  log('===== WHAT THE JOIN REACHES =====')
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) })
  try {
    const idx = new Map<string, FdaSubstance>()
    for (const s of subs) {
      for (const n of [s.name, ...s.otherNames]) {
        const k = matchKey(n)
        if (k && !idx.has(k)) idx.set(k, s)
      }
    }
    log(`  index: ${idx.size.toLocaleString()} normalised names (substance + synonyms)`)

    const ours = await prisma.$queryRaw<{ name: string; productCount: number }[]>`
      SELECT name, "productCount" FROM "Ingredient" WHERE "productCount" > 0`
    let hitNames = 0, hitLinks = 0, missLinks = 0
    let presentable = 0
    const misses: { name: string; n: number }[] = []
    for (const r of ours) {
      const s = idx.get(matchKey(r.name))
      if (s) {
        hitNames++; hitLinks += r.productCount
        if (presentableCitations(s).length > 0) presentable += r.productCount
      } else {
        missLinks += r.productCount
        misses.push({ name: r.name, n: r.productCount })
      }
    }
    const tot = hitLinks + missLinks
    log(`  our ingredients with products        ${ours.length.toLocaleString()}`)
    log(`  matched to an FDA substance          ${hitNames.toLocaleString()} names`)
    log(`  product-links reached                ${hitLinks.toLocaleString()}  (${(100 * hitLinks / tot).toFixed(1)}%)`)
    log(`  …of those, with a PRESENTABLE citation ${presentable.toLocaleString()}`)
    log('')
    log('  biggest unmatched, which is the honest half of the picture:')
    for (const m of misses.sort((a, b) => b.n - a.n).slice(0, 15)) {
      log(`    ${m.name.slice(0, 36).padEnd(36)} ${String(m.n).padStart(7)}`)
    }
    log('  ⚠️ An additive inventory does not contain foods, mixtures or')
    log('     functional classes. r43 found the same boundary at CTX:')
    log('     "garlic has no CASRN because garlic is not a substance."')
  } catch (e) {
    log(`FAILED: ${e instanceof Error ? `${e.name}: ${e.message}` : String(e)}`)
    if (e instanceof Error && e.stack) log(e.stack)
    process.exitCode = 1
  } finally {
    await prisma.$disconnect()
  }

  if (!clean) {
    log('')
    log('!! One or more measured figures drifted. The file is not the edition')
    log('   this probe was written against. Re-read it before trusting anything')
    log('   above, and update EXPECT deliberately rather than to make it pass.')
    process.exitCode = 1
  }
  log('')
  log(`Log written to ${LOG_FILE}`)
  flush()
}

main()
