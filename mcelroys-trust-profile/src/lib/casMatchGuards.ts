// Three rules for refusing a CAS number that a NAME LOOKUP returned.
//
// Built from scripts/probe-ctx-name-divergence.ts, 2026-11-23, over the 1,200
// ingredient names covering 84.7% of catalogue links. 349 resolved to a CASRN
// and the probe sorted the suspect ones into three buckets. Reading bucket A
// is what produced this file.
//
// ⚠️ WHY THIS EXISTS AT ALL. A CAS number is only worth having because hazard
// listings join on it. So a CAS attached to the wrong substance does not
// mislabel one row — it imports that substance's toxicology onto every
// product carrying our name. The worst case found is not subtle:
//
//   OUR "mustard", on 1,557 products
//     -> Bis-(2-chloroethyl)sulfide, CAS 505-60-2
//     -> which is SULFUR MUSTARD. Mustard gas.
//
// A single name lookup, taken on trust, would have put a chemical warfare
// agent's identity on 1,557 jars of condiment. That is the r24 failure — whose
// first Prop 65 dry run was ~80% false from string matching — with a federal
// registry identifier behind it.
//
//   npx tsx src/lib/casMatchGuards.ts --selftest

export type BlockedMatch = {
  /** What the registry actually returned, so the refusal is checkable. */
  got: string
  casrn: string
  why: string
}

// ───────────────────────────────── RULE 1: names that never take a lookup CAS
//
// NOT A GUESSED LEXICON. Every entry is a row read out of bucket A, with the
// CASRN the registry really returned on 2026-11-23. Writing a food-word list
// from memory is how r33's `productBrand` was built, and that was ~15,900
// wrong against ~600 right.
export const CAS_NAME_BLOCKED: Record<string, BlockedMatch> = {
  // ⚠️⚠️ A CHEMICAL WEAPON. Mustard the condiment and mustard the vesicant
  // share one English word.
  'mustard': { got: 'Bis-(2-chloroethyl)sulfide', casrn: '505-60-2', why: 'SULFUR MUSTARD — a vesicant chemical warfare agent. 1,557 food products carry this name.' },
  // Short food words that collide with a chemical name or abbreviation.
  'tea': { got: 'Triethanolamine', casrn: '102-71-6', why: 'matched the abbreviation TEA, an industrial amine. The second hit was Triethylamine, also wrong.' },
  'malt': { got: 'N-Methyl-N-allyltryptamine', casrn: '1366416-29-6', why: 'a tryptamine, unrelated to malted grain.' },
  'lime': { got: 'Calcium oxide', casrn: '1305-78-8', why: 'quicklime, not the citrus fruit. On a food label "lime" is the fruit.' },
  'alum': { got: 'Aluminum hydroxide', casrn: '21645-51-2', why: 'culinary alum is potassium aluminium sulfate, not the hydroxide. Second hit was aluminium sesquisulfate — also not it.' },
  'soda': { got: 'Carbonic acid sodium salt (1:2)', casrn: '497-19-8', why: 'ambiguous: baking soda, soda ash, or a soft drink. No single substance.' },
  'black olive': { got: 'Mica', casrn: '12001-26-2', why: 'a silicate mineral. There is no reading on which this is an olive.' },

  // Generic class words. A class is not a substance, so no CASRN can be right.
  'acid': { got: 'trans-Aconitic acid', casrn: '4023-65-8', why: '"acid" names a class. Any specific acid here is arbitrary.' },
  'emulsifier': { got: 'Emulsifying agent', casrn: '1830107-79-3', why: 'a function, not a substance. The registry answer is equally generic.' },
  'protease': { got: 'Proteinase from B. Subtilis', casrn: '9001-92-7', why: 'one organism\'s enzyme standing in for a whole enzyme class.' },

  // ⚠️ THE WRONG VITAMIN. B3 is niacin; pantothenic acid is B5, and `vitamin
  // b5` resolves to the same CASRN in the same run.
  'vitamin b3': { got: 'Pantothenic acid', casrn: '79-83-4', why: 'that is vitamin B5. B3 is niacin/nicotinic acid, 59-67-6. The 4-hit list did contain the right one, third.' },

  // The turmeric shape: our name is the food, theirs is one compound in it.
  'turmeric': { got: 'Curcumin', casrn: '458-37-7', why: 'curcumin is a constituent of turmeric. A curcumin listing would attach to every turmeric product.' },
  'vanilla': { got: '4-Hydroxy-3-methoxybenzaldehyde', casrn: '121-33-5', why: 'that is vanillin, one compound in vanilla. `vanillin` is its own row and resolves correctly.' },
  'milk protein': { got: 'Casein', casrn: '9000-71-9', why: 'milk protein is casein AND whey. Casein alone is a part of it.' },

  // A qualifier in OUR name that the registry answer throws away.
  'iodized salt': { got: 'Sodium chloride', casrn: '7647-14-5', why: 'the iodide is the entire point of the name, and plain NaCl discards it.' },
}

export function casLookupBlocked(ingredientName: string): BlockedMatch | null {
  return CAS_NAME_BLOCKED[ingredientName.trim().toLowerCase()] ?? null
}

// ───────────────────── RULE 2: several distinct CASRNs is not an answer
//
// 53 of the 349 resolved names came back with more than one CASRN, and taking
// the first is how `blue 1` got 1341-88-4 instead of 3844-45-9 and `red 3` got
// 1342-25-2 instead of 16423-68-0. ⚠️ SOMETIMES THE RIGHT ANSWER IS PRESENT
// BUT NOT FIRST: `monocalcium phosphate` returned dicalcium phosphate first
// and Calcium biphosphate 7758-23-8 — the correct one — second.
//
// So a multi-answer lookup is routed to a human, never resolved by position.
export function hasSingleAnswer(hits: { casrn?: string }[]): boolean {
  const distinct = new Set(
    hits.map((h) => h.casrn).filter((c): c is string => typeof c === 'string' && c.length > 0),
  )
  return distinct.size === 1
}

// ───────────────────── RULE 3: a form qualifier the registry adds
//
// r24's RESTRICTIVE_QUALIFIER idea, pointed at the registry instead of at
// OEHHA. 15 names differ from their match by a stereochemical or hydration
// prefix, and that prefix is a different substance: food vitamin C is
// L-ascorbic acid (50-81-7), not the DL- racemate (62624-30-0).
const FORM_QUALIFIER =
  /\b(dl|[ld]|alpha|beta|gamma|delta|cis|trans|meta|ortho|para|anhydrous|hydrated|monohydrate|dihydrate|technical|native|racemic)\b/gi

export function addedFormQualifiers(ours: string, theirs: string): string[] {
  const oursHas = new Set((ours.toLowerCase().match(FORM_QUALIFIER) ?? []).map((s) => s.toLowerCase()))
  const out: string[] = []
  for (const m of theirs.toLowerCase().match(FORM_QUALIFIER) ?? []) {
    const q = m.toLowerCase()
    if (!oursHas.has(q) && !out.includes(q)) out.push(q)
  }
  return out
}

export type CasVerdict =
  | { accept: true }
  | { accept: false; reason: string }

/**
 * The one entry point. A lookup result is accepted only when all three rules
 * pass; anything else is refused WITH ITS REASON, because a refusal that does
 * not say why gets quietly deleted by the next person.
 */
export function judgeCasLookup(
  ingredientName: string,
  hits: { casrn?: string; preferredName?: string }[],
): CasVerdict {
  const blocked = casLookupBlocked(ingredientName)
  if (blocked) {
    return { accept: false, reason: `name is blocked: ${blocked.why}` }
  }
  const withCas = hits.filter((h) => typeof h.casrn === 'string' && h.casrn.length > 0)
  if (withCas.length === 0) return { accept: false, reason: 'no CASRN returned' }
  if (!hasSingleAnswer(withCas)) {
    const list = [...new Set(withCas.map((h) => h.casrn))].join(', ')
    return { accept: false, reason: `several distinct CASRNs (${list}) — needs the registry spelling checked` }
  }
  const added = addedFormQualifiers(ingredientName, withCas[0].preferredName ?? '')
  if (added.length > 0) {
    return { accept: false, reason: `registry adds a form qualifier we do not have (${added.join(', ')}) — a different substance` }
  }
  return { accept: true }
}

// --------------------------------------------------------------- selftest
if (process.argv[1]?.endsWith('casMatchGuards.ts') === true && process.argv.includes('--selftest')) {
  let bad = 0
  const t = (label: string, ok: boolean, detail?: string) => {
    if (!ok) bad++
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}`)
    if (!ok && detail) console.log(`      ${detail}`)
  }

  // ⚠️ THE ONE THAT MATTERS MOST.
  const mustard = judgeCasLookup('mustard', [
    { casrn: '505-60-2', preferredName: 'Bis-(2-chloroethyl)sulfide' },
  ])
  t('mustard is REFUSED (sulfur mustard)', mustard.accept === false)
  t('and the refusal says why', mustard.accept === false && mustard.reason.includes('SULFUR MUSTARD'))

  for (const n of ['tea', 'malt', 'lime', 'alum', 'acid', 'black olive', 'turmeric',
                   'vanilla', 'vitamin b3', 'emulsifier', 'iodized salt', 'soda',
                   'protease', 'milk protein']) {
    t(`${n} is blocked`, casLookupBlocked(n) !== null)
  }
  t('lookup is case and space tolerant', casLookupBlocked('  Mustard ') !== null)

  // Rule 2 — several answers is not an answer.
  t('red 3 two-hit is refused', judgeCasLookup('red 3', [
    { casrn: '1342-25-2', preferredName: 'Red 3' },
    { casrn: '16423-68-0', preferredName: 'FD&C Red 3' },
  ]).accept === false)
  t('monocalcium phosphate two-hit is refused', judgeCasLookup('monocalcium phosphate', [
    { casrn: '7757-93-9', preferredName: 'Calcium hydrogen phosphate' },
    { casrn: '7758-23-8', preferredName: 'Calcium biphosphate' },
  ]).accept === false)
  t('the same CASRN twice is still one answer',
    hasSingleAnswer([{ casrn: '50-81-7' }, { casrn: '50-81-7' }]))

  // Rule 3 — a stereochemical prefix is a different substance.
  const asc = judgeCasLookup('ascorbic acid', [
    { casrn: '62624-30-0', preferredName: 'DL-Ascorbic acid' },
  ])
  t('ascorbic acid -> DL- is refused', asc.accept === false)
  t('and names the qualifier', asc.accept === false && asc.reason.includes('dl'))
  t('carrageenan -> native is refused', judgeCasLookup('carrageenan', [
    { casrn: '9000-07-1', preferredName: 'Carrageenan, native' },
  ]).accept === false)
  // Already carries the qualifier, so nothing is added.
  t('beta carotene -> beta-Carotene is ACCEPTED', judgeCasLookup('beta carotene', [
    { casrn: '7235-40-7', preferredName: 'beta-Carotene' },
  ]).accept === true)

  // ⚠️ RULE 3 OVER-REFUSES ON PURPOSE, and this is the case that proves it.
  // Food dextrose IS D-glucose — the name encodes the stereochemistry — so
  // the match is chemically correct. But "dextrose" does not CONTAIN "D-"
  // lexically, and teaching the rule otherwise means putting chemistry in a
  // lexicon. My first expectation here was `accept: true` and the selftest
  // caught it: a refusal costs one manual confirmation, while accepting on a
  // semantic assumption is exactly how `ascorbic acid` -> DL- gets through.
  // A REFUSAL IS "DO NOT AUTO-ACCEPT", NOT "THIS IS WRONG".
  const dex = judgeCasLookup('dextrose', [{ casrn: '50-99-7', preferredName: 'D-Glucose' }])
  t('dextrose -> D-Glucose is refused, conservatively', dex.accept === false)
  t('...and the reason names the qualifier, not an error',
    dex.accept === false && dex.reason.includes('form qualifier'))

  // ⚠️ THE GUARDS MUST NOT EAT THE CORRECT MATCHES. Every one of these shares
  // no word with its answer and is right — which is exactly why bucket A was
  // a router for reading and never a rule.
  for (const [name, cas, pref] of [
    ['salt', '7647-14-5', 'Sodium chloride'],
    ['niacin', '59-67-6', 'Nicotinic acid'],
    ['baking soda', '144-55-8', 'Sodium bicarbonate'],
    ['cream of tartar', '868-14-4', 'Potassium bitartrate'],
    ['cornstarch', '9005-25-8', 'Starch'],
    ['glycerin', '56-81-5', 'Glycerol'],
    ['edta', '60-00-4', 'Ethylenediaminetetraacetic acid'],
    ['tbhq', '1948-33-0', 'tert-Butylhydroquinone'],
    ['cholecalciferol', '67-97-0', 'Vitamin D3'],
  ] as [string, string, string][]) {
    const v = judgeCasLookup(name, [{ casrn: cas, preferredName: pref }])
    t(`${name} -> ${pref} is ACCEPTED`, v.accept === true,
      v.accept === false ? v.reason : undefined)
  }

  // Every blocked entry carries the evidence that justifies it.
  for (const [name, b] of Object.entries(CAS_NAME_BLOCKED)) {
    t(`${name} records what the registry returned`,
      b.got.length > 2 && /^\d{2,7}-\d{2}-\d$/.test(b.casrn) && b.why.length > 25)
  }

  console.log(bad === 0
    ? `\ncasMatchGuards: all cases pass — ${Object.keys(CAS_NAME_BLOCKED).length} names blocked`
    : `\n${bad} FAILURES`)
  if (bad > 0) process.exitCode = 1
}
