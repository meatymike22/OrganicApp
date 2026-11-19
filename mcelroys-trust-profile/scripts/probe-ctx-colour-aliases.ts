// Resolve our certified-colour label names to registry identities, so a
// curated CAS alias list can be built from EVIDENCE rather than from memory.
//
// WHY THIS IS A SEPARATE PROBE. The 2026-11-19 CTX measurement found the
// colours are the clean win in the whole CAS question: red 40, yellow 5,
// yellow 6 and blue 1 are 45,323 links, three of them already carry a study,
// and every one returned "data not found" under OUR label spelling because
// the registry holds them under their chemical names. But that same run also
// found that THREE OF 25 MATCHES WERE THE WRONG SUBSTANCE
// (turmeric -> Curcumin, ascorbic acid -> DL-, monocalcium -> dicalcium), so
// a CAS cannot be written on the strength of one lookup.
//
// ⚠️ NOTHING IS WRITTEN AND NO MAPPING IS APPLIED. This prints a table for
// hand review. A CAS number only matters because hazard listings join on it,
// so a wrong one imports another substance's listings onto every product
// carrying our name — the r24 failure, arriving with a registry identifier
// behind it.
//
// THREE QUESTIONS IT IS BUILT TO ANSWER, not one:
//
//   1. what CASRN does the registry give each straight colour
//   2. ⚠️ DOES THE REGISTRY DISTINGUISH A LAKE FROM ITS STRAIGHT DYE
//      "red 40 lake" is the aluminium lake, a different substance. We hold
//      11,317 links on lake names. Giving a lake the dye's CAS is exactly
//      the monocalcium/dicalcium error.
//   3. ⚠️ WHICH OF OUR COLOUR NAMES ARE A PLANT EXTRACT RATHER THAN A
//      COMPOUND. annatto/bixin and carmine/carminic acid are the
//      turmeric/curcumin shape: the extract is what is in the food, the
//      compound is one constituent of it.
//
// READ-ONLY. No --live. The key is read from CTX_API_KEY and never printed.
//
//   npx tsx scripts/probe-ctx-colour-aliases.ts
import 'dotenv/config'
import * as fs from 'fs'
import * as path from 'path'

const API_KEY = process.env.CTX_API_KEY
const BASE = 'https://comptox.epa.gov/ctx-api'

fs.mkdirSync('./logs', { recursive: true })
const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const LOG_FILE = path.join('./logs', `probe-ctx-colour-aliases-${stamp}.txt`)
function log(line: string) {
  console.log(line)
  fs.appendFileSync(LOG_FILE, line + '\n')
}

type Hit = { dtxsid?: string; casrn?: string; preferredName?: string; searchValue?: string }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
let notFound = 0

async function ctx(word: string): Promise<Hit[] | null> {
  try {
    const res = await fetch(`${BASE}/chemical/search/equal/${encodeURIComponent(word)}`, {
      headers: { 'x-api-key': API_KEY as string, accept: 'application/json' },
    })
    if (res.status === 400) {
      notFound++
      return []
    }
    if (!res.ok) {
      log(`    HTTP ${res.status} for ${JSON.stringify(word)}`)
      return null
    }
    const payload = (await res.json()) as unknown
    return (Array.isArray(payload) ? payload : [payload]) as Hit[]
  } catch (err) {
    log(`    FETCH FAILED for ${JSON.stringify(word)}: ${String(err)}`)
    log(String(err instanceof Error ? err.stack : err))
    return null
  }
}

// Each group is one SUBSTANCE QUESTION. `ours` are the names we store, with
// their link counts measured 2026-11-19. `candidates` are registry spellings
// to try — written out so the answer is checkable, never inferred.
type Group = {
  question: string
  ours: string[]
  candidates: string[]
  caution?: string
}

const GROUPS: Group[] = [
  {
    question: 'Red 40 — 13,273 links, carries a study',
    ours: ['red 40', 'red40', 'allura red'],
    candidates: ['Allura Red AC', 'FD&C Red No. 40', 'C.I. Food Red 17'],
  },
  {
    question: 'Red 40 Lake — 2,969 links, carries a study',
    ours: ['red 40 lake'],
    candidates: ['Allura Red AC aluminum lake', 'Allura Red AC, aluminium lake', 'FD&C Red No. 40 Aluminum Lake'],
    caution: 'A LAKE IS A DIFFERENT SUBSTANCE FROM ITS DYE. If nothing here resolves, the lake rows must get NO CAS rather than the dye\'s.',
  },
  {
    question: 'Yellow 5 — 12,497 links; `tartrazine` is 67 more under its registry name',
    ours: ['yellow 5', 'yellow5', 'tartrazine', 'yellow 5 lake'],
    candidates: ['Tartrazine', 'FD&C Yellow No. 5'],
  },
  {
    question: 'Yellow 6 — 8,793 links, carries a study; `sunset yellow fcf` is 29 more',
    ours: ['yellow 6', 'yellow6', 'sunset yellow fcf', 'sunset yellow', 'yellow 6 lake'],
    candidates: ['Sunset Yellow FCF', 'FD&C Yellow No. 6'],
  },
  {
    question: 'Blue 1 — 10,760 links, carries a study; `brilliant blue fcf` is 31 more',
    ours: ['blue 1', 'blue1', 'brilliant blue fcf', 'brilliant blue', 'blue 1 lake'],
    candidates: ['Brilliant Blue FCF', 'FD&C Blue No. 1'],
  },
  {
    question: 'Blue 2 — 1,207 links; `indigotine` is 5 more',
    ours: ['blue 2', 'indigotine', 'blue 2 lake'],
    candidates: ['Indigotine', 'Indigo carmine', 'FD&C Blue No. 2'],
  },
  {
    question: 'Red 3 — 3,057 links; `erythrosine` is 5 more',
    ours: ['red 3', 'erythrosine', 'red 3 lake'],
    candidates: ['Erythrosine', 'FD&C Red No. 3'],
  },
  {
    question: 'Green 3 — 95 links',
    ours: ['green 3'],
    candidates: ['Fast Green FCF', 'FD&C Green No. 3'],
  },
  {
    question: 'Titanium dioxide — 4,830 links, carries a study',
    ours: ['titanium dioxide'],
    candidates: ['Titanium dioxide'],
  },
  {
    question: 'Caramel colour — 13,783 links',
    ours: ['caramel color'],
    candidates: ['Caramel'],
  },
  {
    question: '⚠️ Annatto — 6,366 + 3,078 links. EXTRACT vs CONSTITUENT',
    ours: ['annatto', 'annatto extract'],
    candidates: ['Annatto', 'Annatto extract', 'Bixin', 'Norbixin'],
    caution: 'Bixin is a compound IN annatto. This is the turmeric/curcumin shape — if only Bixin resolves, annatto must get NO CAS.',
  },
  {
    question: '⚠️ Carmine / cochineal — 455 + 94 links. EXTRACT vs CONSTITUENT',
    ours: ['carmine', 'cochineal extract'],
    candidates: ['Carmine', 'Carminic acid', 'Cochineal extract'],
    caution: 'Carminic acid is the compound; carmine is its aluminium complex and cochineal extract is the insect extract. Three different things.',
  },
  {
    question: 'Beta carotene — 3,926 + 1,351 links, split by a hyphen (r42 class)',
    ours: ['beta carotene', 'beta-carotene'],
    candidates: ['beta-Carotene', 'Carotene'],
  },
  {
    question: '⚠️ NAMES THAT MAY NOT BE FOOD COLOURS AT ALL',
    ours: ['blue 11', 'red 6', 'red 5', 'yellow 4', 'red 4', 'sunset yellow 6', 'brilliant blue 1'],
    candidates: [],
    caution: 'Current US certified food colours are Blue 1, Blue 2, Green 3, Red 3, Red 40, Yellow 5, Yellow 6 (plus Orange B and Citrus Red 2, restricted). These look like D&C cosmetic colours, OCR damage, or transcription errors. THEY NEED FLAGGING, NOT A CAS.',
  },
]

async function show(label: string, word: string) {
  const hits = await ctx(word)
  if (hits === null) return
  const withCas = hits.filter((h) => typeof h.casrn === 'string' && h.casrn.length > 0)
  if (withCas.length === 0) {
    log(`  ${label} ${JSON.stringify(word).padEnd(34)} -> (nothing with a CASRN)`)
  } else {
    for (const h of withCas.slice(0, 3)) {
      log(`  ${label} ${JSON.stringify(word).padEnd(34)} -> ${String(h.preferredName ?? '?').padEnd(32)} CAS ${h.casrn}   ${h.dtxsid ?? ''}`)
    }
  }
  await sleep(200)
}

async function main() {
  log(`log: ${LOG_FILE}`)
  log('READ-ONLY. Nothing is written and no mapping is applied.')
  log('Every line below is for HAND REVIEW before any CAS is stored.\n')
  if (!API_KEY) {
    log('⛔ CTX_API_KEY is not set. Add it to mcelroys-trust-profile/.env')
    process.exitCode = 1
    return
  }

  for (const g of GROUPS) {
    log(`\n=== ${g.question}`)
    if (g.caution) log(`    ⚠️ ${g.caution}`)
    if (g.candidates.length > 0) {
      log(`  -- registry spellings --`)
      for (const c of g.candidates) await show('REG ', c)
    }
    log(`  -- our stored names --`)
    for (const o of g.ours) await show('OURS', o)
  }

  log(`\n--- SUMMARY ---`)
  log(`"data not found" responses: ${notFound}`)
  log('')
  log('HOW TO READ THIS:')
  log('  A registry spelling that resolves gives a CASRN we can cite.')
  log('  One of OUR names resolving to the SAME CASRN is a safe alias.')
  log('  One of our names resolving to a DIFFERENT CASRN is a conflict and')
  log('  must be left alone until it is understood.')
  log('  A LAKE that resolves to its straight dye\'s CASRN is NOT a match —')
  log('  it is the monocalcium/dicalcium error and the lake gets no CAS.')
  log(`\nlog written to ${LOG_FILE}`)
}

main().catch((err) => {
  log(`FATAL: ${String(err)}`)
  log(String(err instanceof Error ? err.stack : err))
  process.exitCode = 1
})
