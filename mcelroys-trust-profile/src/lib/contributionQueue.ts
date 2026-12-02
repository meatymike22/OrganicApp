// WHAT DOES THIS PRODUCT NEED FROM A HUMAN?
//
// Rounds 30, 32, 33 and 34 each produced a population of records needing a
// person. They were tracked as three separate lists. They are not three
// lists: they overlap, and one shelf visit closes several at once.
//
//   needs photo | needs label | needs name | products
//   ------------+-------------+------------+---------
//        yes    |             |            |  216,984
//        yes    |     yes     |            |    9,363
//        yes    |             |    yes     |    7,718
//               |             |    yes     |    6,326
//               |     yes     |            |    1,704
//        yes    |     yes     |    yes     |      391
//               |     yes     |    yes     |       45
//                                   total  |  242,531
//
// THE UNIT IS A PHOTOGRAPH, NOT A NEED. Michael, 2026-11-04, choosing how the
// reward counts: "count accepted photographs". That decides the model here.
// A product that needs both a photograph and a name needs ONE front-of-pack
// shot -- the name is printed on the package -- so it must earn once, not
// twice. A product that needs a package shot and an ingredient panel is two
// photographs and earns twice, which is right: it is two pieces of work.
//
// So this file is about SHOTS. The underlying needs are an implementation
// detail of working out which shots are required.
//
// IT IS DERIVED, NEVER STORED. Every input is already a column. A stored
// queue would need a sync job, and a stale queue sends people to a shelf for
// work already done. Same reasoning as round 34's category-word set, which is
// computed from the live catalogue rather than baked into a file.

import { USABLE_IMAGE_KINDS } from '@/lib/imageKind'
import { IDENTITY_VERDICTS, USABLE_IDENTITY, type IdentityVerdict } from '@/lib/imageQuality'

/**
 * A photograph someone has to physically take, standing at the shelf.
 *
 * `front_of_package_retake` IS A THIRD SHOT TYPE, NOT A RECLASSIFIED FIRST ONE.
 * Round 35 named it as a follow-up -- "photo quality becomes a third shot type
 * once measurable" -- and left it blocked on two things, both now gone: r36
 * fixed the image fetch, and r44 measured the class at 4,428 products.
 *
 * It is separate from `front_of_package` for three reasons, each load-bearing:
 *
 *  1. THE ACCEPTANCE GATE DIFFERS. A first shot has to come back `package`.
 *     A retake has to come back `package` AND identify the product -- see
 *     photoEarnsCredit(). Without that, a contributor re-shoots the same
 *     useless crop, the classifier says `package`, credit is paid, and the
 *     product is still in the queue. That is precisely the hole round 35's
 *     gate exists to close.
 *  2. THE PROMPT DIFFERS. "We have no picture of this" and "the picture we
 *     have does not show what this is" are different requests, and a retake
 *     product is PUBLISHED, so it is reachable from its own page rather than
 *     only by scanning a withheld barcode.
 *  3. IT MUST NOT BE COUNTED AS MISSING COVERAGE. All 4,428 already count as
 *     covered in the 43.7% photo-coverage figure and are still displayed
 *     (r34: show it, queue it for retake). Folding them into
 *     `front_of_package` would silently change what the 234,456 front-of-pack
 *     figure, and the 245,959 shot total built on it, mean.
 *
 * The two are mutually exclusive by construction: a retake needs a photograph
 * we already hold, a first shot needs us to hold none.
 */
export type RequiredShot = 'front_of_package' | 'front_of_package_retake' | 'ingredient_panel'

/**
 * Work that is NOT a photograph.
 *
 * 6,326 products are withheld for want of a name and ALREADY have a usable
 * package photograph. We hold the picture and still cannot say what the
 * product is, so no amount of contributed photography helps them -- the
 * picture has to be READ.
 *
 * Michael, 2026-11-04: vision first, humans for the rest. The vision half is
 * the round-33 title pass, currently blocked on the Claude API failing to
 * fetch images.openfoodfacts.org -- which means that blocker is holding up
 * 6,326 products' only route back to publication, not merely a title
 * cosmetics issue.
 *
 * Kept separate from RequiredShot on purpose: it needs no shelf visit, no
 * camera, and is far easier to vandalise, so it cannot share the photography
 * acceptance rule.
 */
export type DeskTask = 'read_name_from_existing_photo'

export type ProductForQueue = {
  imageUrl: string | null
  imageKind: string | null
  // r44's identity verdict. NULL means not judged, which counts as covered --
  // see needsRetake() for why that is the only safe default.
  imageIdentity: string | null
  ingredientDisclosureStatus: string | null
  publicationStatus: string | null
}

/**
 * Do we hold a photograph we are willing to show as this product?
 *
 * AN UNJUDGED IMAGE COUNTS AS COVERED. `imageKind === null` with a URL means
 * the classifier has not reached it, and round 30's display rule already
 * shows those. Asking someone to re-shoot a photograph the site is currently
 * displaying wastes the one resource this whole feature is short of.
 *
 * Today the two readings coincide -- all 184,099 images are judged and 0 are
 * unjudged -- so this choice changes no present count. It will matter the
 * first time an import adds images ahead of a classifier run.
 */
export function hasUsablePhoto(p: ProductForQueue): boolean {
  if (!p.imageUrl || p.imageUrl.trim() === '') return false
  if (p.imageKind === null) return true
  return (USABLE_IMAGE_KINDS as readonly string[]).includes(p.imageKind)
}

/**
 * The identity verdicts that put a photograph in the retake queue.
 *
 * DERIVED FROM imageQuality's OWN LISTS, never typed out again. Two
 * definitions of "good enough to show" would drift, and the one that drifted
 * would be this one -- the module nobody opens when adding a verdict.
 */
const RETAKE_IDENTITY: readonly IdentityVerdict[] = IDENTITY_VERDICTS.filter(
  (v) => !(USABLE_IDENTITY as readonly string[]).includes(v)
)

/**
 * Do we hold and display a photograph that does not identify the product?
 *
 * ⚠️ hasUsablePhoto IS DELIBERATELY NOT CHANGED BY THIS. A retake candidate
 * still HAS a usable photograph -- r34 decided "show it, queue it for retake",
 * and display is governed by imageIsShowable() in lib/imageKind.ts, which this
 * module does not touch. Making hasUsablePhoto identity-aware would have
 * silently moved desk tasks and changed what the coverage figures count.
 *
 * ⚠️ AN UNJUDGED IDENTITY COUNTS AS COVERED, for the same reason an unjudged
 * imageKind does, and the rule is r30's: a column that starts queueing rows
 * the moment it exists cannot be reviewed. Only a verdict we RECOGNISE as
 * not-usable queues a retake -- an unrecognised string matches neither list
 * and does nothing, so adding a fourth verdict cannot silently enqueue the
 * whole catalogue.
 */
export function needsRetake(p: ProductForQueue): boolean {
  if (!hasUsablePhoto(p)) return false
  if (p.imageIdentity === null) return false
  return (RETAKE_IDENTITY as readonly string[]).includes(p.imageIdentity)
}

/**
 * The photographs this product needs. Empty for a product that is fine, and
 * empty for one whose only problem is a desk task.
 */
export function requiredShots(p: ProductForQueue): RequiredShot[] {
  const shots: RequiredShot[] = []

  // One shot serves two needs. A withheld product with no photograph needs a
  // front-of-pack shot for the photograph itself AND for the name printed on
  // it; listing the shot once is what makes the photograph-counted reward
  // pay once.
  if (!hasUsablePhoto(p)) shots.push('front_of_package')
  // Mutually exclusive with the above: a retake needs a photograph we hold.
  else if (needsRetake(p)) shots.push('front_of_package_retake')

  // Round 32: Open Food Facts truncates ingredients_text at 255 characters.
  // The panel on the package is the only way to recover the rest -- the data
  // does not exist upstream, verified by re-fetching 40 barcodes.
  if (p.ingredientDisclosureStatus === 'partial') shots.push('ingredient_panel')

  return shots
}

/** Work that needs a person but not a camera. */
export function deskTasks(p: ProductForQueue): DeskTask[] {
  const withheld = p.publicationStatus !== null && p.publicationStatus !== 'published'
  // Only when photography CANNOT help: withheld, and we hold a picture that
  // actually shows WHAT THE PRODUCT IS.
  //
  // ⚠️ `!needsRetake` IS THE WHOLE POINT, ADDED 2026-12-02 (r45c). A desk task
  // claims a person can read the product's name off the photograph already on
  // file, and `partial` means precisely that they cannot. Until r45c the
  // withheld cohort had never been judged -- r44's pass filtered on
  // publicationStatus = 'published' -- so all 6,371 were assumed readable.
  // 283 are not: a tin photographed base-up, a plated fillet, a can shot from
  // the back, brand-only packaging. For those photography DOES help, so they
  // belong in the retake queue, and r35's premise for a desk task -- "no
  // amount of contributed photography helps them" -- is simply false of them.
  //
  // Written as !needsRetake rather than a second identity test so there is ONE
  // definition of "this picture does not show the product", and so an unjudged
  // verdict keeps its lenient reading here too.
  if (withheld && hasUsablePhoto(p) && !needsRetake(p)) return ['read_name_from_existing_photo']
  return []
}

export function needsAnyContribution(p: ProductForQueue): boolean {
  return requiredShots(p).length > 0 || deskTasks(p).length > 0
}

/**
 * DOES THIS PHOTOGRAPH EARN CREDIT?
 *
 * The spec's acceptance gate, unchanged: credit only when the classifier
 * accepts the photograph AND the product actually needed that shot. Junk
 * earns nothing and duplicates of covered products earn nothing, so the
 * incentive and the quality gate are the same mechanism and the reward
 * points at the gap with no proximity logic or curated wanted-list.
 *
 * `shotTaken` is what the contributor photographed; `judged` is what the
 * classifier said it is. BOTH are required: a contributor claiming to have
 * shot an ingredient panel does not make it one.
 */
export type JudgedPhoto = {
  /** What the classifier says the photograph IS (r30's ImageKind). */
  kind: string
  /** What r44's pass says it IDENTIFIES. Absent means not judged. */
  identity?: string | null
}

export function photoEarnsCredit(
  before: ProductForQueue,
  shotTaken: RequiredShot,
  judged: JudgedPhoto
): boolean {
  if (!requiredShots(before).includes(shotTaken)) return false
  if (shotTaken === 'ingredient_panel') return judged.kind === 'ingredients_panel'

  // BOTH front-of-package shot types must come back a package photograph that
  // IDENTIFIES the product.
  //
  // ⚠️ THIS TIGHTENS `front_of_package`, WHICH PREVIOUSLY ASKED ONLY FOR
  // `package`, and the tightening is deliberate. A photograph that comes back
  // `partial` closes nothing: the product leaves the front-of-package queue
  // and lands in the retake queue in the same breath, so paying for it buys
  // the shelf visit twice. The rule has to be the same for both or the retake
  // gate is trivially defeated by claiming the other shot type.
  //
  // ⚠️ AND IT IS NOT FREE. A contributor who photographs a product whose
  // packaging genuinely carries no legible name and is not distinctive has
  // done real work and earns nothing. That is the cost of "credit only for
  // accepted photographs of products that needed one" (r35), and it is small:
  // 97.5% of real package photographs come back `identifies`. Recorded here
  // rather than discovered later by someone whose photograph was refused.
  if (judged.kind !== 'package') return false
  return judged.identity != null && (USABLE_IDENTITY as readonly string[]).includes(judged.identity)
}

// Where the prompt appears for a withheld product. Michael, 2026-11-04:
// prompt on it. A withheld product has no page, so the ONLY way a person
// reaches it is by scanning its barcode -- and a scan already proves they are
// holding the product, which the spec names as the ideal moment to ask.
// 14,480 products are reachable this way and no other.
export const PROMPT_ON_WITHHELD_BARCODE_LOOKUP = true

// ------------------------------------------------------------- selftests

export function selftest(log: (s?: string) => void): boolean {
  let pass = 0
  let total = 0
  const check = (what: string, got: unknown, want: unknown) => {
    total++
    const ok = JSON.stringify(got) === JSON.stringify(want)
    if (ok) pass++
    else log(`  FAIL ${what}: got ${JSON.stringify(got)} want ${JSON.stringify(want)}`)
  }
  const p = (o: Partial<ProductForQueue>): ProductForQueue => ({
    imageUrl: 'https://example.test/a.jpg',
    imageKind: 'package',
    ingredientDisclosureStatus: 'disclosed',
    publicationStatus: 'published',
    imageIdentity: 'identifies',
    ...o,
  })

  check('a healthy product needs nothing', requiredShots(p({})), [])
  check('no image at all', requiredShots(p({ imageUrl: null, imageKind: null })), ['front_of_package'])
  check('blank image url', requiredShots(p({ imageUrl: '   ', imageKind: null })), ['front_of_package'])
  check('a nutrition panel is not a product photo',
    requiredShots(p({ imageKind: 'nutrition_panel' })), ['front_of_package'])
  check('truncated list needs the panel',
    requiredShots(p({ ingredientDisclosureStatus: 'partial' })), ['ingredient_panel'])
  check('both, in shelf order',
    requiredShots(p({ imageUrl: null, imageKind: null, ingredientDisclosureStatus: 'partial' })),
    ['front_of_package', 'ingredient_panel'])

  // THE CASE THE WHOLE MODEL TURNS ON: withheld + no photo is ONE shot, not
  // two, because the name is printed on the package.
  check('withheld with no photo is one shot',
    requiredShots(p({ imageUrl: null, imageKind: null, publicationStatus: 'missing_info' })),
    ['front_of_package'])

  // An unjudged image is covered, not re-shot.
  check('unjudged image counts as covered', requiredShots(p({ imageKind: null })), [])
  check('unjudged image is usable', hasUsablePhoto(p({ imageKind: null })), true)

  // ---- the retake shot (r45b)
  check('a photo that does not say what it is needs a retake',
    requiredShots(p({ imageIdentity: 'partial' })), ['front_of_package_retake'])
  check('a photo that identifies nothing needs a retake',
    requiredShots(p({ imageIdentity: 'none' })), ['front_of_package_retake'])
  check('a retake candidate still HAS a usable photo (r34: show it)',
    hasUsablePhoto(p({ imageIdentity: 'none' })), true)
  // THE MUTUAL EXCLUSION, both directions.
  check('no photo at all is a first shot, never a retake',
    requiredShots(p({ imageUrl: null, imageKind: null, imageIdentity: 'none' })),
    ['front_of_package'])
  check('needsRetake is false when there is nothing to retake',
    needsRetake(p({ imageUrl: null, imageKind: null, imageIdentity: 'none' })), false)
  // UNJUDGED AND UNRECOGNISED BOTH DO NOTHING.
  check('an unjudged identity does not queue a retake',
    requiredShots(p({ imageIdentity: null })), [])
  check('an unrecognised verdict does not queue a retake',
    requiredShots(p({ imageIdentity: 'sideways' })), [])
  check('retake plus panel is two shots',
    requiredShots(p({ imageIdentity: 'partial', ingredientDisclosureStatus: 'partial' })),
    ['front_of_package_retake', 'ingredient_panel'])
  // ⚠️ THE HAZARD r45b RECORDED, NOW FIXED. This test asserted the wrong answer
  // on purpose (r39's rule) and the withheld cohort was judged on 2026-12-02:
  // 283 of 6,371 cannot supply a name. A product like that is a RETAKE, not a
  // desk task -- photography helps it, which is the exact opposite of the
  // premise desk tasks rest on.
  check('withheld + unidentifying photo is a retake and NOT a desk task',
    [requiredShots(p({ publicationStatus: 'missing_info', imageIdentity: 'partial' })),
     deskTasks(p({ publicationStatus: 'missing_info', imageIdentity: 'partial' }))],
    [['front_of_package_retake'], []])
  // ⚠️ AND THE LENIENT READING SURVIVES WHERE IT SHOULD. An unjudged verdict is
  // not evidence the picture is unreadable, so the desk task stands -- which is
  // what keeps the one row that failed to fetch in the queue rather than
  // silently dropping it from both buckets.
  check('withheld + UNJUDGED photo is still a desk task',
    deskTasks(p({ publicationStatus: 'missing_info', imageIdentity: null })),
    ['read_name_from_existing_photo'])

  // Desk tasks
  check('withheld WITH a photo is a desk task',
    deskTasks(p({ publicationStatus: 'missing_info' })), ['read_name_from_existing_photo'])
  check('withheld with NO photo is not a desk task',
    deskTasks(p({ publicationStatus: 'missing_info', imageUrl: null, imageKind: null })), [])
  check('a published product has no desk task', deskTasks(p({})), [])

  // Credit
  const none = { imageUrl: null, imageKind: null, imageIdentity: null }
  check('right shot, right verdict earns',
    photoEarnsCredit(p(none), 'front_of_package', { kind: 'package', identity: 'identifies' }), true)
  check('a photo of a product that did not need one earns nothing',
    photoEarnsCredit(p({}), 'front_of_package', { kind: 'package', identity: 'identifies' }), false)
  check('classifier disagreeing with the contributor earns nothing',
    photoEarnsCredit(p(none), 'front_of_package', { kind: 'nutrition_panel' }), false)
  check('panel shot on a product with a complete list earns nothing',
    photoEarnsCredit(p({}), 'ingredient_panel', { kind: 'ingredients_panel' }), false)
  check('panel shot on a partial list earns',
    photoEarnsCredit(p({ ingredientDisclosureStatus: 'partial' }), 'ingredient_panel',
      { kind: 'ingredients_panel' }),
    true)

  // ---- the retake gate (r45b). THE HOLE THIS CLOSES:
  check('re-shooting the same useless crop earns NOTHING',
    photoEarnsCredit(p({ imageIdentity: 'partial' }), 'front_of_package_retake',
      { kind: 'package', identity: 'partial' }), false)
  check('a retake that identifies the product earns',
    photoEarnsCredit(p({ imageIdentity: 'partial' }), 'front_of_package_retake',
      { kind: 'package', identity: 'identifies' }), true)
  check('a FIRST shot that identifies nothing earns nothing either',
    photoEarnsCredit(p(none), 'front_of_package', { kind: 'package', identity: 'none' }), false)
  check('an unjudged identity never earns credit',
    photoEarnsCredit(p(none), 'front_of_package', { kind: 'package' }), false)
  check('claiming the other front shot type does not dodge the gate',
    photoEarnsCredit(p({ imageIdentity: 'partial' }), 'front_of_package',
      { kind: 'package', identity: 'identifies' }), false)
  check('a panel shot is not gated on identity',
    photoEarnsCredit(p({ ingredientDisclosureStatus: 'partial' }), 'ingredient_panel',
      { kind: 'ingredients_panel', identity: null }), true)

  log(`contributionQueue selftest: ${pass}/${total} pass`)
  return pass === total
}
