/**
 * r44 — IS THE FRONT IMAGE ANY GOOD? The taxonomy, the prompt, and the parser.
 *
 * This is the refinement of `imageKind = 'package'`, not a replacement for it.
 * r30 already answers WHAT a photograph shows, for all 177,616 published
 * products that have one, with 0 unjudged. This asks the two questions it
 * never did, of the 175,555 it called `package`.
 *
 * ⚠️ WHY THERE ARE TWO AXES AND NOT THREE.
 * The backlog carried "front-versus-back" as the third axis from r30 onward,
 * and it was the original reason to pay for a model at all. It is already
 * answered for free:
 *
 *   SELECT ... WHERE "imageKind" = 'package'  ->  175,555 rows
 *   ALL 175,555 stored URLs match '/front[_.]'  —  every single one.
 *
 * OFF keeps front, ingredients, nutrition and packaging in separate slots and
 * this project only ever stored the front slot. So there is no back-versus-
 * front choice to make. ⚠️ BUT THE SLOT IS AN INTENT, NOT A VERIFICATION: the
 * ribeye burgers image sits in `front_en` and shows a printed steak. "Is the
 * front slot actually a usable front image" is the identity question below,
 * which is the useful phrasing anyway.
 *
 * ⚠️ WHY `package` LETS A USELESS IMAGE THROUGH, IN r30'S OWN WORDS.
 * Its prompt defines package to include "the food itself, unwrapped, plated or
 * served", and its comment records why that widening was deliberate:
 *
 *   "as you would see it on a shelf" used to be part of this definition and
 *   was removed: it excluded a photograph of the actual food, unwrapped or
 *   plated, which is if anything MORE use to a reader than a package shot.
 *
 * That is right for real food and makes a PRINTED PHOTOGRAPH OF FOOD on the
 * box satisfy it too. `package` is doing two jobs: "this is the product" and
 * "this is a picture of food". The model was obedient, not wrong — the same
 * shape as r38's `Free Range -> motto`, where the cause was the prompt.
 *
 * ⚠️ THE VOCABULARY IS DELIBERATELY DISJOINT FROM ImageKind'S.
 * No value here is 'package', 'barcode', 'other' or any other ImageKind word,
 * so the two columns can never be read for each other — r38's rule, after
 * `verifierCall` was given its own words for exactly this reason.
 */

// ---------------------------------------------------------------- axis 1

/**
 * COULD A SHOPPER TELL WHAT PRODUCT THIS IS, from this image alone?
 *
 * Not "is it pretty" and not "is it the front". The question the site needs
 * answered is whether the picture does the job of identifying the thing.
 */
export const IDENTITY_VERDICTS = [
  // You could name the product from this picture. ⚠️ A LEGIBLE PRODUCT
  // NAME IS ENOUGH ON ITS OWN — the brand does NOT have to be visible.
  'identifies',
  // ⚠️ REDEFINED 2026-11-30, AND THE OLD WORDING IS THE LESSON.
  // It read "a product name with no maker", and the model obeyed it exactly:
  // a 200-image dry run flagged 10.5% of the corpus, and of eight flagged rows
  // READ BY EYE, six were perfectly good photographs — Publix egg noodles with
  // name and net weight legible, Giant diced tomatoes, Speculoos cookie butter,
  // a Buc-ee's trail mix, a Premier Pantry stroganoff, a chocolate chip muffin.
  // Every one of them names its product; only the brand was cropped or absent.
  // At that rate the retake queue would have held ~18,400 products of which
  // roughly three quarters were fine. THIRD TIME IN THIS PROJECT THE CAUSE WAS
  // THE PROMPT (r38's `Free Range -> motto`, r30's `package` admitting printed
  // food photography, now this).
  // Now: you can tell it is a product but NOT WHAT IT IS.
  'partial',
  // The image identifies nothing: a crop of the serving-suggestion photography
  // printed on the box, a hand, a shelf, a texture.
  'none',
] as const
export type IdentityVerdict = (typeof IDENTITY_VERDICTS)[number]

// ---------------------------------------------------------------- axis 2

/**
 * AXIS 2 WAS DROPPED. THIS BLOCK IS THE RECORD, NOT A PLACEHOLDER.
 *
 * It asked, in two different wordings, whether the photograph was any good.
 * Both failed their acceptance test against scripts/photo-quality-labels.json,
 * in OPPOSITE directions, and the stop rule written before the second run said
 * not to reword a third time. Honoured 2026-11-29.
 *
 *   v1  "can the writing on the package be read?"
 *       10 of 34 sharp images called soft, budget 2. ⚠️ AND IT CALLED THE KETO
 *       CHOW PACKET AND THE OCUMARE CHOCOLATE SOFT -- THE EXACT TWO IMAGES THE
 *       LAPLACIAN GOT WRONG IN r43. A spare package has little text, so "can it
 *       be read" was answered as "there is not much here". Two unrelated
 *       instruments, ONE CONFOUND: both measured HOW MUCH LEGIBLE DETAIL IS
 *       PRESENT. The bias was never in the kernel; it was in the question.
 *
 *   v2  "is the PHOTOGRAPH in focus?", with each confound named in the prompt
 *       (flat colour fields, sparse artwork, small label on a big bottle,
 *       transparent packaging, glare).
 *       The confound WAS fixed -- both those images came back sharp and false
 *       softs fell 10 -> 3. ⚠️ AND THE CURE INVERTED THE DISEASE: it then called
 *       mild-salsa and honey-roasted-peanuts, both genuinely soft, sharp.
 *       Caught 1 of 3, down from 2.
 *
 * ⚠️ WHY THIS IS A DROP AND NOT A DEFEAT: THE KERNEL IS SIMPLY BETTER AT IT.
 * On the same 39 images, variance of a Laplacian separates the three soft rows
 * from every sharp one with room to spare:
 *
 *     worst soft  443 (mild-salsa)   |   best sharp  517 (dark-chocolate minis)
 *     a threshold in (443, 517] catches 3 OF 3 WITH 0 FALSE POSITIVES
 *
 * against the model's best of 1 of 3 with 3 false positives. r43 rejected that
 * 16.7% margin, and was right to -- FOR A DISPLAY GATE on 175,555 images. For a
 * RETAKE QUEUE, where a false positive costs a person a glance, it is fine.
 * ⚠️ A REJECTION IS ALWAYS A REJECTION *FOR A PURPOSE*, and writing "every
 * cheap kernel is rejected" unqualified nearly discarded the best blur detector
 * that was tested.
 *
 * So blur belongs to the kernel and identity belongs to the model, and this
 * file is now about identity alone.
 */

export type ImageQualityVerdict = {
  identity: IdentityVerdict
}

/**
 * What may be shown as a product's primary photograph once this pass has run.
 *
 * ⚠️ NOT WIRED TO ANY PAGE YET, AND DELIBERATELY SO. This column does not
 * exist until the acceptance test passes; r30's own schema comment is the
 * precedent — "the hand-scored pilot is evidence about one prompt and one
 * model, and nothing else". The display rule will follow the same shape as
 * imageIsShowable: unjudged must keep displaying, or the column strips every
 * photo off the site the day it lands.
 *
 * ⚠️ AND THE ACCEPTANCE RUN SETTLED WHERE THE IDENTITY CUT GOES.
 * `partial` sits on the QUEUE side, not the display side, because the deciding
 * row — the ribeye serving-suggestion crop — came back `partial` rather than
 * `none`. With `partial` counted as displayable, the pass would not fix the one
 * case it was built for. 3 of 39 rows land on the queue side, one of them a
 * false positive, which is harmless for a queue a person reads and would be
 * unacceptable for a rule that hides a photograph.
 *
 * ⚠️ SO IDENTITY IS A ROUTER, NOT A GATE (r38's lesson, verbatim: "a signal can
 * be useless as a rule and excellent as a router"). Nothing here hides a
 * photograph; `USABLE_IDENTITY` exists only to be read by the retake queue.
 */
export const USABLE_IDENTITY: readonly IdentityVerdict[] = ['identifies']

// ---------------------------------------------------------------- the prompt

/**
 * ⚠️ CHANGING THIS TEXT INVALIDATES THE HAND SCORING in
 * scripts/photo-quality-labels.json. The 39-image acceptance set is fixed and
 * deterministic, so re-run the SAME set after any edit rather than scoring a
 * fresh draw, and name a control group first — r30's procedure, which is the
 * only reason its own prompt change was reviewable.
 *
 * Two answers on two lines, each a single word from a closed list. Two lines
 * rather than a sentence because a sentence has to be parsed; two labelled
 * lines either match or fail, and failing closed is the whole design.
 */
export const QUALITY_PROMPT = `You are shown one photograph from a grocery product database. It is the image a shopper would see first for this product.

Could a shopper tell WHICH product this is, from this picture alone?

identifies - you could NAME the product from this picture: a legible product name, or packaging distinctive enough to need none. A LEGIBLE PRODUCT NAME IS ENOUGH ON ITS OWN - the brand does NOT have to be visible, and the picture does not have to be well taken
partial    - you can tell it is a product but NOT WHAT IT IS: a brand name with no product named beside it, one corner of a package, a close-up of a texture or a logo
none       - it identifies nothing at all: a close-up of the food photography printed on the box, a hand, a shelf, a blank frame

Reply with EXACTLY one line and nothing else:

identity: <identifies|partial|none>

Judge only what is in the frame. A photograph of PRINTED food photography, such as a serving suggestion on the box, identifies nothing even though it shows food appetisingly - answer none. A photograph of the real food, unwrapped or plated, identifies the product if you could name it.
Do not judge whether the photograph is well taken. A dim, soft or awkwardly cropped picture still identifies the product if you can tell what it is.
Do not explain. Do not add any other line.`

// ---------------------------------------------------------------- the parser

/**
 * ⚠️ RELAXED 2026-12-01 TO IGNORE PROSE, AND THE REASON IS MEASURED.
 * The first bulk run produced 223 parse failures and the retry another 109, and
 * the full replies show the mechanism: the model writes ONE SENTENCE of
 * reasoning and then the answer line, and max_tokens cut it off mid-sentence.
 * Three replies prove the answer was coming --
 *     "...legibly on the label.\n\nidentity: identifies"
 *     "...which names the product.\n\nidentity: identif"   <- cut
 * -- so the old rule DISCARDED VERDICTS THE MODEL HAD ACTUALLY GIVEN.
 *
 * ⚠️ THIS REVERSES A DELIBERATE DECISION, so the reasoning matters:
 * failing closed exists so that nothing is ever stored that the model did not
 * say. An explicit, unambiguous `identity: <value>` line IS what it said; the
 * sentence around it is commentary, not ambiguity. What stays fatal is
 * everything that could mean a DIFFERENT question was answered: no identity
 * line, two of them, an unrecognised value, or any other axis.
 *
 * STRICT PARSING, FAILING CLOSED.
 *
 * Returns null on anything that is not exactly two recognised labels. Never
 * coerced to the nearest word and never defaulted — r30's rule, whose comment
 * says why: a default is indistinguishable from a real judgement once it is in
 * the column, and the default value would be the one that hides a photograph.
 *
 * Order-independent and tolerant of case, surrounding whitespace, a leading
 * bullet and a trailing full stop, because those are formatting, not meaning.
 * It is NOT tolerant of a missing axis, an unknown word, or a duplicate axis.
 */
export function parseQuality(reply: string): ImageQualityVerdict | null {
  let identity: IdentityVerdict | undefined
  let sawForeignAxis = false

  for (const rawLine of reply.split(/\r?\n/)) {
    const line = rawLine.trim().replace(/^[-*\s]+/, '')
    if (!line) continue

    // An AXIS LINE is the whole line: one word, a colon, one word. Anything
    // else is prose, and prose is ignored -- see the note below.
    const m = /^([a-z]+)\s*:\s*([a-z_]+)\s*[.]?$/i.exec(line)
    if (!m) continue

    const axis = m[1].toLowerCase()
    const value = m[2].toLowerCase()

    if (axis === 'identity') {
      if (identity !== undefined) return null // said twice
      if (!(IDENTITY_VERDICTS as readonly string[]).includes(value)) return null
      identity = value as IdentityVerdict
    } else {
      // """ + W + """ A FOREIGN AXIS IS STILL FATAL. 'focus' or 'legibility' means an
      // older prompt is being sent from somewhere, and keeping the identity
      // half would hide that.
      sawForeignAxis = true
    }
  }

  if (sawForeignAxis) return null

  // ⚠️ FALLBACK, AND IT ONLY RUNS WHEN THE STRICT PATH FOUND NOTHING.
  // The relaxation above handled a sentence on its OWN line and still missed
  // the model putting the answer at the END of the sentence:
  //     ...which is a product name. identity: identifies
  // That is one row in 175,555 today, but it is a shape that will recur every
  // time this runs on a newly contributed photograph, and leaving a plainly
  // stated answer unparsed is the same mistake as before in a new place.
  //
  // Narrow on purpose: the value must still be one of the three, it must still
  // sit at the END of a line, and exactly one line may carry it. A foreign
  // axis anywhere is still fatal, because that check ran first.
  if (identity === undefined) {
    // ⚠️ UNIQUENESS IS THE GUARD, NOT POSITION. The first version anchored
    // the match to end-of-line, and a selftest caught what that misses: a line
    // reading "Could be identity: partial or identity: identifies" has exactly
    // one match AT THE END, so it would have been resolved to `identifies`
    // while plainly saying the model could not decide. Counting every mention
    // and demanding exactly one rejects that, and the test now asserts it.
    const mentions = [...reply.matchAll(/\bidentity\s*:\s*(identifies|partial|none)\b/gi)]
    if (mentions.length === 1) identity = mentions[0][1].toLowerCase() as IdentityVerdict
  }

  if (identity === undefined) return null
  return { identity }
}

// ------------------------------------------------- expected values from labels

type LabelRow = {
  blur: string
  framing: string
  shows: string
  note?: string
}

/**
 * THE GROUND TRUTH, DERIVED IN CODE RATHER THAN TYPED OUT.
 *
 * The hand labels in scripts/photo-quality-labels.json record blur, framing
 * and what-the-image-shows as separate axes. The expected verdict for this
 * pass is a function of those, written here once so the acceptance test cannot
 * quietly disagree with the labels it claims to score against.
 *
 * ⚠️ A SECOND NORMALISER HERE WOULD DRIFT FROM THE FIRST and every comparison
 * would miss silently, which has cost this project a false clean run twice
 * (r30, r33). This is the only place the mapping exists.
 */
export function expectedIdentity(l: LabelRow): IdentityVerdict {
  if (l.shows === 'not-product') return 'none'
  // ⚠️ `tight-crop -> partial` WAS REMOVED WITH THE REDEFINITION.
  // A crop tight enough to lose the brand still NAMES its product, and the two
  // tight crops in the labelled set prove it: premium-italian-bread reads
  // "Premium Italian Bread" and ready-to-use-espresso reads "Ready to Use
  // Espresso". Run 3 counted the model's `identifies` on the espresso as a
  // DISAGREEMENT -- the model was right and this mapping was wrong.
  //
  // ⚠️ CHANGING GROUND TRUTH IS ONLY LEGITIMATE BECAUSE THE DEFINITION
  // CHANGED DELIBERATELY, never to make a score move. The hand observations it
  // derives from -- blur, framing, shows -- are untouched; only this mapping is.
  //
  // ⚠️ AND THE COST, STATED: no row in the 39 now expects `partial`, so
  // THE ACCEPTANCE TEST CANNOT VALIDATE THAT CLASS AT ALL. Reading the images
  // the run flags (--save-flagged) is the permanent gate for `partial`, not a
  // one-off check. 39 hand labels can score a verdict against known answers;
  // they cannot validate a category DEFINITION against the corpus.
  return 'identifies'
}

/** True when the labels say some text cannot be made out. */
export function expectedSoft(l: LabelRow): boolean {
  return l.blur === 'soft' || l.blur === 'blurred'
}

/** A label the hand pass marked as a judgement call, scored separately. */
export function isBorderline(l: LabelRow): boolean {
  return /BORDERLINE/.test(l.note ?? '')
}

// ---------------------------------------------------------------- selftest

function selftest(): void {
  let pass = 0
  let fail = 0
  const check = (name: string, ok: boolean, detail = '') => {
    if (ok) { pass++; console.log(`  ok   ${name}`) }
    else { fail++; console.log(`  FAIL ${name} ${detail}`) }
  }

  console.log('--- imageQuality selftest ---')

  // Happy path and the formatting tolerances.
  check('parses the exact form',
    JSON.stringify(parseQuality('identity: identifies')) === '{"identity":"identifies"}')
  check('tolerates case, bullets, trailing stop, blank lines',
    JSON.stringify(parseQuality('\n- Identity: Partial.\n\n')) === '{"identity":"partial"}')
  check('parses none', JSON.stringify(parseQuality('identity: none')) === '{"identity":"none"}')

  // ⚠️ EVERY FAILURE MODE RETURNS NULL. These are the replies that would
  // otherwise become a stored judgement nobody made.
  check('unknown value is a failure', parseQuality('identity: package') === null)
  check('an unasked axis is a failure', parseQuality(
    'identity: identifies\nconfidence: high') === null)
  check('a duplicated axis is a failure', parseQuality(
    'identity: identifies\nidentity: none') === null)
  check('prose is a failure', parseQuality(
    'This image clearly identifies the product.') === null)
  check('empty is a failure', parseQuality('') === null)
  // ⚠️ THIS ASSERTION WAS REVERSED 2026-12-01. It read "a preamble line
  // is a failure", and that rule threw away answers the model had given after a
  // sentence of reasoning -- 332 rows across two runs. Prose is now ignored.
  check('a sentence before the answer no longer discards it',
    JSON.stringify(parseQuality(
      'The label reads "Premium Walnuts" legibly, so a shopper could name it.\n\nidentity: identifies',
    )) === '{"identity":"identifies"}')
  check('prose with a colon in it is still just prose', JSON.stringify(parseQuality(
    'Product name partially legible: "Spicy Ketchup with Chili..."\nidentity: partial',
  )) === '{"identity":"partial"}')
  check('prose with NO answer line is still a failure', parseQuality(
    'The label reads "Premium Walnuts" legibly, so a shopper could name it.') === null)
  check('a truncated answer line is still a failure', parseQuality(
    'The bottle shows EGG NOG legibly.\n\nidentity: identif') === null)
  // ⚠️ THE TRAILING-ANSWER SHAPE, which cost one row before it was handled.
  check('an answer at the end of a sentence is found', JSON.stringify(parseQuality(
    'The image shows "SHREDDED WHEAT" at the top, which is a product name. identity: identifies',
  )) === '{"identity":"identifies"}')
  check('a trailing answer with an invalid value is still a failure', parseQuality(
    'The label is hard to read. identity: unclear') === null)
  check('two trailing answers are ambiguous, so a failure', parseQuality(
    'Could be identity: partial or identity: identifies') === null)
  check('a foreign axis still wins over a trailing answer', parseQuality(
    'focus: sharp\nso the label reads fine. identity: identifies') === null)
  check('a bare value with no axis is a failure', parseQuality('identifies') === null)

  // ⚠️ BOTH DROPPED AXES MUST BE REJECTED, NOT IGNORED. A reply carrying
  // 'focus' or 'legibility' means an older prompt is being sent from somewhere,
  // and silently keeping the identity half would hide that.
  check('a v1 legibility line is a failure', parseQuality(
    'identity: identifies\nlegibility: clear') === null)
  check('a v2 focus line is a failure', parseQuality(
    'identity: identifies\nfocus: sharp') === null)

  // ⚠️ NO ImageKind WORD MAY BE A VALID VALUE HERE, or a verdict from one
  // column could be read as the other.
  const imageKindWords = ['package', 'nutrition_panel', 'ingredients_panel', 'barcode', 'other', 'unreadable']
  const overlap = imageKindWords.filter((w) => (IDENTITY_VERDICTS as readonly string[]).includes(w))
  check('the vocabulary is disjoint from ImageKind', overlap.length === 0, overlap.join(','))

  // The label mapping.
  check('not-product maps to none',
    expectedIdentity({ blur: 'sharp', framing: 'tight-crop', shows: 'not-product' }) === 'none')
  // ⚠️ ASSERTS THE REDEFINITION, and would have failed before it.
  check('a tight crop that still names its product identifies it',
    expectedIdentity({ blur: 'sharp', framing: 'tight-crop', shows: 'panel' }) === 'identifies')
  check('a tight crop of something that is not the product is still none',
    expectedIdentity({ blur: 'sharp', framing: 'tight-crop', shows: 'not-product' }) === 'none')
  check('the prompt says a product name alone is enough',
    /LEGIBLE PRODUCT NAME IS ENOUGH ON ITS OWN/.test(QUALITY_PROMPT))
  check('the prompt no longer requires a maker for identifies',
    !/product name with no maker/.test(QUALITY_PROMPT))
  check('an ordinary front maps to identifies',
    expectedIdentity({ blur: 'sharp', framing: 'clean', shows: 'front' }) === 'identifies')
  check('a cluttered front still identifies',
    expectedIdentity({ blur: 'sharp', framing: 'cluttered', shows: 'front' }) === 'identifies')
  // ⚠️ AND A SOFT PHOTOGRAPH STILL IDENTIFIES ITS PRODUCT. Blur belongs to the
  // kernel now, and it must not leak back into this axis.
  check('a soft photograph still identifies',
    expectedIdentity({ blur: 'blurred', framing: 'clean', shows: 'front' }) === 'identifies')

  // Ground truth for the Laplacian floor, which is where blur went.
  check('blurred counts as soft',
    expectedSoft({ blur: 'blurred', framing: 'clean', shows: 'front' }))
  check('sharp does not count as soft',
    !expectedSoft({ blur: 'sharp', framing: 'clean', shows: 'front' }))
  check('borderline is detected from the note',
    isBorderline({ blur: 'soft', framing: 'clean', shows: 'front', note: 'BORDERLINE. Dark bottle.' }))

  console.log(`--- ${pass} passed, ${fail} failed ---`)
  if (fail > 0) {
    console.log('')
    console.log('⚠️ A FAILING SELFTEST MAY BE CATCHING A WRONG EXPECTATION, NOT A BUG.')
    console.log('   That was true four times in r43 and twice more in r43b.')
    process.exit(1)
  }
}

// ⚠️ ENTRY-POINT GUARDED. Without the filename check this fires on IMPORT
// whenever the importing script was itself invoked with --selftest, so running
// the acceptance probe's selftest also ran this one — two suites interleaved in
// one log, and a failure here would process.exit(1) out of an unrelated run.
const invokedDirectly = /imageQuality\.ts$/.test(process.argv[1] ?? '')
if (invokedDirectly && process.argv.includes('--selftest')) selftest()
