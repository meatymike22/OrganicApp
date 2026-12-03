// FDA SUBSTANCES ADDED TO FOOD (formerly EAFUS) — parsing and classification.
//
// Source, and it is NOT the file round 41 banked:
//   https://www.hfpappexternal.fda.gov/scripts/fdcc/index.cfm?set=FoodSubstances
//   download: /scripts/fdcc/cfc/XMLService.cfm?method=downloadxls&set=FoodSubstances
//   3,970 records. Public domain.
//
// ⚠️ `data/Chemical List FDAFOODSUBS-*.csv` IS A DIFFERENT FILE AND CANNOT DO
// THIS JOB. That one is the CompTox chemical list: 3,128 records of DTXSID,
// name, CASRN, InChI, SMILES, mass and ToxCast counts, with NO regulatory
// status in any column. It is an identity file, which is what r43 used it for.
// An "ingest" of it would have produced nothing publishable.
//
// ⚠️ WHAT AN ENTRY MEANS, IN FDA'S OWN WORDS:
//   "the inventory is only a partial list of food ingredients. Inclusion ...
//    does not indicate an FDA approval or evaluation of this use."
// So a record here says a substance is LISTED, with a technical effect and a
// regulation. It is not an approval, not an evaluation, and not a safety
// finding. Absence means nothing at all — the r32 rule, again: presence is
// reportable, absence is not.

/** The 42-value controlled vocabulary FDA uses for "Used for (Technical Effect)". */
export type FdaSubstance = {
  /** As printed. May be an FDA placeholder — see isPlaceholderId(). */
  rawId: string
  /** The CASRN, or null when rawId is a placeholder or blank. */
  casrn: string | null
  /** Substance name with any --NLFG / --DELISTED suffix removed. */
  name: string
  /** The name exactly as printed, suffix included. */
  rawName: string
  /** Synonyms from "Other Names", entity-decoded and split. */
  otherNames: string[]
  /** Technical effects, split and cleaned. */
  effects: string[]
  /** Every citation, classified. */
  citations: FdaCitation[]
  /** From the name suffix AND the FEMA status column; see statusFlags(). */
  flags: FdaFlag[]
}

export type FdaFlag = 'no_longer_fema_gras' | 'delisted'

export type FdaCitation = {
  /** e.g. "172.515" */
  section: string
  /** e.g. 172 */
  part: number
  kind: CitationKind
  /** The column it came from, which is FDA's own grouping. */
  column: string
}

// ⚠️ THE CLASSIFICATION THAT KEEPS PACKAGING OFF AN INGREDIENT PAGE.
//
// FDA groups its citation columns by colour / additive / prohibited /
// administrative / labelling, but the ADDITIVE group mixes direct food use
// with food-contact use in the same columns: ACETONE carries 175.105
// (adhesives), 176.180 (paper) and 177.2600 (rubber articles) alongside its
// direct-use entries. Printing those on an ingredient page would say something
// true about a rubber article and false about the food.
//
// The split is 21 CFR's own structure, not a judgement of ours:
//   172 food additives permitted for direct addition
//   173 secondary direct food additives
//   181 prior-sanctioned food ingredients
//   182 substances generally recognized as safe
//   184 direct food substances affirmed as GRAS
//   186 INDIRECT food substances affirmed as GRAS  <- indirect, despite "GRAS"
//   175/176/177/178 adhesives, paper, polymers, adjuvants — food CONTACT
//   179 irradiation of food — a process authority, not an added substance
//   73/74/81/82 colour additives
//   189 substances prohibited from use in human food
// Same family as r24's NOT_ABOUT_FOOD, which dropped inhalation and
// occupational exposure routes from Prop 65.
export type CitationKind =
  | 'direct'        // safe to present as "used in food under ..."
  | 'colour'
  | 'prohibited'
  | 'food_contact'  // packaging and processing surfaces — NOT an added-to-food fact
  | 'irradiation'
  | 'labelling'     // standards of identity
  | 'administrative'
  | 'other'

const DIRECT_PARTS = new Set([172, 173, 181, 182, 184])
const COLOUR_PARTS = new Set([73, 74, 81, 82])
const CONTACT_PARTS = new Set([175, 176, 177, 178, 186])

export function classifyCfrPart(part: number): CitationKind {
  if (DIRECT_PARTS.has(part)) return 'direct'
  if (COLOUR_PARTS.has(part)) return 'colour'
  if (CONTACT_PARTS.has(part)) return 'food_contact'
  if (part === 189) return 'prohibited'
  if (part === 179) return 'irradiation'
  if (part === 2) return 'administrative'
  // Standards of identity and labelling: 100-169.
  if (part >= 100 && part <= 169) return 'labelling'
  return 'other'
}

/** Citations a product page may present as a food use. */
export function presentableCitations(s: FdaSubstance): FdaCitation[] {
  return s.citations.filter((c) => c.kind === 'direct' || c.kind === 'colour' || c.kind === 'prohibited')
}

// ⚠️ "CAS Reg No (or other ID)" — THE "OR OTHER ID" IS 17% OF THE FILE.
//
// FDA's own definition: "Chemical Abstract Service (CAS) Registry Number for
// the substance OR A NUMERICAL CODE ASSIGNED BY HFP". The codes are the
// 977nnn-nn-n series and they are shaped exactly like a CASRN. Measured
// 2026-12-02: 691 of 3,970 records, 17.4%.
//
// Joining on the column blind would match our ingredients against a
// placeholder. r43's lesson — a join key is only safer than a string if the
// key is RIGHT — arriving from a new direction: here the key looks right.
export function isPlaceholderId(rawId: string): boolean {
  return /^977\d{3}-\d{2}-\d$/.test(rawId.trim())
}

// ---------------------------------------------------------------- decoding

// ⚠️ THE EXPORT IS WINDOWS-1252, NOT UTF-8. Read as UTF-8 it throws on byte
// 0x92 (a curly apostrophe). Read as latin1 it silently yields U+0092, a
// control character, which then travels into the database looking like data.
// Only 0x80-0x9F differ from latin1, so that range is mapped explicitly.
const CP1252_HIGH: Record<number, string> = {
  0x80: '€', 0x82: '‚', 0x83: 'ƒ', 0x84: '„', 0x85: '…',
  0x86: '†', 0x87: '‡', 0x88: 'ˆ', 0x89: '‰', 0x8a: 'Š',
  0x8b: '‹', 0x8c: 'Œ', 0x8e: 'Ž', 0x91: '‘', 0x92: '’',
  0x93: '“', 0x94: '”', 0x95: '•', 0x96: '–', 0x97: '—',
  0x98: '˜', 0x99: '™', 0x9a: 'š', 0x9b: '›', 0x9c: 'œ',
  0x9e: 'ž', 0x9f: 'Ÿ',
}

export function decodeCp1252(buf: Uint8Array): string {
  let out = ''
  for (const b of buf) out += b >= 0x80 && b <= 0x9f ? (CP1252_HIGH[b] ?? '�') : String.fromCharCode(b)
  return out
}

// ⚠️ EVERY VALUE IS WRAPPED IN EXCEL'S T() FUNCTION, because the download is
// "Microsoft Excel web format": =T("172.800"). A naive parse stores the
// wrapper and every join fails silently.
export function unwrapExcelT(v: string): string {
  const m = /^=T\("([\s\S]*)"\)$/.exec(v.trim())
  return (m ? m[1] : v).trim()
}

// ⚠️ HTML IN EVERY SYNONYM CELL, AND IN A FIFTH OF THE EFFECT CELLS.
// Measured: all 3,944 "Other Names" cells and 821 "Used for" cells contain
// &diams; separators or <br /> tags.
//
// THIS PROJECT ALREADY BLEEDS HTML ENTITIES INTO STORED DATA: `quot` is an
// ingredient name on 400+ products and 88 published products carry entities in
// their name. An ingest that strips tags but not entities would add to that.
const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  diams: '\u0001', // a separator, never text — see splitOtherNames
  rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”',
  ndash: '–', mdash: '—', deg: '°', plusmn: '±',
}

export function decodeEntities(s: string): string {
  return s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, body: string) => {
    if (body[0] === '#') {
      const n = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10)
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : whole
    }
    const hit = ENTITIES[body.toLowerCase()]
    return hit === undefined ? whole : hit
  })
}

/** Decode entities, drop tags, collapse whitespace. */
export function cleanCell(s: string): string {
  return decodeEntities(s)
    .replace(/<br\s*\/?>/gi, '\u0001')
    .replace(/<[^>]*>/g, ' ')
    .split('\u0001').join('\u0001')
    .replace(/[ \t ]+/g, ' ')
    .trim()
}

export function splitOtherNames(raw: string): string[] {
  return cleanCell(raw)
    .split('\u0001')
    .map((s) => s.replace(/^[\s,;]+|[\s,;]+$/g, ''))
    .filter((s) => s.length > 0)
}

export function splitEffects(raw: string): string[] {
  return cleanCell(raw)
    .split(/[\u0001,]/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
}

// ⚠️ STATUS LIVES IN THE SUBSTANCE NAME, NOT ONLY IN A COLUMN.
//   ACETAMIDE--NLFG                 no longer FEMA GRAS
//   FD&C GREEN NO. 1--DELISTED      delisted colour additive
// r24 met this exact shape in Prop 65, where the delisting notice sat inline
// in the chemical name and saccharin escaped a published cancer claim only
// because normalise() happened to mangle it — "the protection was typographic
// luck". Parsed deliberately here instead.
//
// Measured 2026-12-02: 8 names carry --NLFG and 8 carry --DELISTED, and the
// FEMA status column is populated on 8 rows. Two independent encodings of one
// fact, which the probe cross-checks rather than trusting either alone.
const SUFFIX = /--\s*(NLFG|DELISTED)\s*$/i

export function stemOfName(rawName: string): string {
  return rawName.replace(SUFFIX, '').trim()
}

export function statusFlags(rawName: string, femaStatusCell: string): FdaFlag[] {
  const flags = new Set<FdaFlag>()
  const m = SUFFIX.exec(rawName.trim())
  if (m) flags.add(m[1].toUpperCase() === 'NLFG' ? 'no_longer_fema_gras' : 'delisted')
  if (/no longer fema gras/i.test(femaStatusCell || '')) flags.add('no_longer_fema_gras')
  return [...flags]
}

// ---------------------------------------------------------------- the file

/**
 * ⚠️ THE HEADER IS NOT ROW 0. The file opens with a provenance line, a blank,
 * and FDA's "only a partial list ... not an approval" paragraph. r24 met the
 * same shape in the Prop 65 CSV, where the real header was row 8 under four
 * lines of letterhead.
 *
 * The distinctness test is load-bearing, exactly as it was there: the
 * explanatory paragraph is a single cell and must not be able to satisfy two
 * required fields at once.
 */
export function findHeaderRow(rows: string[][]): number {
  const need = ['cas reg no', 'substance', 'used for']
  for (let i = 0; i < Math.min(rows.length, 40); i++) {
    const cells = rows[i].map((c) => unwrapExcelT(c).toLowerCase().trim())
    const at = new Map<string, number>()
    for (const want of need) {
      const j = cells.findIndex((c, k) => c.length <= 60 && c.startsWith(want) && ![...at.values()].includes(k))
      if (j >= 0) at.set(want, j)
    }
    if (at.size === need.length) return i
  }
  return -1
}

/** The provenance line FDA prints as row 0 — the edition pin. See the probe. */
export function sourceRevision(rows: string[][]): string | null {
  const first = (rows[0]?.[0] ?? '') + ' ' + (rows[1]?.[0] ?? '')
  const m = /Last updated\s*([0-9]{1,2}\/[0-9]{1,2}\/[0-9]{2,4})/i.exec(first)
  return m ? m[1] : null
}

export function buildSubstance(row: Record<string, string>, headers: string[]): FdaSubstance {
  const rawId = unwrapExcelT(row['CAS Reg No (or other ID)'] ?? '')
  const rawName = cleanCell(unwrapExcelT(row['Substance'] ?? ''))
  const citations: FdaCitation[] = []
  for (const h of headers) {
    if (!/^Reg |^regs /i.test(h)) continue
    const v = unwrapExcelT(row[h] ?? '')
    if (!v) continue
    const part = parseInt(v.split('.')[0], 10)
    if (!Number.isFinite(part)) continue
    citations.push({ section: v, part, kind: classifyCfrPart(part), column: h.trim() })
  }
  return {
    rawId,
    casrn: rawId && !isPlaceholderId(rawId) ? rawId : null,
    rawName,
    name: stemOfName(rawName),
    otherNames: splitOtherNames(unwrapExcelT(row['Other Names'] ?? '')),
    effects: splitEffects(unwrapExcelT(row['Used for (Technical Effect)'] ?? '')),
    citations,
    flags: statusFlags(rawName, unwrapExcelT(row['FEMA status'] ?? '')),
  }
}

/** Normaliser for matching our ingredient names against FDA's. */
export function matchKey(s: string): string {
  return cleanCell(s)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

// ------------------------------------------------------------- selftests

export function selftest(log: (s?: string) => void): boolean {
  let pass = 0, total = 0
  const check = (what: string, got: unknown, want: unknown) => {
    total++
    const ok = JSON.stringify(got) === JSON.stringify(want)
    if (ok) pass++
    else log(`  FAIL ${what}: got ${JSON.stringify(got)} want ${JSON.stringify(want)}`)
  }

  check('T() unwrapped', unwrapExcelT('=T("172.800")'), '172.800')
  check('a bare value is untouched', unwrapExcelT(' 75-07-0 '), '75-07-0')
  check('a value that merely starts with = is untouched', unwrapExcelT('=172.8'), '=172.8')

  check('977 series is a placeholder, not a CAS', isPlaceholderId('977164-02-5'), true)
  check('a real CASRN is not a placeholder', isPlaceholderId('7647-14-5'), false)
  // ⚠️ A REAL CASRN CAN BEGIN WITH 977 — the guard is the whole SHAPE, and
  // this is not hypothetical. 97766-50-2 is SHELLAC WAX, a real registry
  // number in this very file. A loose startswith('977') drops it, and shellac
  // is what confectioner's glaze is made of — 2,657 of our products.
  check('a 9-digit CAS beginning 977 is not a placeholder', isPlaceholderId('97765-2-1'), false)
  check('SHELLAC WAX 97766-50-2 is a real CASRN, not a placeholder',
    isPlaceholderId('97766-50-2'), false)
  check('the placeholder shape itself still matches', isPlaceholderId('977043-63-2'), true)

  check('direct part', classifyCfrPart(172), 'direct')
  check('GRAS is direct', classifyCfrPart(184), 'direct')
  // ⚠️ 186 IS "INDIRECT food substances affirmed as GRAS" — the word GRAS in
  // its title is exactly the trap.
  check('186 is food contact despite being GRAS', classifyCfrPart(186), 'food_contact')
  check('rubber articles are food contact', classifyCfrPart(177), 'food_contact')
  check('paper is food contact', classifyCfrPart(176), 'food_contact')
  check('colour', classifyCfrPart(73), 'colour')
  check('prohibited', classifyCfrPart(189), 'prohibited')
  check('standards of identity', classifyCfrPart(133), 'labelling')

  check('entities decoded', decodeEntities('FD&amp;C Red &#38; Blue'), 'FD&C Red & Blue')
  check('a bare ampersand survives', decodeEntities('FD&C'), 'FD&C')
  // ⚠️ THE ENTITY THIS PROJECT ALREADY HAS ON 400+ PRODUCTS.
  check('quot never reaches storage as a word', decodeEntities('&quot;X&quot;'), '"X"')

  check('synonyms split on diams', splitOtherNames('&diams; ACETAL<br />&diams; 1,1-DIETHOXYETHANE'),
    ['ACETAL', '1,1-DIETHOXYETHANE'])
  check('effects split on br and comma',
    splitEffects('FLAVOR ENHANCER,<br /> FLAVORING AGENT OR ADJUVANT'),
    ['FLAVOR ENHANCER', 'FLAVORING AGENT OR ADJUVANT'])
  check('an empty effect cell is no effects', splitEffects(''), [])

  check('NLFG stripped from the name', stemOfName('ACETAMIDE--NLFG'), 'ACETAMIDE')
  check('DELISTED stripped', stemOfName('FD&C GREEN NO. 1--DELISTED'), 'FD&C GREEN NO. 1')
  check('a double hyphen inside a name is kept',
    stemOfName('SOME--SUBSTANCE NAME'), 'SOME--SUBSTANCE NAME')
  check('flag from the name', statusFlags('ACETAMIDE--NLFG', ''), ['no_longer_fema_gras'])
  check('flag from the column', statusFlags('ACETAMIDE', 'No longer FEMA GRAS (GRAS Pub. 27, 2015)'),
    ['no_longer_fema_gras'])
  check('both encodings give ONE flag, not two',
    statusFlags('ACETAMIDE--NLFG', 'No longer FEMA GRAS (GRAS Pub. 27, 2015)'), ['no_longer_fema_gras'])
  check('delisted flag', statusFlags('FD&C RED NO. 1--DELISTED', ''), ['delisted'])

  check('cp1252 curly apostrophe', decodeCp1252(Uint8Array.from([0x41, 0x92, 0x42])), 'A’B')
  check('cp1252 leaves ascii alone', decodeCp1252(Uint8Array.from([0x68, 0x69])), 'hi')

  const rows = [
    ['Downloaded from FDA Substances Added to Food; Last updated 9/8/2026; downloaded 12/2/2026.'],
    [],
    ['It is important to note that the inventory is only a partial list of food ingredients and chemicals used for a technical effect.'],
    [],
    ['CAS Reg No (or other ID)', 'Substance', 'Other Names', 'Used for (Technical Effect)', 'Reg add01'],
  ]
  check('header found under the preamble', findHeaderRow(rows), 4)
  check('revision read from the provenance line', sourceRevision(rows), '9/8/2026')
  // ⚠️ THE DISTINCTNESS TEST: one prose cell must not satisfy two fields.
  check('a prose row is not a header',
    findHeaderRow([['cas reg no and substance and used for all in one long explanatory sentence']]), -1)

  check('match key folds punctuation', matchKey('FD&C Blue No. 1'), 'fd c blue no 1')
  check('match key decodes entities first', matchKey('FD&amp;C Blue No. 1'), 'fd c blue no 1')

  const sub = buildSubstance({
    'CAS Reg No (or other ID)': ' =T("67-64-1")',
    Substance: ' ACETONE',
    'Other Names': ' &diams; ACETONE<br />&diams; DIMETHYL KETONE',
    'Used for (Technical Effect)': ' FLAVOR ENHANCER,<br /> SOLVENT OR VEHICLE',
    'Reg add01': '=T("173.210")',
    'Reg add02': '=T("177.2600")',
    'FEMA status': '',
  }, ['CAS Reg No (or other ID)', 'Substance', 'Other Names', 'Used for (Technical Effect)', 'Reg add01', 'Reg add02', 'FEMA status'])
  check('substance casrn', sub.casrn, '67-64-1')
  check('substance effects', sub.effects, ['FLAVOR ENHANCER', 'SOLVENT OR VEHICLE'])
  check('substance synonyms', sub.otherNames, ['ACETONE', 'DIMETHYL KETONE'])
  check('both citations captured', sub.citations.map((c) => c.section), ['173.210', '177.2600'])
  // ⚠️ THE ONE THAT KEEPS PACKAGING OFF THE PAGE.
  check('rubber-article citation is NOT presentable',
    presentableCitations(sub).map((c) => c.section), ['173.210'])

  log(`fdaSubstances selftest: ${pass}/${total} pass`)
  return pass === total
}
