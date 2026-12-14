// Merge ingredient rows that are the SAME NAME spelled two ways.
//
// Two rules, declared separately so the report says which one grouped a set.
//
// 1. FDA SPELLING, for letter-level variants. Michael, 2026-11-19: "for the
//    letter level lets use what the FDA uses". That is a citable authority
//    instead of a popularity contest, and IT CHANGES THE ANSWER: we hold
//    `thiamine mononitrate` on 17,796 links and `thiamin mononitrate` on
//    12,495, so a most-links rule would pick `thiamine` — and 21 CFR 101.9
//    spells it "Thiamin". The minority form wins, on authority.
//
// 2. PUNCTUATION, for hyphen/space/missing-space variants (r42: 1,208 groups,
//    13,106 misfiled links). Same words, same meaning, so the most-linked
//    form wins and ties break alphabetically to keep runs reproducible.
//
// ⚠️ WHAT THIS DELIBERATELY DOES NOT DO: merge DIFFERENT NAMES for one
// substance. `tartrazine` and `yellow 5` are the same dye, and r43's colour
// probe proved it — they share CAS 1934-21-0. But those are what the two
// LABELS ACTUALLY SAY, and the project's own hierarchy puts the label's words
// above our derivation. Merging them would quote a label as saying something
// it does not. src/lib/curatedCas.ts joins them on CAS instead, which is why
// that file had to come first.
//
// ⚠️ AND IT REPOINTS RATHER THAN REFUSES. r41's merge-ingredient-variants.ts
// REFUSES a pair when the loser holds an assessment the winner lacks, which
// is right for a Prop 65 listing where guessing the substance is the r24
// failure. It is wrong here: these are one substance under two spellings, so
// a study on the loser BELONGS on the winner. r42 found the case that proves
// it — `high-oleic sunflower oil` carries 2 studies on 87 links while
// `high oleic sunflower oil` has 1,366 links and none, so repointing gives
// 1,366 products research context they should already have had.
//
//   npx tsx scripts/merge-ingredient-spelling-variants.ts --selftest
//   npx tsx scripts/merge-ingredient-spelling-variants.ts            (dry run)
//   npx tsx scripts/merge-ingredient-spelling-variants.ts --live
//   npx tsx scripts/merge-ingredient-spelling-variants.ts --live --limit 50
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

const DRY_RUN = !process.argv.includes('--live')
const limitArg = process.argv.indexOf('--limit')
const LIMIT = limitArg === -1 ? null : Number(process.argv[limitArg + 1])

// A group with more variants than this is not a spelling question.
const MAX_VARIANTS = 6

fs.mkdirSync('./logs', { recursive: true })
const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const LOG_FILE = path.join(
  './logs',
  `merge-spelling-variants${DRY_RUN ? '-dryrun' : ''}-${stamp}.txt`,
)
function log(line: string) {
  console.log(line)
  fs.appendFileSync(LOG_FILE, line + '\n')
}

// ───────────────────────────────── RULE 1: the FDA's spelling
// Each entry is a substitution toward the spelling a federal regulation uses,
// with the citation that justifies it. Nothing goes in this list without one.
export const FDA_SPELLING: { from: RegExp; to: string; cite: string }[] = [
  { from: /thiamine/g, to: 'thiamin', cite: '21 CFR 101.9(c)(8)(iv) — the nutrient table spells it "Thiamin", synonym "Thiamin—Vitamin B1"' },
  { from: /sulphate/g, to: 'sulfate', cite: 'US spelling throughout 21 CFR; e.g. "calcium sulfate" in 21 CFR 184.1230' },
  { from: /sulphite/g, to: 'sulfite', cite: '21 CFR 101.100(a)(4) — "sulfiting agents"' },
  { from: /colour/g, to: 'color', cite: '21 CFR 101.22 — "artificial color", "color additive"' },
  { from: /flavour/g, to: 'flavor', cite: '21 CFR 101.22 — "natural flavor", "artificial flavor"' },
  { from: /aluminium/g, to: 'aluminum', cite: 'US spelling in 21 CFR; e.g. "sodium aluminum phosphate" 21 CFR 182.90' },
  // ⚠️ THE ONLY SUBSTITUTION THAT NEEDS A BOUNDARY. The others are meant to
  // fire inside longer words — `colourant` -> `colorant`, `flavoured` ->
  // `flavored`, `metabisulphite` -> `metabisulfite` — and that is desirable.
  // `fibre` is not: the 2026-11-19 dry run turned OCR junk `fibret` into
  // `fibert`, which is a word that exists nowhere. The lookahead allows a
  // plural and nothing else.
  { from: /fibre(?=s?\b)/g, to: 'fiber', cite: '21 CFR 101.9 — "Dietary Fiber"' },
  { from: /yoghurt/g, to: 'yogurt', cite: '21 CFR 131.200 — "Yogurt"' },
]

export function fdaSpelling(name: string): string {
  let out = name
  for (const r of FDA_SPELLING) out = out.replace(r.from, r.to)
  return out
}

/** True when a name already uses every FDA spelling it could. */
export function isFdaCanonical(name: string): boolean {
  return fdaSpelling(name) === name
}

// ───────────────────────────── RULE 2: punctuation and whitespace
// Hyphens and dashes become spaces, runs of space collapse, and a space
// between a word and a trailing number is removed so `blue1` and `blue 1`
// land together — the missing-space class r42's rule could not see.
export function punctuationKey(name: string): string {
  return name
    .replace(/[-–—]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/(\D)\s+(\d+)$/, '$1$2')
    .trim()
}

export function mergeKey(name: string): string {
  return punctuationKey(fdaSpelling(name.toLowerCase()))
}

/**
 * The winner of a group. FDA-canonical forms are preferred OUTRIGHT, however
 * few links they carry; among equals the most-linked wins, and ties break
 * alphabetically so two runs agree.
 */
export function pickWinner(variants: { name: string; links: number }[]): string {
  const canonical = variants.filter((v) => isFdaCanonical(v.name))
  const pool = canonical.length > 0 ? canonical : variants
  return [...pool].sort((a, b) => (b.links - a.links) || a.name.localeCompare(b.name))[0].name
}

type Row = { id: string; name: string; links: bigint }

async function main() {
  log(`log: ${LOG_FILE}`)
  log(DRY_RUN ? 'DRY RUN — nothing will be written. Re-run with --live.' : 'LIVE RUN')
  log('')

  const all = await slowQuery(prisma.$queryRaw<Row[]>`
    SELECT i.id, i.name, count(pi."productId") AS links
    FROM "Ingredient" i
    LEFT JOIN "ProductIngredient" pi ON pi."ingredientId" = i.id
    GROUP BY i.id, i.name
  `)
  log(`  ${all.length} ingredient rows`)

  const groups = new Map<string, { id: string; name: string; links: number }[]>()
  for (const r of all) {
    const key = mergeKey(r.name)
    if (key.length === 0) continue
    const arr = groups.get(key) ?? []
    arr.push({ id: r.id, name: r.name, links: Number(r.links) })
    groups.set(key, arr)
  }
  const multi = [...groups.entries()].filter(([, v]) => v.length > 1)
  log(`  ${multi.length} groups hold more than one spelling`)

  // Sorted so the biggest appear first in the log and a --limit run is the
  // most consequential slice rather than an arbitrary one.
  multi.sort((a, b) => b[1].reduce((s, v) => s + v.links, 0) - a[1].reduce((s, v) => s + v.links, 0))
  const slice = LIMIT === null ? multi : multi.slice(0, LIMIT)
  if (LIMIT !== null) log(`  --limit ${LIMIT}: the ${slice.length} largest`)

  let merged = 0
  let refused = 0
  let failed = 0
  let losersRemoved = 0
  let linksMoved = 0
  let linksCollapsed = 0
  let positionsImproved = 0
  let parentsRepointed = 0
  let assessmentsMoved = 0
  let assessmentsDropped = 0
  let studiesMoved = 0
  let studiesDropped = 0
  let fdaDecided = 0

  for (const [key, variants] of slice) {
    if (variants.length > MAX_VARIANTS) {
      refused++
      log(`REFUSE "${key}" — ${variants.length} variants, not a spelling question`)
      log(`        ${variants.map((v) => `${v.name} [${v.links}]`).join(' · ')}`)
      continue
    }
    const winnerName = pickWinner(variants)
    const winner = variants.find((v) => v.name === winnerName)
    if (!winner) {
      refused++
      log(`REFUSE "${key}" — winner not found, which should be impossible`)
      continue
    }
    const losers = variants.filter((v) => v.id !== winner.id)
    const byFda = !isFdaCanonical(losers[0]?.name ?? winner.name) && isFdaCanonical(winner.name)
      && losers.some((l) => fdaSpelling(l.name) !== l.name)
    if (byFda) fdaDecided++

    log(`\n=== "${winner.name}" [${winner.links}]  <-  ${losers.map((l) => `"${l.name}" [${l.links}]`).join(', ')}`)
    log(`    rule: ${byFda ? 'FDA SPELLING (authority beats link count)' : 'punctuation (most links wins)'}`)

    for (const loser of losers) {
      // --- product links
      const loserLinks = await prisma.productIngredient.findMany({
        where: { ingredientId: loser.id },
        select: { productId: true, listPosition: true },
      })
      const winnerLinks = await prisma.productIngredient.findMany({
        where: { ingredientId: winner.id, productId: { in: loserLinks.map((l) => l.productId) } },
        select: { productId: true, listPosition: true },
      })
      const winnerByProduct = new Map(winnerLinks.map((l) => [l.productId, l.listPosition]))
      const toMove = loserLinks.filter((l) => !winnerByProduct.has(l.productId))
      const toCollapse = loserLinks.filter((l) => winnerByProduct.has(l.productId))

      // ⚠️ A COLLAPSING LINK STILL CARRIES INFORMATION. r41 dropped these
      // outright. But listPosition is label order, and ingredientStore's own
      // comment says that is "real concentration context for interpreting any
      // IngredientStudy" — so if the loser sat EARLIER in the list, the
      // winner takes that position before the loser's row goes.
      const better = toCollapse.filter((l) => {
        const w = winnerByProduct.get(l.productId)
        return l.listPosition !== null && (w === null || w === undefined || l.listPosition < w)
      })

      const asParent = await prisma.productIngredient.count({
        where: { parentIngredientId: loser.id },
      })

      // --- assessments: move what the winner lacks, drop exact duplicates
      const loserAssess = await prisma.ingredientAuthorityAssessment.findMany({
        where: { ingredientId: loser.id },
        select: { id: true, authority: true, classification: true, substanceName: true },
      })
      const winnerAssess = await prisma.ingredientAuthorityAssessment.findMany({
        where: { ingredientId: winner.id },
        select: { authority: true, classification: true, substanceName: true },
      })
      const winnerAssessKeys = new Set(
        winnerAssess.map((a) => `${a.authority}|${a.classification}|${a.substanceName}`),
      )
      const assessToMove = loserAssess.filter(
        (a) => !winnerAssessKeys.has(`${a.authority}|${a.classification}|${a.substanceName}`),
      )
      const assessToDrop = loserAssess.filter(
        (a) => winnerAssessKeys.has(`${a.authority}|${a.classification}|${a.substanceName}`),
      )

      // --- regulatory status
      // ⚠️ THE TABLE I MISSED. The 2026-11-20 live run aborted after 94
      // successful merges on IngredientRegulatoryStatus_ingredientId_fkey,
      // because I handled the three tables I happened to know about instead
      // of asking the database which ones reference Ingredient. There are
      // FOUR: ProductIngredient, IngredientAuthorityAssessment,
      // IngredientStudy and this one. Only 8 ingredients carry a regulatory
      // status across 26 rows, which is why it took 94 merges to find it.
      const loserReg = await prisma.ingredientRegulatoryStatus.findMany({
        where: { ingredientId: loser.id },
        select: { id: true, jurisdiction: true, status: true, limitValue: true },
      })
      const winnerReg = await prisma.ingredientRegulatoryStatus.findMany({
        where: { ingredientId: winner.id },
        select: { jurisdiction: true, status: true, limitValue: true },
      })
      const winnerRegExact = new Set(
        winnerReg.map((r) => `${r.jurisdiction}|${r.status}|${r.limitValue ?? ''}`),
      )
      const winnerRegJurisdictions = new Set(winnerReg.map((r) => r.jurisdiction))
      const regToDrop = loserReg.filter((r) =>
        winnerRegExact.has(`${r.jurisdiction}|${r.status}|${r.limitValue ?? ''}`))
      const regConflict = loserReg.filter((r) =>
        !winnerRegExact.has(`${r.jurisdiction}|${r.status}|${r.limitValue ?? ''}`) &&
        winnerRegJurisdictions.has(r.jurisdiction))
      const regToMove = loserReg.filter((r) =>
        !winnerRegExact.has(`${r.jurisdiction}|${r.status}|${r.limitValue ?? ''}`) &&
        !winnerRegJurisdictions.has(r.jurisdiction))

      // Two spellings of ONE substance that disagree about one jurisdiction
      // is a data conflict, not a merge. Refusing leaves both rows readable;
      // merging would publish a contradiction or silently pick a side.
      if (regConflict.length > 0) {
        refused++
        log(`    REFUSED "${loser.name}" — regulatory status disagrees with the winner:`)
        for (const r of regConflict) log(`      ${r.jurisdiction}: loser says "${r.status}"`)
        continue
      }

      // --- studies: no unique constraint, so `citation` is the dedupe key
      const loserStudies = await prisma.ingredientStudy.findMany({
        where: { ingredientId: loser.id },
        select: { id: true, citation: true },
      })
      const winnerStudies = await prisma.ingredientStudy.findMany({
        where: { ingredientId: winner.id },
        select: { citation: true },
      })
      const winnerCitations = new Set(winnerStudies.map((s) => s.citation))
      const studyToMove = loserStudies.filter((s) => !winnerCitations.has(s.citation))
      const studyToDrop = loserStudies.filter((s) => winnerCitations.has(s.citation))

      log(`    "${loser.name}": ${toMove.length} repoint, ${toCollapse.length} collapse` +
          `${better.length > 0 ? ` (${better.length} give the winner an earlier listPosition)` : ''}` +
          `${asParent > 0 ? `, ${asParent} parent refs` : ''}` +
          `${loserAssess.length > 0 ? `, assessments ${assessToMove.length} move / ${assessToDrop.length} dup` : ''}` +
          `${loserStudies.length > 0 ? `, studies ${studyToMove.length} MOVE / ${studyToDrop.length} dup` : ''}` +
          `${loserReg.length > 0 ? `, regulatory ${regToMove.length} move / ${regToDrop.length} dup` : ''}`)
      if (studyToMove.length > 0) {
        log(`      ⚠️ ${studyToMove.length} study/studies move to "${winner.name}" — ${winner.links} products gain them`)
      }

      if (!DRY_RUN) {
        const ops: Prisma.PrismaPromise<unknown>[] = []
        for (const b of better) {
          ops.push(
            prisma.productIngredient.update({
              where: { productId_ingredientId: { productId: b.productId, ingredientId: winner.id } },
              data: { listPosition: b.listPosition },
            }),
          )
        }
        ops.push(
          prisma.productIngredient.deleteMany({
            where: { ingredientId: loser.id, productId: { in: toCollapse.map((l) => l.productId) } },
          }),
          prisma.productIngredient.updateMany({
            where: { ingredientId: loser.id },
            data: { ingredientId: winner.id },
          }),
          prisma.productIngredient.updateMany({
            where: { parentIngredientId: loser.id },
            data: { parentIngredientId: winner.id },
          }),
          prisma.ingredientAuthorityAssessment.updateMany({
            where: { id: { in: assessToMove.map((a) => a.id) } },
            data: { ingredientId: winner.id },
          }),
          prisma.ingredientAuthorityAssessment.deleteMany({
            where: { id: { in: assessToDrop.map((a) => a.id) } },
          }),
          prisma.ingredientStudy.updateMany({
            where: { id: { in: studyToMove.map((s) => s.id) } },
            data: { ingredientId: winner.id },
          }),
          prisma.ingredientStudy.deleteMany({
            where: { id: { in: studyToDrop.map((s) => s.id) } },
          }),
          prisma.ingredientRegulatoryStatus.updateMany({
            where: { id: { in: regToMove.map((r) => r.id) } },
            data: { ingredientId: winner.id },
          }),
          prisma.ingredientRegulatoryStatus.deleteMany({
            where: { id: { in: regToDrop.map((r) => r.id) } },
          }),
          prisma.ingredient.delete({ where: { id: loser.id } }),
        )
        // ⚠️ ONE BAD ROW MUST NOT ABORT 1,300 GOOD ONES. The first live run
        // died on an unhandled foreign key after 94 successful merges, and
        // everything after it simply did not happen. Each loser is already
        // atomic, so catching here costs nothing and turns an abort into a
        // line in the report. The constraint name is printed because that is
        // the thing that names the table nobody repointed.
        try {
          await prisma.$transaction(ops)
        } catch (err) {
          failed++
          log(`    ⚠️ FAILED "${loser.name}" — not merged, nothing written for it`)
          log(`       ${String(err).split('\n').slice(0, 3).join(' | ')}`)
          continue
        }
      }

      linksMoved += toMove.length
      linksCollapsed += toCollapse.length
      positionsImproved += better.length
      parentsRepointed += asParent
      assessmentsMoved += assessToMove.length
      assessmentsDropped += assessToDrop.length
      studiesMoved += studyToMove.length
      studiesDropped += studyToDrop.length
      losersRemoved++
    }
    merged++
  }

  log('\n--- SUMMARY ---')
  log(`groups processed            : ${slice.length}`)
  log(`${DRY_RUN ? 'would merge                 ' : 'merged                      '}: ${merged}`)
  log(`  of those, decided by the FDA spelling rather than link count : ${fdaDecided}`)
  log(`refused                     : ${refused}`)
  log(`FAILED (written nothing)    : ${failed}`)
  log(`loser ingredient rows ${DRY_RUN ? 'to remove' : 'removed  '} : ${losersRemoved}`)
  log(`product links repointed     : ${linksMoved}`)
  log(`product links collapsed     : ${linksCollapsed}`)
  log(`  of those, giving the winner an earlier listPosition : ${positionsImproved}`)
  log(`parent references repointed : ${parentsRepointed}`)
  log(`assessments moved / dropped : ${assessmentsMoved} / ${assessmentsDropped}`)
  log(`STUDIES MOVED / dropped     : ${studiesMoved} / ${studiesDropped}`)
  log('')
  log('READ THE GROUP LINES, NOT THE TOTALS. Every winner must be the same')
  log('WORDS as its losers, differing only in punctuation or in a spelling')
  log('this file cites a regulation for. A winner that is a DIFFERENT NAME')
  log('means the key is too loose and nothing should be written.')
  log(`\nlog written to ${LOG_FILE}`)
}

// --------------------------------------------------------------- selftest
// ⚠️ THIS FILE IS NOW IMPORTED BY ANOTHER SCRIPT AND ITS ENTRYPOINT WAS
// UNGUARDED, WHICH MADE IT A LIVE-WRITE HAZARD.
//
// scripts/backfill-zero-ingredient-products.ts imports fdaSpelling and
// punctuationKey from here, because those rules carry CFR citations and
// selftests and must not be reimplemented (r37). But the entrypoint below was
// `if (--selftest) {...} else { main() }` with no check that THIS file is the
// one being run — so merely importing it EXECUTED main(). Worse, line 59 reads
// `DRY_RUN = !process.argv.includes('--live')` from the IMPORTER's argv, so
//
//   npx tsx scripts/backfill-zero-ingredient-products.ts --live --floor 10
//
// would have run this merge LIVE — 9 loser rows deleted, 7 links repointed —
// unasked, unreviewed, concurrently with that backfill. Nothing was written
// only because --live was never passed while the import existed; the dry runs
// show this script's full output interleaved into the backfill's log, which is
// what the behaviour looks like when it is harmless.
//
// r44 wrote the rule after an unguarded `--selftest` fired on import: GUARD A
// MODULE'S ENTRYPOINT ON ITS OWN FILENAME. The `else` branch is the dangerous
// half and r44 did not reach it. It does now.
const INVOKED_DIRECTLY = /merge-ingredient-spelling-variants/.test(process.argv[1] ?? '')

if (!INVOKED_DIRECTLY) {
  // Imported for FDA_SPELLING, fdaSpelling, punctuationKey, mergeKey and
  // pickWinner. Run nothing: no selftest, and above all no main().
} else if (process.argv.includes('--selftest')) {
  let bad = 0
  const eq = (got: string, want: string, label: string) => {
    const ok = got === want
    if (!ok) bad++
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}`)
    if (!ok) console.log(`      got ${JSON.stringify(got)} want ${JSON.stringify(want)}`)
  }

  // Rule 1 — the FDA's spelling.
  eq(fdaSpelling('thiamine mononitrate'), 'thiamin mononitrate', 'thiamine -> thiamin')
  eq(fdaSpelling('sodium metabisulphite'), 'sodium metabisulfite', 'sulphite -> sulfite')
  eq(fdaSpelling('artificial colour'), 'artificial color', 'colour -> color')
  eq(fdaSpelling('natural flavour'), 'natural flavor', 'flavour -> flavor')
  // The substitutions that SHOULD fire inside a longer word.
  eq(fdaSpelling('colourant'), 'colorant', 'colour fires inside colourant')
  eq(fdaSpelling('chocolate flavoured coating'), 'chocolate flavored coating', 'flavour inside flavoured')
  eq(fdaSpelling('sodium metabisulphite'), 'sodium metabisulfite', 'sulphite inside metabisulphite')
  // ⚠️ ...and the one that must NOT. Caught by the dry run, not by me.
  eq(fdaSpelling('dietary fibre'), 'dietary fiber', 'fibre -> fiber')
  eq(fdaSpelling('dietary fibres'), 'dietary fibers', 'the plural still fires')
  eq(fdaSpelling('tapioca fibret'), 'tapioca fibret', 'fibre does NOT fire inside fibret')
  // ⚠️ sulfate and sulfite must NOT collapse into each other.
  eq(fdaSpelling('sodium sulphate'), 'sodium sulfate', 'sulphate -> sulfate')
  const sulf = mergeKey('sodium sulfate') !== mergeKey('sodium sulfite')
  if (!sulf) bad++
  console.log(`${sulf ? 'ok  ' : 'FAIL'} sulfate and sulfite stay distinct`)

  // Rule 2 — punctuation, including the missing-space class.
  eq(mergeKey('gluten-free oats'), mergeKey('gluten free oats'), 'hyphen = space')
  eq(mergeKey('blue1'), mergeKey('blue 1'), 'missing space before a number')
  eq(mergeKey('natural-flavor'), mergeKey('natural flavor'), 'the lopsided r42 case')
  eq(mergeKey('mono-and diglycerides'), mergeKey('mono and diglycerides'), 'the 903-link case')
  // A number in the MIDDLE is not a suffix and must not be glued.
  const mid = mergeKey('red 40 lake') === 'red 40 lake'
  if (!mid) bad++
  console.log(`${mid ? 'ok  ' : 'FAIL'} a number mid-name is left alone (red 40 lake)`)

  // ⚠️ THE WINNER RULE, AND THE CASE THAT PROVES IT MATTERS.
  eq(pickWinner([
    { name: 'thiamine mononitrate', links: 17796 },
    { name: 'thiamin mononitrate', links: 12495 },
  ]), 'thiamin mononitrate', 'FDA spelling beats 5,301 extra links')
  eq(pickWinner([
    { name: 'natural flavor', links: 82689 },
    { name: 'natural-flavor', links: 1 },
  ]), 'natural flavor', 'punctuation group: most links wins')
  eq(pickWinner([
    { name: 'high oleic sunflower oil', links: 1366 },
    { name: 'high-oleic sunflower oil', links: 87 },
  ]), 'high oleic sunflower oil', 'r42 study case: winner is the big one, studies repoint to it')
  eq(pickWinner([
    { name: 'b form', links: 5 },
    { name: 'a form', links: 5 },
  ]), 'a form', 'ties break alphabetically so runs are reproducible')

  // Different names must never share a key — the thing this script refuses
  // to do, asserted so a looser key fails here first.
  for (const [a, b] of [
    ['tartrazine', 'yellow 5'],
    ['erythrosine', 'red 3'],
    ['cochineal extract', 'carmine'],
    ['brilliant blue fcf', 'blue 1'],
  ] as [string, string][]) {
    const distinct = mergeKey(a) !== mergeKey(b)
    if (!distinct) bad++
    console.log(`${distinct ? 'ok  ' : 'FAIL'} "${a}" and "${b}" are NOT merged (CAS joins them instead)`)
  }

  // Every FDA substitution carries a citation.
  for (const r of FDA_SPELLING) {
    const ok = r.cite.includes('CFR')
    if (!ok) bad++
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${r.to} cites a regulation`)
  }

  console.log(bad === 0 ? '\nmerge-spelling-variants: all cases pass' : `\n${bad} FAILURES`)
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
