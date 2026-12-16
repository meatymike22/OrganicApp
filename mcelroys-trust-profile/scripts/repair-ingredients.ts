// Repairs EXISTING Ingredient rows using the current parsing and
// normalization rules (src/lib/ingredientParsing.ts, ingredientNormalization.ts).
//
// WHY: the 2026-09-28 data review found ingredient names that earlier
// versions of the parser let through, e.g.
//   "riboflavin {vitamin b2}", "salt)"      curly braces / stray brackets
//   "sodium benzoate and potassium sorbate"  two ingredients stored as one
//   "canola and/or sunflower oil"            either-or declarations
//   "less than 2% silicon dioxide"           concentration text in the name
//   "cocoa buttera€¡"                        garbled footnote marks
//   "allergen information", "keep refrigerated"   not ingredients at all
// New imports already get the fixed rules. This script re-runs every STORED
// name through them and moves each product's link to the right row(s).
//
// For each Ingredient row, the name is re-parsed:
//   - comes back unchanged          → left alone (the vast majority)
//   - comes back as ONE other name  → links (and any research) move to that
//                                     row, which is created if needed
//   - comes back as SEVERAL names   → each product is linked to every part
//                                     ("sodium benzoate" AND "potassium sorbate")
//   - comes back as NOTHING         → not an ingredient; links removed
// then the old row is deleted.
//
// SAFETY
//   - Rows with research attached (IngredientStudy, IngredientRegulatoryStatus
//     or IngredientAuthorityAssessment — all four tables that reference
//     Ingredient, ProductIngredient being the fourth) are
//     only ever MOVED onto a single new row. If such a row would be split or
//     removed, it is left untouched and listed for a human.
//   - "A and B" is only split when BOTH halves are established ingredients
//     (used by 3+ products) and the whole isn't a known single item
//     ("mono and diglycerides", "half and half" — see NEVER_SPLIT).
//   - When a product already links to the target row, the two links merge:
//     earliest label position, organic if either was, trace only if both were.
//   - Nothing is marked as reviewed.
//
// Usage:
//   npx tsx scripts/repair-ingredients.ts          (dry run — writes the plan)
//   npx tsx scripts/repair-ingredients.ts --live   (applies it)
import 'dotenv/config'
import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient, Prisma } from '@prisma/client'
import * as fs from 'fs'
import * as path from 'path'
import { parseIngredientsText, type ParsedIngredient } from '@/lib/ingredientParsing'
import { classifyIngredient } from '@/lib/ingredientClassification'
import { normalizeIngredientName } from '@/lib/ingredientNormalization'
import { ATTESTED_JUNK } from './backfill-zero-ingredient-products'
import { SPLIT_ARTEFACTS, NOT_A_STANDALONE_SUBSTANCE } from './probe-compound-split'

const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL })
// Same client options as bulk-import-off.ts (see the notes there): no query
// plan cache (memory), and a 2-minute transaction limit for batch writes.
const clientOptions = {
  adapter,
  queryPlanCacheMaxSize: 0,
  transactionOptions: { maxWait: 30_000, timeout: 120_000 },
} as unknown as ConstructorParameters<typeof PrismaClient>[0]
const prisma = new PrismaClient(clientOptions)

// Supabase cancels any statement that runs longer than its default limit.
// The big reads below scan all ~3.5 million product links, which can exceed
// that when the database is busy (right after a large write, disk throughput
// is throttled until its burst allowance refills). SET LOCAL raises the
// limit for that one statement only, and works through Supabase's pooler
// because it's inside a transaction.
async function slowQuery<T>(query: Prisma.PrismaPromise<T>): Promise<T> {
  const [, result] = await prisma.$transaction([
    prisma.$executeRawUnsafe(`SET LOCAL statement_timeout = '20min'`),
    query,
  ])
  return result as T
}

const DRY_RUN = !process.argv.includes('--live')
const BATCH_SIZE = 300
// A half of "A and B" must be used by at least this many products to count
// as an established ingredient.
const MIN_USES_TO_BE_KNOWN = 3

// Mirrors MAX_INGREDIENT_NAME_LENGTH in src/lib/ingredientParsing.ts, which is
// module-local. Only names LONGER than this are the OCR-noise case that the
// empty-parse guard below exists for.
const PARSER_NAME_LIMIT = 60

// A rename result that reads as a fragment rather than a substance: it opens
// with a function word or marketing residue, starts with a digit, or it IS a
// piece of label furniture. Such renames are referred to a human, never
// written, because replacing one non-ingredient with another is not a repair.
// Real ingredient names of four characters or fewer. A short rename result is
// held unless it is on this list.
//
// ⚠️ THIS LIST EXISTS BECAUSE `known` CANNOT BE CONSULTED HERE. The first
// version of the short-result rule asked "is the result already an established
// ingredient?", and every junk result passed: "love" sits on 39 products,
// "chip" 30, "used" 29, "dip" 17, "food" 10, "pain" and "sall" 7, "ud" 6.
// Those rows were created by earlier imports and repair runs, which is exactly
// the contamination that makes MIN_USES_TO_BE_KNOWN useless as evidence of
// legitimacy. Enumerating the real short names is small and honest; trusting
// usage counts is neither.
const SHORT_REAL_INGREDIENTS = new Set([
  'salt', 'milk', 'corn', 'pork', 'rice', 'ham', 'bean', 'beef', 'tea', 'oil', 'soy',
  'egg', 'eggs', 'oat', 'oats', 'rye', 'nut', 'nuts', 'fig', 'figs', 'yam', 'cod',
  'dill', 'mint', 'lime', 'sage', 'kale', 'whey', 'flax', 'hops', 'mace', 'plum',
  'pear', 'bran', 'chia', 'kiwi', 'leek', 'okra', 'tofu', 'lard', 'suet', 'malt',
  'wine', 'rum', 'gin', 'cola', 'jam', 'gum', 'pea', 'peas', 'beer', 'veal', 'lamb',
  'duck', 'crab', 'tuna', 'bass', 'sole', 'kelp', 'agar', 'soya', 'sago', 'miso',
  'nori', 'udon', 'ghee', 'curd', 'yolk', 'rind', 'dha', 'epa', 'b12', 'bha', 'bht',
  'msg', 'pgpr', 'zinc', 'iron', 'ice',
])

const NOT_A_SUBSTANCE =
  /^(?:of|not|in|for|from|out|and|or|with|as|es|en|smiles?|love|pride|care|to|the)\b|^\d|\b\d{5,}\b|[*†‡]$|^(?:statement|declaration|warning|food|used|dip|chip|pain|sall|ud)$/i

// A stored name that must never serve as evidence, however many products
// carry it. See the note at the `known` build site: these are the three
// imported sets, asked as one question so both call sites and any future one
// get the same answer.
export function isContaminatedName(name: string): boolean {
  return ATTESTED_JUNK.has(name) || SPLIT_ARTEFACTS.has(name) || NOT_A_STANDALONE_SUBSTANCE.has(name)
}

// --- LOGGING (written as it goes, like bulk-import-off.ts) ---
fs.mkdirSync('./logs', { recursive: true })
const stamp = new Date().toISOString().replace(/[:.]/g, '-')
// ⚠️ THE MODE GOES IN THE FILENAME, AND A SELFTEST IS ITS OWN MODE.
// This read `${DRY_RUN ? '-dryrun' : ''}`, and DRY_RUN is true whenever
// --live is absent — so a --selftest run wrote a file called
// `repair-ingredients-dryrun-<stamp>.txt` containing selftest output. Three
// of those were sitting in logs/ within a minute of the selftest being added,
// indistinguishable by name from a real dry run over 127,000 rows. Naming a
// run after a mode it is not is how a later reader quotes the wrong file.
const SELFTEST = process.argv.includes('--selftest')
const RUN_MODE = SELFTEST ? '-selftest' : DRY_RUN ? '-dryrun' : '-live'
const LOG_FILE = path.join('./logs', `repair-ingredients${RUN_MODE}-${stamp}.txt`)
const PLAN_FILE = path.join('./logs', `repair-ingredients-plan-${stamp}.tsv`)
const HOLD_FILE = path.join('./logs', `repair-ingredients-holds-${stamp}.tsv`)
function log(...parts: unknown[]) {
  const line = parts.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')
  console.log(line)
  fs.appendFileSync(LOG_FILE, line + '\n')
}

type Row = { id: string; name: string; flagged: boolean; uses: number; research: number }
type Change = { row: Row; parts: ParsedIngredient[]; kind: 'rename' | 'split' | 'remove' }

// True when a word appearing ONCE in the stored name ends up in EVERY half the
// split produced — the signature of a distributed modifier. "natural and
// artificial flavor" distributes "flavor" (correctly); "roasted peanuts and
// sugar" distributes "roasted" (producing a substance that does not exist).
// \p{L}\p{N} rather than a-z0-9, so this reads non-English names too.
function distributesAModifier(name: string, parts: ParsedIngredient[]): boolean {
  if (parts.length < 2) return false
  // Annotated: without it, `?? []` widens the return to a union including
  // never[], and .includes() then rejects a string argument.
  const toks = (s: string): string[] => s.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? []
  const src = toks(name)
  for (const t of new Set(src)) {
    if (src.filter((x) => x === t).length !== 1) continue
    if (parts.every((p) => toks(p.name).includes(t))) return true
  }
  return false
}

async function main() {
  log(DRY_RUN ? 'DRY RUN — nothing will be written. Re-run with --live to apply.' : 'LIVE RUN')

  // One query for every row with its usage and research counts.
  const rows = await slowQuery(prisma.$queryRaw<Row[]>`
    SELECT i.id, i.name, i."flaggedForResearch" AS flagged,
           COALESCE(pi.n, 0)::int AS uses,
           -- ⚠️ ALL FOUR TABLES THAT REFERENCE Ingredient, NOT THE TWO I KNEW.
           -- merge-ingredient-spelling-variants.ts already carries this lesson
           -- in its own comment ("I handled the three tables I happened to know
           -- about instead of asking the database which ones reference
           -- Ingredient. There are FOUR") and it was never applied here. The
           -- missing one is IngredientAuthorityAssessment — the IARC, Prop 65,
           -- EFSA and FDA conclusions. A row carrying only an assessment read
           -- as research = 0, so it was eligible to be SPLIT or REMOVED; none
           -- of the four relations declares onDelete, so the final
           -- ingredient.deleteMany would have raised a foreign-key error and
           -- rolled that batch back mid-run. No silent data loss, but a
           -- crashed repair and a plan that said the row was safe to touch.
           (COALESCE(s.n, 0) + COALESCE(r.n, 0) + COALESCE(a.n, 0))::int AS research
    FROM "Ingredient" i
    LEFT JOIN (SELECT "ingredientId", count(*) n FROM "ProductIngredient" GROUP BY 1) pi ON pi."ingredientId" = i.id
    LEFT JOIN (SELECT "ingredientId", count(*) n FROM "IngredientStudy" GROUP BY 1) s ON s."ingredientId" = i.id
    LEFT JOIN (SELECT "ingredientId", count(*) n FROM "IngredientRegulatoryStatus" GROUP BY 1) r ON r."ingredientId" = i.id
    LEFT JOIN (SELECT "ingredientId", count(*) n FROM "IngredientAuthorityAssessment" GROUP BY 1) a ON a."ingredientId" = i.id`)
  log(`Checking ${rows.length.toLocaleString()} ingredient rows...`)

  const unchanged = (r: Row, parts: ParsedIngredient[]) => parts.length === 1 && parts[0].name === r.name

  // Pass 1, without "A and B" splitting: which names are already clean?
  // Only clean, established names may serve as the halves of a split.
  //
  // ⚠️ FREQUENCY ALONE IS NOT EVIDENCE OF LEGITIMACY — subtract the
  // artefacts before trusting it. The 2026-12-14 compound-split audit found
  // this set authorising its own mistakes: a bad split writes "roasted sugar"
  // to 30 products, those 30 uses clear MIN_USES_TO_BE_KNOWN, and the name
  // then reads as established evidence that the NEXT "roasted X and sugar"
  // may be split the same way. The output gate below could not catch it,
  // because the gate asks `known` the same contaminated question.
  //
  // The three subtracted sets are IMPORTED, not copied, so this script and
  // the split writer can never disagree about what counts (r37's rule):
  //   SPLIT_ARTEFACTS            names earlier bad splits created
  //   NOT_A_STANDALONE_SUBSTANCE functional classes, bare adjectives, colours
  //   ATTESTED_JUNK              label furniture above the frequency floor
  //
  // Filtered HERE, at the build, not at the two call sites — so a third call
  // site added later cannot get the unfiltered version by default.
  const known = new Set<string>()
  for (const r of rows) {
    if (isContaminatedName(r.name)) continue
    if (r.uses >= MIN_USES_TO_BE_KNOWN && unchanged(r, parseIngredientsText(r.name))) known.add(r.name)
  }

  // Pass 2, the real plan.
  const changes: Change[] = []
  const heldForHuman: { row: Row; parts: string[]; reason: string }[] = []
  for (const r of rows) {
    const parts = parseIngredientsText(r.name, { isKnownIngredient: (n) => known.has(n) })
    if (unchanged(r, parts)) continue
    // The parser drops anything over PARSER_NAME_LIMIT characters as likely
    // OCR noise. For a name that's ALREADY stored and is a valid name on its
    // own ("mono and diglycerides with bht and citric acid as preservative"),
    // deleting it would lose real information — hold it for a human.
    //
    // THIS GUARD USED TO `continue` ON ANY EMPTY PARSE whose name the
    // normalizer still accepted, which is not what the comment above it
    // claimed. "made of" (42 products), "made from" (106) and "made with" (7)
    // each parse to nothing AND normalize to themselves, so all three were
    // skipped SILENTLY: not changed, not removed, not counted as held. The
    // 2026-12-05 run that existed to clear them reported a clean plan with
    // "Held for a human: 0" and left all 159 product links in place.
    //
    // Two narrowings: only LONG names qualify, which is the case the comment
    // describes, and they are HELD rather than dropped on the floor.
    if (parts.length === 0 && normalizeIngredientName(r.name) !== null) {
      if (r.name.length > PARSER_NAME_LIMIT) {
        heldForHuman.push({ row: r, parts: [], reason: 'long name, parser rejects it' })
        continue
      }
      // A SHORT name that parses to nothing is simply not an ingredient.
      // Fall through to 'remove'.
    }
    const kind = parts.length === 0 ? 'remove' : parts.length === 1 ? 'rename' : 'split'
    if (r.research > 0 && kind !== 'rename') {
      heldForHuman.push({ row: r, parts: parts.map((p) => p.name), reason: 'research attached' })
      continue
    }
    // GATE THE OUTPUT, NOT ONLY THE INPUT. MIN_USES_TO_BE_KNOWN already
    // decides whether a name may be split; nothing checked that the halves it
    // produced were real. The modifier-distribution rule is right far more
    // often than not — "natural and artificial flavor" becomes two flavors
    // across 185 links, correctly — but it invents a substance whenever the
    // modifier belongs to one side only: "roasted peanuts and sugar" produced
    // "roasted sugar", "cocoa and artificial flavor" produced "cocoa flavor",
    // "whey and soy flour" produced "whey flour". The two shapes are
    // structurally identical, so this is referred rather than guessed.
    if (kind === 'split' && parts.some((p) => !known.has(p.name))) {
      heldForHuman.push({ row: r, parts: parts.map((p) => p.name), reason: 'split half not established' })
      continue
    }

    // A RENAME THAT STILL ISN'T AN INGREDIENT. Stripping a declaration label
    // leaves whatever followed it, and that is not always a substance:
    // "ingredients of seasoning" -> "of seasoning", "ingredients not in
    // regular mozzarella cheese" -> "not in regular mozzarella cheese",
    // "made with smiles and enriched wheat flour" -> "smiles and enriched
    // wheat flour". 99 rows over 268 product links in the 2026-12-05 plan
    // swapped one non-ingredient for another.
    // No `known` check: a result opening with "of" or "not" is never right,
    // however many products already carry such a row.
    if (kind === 'rename' && NOT_A_SUBSTANCE.test(parts[0].name)) {
      heldForHuman.push({ row: r, parts: parts.map((p) => p.name), reason: 'rename is not a substance' })
      continue
    }

    // A RENAME DOWN TO ALMOST NOTHING. "ud allergy information" became "ud",
    // and the same shape produced "sall", "pain", "rs", "food" and "used".
    // Short AND established is fine, which is what lets "pork" (25 products),
    // "milk", "corn", "salt", "rice" and "ham" through untouched.
    if (kind === 'rename' && parts[0].name.length <= 4 && !SHORT_REAL_INGREDIENTS.has(parts[0].name.toLowerCase())) {
      heldForHuman.push({ row: r, parts: parts.map((p) => p.name), reason: 'rename result is tiny' })
      continue
    }

    // EVERY MODIFIER-DISTRIBUTION SPLIT IS REFERRED, by Michael's decision of
    // 2026-12-08, because the correct and incorrect cases are structurally
    // identical and only world knowledge separates them: "dehydrated onion
    // and garlic" distributes (garlic is dehydrated), "roasted peanuts and
    // sugar" does not (sugar is not roasted).
    //
    // The output gate above cannot catch the bad ones, and the reason is worth
    // remembering: MIN_USES_TO_BE_KNOWN reads "3+ products use this name" as
    // evidence a name is real, but those links were written by the 2026-09-28
    // run of THIS script doing THIS distribution. "peanuts oil" sits on 59
    // products, "chicken broth flavor" 42, "turmeric juice" 36, "roasted
    // sugar" 8. The gate validates against a set its own earlier mistakes
    // polluted.
    if (kind === 'split' && distributesAModifier(r.name, parts)) {
      heldForHuman.push({ row: r, parts: parts.map((p) => p.name), reason: 'distributes a modifier' })
      continue
    }

    changes.push({ row: r, parts, kind })
  }

  // A target must not itself be a row being changed (would mean the rules
  // disagree with themselves). Guard anyway: such changes are held back.
  const changing = new Set(changes.map((c) => c.row.name))
  const safe = changes.filter((c) => {
    if (c.parts.some((p) => changing.has(p.name))) {
      heldForHuman.push({ row: c.row, parts: c.parts.map((p) => p.name), reason: 'target is also changing' })
      return false
    }
    return true
  })

  // --- Plan summary + full plan file ---
  const byKind = (k: Change['kind']) => safe.filter((c) => c.kind === k)
  const links = (cs: Change[]) => cs.reduce((a, c) => a + c.row.uses, 0)
  const existingNames = new Set(rows.map((r) => r.name))
  const newNames = new Set<string>()
  for (const c of safe) for (const p of c.parts) if (!existingNames.has(p.name)) newNames.add(p.name)

  log(`\nPLAN`)
  log(`  Renamed or merged into another row: ${byKind('rename').length.toLocaleString()} rows (${links(byKind('rename')).toLocaleString()} product links)`)
  log(`  Split into several ingredients:     ${byKind('split').length.toLocaleString()} rows (${links(byKind('split')).toLocaleString()} product links)`)
  log(`  Removed as not an ingredient:       ${byKind('remove').length.toLocaleString()} rows (${links(byKind('remove')).toLocaleString()} product links)`)
  log(`  New ingredient rows to create:      ${newNames.size.toLocaleString()}`)
  log(`  Held for a human:                   ${heldForHuman.length.toLocaleString()} rows (${heldForHuman.reduce((n, h) => n + h.row.uses, 0).toLocaleString()} product links)`)
  const byReason = new Map<string, number>()
  for (const h of heldForHuman) byReason.set(h.reason, (byReason.get(h.reason) ?? 0) + 1)
  for (const [reason, n] of [...byReason].sort((a, b) => b[1] - a[1])) {
    log(`      ${String(n).padStart(4)}  ${reason}`)
  }
  for (const h of heldForHuman) {
    log(`    HOLD [${h.reason}] "${h.row.name}" → ${h.parts.length ? h.parts.map((p) => `"${p}"`).join(' + ') : '(nothing)'}`)
  }
  // Holds go to their OWN file as well as the log. A review of ~190 rows is a
  // spreadsheet job, not a scroll through a log, and the decisions taken there
  // are what should end up recorded in the repo.
  fs.writeFileSync(
    HOLD_FILE,
    ['reason\tproduct_links\tstored_name\twould_become']
      .concat(
        heldForHuman.map(
          (h) => `${h.reason}\t${h.row.uses}\t${h.row.name}\t${h.parts.join(' | ')}`
        )
      )
      .join('\n') + '\n'
  )
  log(`  Holds written to ${HOLD_FILE}`)

  const sample = (k: Change['kind'], n: number) =>
    [...byKind(k)].sort((a, b) => b.row.uses - a.row.uses).slice(0, n)
      .forEach((c) => log(`    "${c.row.name}" (${c.row.uses}) → ${c.parts.length ? c.parts.map((p) => `"${p.name}"${p.isTrace ? ' [trace]' : ''}`).join(' + ') : '(removed)'}`))
  log(`\n  Most-used renames:`); sample('rename', 40)
  log(`\n  Most-used splits:`); sample('split', 40)
  log(`\n  Most-used removals:`); sample('remove', 40)

  fs.writeFileSync(
    PLAN_FILE,
    ['kind\tproduct_links\told_name\tnew_names', ...safe.map((c) => `${c.kind}\t${c.row.uses}\t${c.row.name}\t${c.parts.map((p) => p.name).join(' | ')}`)].join('\n')
  )
  log(`\nFull plan written to ${PLAN_FILE}`)

  if (DRY_RUN) return

  // --- 1. Create every target row that doesn't exist yet ---
  const toCreate = [...newNames].map((name) => {
    const c = classifyIngredient(name)
    return { name, category: c.category, flaggedForResearch: c.flaggedForResearch }
  })
  for (let i = 0; i < toCreate.length; i += 1000) {
    await prisma.ingredient.createMany({ data: toCreate.slice(i, i + 1000), skipDuplicates: true })
  }
  const allTargets = [...new Set(safe.flatMap((c) => c.parts.map((p) => p.name)))]
  const idByName = new Map<string, string>()
  for (let i = 0; i < allTargets.length; i += 1000) {
    const found = await prisma.ingredient.findMany({ where: { name: { in: allTargets.slice(i, i + 1000) } }, select: { id: true, name: true } })
    for (const f of found) idByName.set(f.name, f.id)
  }
  log(`\nCreated ${toCreate.length.toLocaleString()} new ingredient rows.`)

  // --- 2. Move links, batch by batch ---
  let done = 0
  let linksWritten = 0
  for (let i = 0; i < safe.length; i += BATCH_SIZE) {
    const batch = safe.slice(i, i + BATCH_SIZE)
    const oldIds = batch.map((c) => c.row.id)
    const changeById = new Map(batch.map((c) => [c.row.id, c]))
    const oldLinks = await prisma.productIngredient.findMany({ where: { ingredientId: { in: oldIds } } })

    // New links, merged in memory first: one INSERT can't touch the same
    // (product, ingredient) pair twice.
    type L = { productId: string; ingredientId: string; listPosition: number | null; isOrganicSourced: boolean; isTrace: boolean; concentrationNote: string | null }
    const merged = new Map<string, L>()
    for (const link of oldLinks) {
      const change = changeById.get(link.ingredientId)!
      for (const part of change.parts) {
        const ingredientId = idByName.get(part.name)
        if (!ingredientId) continue
        const next: L = {
          productId: link.productId,
          ingredientId,
          listPosition: link.listPosition,
          isOrganicSourced: link.isOrganicSourced || part.isOrganicSourced,
          isTrace: link.isTrace || part.isTrace,
          concentrationNote: link.concentrationNote ?? part.concentrationNote,
        }
        const key = `${next.productId}|${ingredientId}`
        const prev = merged.get(key)
        merged.set(key, prev ? {
          ...prev,
          listPosition: prev.listPosition === null ? next.listPosition : next.listPosition === null ? prev.listPosition : Math.min(prev.listPosition, next.listPosition),
          isOrganicSourced: prev.isOrganicSourced || next.isOrganicSourced,
          isTrace: prev.isTrace && next.isTrace,
          concentrationNote: prev.concentrationNote ?? next.concentrationNote,
        } : next)
      }
    }
    const L = [...merged.values()]

    // Research moves only for single-target rows (others were held back).
    const researchMoves = batch
      .filter((c) => c.row.research > 0 && c.parts.length === 1)
      .map((c) => ({ from: c.row.id, to: idByName.get(c.parts[0].name)!, flagged: c.row.flagged }))

    await prisma.$transaction([
      prisma.$executeRaw`
        INSERT INTO "ProductIngredient" ("productId", "ingredientId", "listPosition", "isOrganicSourced", "isTrace", "concentrationNote")
        SELECT * FROM unnest(
          ${L.map((l) => l.productId)}::text[], ${L.map((l) => l.ingredientId)}::text[],
          ${L.map((l) => l.listPosition)}::int[], ${L.map((l) => l.isOrganicSourced)}::bool[],
          ${L.map((l) => l.isTrace)}::bool[], ${L.map((l) => l.concentrationNote)}::text[])
        ON CONFLICT ("productId", "ingredientId") DO UPDATE SET
          "listPosition" = LEAST("ProductIngredient"."listPosition", EXCLUDED."listPosition"),
          "isOrganicSourced" = "ProductIngredient"."isOrganicSourced" OR EXCLUDED."isOrganicSourced",
          "isTrace" = "ProductIngredient"."isTrace" AND EXCLUDED."isTrace",
          "concentrationNote" = COALESCE("ProductIngredient"."concentrationNote", EXCLUDED."concentrationNote")`,
      ...researchMoves.flatMap((m) => [
        prisma.ingredientStudy.updateMany({ where: { ingredientId: m.from }, data: { ingredientId: m.to } }),
        prisma.ingredientRegulatoryStatus.updateMany({ where: { ingredientId: m.from }, data: { ingredientId: m.to } }),
        ...(m.flagged ? [prisma.ingredient.update({ where: { id: m.to }, data: { flaggedForResearch: true } })] : []),
      ]),
      prisma.productIngredient.deleteMany({ where: { ingredientId: { in: oldIds } } }),
      prisma.ingredient.deleteMany({ where: { id: { in: oldIds } } }),
    ])

    done += batch.length
    linksWritten += L.length
    if ((i / BATCH_SIZE) % 10 === 0 || done === safe.length) {
      log(`  ...${done.toLocaleString()} / ${safe.length.toLocaleString()} rows repaired (${linksWritten.toLocaleString()} links written)`)
    }
  }

  log(`\nDone. ${done.toLocaleString()} rows repaired, ${linksWritten.toLocaleString()} product links written.`)
}

// Pure-predicate checks. No database, no writes. Every case below is a name
// this script ALREADY got wrong once; the comments say which round found it.
function selftest() {
  let bad = 0
  const check = (ok: boolean, label: string) => {
    if (!ok) bad++
    log(`${ok ? 'ok  ' : 'FAIL'} ${label}`)
  }

  // r54: names earlier bad splits wrote, which then read as established.
  // If the filter is ever removed, these nine flip and this test fails.
  for (const n of ['roasted sugar', 'turmeric juice', 'peanuts oil', 'chicken broth flavor',
                   'partially hydrogenated oil', 'other color', 'cocoa flavor', 'whey flour', 'ral flavor']) {
    check(isContaminatedName(n), `contaminated, may not authorise a split: ${JSON.stringify(n)}`)
  }
  // r55: the halves the 2026-12-16 plan proposed writing, each attested in the
  // catalogue and none of them a substance. If any is dropped from
  // NOT_A_STANDALONE_SUBSTANCE, the next repair writes it to a live page.
  for (const n of ['tbho', 'paprica', 'xantan gum', 'methycellulose', 'carboximethylcellulose',
                   'vanillan', 'yeat', '_soy_', 'nature', 'peel', 'flower', 'seafood',
                   'other natural flavor', 'other artificial flavor']) {
    check(isContaminatedName(n), `attested but not a substance: ${JSON.stringify(n)}`)
  }

  // ...while real ingredients are untouched by the filter.
  for (const n of ['sugar', 'canola oil', 'natural flavor', 'citric acid', 'wheat flour', 'caramel color']) {
    check(!isContaminatedName(n), `legitimate, filter leaves it alone: ${JSON.stringify(n)}`)
  }

  // r?: a rename that swapped one non-ingredient for another (99 rows, 268 links).
  for (const n of ['of seasoning', 'not in regular mozzarella cheese', 'smiles and enriched wheat flour',
                   'statement', 'food', 'used', 'dip', 'chip', 'pain', 'sall', 'ud']) {
    check(NOT_A_SUBSTANCE.test(n), `rename is not a substance: ${JSON.stringify(n)}`)
  }
  for (const n of ['salt', 'sodium benzoate', 'organic cane sugar', 'red 40']) {
    check(!NOT_A_SUBSTANCE.test(n), `real name passes the substance test: ${JSON.stringify(n)}`)
  }

  // The short-name hand list: real four-letter ingredients in, junk out.
  for (const n of ['salt', 'milk', 'whey', 'oats', 'msg']) {
    check(SHORT_REAL_INGREDIENTS.has(n), `short but real: ${JSON.stringify(n)}`)
  }
  for (const n of ['love', 'chip', 'used', 'dip', 'ud', 'sall', 'pain']) {
    check(!SHORT_REAL_INGREDIENTS.has(n), `short and junk: ${JSON.stringify(n)}`)
  }

  log(bad === 0 ? `\nAll checks passed.` : `\n${bad} CHECK(S) FAILED.`)
  if (bad > 0) process.exitCode = 1
}

// ⚠️ ENTRYPOINT GUARD. Without it, importing anything from this file runs
// main(), and main()'s DRY_RUN reads `--live` from the IMPORTER's argv — so an
// unrelated script run with --live would apply this script's whole repair plan
// unasked. That exact hazard was found in merge-ingredient-spelling-variants.ts
// on 2026-12-14; this file now imports from two other scripts, so it gets the
// same guard before anything imports it back.
const INVOKED_DIRECTLY = /repair-ingredients/.test(process.argv[1] ?? '')
if (!INVOKED_DIRECTLY) {
  // Imported for isContaminatedName. Run nothing.
} else if (process.argv.includes('--selftest')) {
  selftest()
} else {
  main()
    .catch((e) => {
      console.error(e)
      fs.appendFileSync(LOG_FILE, `[ERROR] ${e instanceof Error ? `${e.name}: ${e.message}` : String(e)}\n`)
      process.exitCode = 1
    })
    .finally(async () => {
      await prisma.$disconnect()
    })
}
