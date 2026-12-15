// Shared ingredient-list parsing, used by BOTH ingest-openfoodfacts.ts and
// ingest-openbeautyfacts.ts. Extracted into one module for the same reason as
// the classification rules: two copies inevitably drift apart.
//
// Every name this returns has been through normalizeIngredientName() (see
// ingredientNormalization.ts), so "Carrots", "carrot*" and "CARROTS" all come
// out as "carrot" and land on the same Ingredient row.
import { normalizeIngredient, normalizeIngredientName } from './ingredientNormalization'

export type ParsedIngredient = {
  name: string
  isOrganicSourced: boolean
  // 1-indexed position in the ingredient list. Meaningful because FDA requires
  // descending order of predominance by weight — see ProductIngredient.listPosition
  listPosition: number
  // True when the label explicitly marks this as a minor/trace component
  isTrace: boolean
  // The label's own concentration qualifier, if any ("2% or less", "trace")
  concentrationNote: string | null
}

// Markers that indicate everything FOLLOWING them on the label is a minor
// component. "Contains 2% or less of:" is extremely common on US food labels
// and is an explicit manufacturer statement about concentration.
// Any percentage is accepted ("less than 0.5% of", "1% or less of", "not
// more than 2% of") — the 2026-09-28 review found 941 ingredient names that
// still carried such a phrase because only the 2% wordings were recognised.
const TRACE_SECTION_PATTERNS: { pattern: RegExp; note: (m: RegExpMatchArray) => string }[] = [
  { pattern: /(?:contains\s+)?(\d+(?:\.\d+)?)\s*(?:%|percent)\s+or\s+less\s+of/i, note: (m) => `${m[1]}% or less` },
  { pattern: /(?:contains\s+)?(one|two|three)\s+percent\s+or\s+less\s+of(?:\s+the\s+following)?/i, note: (m) => `${{ one: 1, two: 2, three: 3 }[m[1].toLowerCase() as 'one' | 'two' | 'three']}% or less` },
  { pattern: /(?:contains\s+)?(?:less\s+than|not\s+more\s+than|no\s+more\s+than)\s+(\d+(?:\.\d+)?)\s*(?:%|percent)\s+of/i, note: (m) => `less than ${m[1]}%` },
  // WIDENED 2026-11-10 from the dry run over 7,467 declarations. The three
  // patterns above all require the literal word "of" after the percentage,
  // so every colon form, symbol form, fraction and typo fell through and
  // those ingredients were never marked as minor components:
  //   "contains less than 2%: corn starch"      colon instead of "of"
  //   "contains less than 2% turmeric"           neither
  //   "contains <2% of:"                         symbol
  //   "contains less than ½% of"                 fraction
  //   "contains 2%or less of"                    no space
  //   "contains les than 2% of:"                 typo
  { pattern: /(?:contains\s+)?(?:les{1,2}\s+than|under|<\s*)\s*(\d+(?:\.\d+)?|[\u00bd\u00bc\u215b])\s*(?:%|percent)/i, note: (m) => `less than ${m[1]}%` },
  { pattern: /(?:contains\s+)?(\d+(?:\.\d+)?)\s*(?:%|percent)\s*or\s+less/i, note: (m) => `${m[1]}% or less` },
  { pattern: /\btrace\s+amounts?\s+of/i, note: () => 'trace' },
  { pattern: /\bcontains\s+trace\s+of/i, note: () => 'trace' },
]

// Oil sources a processing term can apply to on their own:
// "partially hydrogenated palm kernel and coconut" → ...hydrogenated coconut.
const OIL_SOURCES = new Set([
  'coconut', 'palm', 'palm kernel', 'cottonseed', 'cotton seed', 'soybean', 'soy',
  'corn', 'canola', 'rapeseed', 'sunflower', 'safflower', 'peanut', 'olive',
])

// Two-word names whose second word is part of the NAME, not a shared ending.
const TWO_WORD_NAMES = new Set([
  'monterey jack', 'carob bean', 'locust bean', 'celtic sea', 'high oleic',
  'pepper jack', 'sea salt',
])

// "potassium sorbate", "calcium chloride", "titanium dioxide": a named
// chemical compound is complete on its own, so a shared ending ("acid",
// "color") never attaches to it. Needs BOTH a mineral/element first word and
// a salt-type last word — "pomegranate", "chocolate" and "white" end the
// same way but aren't compounds.
function isChemicalCompound(phrase: string): boolean {
  const w = phrase.trim().toLowerCase().split(/\s+/)
  return (
    w.length >= 2 &&
    /^(sodium|potassium|calcium|magnesium|ammonium|disodium|trisodium|tetrasodium|dipotassium|tripotassium|dicalcium|tricalcium|monocalcium|zinc|ferrous|ferric|copper|cupric|manganese|titanium|silicon|sulfur|iron|aluminum|sodium aluminum)$/.test(w[0]) &&
    /(ate|ite|ide)$/.test(w[w.length - 1])
  )
}

// Processing terms that describe how BOTH halves were made:
// "hydrolyzed soy and corn protein" → hydrolyzed corn protein.
// ("disodium" is NOT one: "disodium phosphate and sodium citrate" are two
// different salts. It's only carried onto a single word — see below.)
const PROCESSING_MODIFIERS = ['partially hydrogenated', 'fully hydrogenated', 'hydrogenated', 'hydrolyzed', 'expeller pressed', 'expeller-pressed']

// Modifiers that, in "dehydrated onion and garlic", apply to both halves
// when the second half is a single word — so it becomes "dehydrated garlic".
const SHARED_MODIFIERS = new Set([
  'disodium', 'dehydrated', 'dried', 'pasteurized', 'roasted', 'ground',
  'toasted', 'fresh', 'cultured', 'powdered', 'granulated', 'minced',
  'diced', 'chopped', 'cooked', 'frozen', 'sliced', 'crushed',
])

// Names that contain "and" but are ONE ingredient, never split even when
// both halves exist as ingredients on their own. Normalized form.
const NEVER_SPLIT = new Set([
  // ("natural and artificial flavor" and "fruit and vegetable juice" ARE
  // split: the label says the product contains both, and the 2026-09-28
  // repair stored them that way — natural flavor + artificial flavor.)
  'mono and diglycerides', 'half and half', 'sweet and sour',
  'macaroni and cheese', 'peanut butter and jelly', 'beans and rice',
  'live and active cultures', 'salt and vinegar',
  'sour cream and onion', 'cookies and cream', 'rice and beans',
  // ⚠️ THE "+ flavor" VARIANTS. NEVER_SPLIT is matched against the WHOLE
  // normalised name, so "cookies and cream" protected the bare flavour name
  // and did nothing for "cookies and cream flavor" - which r54's dry run duly
  // split into "cookie" + "cream flavor". A flavour name does not stop being
  // one name because the label appends the word flavor.
  'cookies and cream flavor', 'sweet and sour sauce', 'half and half cream',
  'sour cream and onion flavor', 'macaroni and cheese sauce',
])

// Words that are the head of an ingredient name. In "canola and/or
// sunflower oil" the "oil" belongs to both; in "corn syrup and/or sugar"
// the first part already has its own head ("syrup"), so nothing is added.
const HEAD_NOUNS = new Set([
  'oil', 'oils', 'syrup', 'flour', 'flours', 'starch', 'gum', 'sugar', 'juice',
  'extract', 'extracts', 'powder', 'lecithin', 'protein', 'fiber', 'meal', 'butter',
  'vinegar', 'salt', 'concentrate', 'solids', 'cheese', 'milk', 'cream',
  'flavor', 'flavors', 'flavoring', 'color', 'acid', 'acids', 'shortening',
])

export type ParseOptions = {
  // When given, a name like "sodium benzoate and potassium sorbate" is split
  // into its two ingredients IF both halves are already known ingredients.
  // (Without a list of known names there's no safe way to tell that apart
  // from a single substance with "and" in its name.) 10,371 such combined
  // rows were found in the 2026-09-28 review.
  isKnownIngredient?: (normalizedName: string) => boolean
  // When true the input is taken to be an ingredient declaration ALREADY
  // separated from the label's allergen statements, so extractLabelStatements
  // is not run over it again. Used to parse a STATEMENT on its own, which
  // would otherwise strip itself to nothing.
  skipLabelStatements?: boolean
}

// Splits one label item that names several ingredients into its parts.
// Returns the item unchanged (as a one-element list) when it's one name.
export function splitCompoundName(name: string, opts: ParseOptions = {}): string[] {
  const s = name
    .trim()
    // stray brackets at the ends ("natural and artificial flavors}")
    .replace(/[)}\]]+$/, '')
    .replace(/^[({\[]+/, '')
    .trim()
    // "F.D.&C. Red 40", "f.d and c yellow 5" → "red 40" (before any split on "and")
    .replace(/\bf\.?\s*d\.?\s*(?:&|and)\s*c\.?\s+/gi, '')
    .replace(/^(?:includes?|including|include|incl\.?)\s+/i, '')
    .replace(/\b(and|or)\s+\1\b/gi, '$1')
    // "yellow 5 and yellow 6 as color": the purpose applies to the whole
    // item, so it comes off before splitting (the normalizer drops it anyway)
    .replace(/\s+(?:added\s+)?as\s+(?:an?\s+)?(?:colou?rs?|preservatives?|antioxidants?|emulsifiers?|stabilizers?|thickeners?)(?:\s+and\s+\w+)?$/i, '')

  // "sardines packed in water" — the fish and its packing medium
  const packed = s.match(/^(.+?)\s+packed\s+in\s+(.+)$/i)
  if (packed && !/\b(u\.?s\.?a?|usa|canada|mexico|china|facility)\b/i.test(packed[2])) {
    return [packed[1], packed[2]]
  }

  // "yellow 5 and 6", "red 40 & red 3", "blue #1 and #2 lake"
  const dyes = s.match(/^(red|yellow|blue|green)\s*#?(\d+)(\s+lake)?\s*(?:,|and\/or|and|&)\s*(?:\1\s*)?#?(\d+)(\s+lake)?$/i)
  if (dyes) {
    const lake = dyes[3] || dyes[5] ? ' lake' : ''
    return [`${dyes[1]} ${dyes[2]}${lake}`, `${dyes[1]} ${dyes[4]}${lake}`]
  }

  // "canola and/or sunflower oil", "palm or soybean oil" — the label
  // declares either may be used, so both are listed. 2,840 rows in review.
  if (/\s(and\s*\/?\s*or|or)\s/i.test(s) && !s.includes('(')) {
    const parts = s.split(/\s*,?\s+(?:and\s*\/?\s*or|or)\s+/i).map((p) => p.trim()).filter(Boolean)
    if (parts.length > 1) {
      // The last part may itself be two ingredients: "peanut and/or
      // cottonseed oil and salt" → last part "cottonseed oil" + "salt". The
      // shared head noun ("oil") comes from its FIRST piece.
      const lastSplit = splitCompoundName(parts[parts.length - 1], opts)
      const lastWords = lastSplit[0].split(/\s+/)
      const headWord = lastWords[lastWords.length - 1]
      const head = headWord.toLowerCase()
      const earlier = parts.slice(0, -1).map((p) => {
        if (lastWords.length < 2 || !HEAD_NOUNS.has(head)) return p
        const pWords = p.toLowerCase().split(/\s+/)
        // "yeast and/or yeast extract": "yeast" is already its own thing
        if (HEAD_NOUNS.has(pWords[pWords.length - 1]) || lastWords.map((w) => w.toLowerCase()).includes(pWords[pWords.length - 1])) return p
        // "potassium sorbate or sorbic acid" — a compound takes no shared ending
        if (isChemicalCompound(p)) return p
        return `${p} ${headWord}`
      })
      // "partially hydrogenated soybean and/or cottonseed oil": the
      // processing term applies to every alternative.
      const lowerFirstPart = earlier[0].toLowerCase()
      const proc = PROCESSING_MODIFIERS.find((mod) => lowerFirstPart.startsWith(mod + ' '))
      const withProc = (x: string) => (proc && !x.toLowerCase().startsWith(proc) ? `${earlier[0].slice(0, proc.length)} ${x}` : x)
      return [
        ...earlier.flatMap((p, i) => splitCompoundName(i === 0 ? p : withProc(p), opts)),
        ...lastSplit.map(withProc),
      ]
    }
  }

  // "sodium benzoate and potassium sorbate" — only when both halves are
  // known ingredients and the whole isn't a single named thing.
  if (opts.isKnownIngredient) {
    const known = (n: string | null) => n !== null && opts.isKnownIngredient!(n)
    const m = s.match(/^(.+?)\s+(?:and|&)\s+(.+)$/i)
    // "vegetable mono and diglycerides", "mono- and diglycerides": one additive
    const isMonoDi = /\bmono-?\s*(?:and|&)\s*di/i.test(s) || /^extractives?\s+of\b/i.test(s)
    const whole = normalizeIngredientName(s)
    if (m && !isMonoDi && whole && !NEVER_SPLIT.has(whole) && !/\s(?:and|&)\s/i.test(m[2])) {
      const first = m[1].trim()
      const second = m[2].trim()
      const fw = first.split(/\s+/)
      const sw = second.split(/\s+/)

      // A leading modifier that applies to both halves: "dehydrated onion
      // and garlic" → dehydrated garlic, "hydrolyzed soy and corn protein"
      // → hydrolyzed corn protein. Processing terms carry over always;
      // plain descriptive ones only onto a single word ("dried cranberries
      // and apple juice" must NOT become "dried apple juice").
      let secondFull = second
      const lowerFirst = first.toLowerCase()
      // Processing terms only carry onto things they can apply to — an oil,
      // a protein, a fat — so "fully hydrogenated vegetable oils and salt"
      // does NOT produce "fully hydrogenated salt".
      const processable =
        /\b(oils?|proteins?|fats?|shortening|gluten|starch|yeast extract)$/i.test(second) ||
        OIL_SOURCES.has(second.toLowerCase())
      const alreadyProcessed = PROCESSING_MODIFIERS.some((mod) => second.toLowerCase().startsWith(mod))
      const processing = processable && !alreadyProcessed ? PROCESSING_MODIFIERS.find((mod) => lowerFirst.startsWith(mod + ' ')) : undefined
      const descriptive = SHARED_MODIFIERS.has(fw[0].toLowerCase()) ? fw[0] : null
      const modifier = processing ?? (sw.length === 1 ? descriptive : null)
      if (modifier && fw.length > modifier.split(' ').length && !second.toLowerCase().startsWith(modifier.toLowerCase())) {
        secondFull = `${first.slice(0, modifier.length)} ${second}`
      }
      // ⚠️ THE NAME THAT IS VALIDATED MUST BE THE NAME THAT IS RETURNED.
      // This used to be `known(secondFull) || known(second)` and then every
      // return below handed back `secondFull` regardless. So a modifier could
      // be carried onto a half that had only ever been checked WITHOUT it:
      //
      //   "roasted peanuts and sugar"
      //     secondFull = "roasted sugar"   never checked, 8 links, nonsense
      //     second     = "sugar"           checked, and the reason it passed
      //     returned   = "roasted sugar"   <- the unchecked one
      //
      // r54's dry run produced exactly that, plus "peanuts oil" and
      // "chicken broth flavor". The fix is to carry the modifier only when
      // the modified name is itself known, and otherwise return the bare
      // half — which for "roasted peanuts and sugar" is the correct reading
      // anyway: the label says roasted peanuts, and sugar.
      const secondFullOk = known(normalizeIngredientName(secondFull))
      const secondBareOk = known(normalizeIngredientName(second))
      const secondOk = secondFullOk || secondBareOk
      const secondUse = secondFullOk ? secondFull : second

      // A shared ending: "onion and garlic powder", "lactic and citric
      // acid", "fruit and vegetable juice concentrate", "natural and
      // artificial flavor". Tried longest ending first ("juice concentrate"
      // before "concentrate") — except when the second half repeats the
      // first ("palm and palm kernel oil" → palm OIL, not palm kernel oil).
      // Used only when "<first half> <ending>" is a known ingredient.
      const lastSecond = sw[sw.length - 1].toLowerCase()
      // A first half ending in a salt or compound name ("potassium SORBATE",
      // "sodium BENZOATE", "calcium CHLORIDE") is already complete — "potassium
      // sorbate and sorbic acid" must not become "potassium sorbate acid".
      const firstIsCompound = isChemicalCompound(first)
      if (sw.length >= 2 && HEAD_NOUNS.has(lastSecond) && !HEAD_NOUNS.has(fw[fw.length - 1].toLowerCase()) && !firstIsCompound) {
        // Longest ending first — "bleached and enriched wheat flour" →
        // bleached WHEAT FLOUR, "cheddar and blue cheese powder" → cheddar
        // CHEESE POWDER — except where the second half starts with a
        // two-word name ("monterey jack", "carob bean", "high oleic"), whose
        // second word doesn't belong to the first half: "colby and monterey
        // jack cheese" → colby CHEESE, "guar and carob bean gum" → guar GUM.
        // (For those, shortest first, so "carob and locust bean gum" still
        // reaches carob BEAN GUM when "carob gum" isn't a known ingredient.)
        const endings = sw.slice(1).map((_, i) => sw.slice(i + 1).join(' '))
        const twoWordName = sw.length >= 3 && TWO_WORD_NAMES.has(`${sw[0]} ${sw[1]}`.toLowerCase())
        if (twoWordName || sw[0].toLowerCase() === fw[fw.length - 1].toLowerCase()) endings.reverse()
        for (const ending of endings) {
          if (known(normalizeIngredientName(`${first} ${ending}`)) && secondOk) return [`${first} ${ending}`, secondUse]
        }
        // One bare word before a shared ending that isn't known — can't tell
        // what it attaches to, so it stays one name.
        //
        // ⚠️ UNLESS THAT WORD IS ITSELF A KNOWN INGREDIENT, in which case
        // there is nothing to attach: it is already complete and the pair is
        // two things. This bail-out fired BEFORE the plain both-halves-known
        // test below and was therefore refusing precisely the rows r38 said
        // should split. Measured 2026-12-14, with both halves attested:
        //
        //   milkfat and nonfat milk    894   milkfat 2,375 / nonfat milk 7,596
        //   riboflavin and folic acid  677   riboflavin 31,730 / folic acid 33,225
        //   tbhq and citric acid       425   tbhq 1,242 / citric acid 59,763
        //
        // r38's own note reads "only milkfat and nonfat milk (894) and tbhq
        // and citric acid (423) should split", and the splitter has been
        // declining both ever since. The guard is still needed for a bare
        // word that is NOT an ingredient on its own ("fruit and vegetable
        // juice concentrate" must not become "fruit" + something).
        if (fw.length === 1 && !known(normalizeIngredientName(first))) return [s]
      }

      if (known(normalizeIngredientName(first)) && secondOk && normalizeIngredientName(first) !== normalizeIngredientName(secondUse)) {
        return [first, secondUse]
      }
    }
  }

  return [s]
}

// Parenthetical phrases that are ANNOTATIONS rather than ingredients or
// synonyms — dropped as ingredient names, though a trace note may be extracted.
const NOTE_PREFIXES = ['contains', 'may contain', 'trace of', 'traces of', 'from', 'as a', 'for ']

// A PHRASE THAT INTRODUCES OR ATTRIBUTES A LIST, never the name of a
// substance. Used to stop such a phrase being stored as an ingredient.
//
// DELIBERATELY EXCLUDES "processed" and "prepared", which begin real
// ingredient names — "PROCESSED CHEESE: MILK, SALT" is a compound ingredient
// whose header must be kept, and "prepared mustard" is an ingredient outright.
// Being wrong in that direction deletes a substance a reader needs, which is
// worse than leaving a prose row for the cleanup pass.
//
// The attribution phrases require their preposition ("produced by", not bare
// "bottled") for the same reason: "bottled water" is a thing you can eat.
const DECLARATION_LABEL =
  /^(?:ingredients?\b|made\s+(?:of|with|from)\b|produced(?:\s+(?:by|for|under|in)\b|$)|manufactured(?:\s+(?:by|for|in)\b|$)|distributed\s+(?:by|for)\b|(?:packed|packaged|bottled|canned)\s+(?:by|for|in)\b)/i

// Cleanup applied to the WHOLE declaration before it is split into items.
// These artefacts come from the sources themselves, and were found by
// comparing our Open Food Facts data against USDA FoodData Central:
//   - FDC strings begin "INGREDIENTS:" and we stored that as an ingredient
//   - footnotes and allergen statements get concatenated onto the last item,
//     producing "nutmeg*. *organiccontains: soy"
//   - typographic apostrophes create a second row for the same substance
//     ("confectioner's glaze" vs "confectioner's glaze")
function prepareDeclaration(raw: string): string {
  return raw
    // Normalise quotes/dashes first so later rules and stored names agree
    .replace(/[\u2018\u2019\u02BC]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    // "F.D.&C. Red 40" — the dotted form would otherwise be split at its
    // periods into "f.d.&c" and "red 40"
    .replace(/\bf\.?\s*d\.?\s*(?:&|and)\s*c\.?\s*(?=(?:red|yellow|blue|green)\b)/gi, '')
    // Trademark symbols ("idaho® potato", "senactiv®")
    .replace(/[\u2122\u00ae\u00a9]/g, '')
    // Square and curly brackets are used exactly like parentheses on many labels \u2014
    // "rosemary extract [antioxidant]", "vitamin b1 [thiamin mononitrate]".
    // Only parentheses get synonym/sub-ingredient handling below, so without
    // this the bracket text was stored as part of the ingredient name.
    .replace(/[[{]/g, '(')
    .replace(/[\]}]/g, ')')
    // Semicolons and spaced dashes are used as separators on many labels:
    // "sunflower lecithin; powdered egg", "white icing - sugar, corn syrup".
    // Without this each pair was stored as ONE ingredient. (A hyphen inside a
    // word — "high-oleic", "l-tyrosine" — has no spaces and is untouched.)
    .replace(/\s*;\s*/g, ', ')
    // A SPACED DASH BEFORE "free" IS NOT A SEPARATOR — it is a compound
    // modifier whose hyphen picked up spaces, and "free" never begins an
    // ingredient name. This must run BEFORE the spaced-dash rule below, which
    // would otherwise turn "organic gluten - free quinoa flour" into
    // "organic gluten, free quinoa flour" and store TWO ingredients that do
    // not exist while destroying the one that does.
    //
    // THE BOGUS "gluten" ROW IS THE REASON THIS IS A CORRECTNESS BUG AND NOT
    // COSMETIC: the gluten row reads the ingredient list for PRESENCE, so a
    // gluten-FREE product was being reported as containing gluten — 7
    // products, the exact opposite of what its label says. Eighth instance of
    // the negation class (non-hydrogenated/hydrogenated, buckwheat/wheat,
    // plant-based/plant, non-gmo).
    //
    // All 16 published products carrying this shape were read before writing
    // the rule. Every one is "<something>-free": gluten (4), wheat, lactose,
    // "al - free" (OCR of aluminium-free), "wrbo - free" (OCR junk). NONE is
    // followed by "range", so the exclusion below is unmeasured insurance
    // against future imports rather than a case from the corpus —
    // "free-range" is itself a hyphenated modifier, so a spaced dash before
    // it would be a genuine separator.
    .replace(/\s*[-–—]\s*free\b(?!\s*(?:range|run))/gi, '-free')
    .replace(/\s+[-–—]\s+/g, ', ')
    // Drop a leading declaration label: "INGREDIENTS:", "INGREDIENT LIST:",
    // "MADE OF:", "MADE WITH", "MADE FROM".
    //
    // THE COLON IS OPTIONAL, which is the part that matters. "MADE WITH PORK"
    // has no colon, so without this the whole phrase was stored as an
    // ingredient called "made with pork" — 35 products — when the ingredient
    // it names is pork. Stripping the label recovers the real one. Same for
    // "MADE OF CARROT", "MADE OF SUGAR", "MADE OF PEPPER".
    //
    // Reported 2026-10-28 on 0022000285287, whose declaration opens
    // "MADE OF: CORN SYRUP, ...": "Made of ??? How is this an ingredient?"
    //
    // ANCHORED WITH (?![a-z]), which r49b found to matter twice. Without it
    // "ingredient" matched inside the Dutch "ingredienten" and left "en", and
    // the Spanish "ingredientes almidon" became "es almidon". Worse, "made
    // with" matched inside "made WITHOUT dairy" and left "out dairy", turning
    // a free-from claim into its opposite. An unanchored strip edits words it
    // was never shown.
    //
    // "prepared with" was missing from this list, which is why a row called
    // "prepared with" survived on 4 products while "made of" and "made from"
    // were handled.
    .replace(/^\s*(?:ingredients?(?:\s+list)?|made\s+(?:of|with|from)|prepared\s+with)(?![a-z])\s*:?\s*/i, '')
    // A BIOENGINEERING DISCLOSURE IS A STATEMENT, NOT AN INGREDIENT.
    //
    // The National Bioengineered Food Disclosure Standard makes some labels
    // carry "Contains a bioengineered food ingredient" or "Ingredient(s)
    // derived from a bioengineered source". It names no substance, exactly
    // like the "Contains:" allergen statement two rules below — but unlike
    // that one it is often run onto the END of the declaration with no
    // sentence break, so the sentence-level split never sees it.
    //
    // Reported by Michael 2026-10-28 on a Lifesavers page: an ingredient row
    // reading "mineral o colors and bioengineered food product". 21 stored
    // rows over 23 product links carry one of these, and the measured shape
    // is what this rule is cut to:
    //
    //   bioengineered food ingredient                     -> nothing (4 products)
    //   cocoa powder derived from a bioengineered source  -> cocoa powder
    //   sugar ingredients derived from a bioengineered source -> sugar
    //
    // THE CUT RUNS TO THE END OF THE STRING, because a disclosure is always
    // last — it is the sentence the maker appends after the list. Keeping
    // what precedes it is the whole point: two of those rows are the only
    // place their product records cocoa powder and sugar at all, so a rule
    // that dropped the row would delete real food to remove a statement.
    //
    // \w*ains? rather than "contains" because these labels are photographed
    // and OCR'd, and the corpus holds "cuntains", "sontains", "itains",
    // "omains" and a bare "tains". It only ever fires immediately before
    // "bioengineer", so it cannot reach a "grains" or "plantains" that is
    // doing real work.
    //
    // ⚠️ EVERY OPTIONAL WORD IS \b-ANCHORED, which the first version was not.
    // Without it the optional article matched the final "a" of a preceding
    // word: the 2026-12-09 dry run turned "mn 55440 usa bioengineered ent"
    // into "mn 55440 us". Harmless there — that row is held either way — but
    // the same regex would make "sod" out of "soda bioengineered ...". An
    // optional prefix with no boundary does not stay in its own word.
    //
    // What it leaves behind on the worst rows — "ar 72716", "ns a" — is
    // junk, and is meant to be: those are caught by the repair script's
    // holds and referred, rather than guessed at here.
    .replace(
      /\s*[,;.]?\s*(?:\band\s+)?(?:\b\w*ains?\s+)?(?:\ban?\s+)?(?:\bingredients?\s+)?(?:\bderived\s+from\s+(?:\ban?\s+)?)?bioengineer\w*\b[\s\S]*$/i,
      ''
    )
    // Separate a footnote or allergen statement that was run together with the
    // preceding word, e.g. "*ORGANICCONTAINS: SOY"
    .replace(/(\*\s*organic)(contains)/gi, '$1. $2')
    // Remove trailing organic footnotes entirely; per-item "*" markers already
    // carry that information
    .replace(/\*\s*organic\b\s*\.?/gi, ' ')
    .trim()
}

// ------------------------------------------------- allergen statements
// A US label's ingredient declaration is commonly followed by up to two more
// statements, and NEITHER of them lists ingredients:
//
//   "...sunflower lecithin. Contains: tree nuts (almonds), milk.
//    Produced on equipment that processes peanuts, tree nuts, soy, egg,
//    gluten/wheat."
//
// The first is the FALCPA "Contains" statement: major allergens that ARE in
// the food, restating substances already named in the list. The second is a
// voluntary precautionary statement: allergens that are NOT in the food and
// may be present by cross-contact. The regulatory distinction matters to a
// reader — one is an ingredient, the other is a manufacturing risk.
//
// Reported by Michael, 2026-11-10, on 'Dark chocolate coconut almond bites':
// "it says 'Gluten/wheat' is an ingredient but I never see this on the
// ingredient list ... It looks like this is a ingredient list issue where the
// cross contamination information made it into the ingredient list, which it
// shouldnt."
//
// He was right, and the cause is sequencing rather than a missing rule. TWO
// rules for this already existed — cleanName() truncates an item at
// "contains", and processItem() drops a "Contains:" GROUP HEADER — but both
// run AFTER splitTopLevel() has cut the text on commas. By then the statement
// is five separate items and only the first still carries the word
// "Contains"; "milk", "soy", "egg" and "gluten/wheat" arrive as bare names
// indistinguishable from ingredients. On that product they were stored as
// ingredients, rows 14-19, isTrace false. So the cut has to happen BEFORE the
// split, at sentence level, which is all this function does.
//
// THE DISCRIMINATOR IS THE SENTENCE BOUNDARY, and that is deliberate.
// "contains" is a legitimate word mid-declaration: "contains 2% or less of"
// opens a trace section (TRACE_SECTION_PATTERNS) and must be kept, and
// "whey (contains milk)" is a parenthetical annotation. Requiring a statement
// to BEGIN a sentence leaves both untouched. The same anchor is what makes
// the cross-contact test safe on this very product, whose second ingredient
// is "unsweetened chocolate (processed with alkali)" — a phrase that would
// match a cross-contact pattern searched for anywhere in the text.
//
// A sentence that matches nothing stays in the declaration wherever it sits.
// An earlier draft treated EVERYTHING after the first statement as tail, and
// that would silently delete a real ingredient from a label reading
// "Sugar, milk. Contains: milk. Cocoa processed with alkali." This file's own
// rule applies: deleting a substance a reader needs is worse than leaving a
// prose row for the cleanup pass.
// THE DISCRIMINATOR IS "DOES IT NAME AN ALLERGEN FIRST", and that replaced a
// much looser test after the 2026-11-10 dry run read its own output.
//
// The first version treated any sentence-initial "contains" as an allergen
// statement. The dry run over 7,467 products showed what that actually
// catches, and it is a whole family of legitimate mid-declaration
// constructs — every one of which would have had its ingredients DELETED:
//
//   contains less than 2%: corn starch, sea salt, yellow corn flour
//   contains less than 2% turmeric, paprika and lemon juice concentrate
//   contains <2% of: acacia, caramel color, citric acid, glycine
//   contains les than 2% of: natural flavor, magnesium oxide         (typo)
//   contains less than ½% of salt, spice, xanthan gum                (fraction)
//   contains 2%or less of each of the following: soy flour, egg      (no space)
//   contains 25 or less of whey, coconut oil, red #40 lake           (OCR of 2%)
//   contains up to 15% chicken broth, salt, natural flavorings
//   contains the following live cultures: lactobacillus bulgaricus
//
// TRACE_SECTION_PATTERNS was supposed to exclude those and is far narrower
// than the data: it requires the literal word "of" after the percentage, so
// every colon form, every symbol form and every typo fell through. Widening
// it is worth doing on its own merits — those ingredients should be marked
// isTrace — but it can never be the whole guard, because "contains the
// following live cultures" is not a trace marker at all.
//
// So the test is positive rather than negative: an allergen statement NAMES
// AN ALLERGEN, immediately. `contains: wheat, milk, soy` does. `contains less
// than 2%: corn starch` does not, and neither does `contains up to 15%
// chicken broth` — chicken is not an allergen.
//
// IT ERRS IN THE RECOVERABLE DIRECTION. A missed statement leaves a phantom
// ingredient row, which is the bug we already have. A false positive deletes
// real ingredients. So an unrecognised first item means "leave it alone".
// ⚠ THE BACKSLASHES ARE DOUBLED ON PURPOSE. This is a regex source held
// in a STRING literal, so '\\s' would reach the RegExp constructor as a bare
// 's' and 'tree\\s*nuts?' would silently become 'trees*nuts?'. It failed
// exactly that way on first write, and the existing suites still passed
// because the bare 'nuts?' alternative happened to cover 'tree nuts'. Same
// family as the project's no-backslash-regex-in-SQL rule.
//
// ONE list, two uses. ALLERGEN_TERM answers "does this phrase mention an
// allergen", which is what the statement test needs. ALLERGEN_ONLY_NAME
// answers "is this name NOTHING BUT an allergen", which is what authorises a
// deletion — and the two must never drift apart, so they are built from the
// same alternatives rather than written twice.
const ALLERGEN_ALTERNATIVES =
  'milks?|eggs?|fish|crustacean|shellfish|shrimps?|crabs?|lobsters?|tree\\s*nuts?|nuts?|almonds?|brazil\\s*nuts?|cashews?|hazelnuts?|filberts?|pecans?|pistachios?|walnuts?|macadamias?|pine\\s*nuts?|coconuts?|peanuts?|wheat|soya?|soybeans?|sesame|gluten|tuna|salmon|anchov(?:y|ies)|cod|haddock|tilapia|sulfites?|sulphites?|mustard|celery|lupin|mollus[ck]s?|oysters?|clams?|scallops?|squid'
const ALLERGEN_TERM = new RegExp(`\\b(${ALLERGEN_ALTERNATIVES})\\b`, 'i')

// WHY AN ANCHORED SECOND TEST EXISTS. "sweetened condensed skim milk"
// MENTIONS milk and is a real ingredient; "milk" IS the allergen. A repair
// that deletes on the loose test deletes food, and the 2026-11-16 and
// 2026-11-17 dry runs both did exactly that — 716 links on the second run,
// after two guards had already been added to the splitter.
//
// So authorisation stops depending on the cut being right. Only a name that
// is entirely an allergen can be removed, whatever the parser proposes, and
// the closed FALCPA list is what decides. A junk name the parser cuts
// correctly ("aldi", "info", "sold exclusively by") is REFUSED here too and
// left for the separate OCR-junk pass; refusing it leaves the phantom row we
// already had, while allowing it needs an open-ended list of what is not food.
const ALLERGEN_ONLY_NAME = new RegExp(
  `^(?:other\\s+)?(?:${ALLERGEN_ALTERNATIVES})(?:\\s+(?:seeds?|nuts?|ingredients?|products?))?$`,
  'i',
)

// 'nuts?' is in the suffix list because the alternatives hold 'macadamias?'
// with no '\\s*nuts?' form, so 'brazil nut' and 'pine nut' were authorised
// while 'macadamia nut' was refused — visible in the 2026-11-17 refusal
// report, 13 links. Queried against the catalogue before widening it: the
// suffix newly authorises exactly nine names, EVERY ONE AN ALLERGEN —
// macadamia nut (408 links), cashew nut (138), pistachio nut (49), soy nut
// (42), pecan nut (16), almond nut (5), and three OCR singletons. No
// non-allergen food enters through it.
export function isAllergenOnlyName(name: string): boolean {
  return ALLERGEN_ONLY_NAME.test(name.trim())
}

// What can sit between the opener and the first allergen named.
//
// "one or more of the following" is here because 21 CFR 101.4(b)(14) makes it
// a MAY-CONTAIN list — `contains one or more of the following: walnuts,
// macadamia nuts, hazelnuts, pecans` asserts that one of them is present, not
// all four. Reading it as composition claims presence the label denies. That
// construct was logged as unguarded in
// claude/ingredient-parenthetical-classification.md; this is the guard.
const STATEMENT_CONNECTIVE =
  /^(?:\s*:\s*|\s+)*(?:(?:traces?|trace\s+amounts?)\s+of\s+|one\s+or\s+more\s+of\s+the\s+following\s*:?\s*|any\s+of\s+the\s+following\s*:?\s*|the\s+following\s*:?\s*|also\s+)*\s*/i

function namesAnAllergenFirst(body: string, opener: RegExp): boolean {
  const rest = body.replace(opener, '').replace(STATEMENT_CONNECTIVE, '')
  // THE FIRST DELIMITED ITEM ONLY. An allergen statement leads with an
  // allergen; a trace section leads with "corn starch" or "less than 2%".
  const first = rest.split(/[,;:]|\band\b|\bor\b/)[0] ?? ''
  return ALLERGEN_TERM.test(first)
}

export type LabelStatements = {
  // The ingredient declaration alone — the only part that names ingredients.
  declaration: string
  // The label's own FALCPA "Contains" statement, verbatim, or null.
  contains: string | null
  // The voluntary precautionary / cross-contact statement, verbatim, or null.
  crossContact: string | null
}

// Lead-ins that introduce a statement without being part of it.
const STATEMENT_LEAD_IN =
  /^(?:\(?\s*(?:allergen|allergy)\s+(?:information|advice|statement|warning)\s*:?\s*|this\s+(?:product|item)\s+(?:is|was|may\s+be)\s+|product\s+(?:is|was)\s+)?/i

// A FACILITY PHRASE IS UNAMBIGUOUS ON ITS OWN and needs no allergen test:
// "produced on equipment that…" is never an ingredient list. The facility
// nouns are limited to four. "plant" and "line" are excluded on purpose:
// \bplant\b matches "plant-based protein" and would read a declaration as a
// cross-contact statement.
const CROSS_CONTACT_FACILITY =
  /^(?:produced|manufactured|made|packaged|packed|processed|prepared|bottled)\s+(?:on|in|using|with)\s(?:[^.]{0,40}?\s)?(?:equipment|machinery|facilit(?:y|ies)|premises)\b/i

// "may contain" alone is NOT unambiguous, and the dry run found why:
//
//   may contain: natural smoke flavoring, sodium phosphate, sodium
//   erythorbate), pepperoni pizza topping (pepperoni made with pork, chicken
//   and beef (pork, mechanically separated chicken, beef, salt, spice…
//
// That is a 21 CFR 101.4(b)(14) may-contain list inside a compound-ingredient
// parenthetical that lost its brackets, and the sentence then runs on into
// the product's real ingredients. Cutting there deletes a whole pizza. So it
// takes the same allergen test as "contains".
const MAY_CONTAIN_OPENER = /^may\s+(?:also\s+)?contain\b/i
const CONTAINS_OPENER = /^contains\b/i
const DECLARATION_RESTART = /\bingredients\s*:/i

// WHERE A STATEMENT CAN BEGIN WITHOUT A SENTENCE BREAK BEFORE IT. The r39
// dry run assumed every statement follows ". ", and the corpus says
// otherwise — 223 published labels carry the first shape, 1,709 the second,
// against 9,960 that already split correctly:
//
//   "flavour (wheat), spice.contains: wheat, gluten."   <- period, NO space
//   "nutmeg, cinnamon ground contains: egg, gluten"     <- no period at all
//
// The sentence rule in extractLabelStatements cannot see either, because it
// requires whitespace after the period. That requirement is deliberate and
// stays: it is what keeps "No. 5", "Vit. A" and "U.S.A." in one piece. So
// instead of loosening it, this inserts an extra boundary immediately
// before a statement opener.
//
// GUESSING WRONG HERE COSTS NOTHING, which is what makes it safe to apply
// speculatively. A chunk that turns out not to be a statement fails the
// allergen test below, is pushed to `declaration` like any other chunk, and
// declaration.join(' ') puts the sentence back together unchanged:
//
//   "contains 2% or less of: salt"   fails namesAnAllergenFirst -> rejoined
//   "cocoa processed with alkali"    fails CROSS_CONTACT_FACILITY (no
//                                    equipment/facility word) -> rejoined
const STATEMENT_BREAK = '\u0000'
const STATEMENT_OPENER_ANYWHERE =
  // (?<!:) keeps a lead-in attached to its own statement. Without it
  // "Allergen information: may also contain soy" breaks between the two,
  // STATEMENT_LEAD_IN never gets to strip the lead-in, and it lands in the
  // declaration as though it were an ingredient.
  /(?<!:)([.,;)]|\s)\s*(?=(?:contains|may\s+(?:also\s+)?contain|manufactured|produced|packaged|packed|processed|prepared|bottled)\b)/gi

export function extractLabelStatements(rawInput: string): LabelStatements {
  const prepared = prepareDeclaration(rawInput)
  const declaration: string[] = []
  const contains: string[] = []
  const crossContact: string[] = []

  // Sentence split requires whitespace after the period, which keeps
  // "No. 5", "Vit. A" and "U.S.A." in one piece. STATEMENT_OPENER_ANYWHERE
  // adds the boundaries that rule cannot see; see the note on it for why a
  // wrong guess here rejoins harmlessly.
  // NEVER BREAK INSIDE AN OPEN PARENTHETICAL. This is the guard the '^'
  // sentence anchor was silently providing, and the dry run of 2026-11-16
  // is what made that visible: 153 products, 1,640 links, 31% of everything
  // the run would have removed.
  //
  //   "sunflower oil (contains sulfites), sea salt, onion powder, spices."
  //
  // A compound ingredient's own parenthetical can hold the words "contains"
  // or "may contain" — 21 CFR 101.4(b)(14). Breaking there makes the REST OF
  // THE INGREDIENT LIST the statement, and the whole tail gets deleted. The
  // comment on MAY_CONTAIN_OPENER above called this exactly: "cutting there
  // deletes a whole pizza", and one of the 153 rows is a pepperoni pizza.
  //
  // Unbalanced parens from OCR only ever SUPPRESS a break, which is the safe
  // direction: a missed statement leaves a phantom row, the bug we already
  // had, while a wrong break deletes food.
  const marked = prepared.replace(STATEMENT_OPENER_ANYWHERE, (m: string, _sep: string, offset: number) => {
    let depth = 0
    for (let i = 0; i < offset + m.length; i++) {
      const ch = prepared[i]
      if (ch === '(') depth++
      else if (ch === ')') depth = Math.max(0, depth - 1)
    }
    return depth > 0 ? m : m + STATEMENT_BREAK
  })
  for (const sentence of marked.split(/(?<=\.)\s+|\u0000/)) {
    const s = sentence.trim()
    if (s.length === 0) continue
    const body = s.replace(STATEMENT_LEAD_IN, '').trim()

    // A CHUNK THAT RESTARTS THE INGREDIENT LIST IS A DECLARATION, whatever
    // it opens with. Multi-component packages repeat the pattern per
    // component, so a statement can be followed by a fresh "INGREDIENTS:"
    // section that a "Contains:" opener would otherwise swallow whole:
    //
    //   "Contains: Milk, Wheat, Soy., MILK CHOCOLATE CARAMEL SEA SALT:
    //    INGREDIENTS: SUGAR, CARAMEL, BUTTER, CREAM, SEA SALT..."
    if (DECLARATION_RESTART.test(s)) {
      declaration.push(s)
      continue
    }
    if (CROSS_CONTACT_FACILITY.test(body)) {
      crossContact.push(s)
      continue
    }
    if (MAY_CONTAIN_OPENER.test(body) && namesAnAllergenFirst(body, MAY_CONTAIN_OPENER)) {
      crossContact.push(s)
      continue
    }
    if (
      CONTAINS_OPENER.test(body) &&
      !TRACE_SECTION_PATTERNS.some((t) => t.pattern.test(body)) &&
      namesAnAllergenFirst(body, CONTAINS_OPENER)
    ) {
      // "contains one or more of the following: walnuts, macadamia nuts"
      // asserts that ONE of them is present, not all four (21 CFR
      // 101.4(b)(14)). Filed as precautionary rather than as a "Contains"
      // statement, which would claim every name in it.
      if (/one\s+or\s+more\s+of\s+the\s+following|any\s+of\s+the\s+following/i.test(body)) {
        crossContact.push(s)
      } else {
        contains.push(s)
      }
      continue
    }
    declaration.push(s)
  }

  // LAST RESORT: a label has ingredients. Some write the ingredient list
  // itself behind "Contains:", and if its first item happens to be an
  // allergen ("Contains: milk, sugar, water") every rule above fires and the
  // declaration comes back empty. Nothing is worth that, so the split is
  // abandoned rather than returning a product with no ingredients.
  if (declaration.length === 0 && (contains.length > 0 || crossContact.length > 0)) {
    return { declaration: prepared, contains: null, crossContact: null }
  }

  return {
    declaration: declaration.join(' ').trim(),
    contains: contains.length > 0 ? contains.join(' ').trim() : null,
    crossContact: crossContact.length > 0 ? crossContact.join(' ').trim() : null,
  }
}

export function parseIngredientsText(rawInput: string, opts: ParseOptions = {}): ParsedIngredient[] {
  const raw = opts.skipLabelStatements === true
    ? prepareDeclaration(rawInput)
    : extractLabelStatements(rawInput).declaration
  const results: Omit<ParsedIngredient, 'listPosition'>[] = []

  // Tracks whether we've passed a "contains 2% or less of:" style marker.
  // Everything after such a marker is a minor component per the label itself.
  let inTraceSection = false
  let traceSectionNote: string | null = null

  function isNote(s: string): boolean {
    const lower = s.trim().toLowerCase()
    return NOTE_PREFIXES.some((prefix) => lower.startsWith(prefix))
  }

  function cleanName(s: string): string {
    return (
      s
        .replace(/^\*+/, '')
        .replace(/\*+$/, '')
        .replace(/^\d+(\.\d+)?%\s*/, '')
        // Strip allergen and regulatory warnings that labels append to the
        // final ingredient without a separating comma, e.g.
        // "blue 1. CONTAINS WHEAT AND SOY INGREDIENTS" or
        // "yellow 6 Phenylketonurics: contains phenylalanine".
        // Left in place these become part of the ingredient NAME, producing
        // rows no filter or study will ever match.
        .replace(/\bcontains\b[\s\S]*$/i, '')
        .replace(/\bphenylketonurics?\b[\s\S]*$/i, '')
        .replace(/\bmay contain\b[\s\S]*$/i, '')
        // Collapse newlines and runs of whitespace
        .replace(/\s+/g, ' ')
        .replace(/^[.\s]+|[.\s]+$/g, '')
        .trim()
        // CANONICAL CASING: ingredient labels use no consistent convention —
        // "WATER", "Water" and "water" all appear across real products. Since
        // Ingredient.name is unique and matched case-sensitively, each variant
        // would otherwise create a SEPARATE row, defeating the point of a
        // shared ingredient table (one row, researched once, reused everywhere).
        // Lowercase is the canonical form; the UI can title-case for display.
        .toLowerCase()
    )
  }

  function isMarkedOrganic(s: string): boolean {
    const trimmed = s.trim()
    return trimmed.startsWith('*') || trimmed.endsWith('*')
  }

  function splitTopLevel(text: string): string[] {
    let depth = 0
    let current = ''
    const items: string[] = []
    for (let idx = 0; idx < text.length; idx++) {
      const char = text[idx]
      if (char === '(' || char === '[') {
        depth++
        current += char
      } else if (char === ')' || char === ']') {
        // Never below zero: a stray ")" (from a label or an earlier bad
        // split) used to hide every comma after it, so "salt), artificial
        // flavor, salt, vinegar" was stored as ONE ingredient.
        depth = Math.max(0, depth - 1)
        current += char
      } else if (char === ',' && depth === 0) {
        items.push(current.trim())
        current = ''
      } else if (char === '.' && depth === 0) {
        // A period at top level usually separates items that the label (or a
        // transcription of it) failed to comma-separate: "BLEACHED WHEAT
        // FLOUR. WHEAT STARCH". Only treat it as a separator when a letter
        // follows within the next couple of characters, so decimals and
        // abbreviations like "1.5 oz" or "Co." are left alone.
        // Do NOT split after a scientific or unit abbreviation. Bacterial
        // names legitimately contain periods — "Lactobacillus delbrueckii
        // subsp. bulgaricus" is ONE organism, and an earlier version of this
        // rule broke it into "…subsp" and "bulgaricus" as separate
        // ingredients. Same for "Schizochytrium sp." and initials like "B.".
        const lastWord = (current.trim().split(/\s+/).pop() ?? '').toLowerCase()
        const ABBREVIATIONS = new Set(['subsp', 'ssp', 'sp', 'spp', 'var', 'cv', 'st', 'no', 'approx', 'inc', 'co', 'ltd'])
        const isAbbrev = ABBREVIATIONS.has(lastWord) || /^[a-z]$/.test(lastWord)
        if (!isAbbrev && /^\s+[A-Za-z]/.test(text.slice(idx + 1))) {
          items.push(current.trim())
          current = ''
        } else {
          current += char
        }
      } else {
        current += char
      }
    }
    if (current.trim()) items.push(current.trim())
    return items
  }

  // Real ingredient names are short. Anything much longer is almost always
  // OCR noise from a photographed label — Open Food Facts contains entire
  // nutrition panels and paragraphs of allergen text scanned in as a single
  // "ingredient". 60 chars clears genuine long names like
  // "probiotic culture bacillus coagulans gbi-30 6086" (48) while rejecting
  // a 429-character nutrition panel.
  const MAX_INGREDIENT_NAME_LENGTH = 60

  // Phrases that mark a string as label boilerplate rather than an ingredient.
  // Words that are labels or footnote residue, never an ingredient on their own
  const BARE_NON_INGREDIENTS = new Set(['organic', 'ingredients', 'ingredient', 'contains', 'and', 'or'])

  const NON_INGREDIENT_MARKERS = [
    'nutrition facts', 'daily value', 'servings per container',
    'serving size', 'amount per serving', 'general nutrition advice',
    'allergene zutaten', 'kann enthalten', // German allergen boilerplate
    'conditionné dans', // French facility statement
    // OCR'd Nutrition Facts headings. The panel is photographed with the
    // ingredient list and its first letters are the ones most often lost:
    // "soy. 150 aily value*", "acts 0 uit 70 ily value* 8%", "cts 0 value*".
    // Bare 'value' rather than 'value*': cleanName strips the asterisk before
    // this test, so 'value*' could never match. 'walue' is the OCR form that
    // actually appears in the corpus.
    'value', 'walue', '% dv', '%dv',
  ]

  function isLabelBoilerplate(s: string): boolean {
    const lower = s.toLowerCase()
    return NON_INGREDIENT_MARKERS.some((m) => lower.includes(m))
  }

  function push(name: string, organic: boolean, trace: boolean, note: string | null) {
    const cleaned = cleanName(name)

    // Reject label boilerplate and OCR noise. Storing these as ingredients
    // pollutes the shared Ingredient table with rows no filter or study will
    // ever match, and makes the ingredient count meaningless.
    if (cleaned.length > MAX_INGREDIENT_NAME_LENGTH) return
    if (isLabelBoilerplate(cleaned)) return
    if (BARE_NON_INGREDIENTS.has(cleaned.toLowerCase())) return

    // NUTRITION-PANEL RESIDUE, found by reviewing the 2026-12-05 repair dry
    // run, which stripped only the LAST percentage and so stored
    // "paprika. 4% 0% 0% 162%" as "paprika. 4% 0% 0%" — tidied into something
    // no less wrong.
    //
    // ORDER MATTERS HERE, and the first attempt had it backwards. On a real
    // name any concentration figure comes LAST ("chocolate 11%", "milk 0%"),
    // so the trailing run of percentages comes off first — a scanned panel
    // leaves several — and only then is what remains judged. Rejecting on a
    // percentage count instead DELETED the row for "paprika. 4% 0% 0% 162%",
    // throwing away a real ingredient that was sitting in front of a panel.
    // This way that row yields "paprika", and "soy lecithin. 0% 6% 10% 2%"
    // yields "soy lecithin".
    const withoutTrailingPct = cleaned.replace(/(?:\s*\d+(?:\.\d+)?\s*%)+$/, '').trim()

    // A WEIGHT OR ENERGY FIGURE is what actually marks a Nutrition Facts
    // panel. The first version of this rejected on an interior percentage
    // alone, and the 2026-12-08 dry run showed what that costs: 1,750 rows
    // over 2,580 product links, among them "1/10 of 1% sodium benzoate" (83
    // products), "milk solids 14% minimum" (65) and "cocoa solids 20%
    // minimum" (40). A percentage on its own is a CONCENTRATION or
    // COMPOSITIONAL statement attached to a real substance; only a percentage
    // sitting beside grams or calories is a panel.
    const hasPanelUnit = /\d+(?:\.\d+)?\s*(?:g|mg|mcg|µg|kcal|kj|iu)\b/i.test(withoutTrailingPct)
    if (hasPanelUnit && withoutTrailingPct.includes('%')) return

    // AN ADDITIVE CODE IS A COMPLETE NAME even though it holds one letter:
    // e442 is ammonium phosphatides, e471 mono- and diglycerides, e330 citric
    // acid, e621 MSG. The word test below would have deleted 151 such rows
    // over 1,458 product links. Written with and without the E, and sometimes
    // hyphenated: e442, E476, 472e, e-300.
    const isAdditiveCode = /^e?-?\d{3,4}[a-z]?$/i.test(withoutTrailingPct)

    // A name needs one run of two or more LETTERS — and \p{L}, not [a-z],
    // because [a-z] does not match "løg" (Danish onion) or "ароматизант"
    // (flavouring). That version deleted 738 rows, most of them simply not
    // written in English.
    //
    // Scoped to names that lost a trailing percentage or carry a panel unit,
    // so this only ever judges panel residue: with the percentages off,
    // "20g 27% 31%" is "20g" and "a 3g 0%" is "a 3g" — no word in either.
    if (
      !isAdditiveCode &&
      (hasPanelUnit || withoutTrailingPct !== cleaned) &&
      !/\p{L}{2}/u.test(withoutTrailingPct)
    ) {
      return
    }

    // Canonical spelling (plural/singular, UK/US, footnote marks, "organic"
    // and marketing prefixes) — see ingredientNormalization.ts. Returns null
    // for things that aren't ingredients at all, like a "vitamins:" header.
    // "Organic cane sugar" becomes "cane sugar" with the organic flag set, so
    // the substance shares one row while the sourcing fact is kept.
    // One item can name several ingredients ("yellow 5 and 6", "canola
    // and/or sunflower oil") — each is stored as its own ingredient.
    for (const part of splitCompoundName(cleaned, opts)) {
      const normalized = normalizeIngredient(part)
      if (!normalized) continue
      results.push({
        name: normalized.name,
        isOrganicSourced: organic || normalized.organic,
        isTrace: trace || inTraceSection,
        concentrationNote: note ?? traceSectionNote,
      })
    }
  }

  function processItem(item: string) {
    // Check whether this item opens a trace SECTION (e.g. "Contains 2% or
    // less of: salt"). Only treat it as a section marker when it appears
    // BEFORE any parenthesis — otherwise a parenthetical annotation like
    // "Seed Extract (Contains Trace of X)" would get its marker text stripped
    // mid-string, corrupting the name before paren-parsing runs. Parenthetical
    // trace notes are handled separately in the isNote() branch below.
    // A single item carrying its own limit: "less than 2% silicon dioxide",
    // "not more than 2% calcium silicate" — that one item is trace (unlike
    // "less than 2% OF:", which opens a section for everything after it).
    const own = item.match(/^(?:less\s+than|not\s+more\s+than|no\s+more\s+than)\s+(\d+(?:\.\d+)?)\s*(?:%|percent)\s+(?!of\b)(.+)$/i)
    if (own) {
      push(own[2], isMarkedOrganic(own[2]), true, `less than ${own[1]}%`)
      return
    }

    const firstParen = item.indexOf('(')
    for (const { pattern, note } of TRACE_SECTION_PATTERNS) {
      const match = item.match(pattern)
      if (match && match.index !== undefined && (firstParen === -1 || match.index < firstParen)) {
        inTraceSection = true
        traceSectionNote = note(match)
        item = item.replace(pattern, '').replace(/^[:\s]+/, '').trim()
        if (!item) return
        break
      }
    }

    // GROUP HEADER: "Vitamins: Vitamin A", "Live and Active Cultures:
    // S. Thermophilus". A short label before a colon names the group; what
    // follows is the actual ingredient. The header is pushed too — for
    // cultures it's meaningful, and for "vitamins"/"minerals" the normalizer
    // discards it as a bare header. Limited to a short prefix with no
    // parenthesis so a colon deep inside a long item isn't misread.
    const colon = item.indexOf(':')
    if (colon > 0 && (item.indexOf('(') === -1 || colon < item.indexOf('('))) {
      const header = item.slice(0, colon).trim()
      const rest = item.slice(colon + 1).trim()
      // "May contain: soy", "Contains: milk, wheat" — allergen statements,
      // not ingredients. Nothing after them is added.
      if (/^(may\s+(also\s+)?(not\s+)?contain|contains?|allerg(en|y)\w*)\b/i.test(header)) return
      // A DECLARATION LABEL IS NOT A GROUP. "Vitamins:" names a group whose
      // header is worth keeping; "INGREDIENTS OF SEASONING:" and "MADE OF:"
      // only introduce or attribute a list. Pushing those produced 173 rows
      // beginning "ingredient(s)" across 285 products, and a row literally
      // named "made of" on 42 of them.
      //
      // The rest of the item is still processed — the real ingredients follow
      // the label, and dropping them with it would lose the list.
      if (rest && DECLARATION_LABEL.test(header)) {
        processItem(rest)
        return
      }
      if (rest && header.split(/\s+/).length <= 4) {
        push(header, isMarkedOrganic(header), false, null)
        processItem(rest)
        return
      }
    }

    // A NAME THAT IS NOTHING BUT A PARENTHETICAL is an emphasis marker, not a
    // sub-list. Open Food Facts writes some allergens as "{milk}", and
    // normalization maps the braces to parentheses. Parsed as a parenthetical
    // it has no head ingredient to attach to and yields NOTHING — which
    // deleted milk, a declared allergen, from 4 products, and reduced
    // "{milk} powder" to "powder".
    //
    // This is older than the 2026-12-08 changes; the empty-parse guard in
    // repair-ingredients.ts had been masking it, so narrowing that guard is
    // what made it visible. 12 rows over 17 product links, of which "{milk}"
    // and "{parmesan cheese* }" both carry a milk allergen, and "{folic
    // acid}", "{reduced iron}" and "{vitamin b2}" are real ingredients.
    const whollyWrapped = /^\((.+)\)$/.exec(item)
    if (whollyWrapped && !/[()]/.test(whollyWrapped[1])) {
      processItem(whollyWrapped[1])
      return
    }

    // A PARENTHETICAL IN FIRST POSITION, with text after it, is the same
    // emphasis rather than a sub-list — a sub-list never precedes its head.
    // "{milk} powder" is ONE ingredient, "milk powder", with the allergen
    // marked. Read as a parenthetical it lost the milk and kept "powder".
    const leadingEmphasis = /^\(([^()]+)\)\s*(.+)$/.exec(item)
    if (leadingEmphasis) {
      processItem(`${leadingEmphasis[1]} ${leadingEmphasis[2]}`)
      return
    }

    const organic = isMarkedOrganic(item)
    const parenStart = item.indexOf('(')

    if (parenStart === -1) {
      // A stray closing bracket with more text after it — "lactic acid)
      // water": two items whose separator was lost.
      const close = item.indexOf(')')
      if (close > 0 && item.slice(close + 1).trim()) {
        push(item.slice(0, close), organic, false, null)
        processItem(item.slice(close + 1).replace(/^[\s,.;:]+/, ''))
        return
      }
      push(item, organic, false, null)
      return
    }

    let depth = 0
    let parenEnd = -1
    for (let i = parenStart; i < item.length; i++) {
      if (item[i] === '(') depth++
      else if (item[i] === ')') {
        depth--
        if (depth === 0) {
          parenEnd = i
          break
        }
      }
    }

    if (parenEnd === -1) {
      // Opened but never closed — the list was cut off or split inside the
      // bracket: "milk chocolate {sugar" is "milk chocolate", whose first
      // sub-ingredient is "sugar". (Joining them gave "milk chocolate sugar".)
      const head = item.slice(0, parenStart).trim()
      const tail = item.slice(parenStart + 1).trim()
      if (head && tail) {
        push(head, organic, false, null)
        processItem(tail)
        return
      }
      push(item.replace(/[()]/g, ' '), organic, false, null)
      return
    }

    const before = item.slice(0, parenStart).trim()
    const inside = item.slice(parenStart + 1, parenEnd).trim()

    // A TRAILING FULL STOP IS NOT MORE NAME. The mid-name-synonym branch
    // below fires on any `after`, and a declaration that simply ENDS after a
    // compound ingredient leaves `after` === '.', which looked like more name
    // and sent the whole item down that branch — where `inside` is treated as
    // a synonym and DISCARDED:
    //
    //   "Enriched flour (wheat flour, niacin, iron)"    -> 4 names, correct
    //   "Enriched flour (wheat flour, niacin, iron)."   -> 1 name, 3 LOST
    //
    // So every sub-ingredient of the last compound on the label was dropped
    // whenever the list ended with a period, which is how 28,602 published
    // products (12.2%) end. That is niacin, iron and folic acid going missing
    // from the most common ending in American packaged food.
    //
    // Only an `after` that is NOTHING BUT terminal punctuation is blanked, so
    // ". Salt" still behaves exactly as before — it names something, and
    // joining or splitting it is a separate question this does not touch.
    const afterRaw = item.slice(parenEnd + 1).trim()
    const after = /^[.\s]*$/.test(afterRaw) ? '' : afterRaw

    // MID-NAME SYNONYM: more name follows the parenthetical, e.g.
    // "Citrus Grandis (Grapefruit) Seed Extract" — one ingredient, not three.
    //
    // A CONJUNCTION IS A SEPARATOR, NOT A CONTINUATION. "Colors (Red 40,
    // Blue 1) and Bioengineered Food Products" is two entries; joining them
    // gave one row named "mineral o colors and bioengineered food product",
    // reported 2026-10-28. "Citrus Grandis (Grapefruit) Seed Extract" has no
    // conjunction and still joins, which is the case this branch exists for.
    // The conjunction case is handled HERE rather than by falling through,
    // because every branch below consumes `before` and `inside` and ignores
    // `after` entirely. The first attempt at this fix relied on the
    // fall-through and silently DELETED the trailing entry: "Milk Chocolate
    // (Sugar, Cocoa Butter) and Peanuts" lost its peanuts. A malformed row is
    // recoverable; a dropped allergen is not. Caught by diffing the parser's
    // output against the unmodified version, which is the only way a
    // disappearance shows up at all.
    const conjunction = /^(?:and\/or|and|or|&|plus)\b/i.exec(after)
    if (conjunction) {
      // The parenthetical belongs to what precedes it; what follows the
      // conjunction is its own entry. Recursion terminates because the
      // reconstructed item has no text after its parenthesis.
      processItem(`${before} (${inside})`)
      processItem(after.slice(conjunction[0].length).replace(/^[\s,]+/, ''))
      return
    }

    if (after && !after.startsWith(',')) {
      const joined = `${before} ${after}`.replace(/\s+/g, ' ')
      // The remainder may itself contain another parenthetical that still
      // needs handling, e.g. "Citrus Grandis (Grapefruit) Seed Extract
      // (Contains Trace of Benzalkonium Chloride)" — after dropping the
      // "(Grapefruit)" synonym, the trace annotation is still there.
      // Recursion terminates because `joined` is always strictly shorter
      // than `item` (one parenthetical has been removed).
      if (joined.includes('(')) {
        processItem(joined)
      } else {
        push(joined, organic, false, null)
      }
      return
    }

    // ANNOTATION: e.g. "Seed Extract (Contains Trace of Benzalkonium Chloride)".
    // The parenthetical is not an ingredient name — but if it names a trace
    // substance, that substance IS present, so capture it as a trace entry
    // rather than discarding the information entirely.
    if (isNote(inside)) {
      push(before, organic, false, null)
      for (const { pattern, note } of TRACE_SECTION_PATTERNS) {
        const m = inside.match(pattern)
        if (m) {
          const traceSubstance = inside.replace(pattern, '').replace(/^[:\s]+/, '').trim()
          if (traceSubstance) push(traceSubstance, false, true, note(m))
          break
        }
      }
      return
    }

    // TRAILING SYNONYM: single term in parens, e.g. "Water (Aqua)" -> "Water"
    // ...unless that one term is really several ingredients: "whey protein
    // powder (whey protein isolate and soy lecithin)".
    let insideParts = splitTopLevel(inside)
    if (insideParts.length === 1) {
      const compound = splitCompoundName(cleanName(inside), opts)
      // ("or" inside brackets gives alternative NAMES: "(thiamine or thiamin)")
      if (compound.length > 1 && !/\bor\b/i.test(inside)) insideParts = compound
    }
    if (insideParts.length === 1) {
      push(before, organic, false, null)
      return
    }

    // SUB-INGREDIENT LIST: "chocolate (cocoa, sugar, vanilla)" -> keep all
    push(before, organic, false, null)
    for (const subItem of insideParts) processItem(subItem)
  }

  for (const topLevelItem of splitTopLevel(raw)) {
    processItem(topLevelItem)
  }

  // Dedupe by lowercased name, preferring the entry with more information
  // (organic marker, or a non-trace listing which implies a real position)
  const byName = new Map<string, Omit<ParsedIngredient, 'listPosition'>>()
  for (const r of results) {
    const key = r.name.toLowerCase()
    const existing = byName.get(key)
    if (!existing || (!existing.isOrganicSourced && r.isOrganicSourced)) {
      byName.set(key, r)
    }
  }

  // Assign 1-indexed positions in final order — this is the concentration
  // signal, so it must reflect the order the label actually presented them
  return [...byName.values()].map((r, i) => ({ ...r, listPosition: i + 1 }))
}

// --------------------------------------------------------------- selftest
//   npx tsx src/lib/ingredientParsing.ts --selftest
//
// Added 2026-10-28. This file had none, and the two defects fixed that day
// were both found by a reader on a live page rather than by a test: a row
// called "made of" on 42 products, and "mineral o colors and bioengineered
// food product" as a single ingredient.
//
// THE CASES THAT MATTER MOST HERE ARE THE ONES THAT MUST NOT CHANGE.
// A parser like this is one regex away from quietly deleting a substance, and
// the first attempt at the conjunction fix did exactly that — "Milk Chocolate
// (Sugar, Cocoa Butter) and Peanuts" lost its peanuts, because every branch
// after the one being changed consumes `before` and ignores `after`. The
// expectations below therefore spell out the FULL list each declaration
// produces, not just the part under test: a dropped entry is invisible to an
// assertion that only checks the entry it cares about.
if (process.argv[1]?.endsWith('ingredientParsing.ts')) {
  let bad = 0
  const fmt = (ps: ParsedIngredient[]) =>
    ps.map((p) => (p.isOrganicSourced ? `${p.name}*` : p.name) + (p.isTrace ? '[trace]' : ''))
  const eq = (raw: string, want: string[]) => {
    const got = fmt(parseIngredientsText(raw))
    const ok = JSON.stringify(got) === JSON.stringify(want)
    if (!ok) bad++
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${JSON.stringify(raw).slice(0, 70)}`)
    if (!ok) {
      console.log(`      got  ${JSON.stringify(got)}`)
      console.log(`      want ${JSON.stringify(want)}`)
    }
  }

  console.log('\nA declaration label is not an ingredient')
  // The record that prompted the fix. "mineral o colors" is left as it is on
  // purpose: the SOURCE says "MINERAL O COLORS", and "mineral oil" would be a
  // substance we invented. The damaged name staying visible is the signal.
  eq(
    'MADE OF: CORN SYRUP, SUGAR, WATER, MODIFIED CORN STARCH, GELATIN: LESS THAN 2% OF: CITRIC ACID, NATURAL AND ARTIFICIAL FLAVORS, MINERAL O COLORS (RED 40, BLUE 1, YELLOW 5) and Bioengineered Food Products.',
    ['corn syrup', 'sugar', 'water', 'modified corn starch', 'gelatin[trace]', 'citric acid[trace]',
     'natural and artificial flavor[trace]', 'mineral o color[trace]', 'red 40[trace]', 'blue 1[trace]',
     'yellow 5[trace]']
  // ⚠️ THESE THREE EXPECTATIONS USED TO END IN 'bioengineered food product',
  // and that was the bug written down as a rule. They were added in the
  // round that fixed the trailing parenthetical, where the disclosure on the
  // end was incidental and got asserted as-is along with everything else.
  // A federally-mandated disclosure names no substance: it is a statement,
  // like "Contains: milk". Michael reported the row it produced on
  // 2026-10-28. Changing an existing expectation is how a regression gets
  // hidden, so it is worth being explicit that these three were wrong.
  )
  // The label is stripped WITH OR WITHOUT a colon, which is what recovers the
  // real ingredient from "MADE WITH PORK" (35 products) and "MADE OF CARROT".
  eq('MADE OF CARROT', ['carrot'])
  eq('MADE WITH PORK', ['pork'])
  eq('MADE OF: CORN SYRUP, SUGAR', ['corn syrup', 'sugar'])
  // "organic" leaves the name and becomes the flag — it is not lost.
  eq('MADE FROM ORGANIC WHEAT FLOUR, WATER', ['wheat flour*', 'water'])
  // A declaration label appearing mid-list is dropped, its list kept.
  eq('MILK, INGREDIENTS OF SEASONING: SALT, PEPPER', ['milk', 'salt', 'pepper'])
  eq('INGREDIENTS: WATER, SALT', ['water', 'salt'])

  // ---- r49b: the 2026-12-05 repair dry run, reviewed. Each of these was
  // either silently skipped or actively corrupted by the rules before it.
  //
  // A name that is NOTHING BUT a declaration label is not an ingredient.
  // These three parsed to nothing already; "prepared with" did not, which is
  // why a row by that name survived on 4 products.
  eq('made of', [])
  eq('made from', [])
  eq('made with', [])
  eq('prepared with', [])

  // THE STRIP MUST NOT REACH INSIDE A WORD. Unanchored, "made with" matched
  // within "made WITHOUT dairy" and inverted a free-from claim into
  // "out dairy"; "ingredient" matched inside Dutch and Spanish plurals.
  eq('made without dairy', ['made without dairy'])
  eq('ingredienten', ['ingredienten'])
  eq('ingredientes almidon', ['ingredientes almidon'])

  // NUTRITION PANELS SCANNED INTO AN INGREDIENT LIST. One trailing figure is
  // concentration on a real name and is stripped; a figure left INSIDE the
  // name means panel text, and the row goes.
  eq('milk 0%', ['milk'])
  eq('chocolate 11%', ['chocolate'])
  eq('paprika. 4% 0% 0% 162%', ['paprika'])
  eq('soy lecithin. 0% 6% 10% 2%', ['soy lecithin'])
  eq('protein 6g iron 1.2mg 6% potassium 120mg 2%', [])
  eq('20g 27% 31%', [])
  eq('a 3g 0%', [])
  eq('cts 0 value*', [])
  eq('titanium dioxide . 70 % dv*', [])

  // ---- 2026-12-08 dry run: three rules of mine that deleted real food.
  // An additive code is a name, even with one letter in it.
  eq('e442', ['e442'])
  eq('e471', ['e471'])
  eq('e-300', ['e-300'])
  eq('472e', ['472e'])
  // A percentage WITHOUT grams or calories beside it is a concentration or
  // compositional statement on a real substance, not panel text.
  eq('1/10 of 1% sodium benzoate', ['1/10 of 1% sodium benzoate'])
  eq('milk solids 14% minimum', ['milk solids 14% minimum'])
  eq('cocoa solids 20% minimum', ['cocoa solids 20% minimum'])
  // [a-z] is not the alphabet. These are onion and flavouring.
  eq('løg', ['løg'])
  eq('ароматизант', ['ароматизант'])

  // A wholly-parenthesised name is an emphasis marker; unwrap it rather than
  // letting it parse to nothing. Deleting an allergen is the worst available
  // outcome, so these are the cases to keep an eye on.
  eq('{milk}', ['milk'])
  eq('(milk)', ['milk'])
  eq('{milk} powder', ['milk powder'])
  eq('{soy} lecithin', ['soy lecithin'])

  // ---- Bioengineering disclosures are statements, not ingredients.
  // Measured from the 21 stored rows carrying one, 2026-12-09.
  eq('bioengineered food ingredient', [])
  eq('contains a bioengineered food ingredient', [])
  eq('cuntains a bioengineered food ingredient', [])
  eq('bioengineered food ingredients fc 8ham 5063-p190619', [])
  // The ones where dropping the row would delete the product's only record
  // of a real ingredient.
  eq('cocoa powder derived from a bioengineered source', ['cocoa powder'])
  eq('sugar ingredients derived from a bioengineered source', ['sugar'])
  eq('wheat ingredient derived from a bioengineered source', ['wheat'])
  // A real declaration keeps everything before the disclosure.
  eq('CORN SYRUP, SUGAR and Bioengineered Food Products.', ['corn syrup', 'sugar'])
  // It fires only against the disclosure, so these are untouched.
  eq('whole grains', ['whole grain'])
  eq('plantains', ['plantain'])
  // The optional article must not eat the last letter of the word before it.
  // The strip leaves "usa", which is then rejected downstream as a
  // non-ingredient in its own right — so the result is nothing, and the
  // boundary is proved by the two cases below rather than this one.
  eq('usa bioengineered food ingredient', [])
  eq('soda bioengineered food ingredient', ['soda'])
  eq('banana derived from a bioengineered source', ['banana'])
  eq('{folic acid}', ['folic acid'])
  eq('{vitamin b2}', ['vitamin b2'])

  // Promotional adjectives come off the front of a name; genuine label
  // distinctions stay on. "fresh milk" is not UHT and "real cheese" is not a
  // cheese product, so neither word is in LEADING_MARKETING.
  eq('made from carefully selected potato', ['potato'])
  eq('made from select red wine vinegar', ['red wine vinegar'])
  eq('made from selected sunripened grain', ['sunripened grain'])
  eq('made with fresh milk', ['fresh milk'])
  eq('made with real cream cheese', ['real cream cheese'])
  eq('INGREDIENT LIST: WATER, SALT', ['water', 'salt'])

  console.log('\nMUST NOT be treated as labels — these name real substances')
  // If DECLARATION_LABEL ever grows "processed" or "prepared", these break,
  // and breaking them deletes a substance from a reader's ingredient list.
  eq('PROCESSED CHEESE: MILK, SALT', ['processed cheese', 'milk', 'salt'])
  eq('PREPARED MUSTARD', ['prepared mustard'])
  // A genuine group header is still kept ("vitamins" itself is discarded
  // downstream by the normalizer, which is why it does not appear).
  eq('VITAMINS: VITAMIN A', ['vitamin a'])

  console.log('\nA conjunction after a parenthetical separates; a continuation does not')
  eq('COLORS (RED 40, BLUE 1) and Bioengineered Food Products',
     ['color', 'red 40', 'blue 1'])
  // THE DROPPED-ALLERGEN CASE. Peanuts must be in this list.
  eq('Milk Chocolate (Sugar, Cocoa Butter) and Peanuts',
     ['milk chocolate', 'sugar', 'cocoa butter', 'peanut'])
  eq('Tocopherols (Vitamin E) and Ascorbyl Palmitate', ['tocopherols', 'ascorbyl palmitate'])
  // A comma already separated correctly and must keep doing so.
  eq('Milk Chocolate (Sugar, Cocoa Butter), Peanuts',
     ['milk chocolate', 'sugar', 'cocoa butter', 'peanut'])
  // The case the mid-name branch exists for: no conjunction, so it joins.
  eq('Citrus Grandis (Grapefruit) Seed Extract', ['citrus grandis seed extract'])
  eq('Citrus Grandis (Grapefruit) Seed Extract (Contains Trace of Benzalkonium Chloride)',
     ['citrus grandis seed extract', 'benzalkonium chloride[trace]'])
  // "and" INSIDE a parenthetical is part of one name, not a separator.
  eq('Sodium Phosphate (Mono- and Dibasic)', ['sodium phosphate'])
  eq('Flour (Wheat) and/or Rice Flour', ['flour', 'rice flour'])
  eq('water, sugar', ['water', 'sugar'])

  // ------------------------------------- a trailing full stop (r41)
  // 28,602 published products (12.2%) end with ')' then '.', and every
  // sub-ingredient of that last compound was being discarded as a synonym.
  eq('Enriched flour (wheat flour, niacin, iron).',
     ['enriched flour', 'wheat flour', 'niacin', 'iron'])
  eq('Cane sugar, milk chocolate (sugar, cocoa butter).',
     ['cane sugar', 'milk chocolate', 'sugar', 'cocoa butter'])
  // The same string without the period always worked; both must now agree.
  eq('Enriched flour (wheat flour, niacin, iron)',
     ['enriched flour', 'wheat flour', 'niacin', 'iron'])
  // An `after` that NAMES something is untouched, in both its forms.
  eq('Cane sugar, milk chocolate (sugar, cocoa butter), salt.',
     ['cane sugar', 'milk chocolate', 'sugar', 'cocoa butter', 'salt'])
  eq('Cane sugar, milk chocolate (sugar, cocoa butter). Salt.',
     ['cane sugar', 'milk chocolate', 'sugar', 'cocoa butter', 'salt'])
  // ⚠️ THE r29 NEAR-MISS MUST STAY FIXED: this lost its peanuts once, and a
  // dropped allergen is the one error class this parser cannot afford.
  eq('Milk Chocolate (Sugar, Cocoa Butter) and Peanuts',
     ['milk chocolate', 'sugar', 'cocoa butter', 'peanut'])
  // The synonym branch is what the blanking narrowly avoids breaking.
  eq('Citrus Grandis (Grapefruit) Seed Extract.', ['citrus grandis seed extract'])
  // Reported 2026-10-28; a conjunction is a separator, not a continuation.
  eq('Colors (Red 40, Blue 1) and Bioengineered Food Products',
     ['color', 'red 40', 'blue 1'])

  // ------------------------------------- the spaced dash before "free" (r41)
  // Real stored declarations; the bogus "gluten" row made a gluten-FREE
  // product report as CONTAINING gluten.
  // The '*' is fmt()'s organic marker, and "organic gluten - free quinoa
  // flour" is organic — my first expectation here omitted it and the
  // selftest caught a wrong EXPECTATION rather than a wrong parse.
  eq('Purified water, organic gluten - free quinoa flour, organic agave.',
     ['purified water', 'gluten-free quinoa flour*', 'agave*'])
  eq('Carrots, sesame seeds, wheat - free tamari sauce, coconut palm sugar.',
     ['carrot', 'sesame seed', 'wheat-free tamari sauce', 'coconut palm sugar'])
  // Already-hyphenated form must be unchanged.
  eq('Water, organic gluten-free oat flour, salt.',
     ['water', 'gluten-free oat flour*', 'salt'])
  // ⚠️ A SPACED DASH REALLY IS A SEPARATOR, which is why the rule is narrow.
  eq('White icing - sugar, corn syrup, water.',
     ['white icing', 'sugar', 'corn syrup', 'water'])
  // "free-range" is itself a hyphenated modifier, so it is excluded.
  eq('Eggs - free range eggs, butter.', ['egg', 'free range egg', 'butter'])

  // ---------------------------------------------- allergen statements
  // Michael, 2026-11-10, on 'Dark chocolate coconut almond bites'. The raw
  // string below is that product's stored ingredientsTextRaw, copied
  // verbatim from the database, not a reconstruction of it.
  const BITES =
    'Coconut, unsweetened chocolate (processed with alkali), tapioca syrup, ' +
    'cane sugar, almonds, chicory root fiber, cocoa butter, agave syrup, ' +
    'maple sugar, cocoa powder, vanilla, sea salt, sunflower lecithin. ' +
    'Contains: tree nuts (almonds), milk. Produced on equipment that ' +
    'processes peanuts, tree nuts, soy, egg, gluten/wheat.'

  const stmt = (raw: string, wantDecl: string, wantContains: string | null, wantCross: string | null) => {
    const got = extractLabelStatements(raw)
    const want = { declaration: wantDecl, contains: wantContains, crossContact: wantCross }
    const ok = JSON.stringify(got) === JSON.stringify(want)
    if (!ok) bad++
    console.log(`${ok ? 'ok  ' : 'FAIL'} stmt ${JSON.stringify(raw).slice(0, 62)}`)
    if (!ok) {
      console.log(`      got  ${JSON.stringify(got)}`)
      console.log(`      want ${JSON.stringify(want)}`)
    }
  }

  console.log('\nAllergen and cross-contact statements are not ingredients')
  stmt(
    BITES,
    'Coconut, unsweetened chocolate (processed with alkali), tapioca syrup, cane sugar, almonds, chicory root fiber, cocoa butter, agave syrup, maple sugar, cocoa powder, vanilla, sea salt, sunflower lecithin.',
    'Contains: tree nuts (almonds), milk.',
    'Produced on equipment that processes peanuts, tree nuts, soy, egg, gluten/wheat.',
  )
  // THE REPORTED DEFECT, end to end: six rows that are not ingredients.
  // "gluten/wheat" at the end is the one he saw on the page.
  eq(BITES, [
    'coconut', 'unsweetened chocolate', 'tapioca syrup', 'cane sugar', 'almond',
    'chicory root fiber', 'cocoa butter', 'agave syrup', 'maple sugar',
    'cocoa powder', 'vanilla', 'sea salt', 'sunflower lecithin',
  ])

  console.log('\n...and the ways "contains" legitimately appears must survive')
  // A sentence-initial trace marker. If this is misread as an allergen
  // statement, every ingredient after it disappears.
  stmt('Sugar, cocoa. Contains 2% or less of: salt, citric acid.',
       'Sugar, cocoa. Contains 2% or less of: salt, citric acid.', null, null)
  eq('Sugar, cocoa. Contains 2% or less of: salt, citric acid.',
     ['sugar', 'cocoa', 'salt[trace]', 'citric acid[trace]'])
  // A parenthetical annotation, mid-sentence.
  stmt('whey (contains milk), sugar', 'whey (contains milk), sugar', null, null)
  // THE ANCHOR'S REASON FOR EXISTING: this product's own second ingredient
  // contains a phrase that a cross-contact search would match anywhere.
  stmt('Cocoa (processed with alkali), sugar', 'Cocoa (processed with alkali), sugar', null, null)
  // A trailing sentence that matches no statement stays an ingredient.
  stmt('Sugar, milk. Cocoa processed with alkali.',
       'Sugar, milk. Cocoa processed with alkali.', null, null)

  console.log('\nThe precautionary wordings that actually occur')
  stmt('Wheat flour, water. May contain traces of peanuts.',
       'Wheat flour, water.', null, 'May contain traces of peanuts.')
  stmt('Oats. Manufactured in a facility that also processes wheat.',
       'Oats.', null, 'Manufactured in a facility that also processes wheat.')
  stmt('Oats. Made on shared equipment with wheat.',
       'Oats.', null, 'Made on shared equipment with wheat.')
  stmt('Rice. Allergen information: may also contain soy.',
       'Rice.', null, 'Allergen information: may also contain soy.')
  stmt('Corn. CONTAINS WHEAT AND SOY INGREDIENTS.',
       'Corn.', 'CONTAINS WHEAT AND SOY INGREDIENTS.', null)
  // No statement at all: declaration comes back unchanged.
  stmt('water, sugar', 'water, sugar', null, null)

  console.log('\nThe "contains" wordings the 2026-11-10 dry run found, all of which')
  console.log('name REAL INGREDIENTS and must stay in the declaration')
  // Every string in this block is a real stored declaration, shortened. The
  // first version of extractLabelStatements cut all of them and the dry run
  // would have deleted 125 "sugar", 118 "natural flavor", 117 "salt" and 86
  // "citric acid" links across the catalogue.
  const keeps = (raw: string) => {
    const got = extractLabelStatements(raw)
    const ok = got.declaration === raw && got.contains === null && got.crossContact === null
    if (!ok) bad++
    console.log(`${ok ? 'ok  ' : 'FAIL'} keeps ${JSON.stringify(raw).slice(0, 66)}`)
    if (!ok) console.log(`      got  ${JSON.stringify(got)}`)
  }
  keeps('Sugar, cocoa. Contains less than 2%: corn starch, sea salt.')
  keeps('Sugar. Contains less than 2% turmeric, paprika and lemon juice concentrate.')
  keeps('Sugar. Contains <2% of: acacia, caramel color, citric acid, glycine.')
  keeps('Sugar. Contains les than 2% of: natural flavor, magnesium oxide.')
  keeps('Salt. Contains less than two percent silicon dioxide as an anti-caking agent.')
  keeps('Sugar. Contains 2%or less of each of the following: soy flour, nonfat dry milk.')
  keeps('Whey. Contains 25 or less of coconut oil, red #40 lake, propylene glycol.')
  keeps('Chicken. Contains up to 15% chicken broth, salt, natural flavorings.')
  keeps('Turkey. Contains up to 20% solution.')
  keeps('Cultured milk. Contains the following live cultures: lactobacillus bulgaricus.')
  // THE PIZZA. A may-contain list inside a compound-ingredient parenthetical
  // that lost its brackets, running on into the product's real ingredients.
  keeps('Crust. May contain: natural smoke flavoring, sodium phosphate), pepperoni pizza topping (pepperoni made with pork, chicken and beef.')

  console.log('\n...and the statements that must still be separated')
  stmt('Corn. CONTAINS WHEAT AND SOY INGREDIENTS.',
       'Corn.', 'CONTAINS WHEAT AND SOY INGREDIENTS.', null)
  stmt('Wheat flour, water. May contain traces of peanuts.',
       'Wheat flour, water.', null, 'May contain traces of peanuts.')
  stmt('Rice. Allergen information: may also contain soy.',
       'Rice.', null, 'Allergen information: may also contain soy.')
  stmt('Oats. Manufactured in a facility that also processes wheat.',
       'Oats.', null, 'Manufactured in a facility that also processes wheat.')
  // 21 CFR 101.4(b)(14): "one or more of the following" asserts that ONE is
  // present, not all four, so it is routed to the precautionary bucket rather
  // than to a "Contains" statement that would claim all of them.
  stmt('Cashews. Contains one or more of the following: walnuts, macadamia nuts, pecans.',
       'Cashews.', null, 'Contains one or more of the following: walnuts, macadamia nuts, pecans.')
  // Boilerplate rides out with the statement it is attached to, which is
  // correct: an address is not an ingredient either.
  stmt('Flour. CONTAINS: WHEAT MADE WITH PRIDE AND CARE BY H-E-B.',
       'Flour.', 'CONTAINS: WHEAT MADE WITH PRIDE AND CARE BY H-E-B.', null)

  console.log('\nStatements with no sentence break before them (r41). Every raw')
  console.log('string here is a stored ingredientsTextRaw, copied from the database')
  // The r39 splitter required ". " and so could not see either of these.
  // 223 published labels carry the first shape, 1,709 the second.
  stmt('flavour (wheat), spice.contains: wheat, gluten.',
       'flavour (wheat), spice.', 'contains: wheat, gluten.', null)
  stmt('nutmeg, cinnamon ground contains: egg, gluten and milk may contain: soy',
       'nutmeg, cinnamon ground', 'contains: egg, gluten and milk', 'may contain: soy')
  stmt('ast, colour (1500), contains sulphites, gluten.',
       'ast, colour (1500),', 'contains sulphites, gluten.', null)

  console.log('\n...and the chunks that are NOT statements, which must rejoin intact')
  // This is what makes the speculative break safe: a wrong guess fails the
  // allergen test, falls through to the declaration, and join(' ') restores
  // the sentence. If any of these ever fails, the break is cutting real food.
  keeps('cocoa processed with alkali')
  keeps('Sugar, salt, contains 2% or less of: natural flavor.')
  keeps('Chicken, water, contains up to 15% chicken broth.')
  keeps('Milk, cream, prepared with vitamin D3.')
  // The lead-in must stay attached to its own statement, not be cut from it.
  stmt('Rice. Allergen advice: contains milk.',
       'Rice.', 'Allergen advice: contains milk.', null)

  console.log('\nAN OPENER INSIDE A PARENTHETICAL IS NOT A STATEMENT (r41). Every')
  console.log('string below is from the 2026-11-16 dry run, which would have cut all of them')
  // 153 products / 1,640 links — 31% of everything that run would have
  // removed. Breaking at these openers makes the REST OF THE LIST the
  // statement. If any of these ever fails, the paren guard is gone.
  keeps('sunflower oil (contains sulfites), sea salt, onion powder, spices, granulated garlic.')
  keeps('chocolate chips (may contain milk), sodium bicarbonate, salt.')
  keeps('anchovy paste (contains anchovies), olive oil, garlic, black pepper.')
  // "Cutting there deletes a whole pizza" — the MAY_CONTAIN_OPENER comment,
  // written in r39, describing this row before it was ever measured.
  keeps('pepperoni pizza topping (pepperoni made with pork, may contain: natural ' +
        'smoke flavoring, sodium phosphate), mozzarella cheese, salt.')
  // A fresh INGREDIENTS: section after a statement, on a multi-component pack.
  keeps('Contains: Milk, Wheat, Soy., MILK CHOCOLATE SEA SALT: INGREDIENTS: SUGAR, BUTTER, CREAM.')

  console.log('\n...while a real statement after a CLOSED parenthetical still cuts')
  // The guard suppresses a break only while a paren is open. Once it closes,
  // the trailing statement separates exactly as before.
  stmt('Enriched flour (wheat flour, niacin), sugar. Contains: wheat, milk.',
       'Enriched flour (wheat flour, niacin), sugar.', 'Contains: wheat, milk.', null)
  stmt('Oil (contains sulfites), salt.contains: milk.',
       'Oil (contains sulfites), salt.', 'contains: milk.', null)

  console.log('\nisAllergenOnlyName — what a repair is allowed to DELETE (r41)')
  // Left column is every name the 2026-11-17 dry run proposed removing.
  // A `false` here is a link the repair must refuse, not remove.
  const allerg = (name: string, want: boolean) => {
    const got = isAllergenOnlyName(name)
    if (got !== want) bad++
    console.log(`${got === want ? 'ok  ' : 'FAIL'} allergenOnly ${JSON.stringify(name).padEnd(34)} -> ${got}`)
  }
  // Allowed: the name IS the allergen.
  allerg('milk', true); allerg('soy', true); allerg('wheat', true)
  allerg('tree nut', true); allerg('other tree nut', true); allerg('brazil nut', true)
  allerg('sesame seed', true); allerg('peanuts', true); allerg('sulfite', true)
  allerg('gluten', true); allerg('shellfish', true); allerg('pine nut', true)
  // REFUSED, and these are the whole reason the test is anchored: each one
  // MENTIONS an allergen and is a real ingredient.
  allerg('sweetened condensed skim milk', false)
  allerg('whole milk mozzarella cheese', false)
  allerg('soy lecithin', false)
  allerg('wheat flour', false)
  allerg('wheat glucose syrup', false)
  allerg('dried unsweetened coconut', false)
  allerg('nonfat dry milk', false)
  // REFUSED: real food that mentions nothing.
  allerg('salt', false); allerg('sugar', false); allerg('citric acid', false)
  allerg('butter', false); allerg('natural flavor', false); allerg('canola oil', false)
  // REFUSED: junk the parser cuts correctly, left for the OCR-junk pass.
  allerg('aldi', false); allerg('info', false); allerg('sold exclusively by', false)
  // The nine names the 'nuts?' suffix authorises, checked against the
  // catalogue rather than imagined. All allergens.
  allerg('macadamia nut', true); allerg('cashew nut', true); allerg('pistachio nut', true)
  allerg('soy nut', true); allerg('pecan nut', true); allerg('almond nut', true)
  // ...and the suffix must not turn a non-allergen into one.
  allerg('sunflower nut', false); allerg('nutmeg', false); allerg('nut butter', false)
  allerg('sunflower', false); allerg('cottonseed', false)

  console.log('\nA label has ingredients: the split is abandoned before it empties one')
  // Some labels write the ingredient list itself behind "Contains:". If its
  // first item is an allergen, every rule fires and nothing is left.
  keeps('Contains: milk, sugar, water.')

  console.log(bad === 0 ? '\nparseIngredientsText: all cases pass' : `\nparseIngredientsText: ${bad} FAILURES`)
  if (bad > 0) process.exitCode = 1
}
