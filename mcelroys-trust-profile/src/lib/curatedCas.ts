// CAS numbers for certified colours, hand-reviewed against the registry.
//
// WHY A CURATED LIST AND NOT A LOOKUP. The 2026-11-19 CTX measurement put
// name-based CAS resolution at 42.5% of catalogue links, three times the
// 13.8% the local CSV managed. But the same run matched `turmeric` to
// Curcumin, `ascorbic acid` to the DL- isomer and `monocalcium phosphate` to
// dicalcium phosphate. A CAS number is only worth having because hazard
// listings join on it, so a wrong one imports another substance's listings
// onto every product carrying our name. That is the r24 failure — whose first
// Prop 65 dry run was ~80% false from string matching — arriving with a
// registry identifier behind it.
//
// ⚠️ AND "OUR NAME RESOLVED" IS NOT EVIDENCE. Four of about 27 first hits in
// the colour probe were wrong or ambiguous:
//
//   blue 1      -> "Blue 1"  1341-88-4   WRONG; Brilliant Blue FCF is 3844-45-9
//   red 3       -> "Red 3"   1342-25-2   WRONG; Erythrosine is 16423-68-0
//   indigotine  -> "Indigo"   482-89-3   WRONG; FD&C Blue No. 2 is 860-22-0
//   blue 1 lake -> two hits, one shared with blue 2 lake
//
// So every entry below required the REGISTRY SPELLING to resolve first, and
// an entry is only safe when our name agrees with it or returns nothing at
// all. Where our name returned a DIFFERENT CASRN, the registry's answer wins
// and the disagreement is recorded in `note`.
//
// Source: EPA CompTox CTX Chemical API, GET /chemical/search/equal/{word},
// queried 2026-11-19. Probe: scripts/probe-ctx-colour-aliases.ts, whose log
// is the evidence for every line here.
//
//   npx tsx src/lib/curatedCas.ts --selftest

export type CuratedCas = {
  /** The registry's preferred name, as returned. Not for display. */
  registryName: string
  casrn: string
  dtxsid: string
  /** What made this safe to assert. Every entry has one. */
  note: string
}

// ─────────────────────────────────────────────────────────────── SAFE
// Keyed on the ingredient name as WE store it, already normalised.
export const CURATED_CAS: Record<string, CuratedCas> = {
  // Three registry spellings agree, and our own `allura red` row agrees.
  'red 40': { registryName: 'Allura Red C.I.16035', casrn: '25956-17-6', dtxsid: 'DTXSID4024436', note: 'Allura Red AC, FD&C Red No. 40 and C.I. Food Red 17 all resolve here' },
  'red40': { registryName: 'Allura Red C.I.16035', casrn: '25956-17-6', dtxsid: 'DTXSID4024436', note: 'missing-space variant of red 40' },
  'allura red': { registryName: 'Allura Red C.I.16035', casrn: '25956-17-6', dtxsid: 'DTXSID4024436', note: 'our name resolves directly to the registry entry' },

  // A LAKE WITH ITS OWN CASRN, distinct from the straight dye's 25956-17-6.
  'red 40 lake': { registryName: 'C.I. Food Red 17:1', casrn: '68583-95-9', dtxsid: 'DTXSID9099876', note: 'distinct from the dye; "Allura Red AC aluminum lake" and "FD&C Red No. 40 Aluminum Lake" both resolve here' },

  'yellow 5': { registryName: 'C.I. Acid Yellow 23', casrn: '1934-21-0', dtxsid: 'DTXSID1021455', note: 'Tartrazine and FD&C Yellow No. 5 agree; our `tartrazine` row agrees' },
  'yellow5': { registryName: 'C.I. Acid Yellow 23', casrn: '1934-21-0', dtxsid: 'DTXSID1021455', note: 'missing-space variant of yellow 5' },
  'tartrazine': { registryName: 'C.I. Acid Yellow 23', casrn: '1934-21-0', dtxsid: 'DTXSID1021455', note: 'our name resolves directly' },
  'yellow 5 lake': { registryName: 'C.I. Pigment Yellow 100', casrn: '12225-21-7', dtxsid: 'DTXSID2025921', note: 'distinct from the dye 1934-21-0' },

  'yellow 6': { registryName: 'FD&C Yellow 6', casrn: '2783-94-0', dtxsid: 'DTXSID6021456', note: 'Sunset Yellow FCF resolves here; three of our own variants agree' },
  'yellow6': { registryName: 'FD&C Yellow 6', casrn: '2783-94-0', dtxsid: 'DTXSID6021456', note: 'missing-space variant of yellow 6' },
  'sunset yellow fcf': { registryName: 'FD&C Yellow 6', casrn: '2783-94-0', dtxsid: 'DTXSID6021456', note: 'our name resolves directly' },
  'sunset yellow': { registryName: 'FD&C Yellow 6', casrn: '2783-94-0', dtxsid: 'DTXSID6021456', note: 'our name resolves directly' },
  // Was in the "may not be a real colour" group and turned out to resolve.
  'sunset yellow 6': { registryName: 'FD&C Yellow 6', casrn: '2783-94-0', dtxsid: 'DTXSID6021456', note: 'conflation of Sunset Yellow and Yellow 6; resolves to the same substance' },

  // ⚠️ OUR NAME RETURNS 1341-88-4 AND THAT IS NOT THIS SUBSTANCE.
  'blue 1': { registryName: 'FD&C Blue No. 1', casrn: '3844-45-9', dtxsid: 'DTXSID2020189', note: 'REGISTRY WINS: our `blue 1` returns "Blue 1" 1341-88-4, which is a different entry. Brilliant Blue FCF and FD&C Blue No. 1 both resolve to 3844-45-9' },
  'blue1': { registryName: 'FD&C Blue No. 1', casrn: '3844-45-9', dtxsid: 'DTXSID2020189', note: 'missing-space variant; returns nothing itself' },
  'brilliant blue fcf': { registryName: 'FD&C Blue No. 1', casrn: '3844-45-9', dtxsid: 'DTXSID2020189', note: 'our name resolves directly' },
  'brilliant blue': { registryName: 'FD&C Blue No. 1', casrn: '3844-45-9', dtxsid: 'DTXSID2020189', note: 'our name resolves directly' },

  'blue 2': { registryName: 'C.I. Acid Blue 74', casrn: '860-22-0', dtxsid: 'DTXSID1020190', note: 'Indigotine, Indigo carmine and FD&C Blue No. 2 all resolve here; our name agrees' },
  // ⚠️ FIRST HIT FOR OUR NAME IS "Indigo" 482-89-3, A DIFFERENT DYE.
  'indigotine': { registryName: 'C.I. Acid Blue 74', casrn: '860-22-0', dtxsid: 'DTXSID1020190', note: 'REGISTRY WINS: our name returns Indigo 482-89-3 first, which is not FD&C Blue No. 2' },

  // ⚠️ FIRST HIT FOR OUR NAME IS "Red 3" 1342-25-2, A DIFFERENT ENTRY.
  'red 3': { registryName: 'FD&C Red 3', casrn: '16423-68-0', dtxsid: 'DTXSID7021233', note: 'REGISTRY WINS: our name returns "Red 3" 1342-25-2 first. Erythrosine and FD&C Red No. 3 both resolve to 16423-68-0' },
  'erythrosine': { registryName: 'FD&C Red 3', casrn: '16423-68-0', dtxsid: 'DTXSID7021233', note: 'our name resolves directly' },

  'green 3': { registryName: 'C.I. Food Green 3, disodium salt', casrn: '2353-45-9', dtxsid: 'DTXSID3020673', note: 'Fast Green FCF and FD&C Green No. 3 agree; our name returns nothing' },

  'titanium dioxide': { registryName: 'Titanium dioxide', casrn: '13463-67-7', dtxsid: 'DTXSID3021352', note: 'registry and our name agree exactly' },
  'caramel color': { registryName: 'Caramel', casrn: '8028-89-5', dtxsid: 'DTXSID2044264', note: 'registry and our name agree' },

  // The registry carries the EXTRACT separately from Bixin (6983-79-5), so
  // this is not the turmeric/curcumin shape.
  'annatto': { registryName: 'Annatto', casrn: '1393-63-1', dtxsid: 'DTXSID7024534', note: 'the extract has its own entry; Bixin 6983-79-5 is a separate constituent and is NOT used here' },

  'beta carotene': { registryName: 'beta-Carotene', casrn: '7235-40-7', dtxsid: 'DTXSID3020253', note: 'registry and both our spellings agree' },
  'beta-carotene': { registryName: 'beta-Carotene', casrn: '7235-40-7', dtxsid: 'DTXSID3020253', note: 'hyphen variant; same substance, which also confirms the r42 merge pair' },
}

// ─────────────────────────────────────────────────────────── REFUSED
// A name here gets NO CAS, and the reason is the point. Refusing leaves the
// state we are already in; asserting wrongly attaches another substance's
// hazard listings to real products.
export const REFUSED_CAS: Record<string, string> = {
  'yellow 6 lake': 'resolves to the STRAIGHT DYE 2783-94-0. A lake is not its dye — the monocalcium/dicalcium error.',
  'blue 1 lake': 'two hits: C.I. Pigment Blue 63 16521-38-3 and FD&C Blue No.1 aluminum lake 68921-42-6. The first is shared with blue 2 lake, so the pair cannot both be right.',
  'blue 2 lake': 'resolves to C.I. Pigment Blue 63 16521-38-3, the SAME entry blue 1 lake returns. Two different lakes cannot share one CASRN.',
  'red 3 lake': 'nothing with a CASRN.',
  'annatto extract': 'nothing with a CASRN. `annatto` is covered; this spelling is not.',
  'carmine': 'two hits, Carmine 1390-65-4 and C.I. Natural Red 4:1 1328-60-5, unresolved between them.',
  'cochineal extract': 'resolves to Carminic acid 1260-17-9 — the CONSTITUENT, not the extract. This is the turmeric/curcumin shape.',
  // Not current US certified food colours. 21 CFR 74 subpart A lists Blue 1,
  // Blue 2, Green 3, Red 3, Red 40, Yellow 5 and Yellow 6, plus Orange B and
  // Citrus Red 2 under restrictions. These resolve to nothing and are most
  // likely D&C cosmetic colours, OCR damage or transcription errors.
  'blue 11': 'no CASRN, and not a US certified food colour. Suspect name.',
  'red 6': 'no CASRN, and not a US certified food colour. Suspect name.',
  'red 5': 'no CASRN, and not a US certified food colour. Suspect name.',
  'yellow 4': 'no CASRN, and not a US certified food colour. Suspect name.',
  'red 4': 'no CASRN. Red 4 is not permitted in food generally. Suspect name.',
  'brilliant blue 1': 'no CASRN. Conflation of Brilliant Blue FCF and Blue 1; `blue 1` and `brilliant blue` are both covered.',
}

export function curatedCasFor(ingredientName: string): CuratedCas | null {
  return CURATED_CAS[ingredientName.trim().toLowerCase()] ?? null
}

export function casRefusalFor(ingredientName: string): string | null {
  return REFUSED_CAS[ingredientName.trim().toLowerCase()] ?? null
}

// --------------------------------------------------------------- selftest
if (process.argv[1]?.endsWith('curatedCas.ts') === true && process.argv.includes('--selftest')) {
  let bad = 0
  const check = (label: string, ok: boolean, detail?: string) => {
    if (!ok) bad++
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}`)
    if (!ok && detail) console.log(`      ${detail}`)
  }

  // A name is never both asserted and refused.
  for (const name of Object.keys(CURATED_CAS)) {
    check(`not also refused: ${name}`, REFUSED_CAS[name] === undefined)
  }

  // ⚠️ THE STRUCTURAL GUARD THIS FILE EXISTS FOR: a lake never carries its
  // straight dye's CASRN. yellow 6 lake failed exactly this and is refused.
  const dyeOfLake: [string, string][] = [
    ['red 40 lake', 'red 40'],
    ['yellow 5 lake', 'yellow 5'],
    ['yellow 6 lake', 'yellow 6'],
    ['blue 1 lake', 'blue 1'],
    ['blue 2 lake', 'blue 2'],
  ]
  for (const [lake, dye] of dyeOfLake) {
    const l = CURATED_CAS[lake]
    const d = CURATED_CAS[dye]
    if (l === undefined) {
      check(`${lake} is refused rather than asserted`, REFUSED_CAS[lake] !== undefined)
      continue
    }
    check(`${lake} does not reuse ${dye}'s CASRN`, d === undefined || l.casrn !== d.casrn,
      `${lake}=${l.casrn} ${dye}=${d?.casrn}`)
  }

  // Two different asserted names may share a CASRN only when they are the
  // same substance. Collisions are listed so a new one has to be justified.
  const byCas = new Map<string, string[]>()
  for (const [name, v] of Object.entries(CURATED_CAS)) {
    const arr = byCas.get(v.casrn) ?? []
    arr.push(name)
    byCas.set(v.casrn, arr)
  }
  const EXPECTED_SYNONYM_SETS = [
    ['red 40', 'red40', 'allura red'],
    ['yellow 5', 'yellow5', 'tartrazine'],
    ['yellow 6', 'yellow6', 'sunset yellow fcf', 'sunset yellow', 'sunset yellow 6'],
    ['blue 1', 'blue1', 'brilliant blue fcf', 'brilliant blue'],
    ['blue 2', 'indigotine'],
    ['red 3', 'erythrosine'],
    ['beta carotene', 'beta-carotene'],
  ]
  for (const [cas, names] of byCas) {
    if (names.length === 1) continue
    const sorted = [...names].sort().join('|')
    const known = EXPECTED_SYNONYM_SETS.some((s) => [...s].sort().join('|') === sorted)
    check(`CAS ${cas} shared by a KNOWN synonym set`, known, names.join(', '))
  }

  // Every CASRN is well formed: 2-7 digits, 2 digits, 1 check digit.
  for (const [name, v] of Object.entries(CURATED_CAS)) {
    check(`${name} CASRN shape`, /^\d{2,7}-\d{2}-\d$/.test(v.casrn), v.casrn)
  }

  // Every entry carries its justification.
  for (const [name, v] of Object.entries(CURATED_CAS)) {
    check(`${name} has a note`, v.note.length > 20)
  }

  // The three the registry overruled must say so, so nobody "fixes" them
  // back to what our own name returns.
  for (const n of ['blue 1', 'red 3', 'indigotine']) {
    check(`${n} records that the registry overruled our name`,
      CURATED_CAS[n].note.includes('REGISTRY WINS'))
  }

  check('lookup is case and space tolerant', curatedCasFor('  Red 40 ')?.casrn === '25956-17-6')
  check('a refused name returns no CAS', curatedCasFor('yellow 6 lake') === null)
  check('a refused name returns a reason', (casRefusalFor('yellow 6 lake') ?? '').length > 20)

  console.log(
    bad === 0
      ? `\ncuratedCas: all cases pass — ${Object.keys(CURATED_CAS).length} asserted, ${Object.keys(REFUSED_CAS).length} refused`
      : `\n${bad} FAILURES`,
  )
  if (bad > 0) process.exitCode = 1
}
