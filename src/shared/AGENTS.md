# AGENTS.md — shared

> This workspace also lives inside a private monorepo (the iOS app, the landing, the deploy tree). Paths such as `src/mobile/…`, `src/landing/…`, `product/…`, `docs/…`, `scripts/…`, `deploy/…`, and `#NNN` issue references point there. `src/frontend/…` and `src/shared/app/…` are in this repository. The rules they support hold here regardless.

The contract both sides implement. Root `AGENTS.md` covers the repo; this covers this workspace.

**It may not import from `backend` or `src/mobile`.** A dependency in either direction makes it
a third implementation instead of the agreement between two.

## What lives here, and why it is here rather than on one side

| file | it is here because |
|---|---|
| `contract.ts` | routes, request/response types, the refusal→status map. Change an endpoint and both sides break together, which is the point. |
| `types.ts` | `Profile`, `MealAnalysis`, `MealRecord`, the verdict vocabulary. |
| `targets.ts` | the calorie target and **the floor**. Read its header before touching any of it. |
| `dates.ts` | calendar maths in a named zone. The phone aggregates health into days, so both sides compute dates. |
| `health.ts` | `HEALTH_FIELDS` + `aggregateDays`. Day attribution is tested with no simulator. |
| `trend.ts` | a daily series by day/week/month/year, and Pearson between two of them. Every number on a health chart. |
| `onboarding.ts`, `onboarding-chat.ts` | the question set and the branch logic. |
| `lang.ts` | `Localized<T>`, `t(lang)`, `LANGS_READY`, the two number formatters, and `localizedGaps`. |
| `onboarding-content.ts`, `onboarding-chat-copy.ts`, `chat-copy.ts`, `health-copy.ts`, `verdicts.ts` | the WORDS, keyed by language. The rules stay in the file beside each. |
| `perf.ts` | `PERF_SCREENS` and every screen's budget. |
| `personal-road.ts`, `personal-road-copy.ts` | the screen after payment: which answers become stops, the road's weights and dates, and its words. |
| `entitlement.ts`, `chat.ts`, `thread.ts`, `projection.ts`, `claims.ts`, `notifications.ts` | same rule: one definition, two consumers. |
| `outbox.ts` | the turns a client could not send (#708): the order, the holds, and what is retried under the same id. The phone and the browser persist it; this decides it. |
| `ui/chat.ts`, `ticks.ts` | the chat's values (ported from the approved design; `chatCssVars` emits them under the design's own names) and the one table of a message's ticks. |
| `palette.ts`, `design.ts`, `assets/fonts/` | the Register P design tokens (#78): both palettes and the macro tones, the type ramp, radii, spacing, the motion vocabulary and its generated CSS, and the one typeface's files. `fontFaces()`/`motionCss()` emit the CSS so no surface retypes a value. |

Everything is exported through `index.ts` (`export *`), so a new export needs no wiring — except a surface-scoped module whose whole point is to stay out of the shared import graph. `ui/paywall-typography.ts` is that exception (#4445): import it as `@eait/shared/ui/paywall-typography`, never re-export it from `index.ts` or `design.ts`, so a Paywall A type edit cannot fan out to every screen through the design tokens. `meal-portions-edit.ts` is the same shape for the meal surface's client-side edit session (#4531): import it as `@eait/shared/meal-portions-edit`, never re-export it from `index.ts`, so a stepper-session edit cannot fan out to every web capture through the barrel.

## Invariants a reviewer should check first

- **A limit the server enforces is SENT, never compiled into both sides.** `Limits` is the carrier
  and `configDefaults()` the source. A constant here that also exists as a server bound is two
  numbers that will eventually disagree — and the user meets that as a refusal after they have
  already acted. `MAX_UPLOAD_BYTES`, `MAX_PHOTOS_PER_MEAL` and `DIARY_WINDOW_DAYS` are FALLBACKS for
  a client with no profile yet; the server is the authority.
- **A bound means exactly what its comment says it bounds.** `DIARY_WINDOW_DAYS` bounds
  `/v1/diary/week` — which days can be MARKED. It does not bound `/v1/diary/day`, which answers for
  any date. Using it to gate anything else is how the date picker came to refuse days the server
  would happily return.
- **`signsIn` says which providers put somebody INTO an account**, and it lives here because both
  sides of the identity graph read it: the store's deletion rule and the engine's merge rule.
  `telegram` is a transport and answers false. A rule that counts identity rows instead asks a
  question about storage rather than about access.
- **Verdicts are computed, never accepted** — not from the model, not from the client.
  `AnalyzedMeal` is `MealAnalysis` minus `verdicts` and the gap must never be closed with a cast.
- **Dates are computed in the account's zone, never UTC** (`ProfileResponse.timezone`). Shift a
  stored `YYYY-MM-DD` with `dateMinus` — calendar subtraction, DST-safe. Never subtract fixed 24-hour spans and re-derive: that is off by one across a DST transition near
  midnight, twice a year, never reproducibly.
- **`YYYY-MM-DD` and `YYYY-MM` compare correctly as strings.** That is deliberate and is why
  ordering, windows and month arithmetic use plain `<`/`>` rather than parsing.
- **The calorie floor is unconditional.** Share cap first, floor second. Any new code path that
  produces a kcal target goes through `explainTargets`.
- **Copy is `Localized<T>`; a rule is not.** A table holds the WORDING of each branch and the code
  beside it holds which branch a case takes. `eveningPrescription` picks the lever, `checkNumber`
  decides what is a valid age, `correlationWords` owns the 0.5 that separates weak from moderate —
  a translator moving any of those would be moving a rule. This is also what makes a translation
  reviewable: a table diffs as prose.
- **A sentence is a WHOLE template, never fragments joined by code.** `"{left} of your {plan} left
  today"` and not `` `${rest} left today` `` with `rest` built elsewhere. The old thread built
  "930 of your 1,450" in TypeScript and handed it over as one parameter, which is an English
  genitive compiled into the code and unreachable by any translation.

## Localization (#358)

**The product renders every language in `LANGS_READY`.** The target is every base language the App Store
listing carries; Hebrew and Urdu wait for the RTL ruling. `LANGS`
(`types.ts`) is what the server stores and the model answers in — it is `LANGS_READY` PLUS `ar`,
accepted since #3310 so an Arabic-speaking profile's coach answers in Arabic. `LANGS_READY`
(`lang.ts`) is the smaller, honest claim — what the app can render ITSELF end to end — and it is
what a picker offers; `ar` is not in it (its copy falls back to `en`, and RTL is #358). The two
names differ because they mean different things: `PATCH /v1/profile`
accepts any `LANGS` code, because a phone in a language the browser pages have no words in still
gets its meal names in that language.

- **Never a literal «macros» in a language where people do not say it.** For protein, carbs and fat
  write what people there say: the three words, or the everyday abbreviation (БЖУ, PFC, 탄단지).
  Gym and tracker slang is not everyday speech, and a textbook word for «macronutrient» is not
  either. A heading says what happened, not «your first macros» word for word.
  `src/scripts/macros-word.test.ts` pins the lines this was fixed on; a language is added there when
  its line changes.
- **COPY IS MOVING INTO LINGUI CATALOGS (`src/shared/locales/*/messages.po`), TABLE BY TABLE.**
  A migrated string is `i18n._("<id>", values, { message: "<the English>" })` with a LITERAL id —
  `lingui extract` reads the source, so a computed id never reaches a translator and the only
  symptom is an English word on a card. Migrated so far: `verdicts.ts`,
  `telegram/copy.ts`, `chat-copy.ts` (`THREAD_COPY` and `STREAM_COPY`).
  - **The two ADMIN-EDITABLE tables do not move: `notifications.ts` and `onboarding-content.ts`.**
    `{eaten}` is this product's placeholder syntax and it is also ICU's, so running a template
    through Lingui consumes the placeholders rather than preserving them — and `fillNotification`
    has to fill a stored string identically to a compiled-in one, which would mean two
    substitution engines behind one sentence, with the admin's copy winning. A test in
    `notifications.i18n.test.ts` executes that collision rather than asserting it in prose.
  - **A guard that walked the tables must follow the copy.** `genderedRussian` and the claims gate
    read `import * as everything`; a table that moves walks out of both and nothing fails.
    `catalogText(lang)` (`i18n.ts`) is what they sweep instead, in `src/shared/copy.i18n.test.ts`
    and there only — there is ONE catalog and both workspaces' words are in it, so a second
    sweep from `backend` would read the same strings twice. Each workspace's table registry
    shrinks by one per migrated table.
  - **`i18n:check` RUNS `lingui extract` BEFORE `compile --strict`, and that is the half
    `--strict` cannot do.** `--strict` proves every id IN the catalogs is translated. It says
    nothing about an id in the SOURCE that never reached them, and `i18n._` falls back to the
    `message:` descriptor — which is the English. Renaming one id without extracting left
    `i18n:check`, the typecheck and all 1,899 tests green while that sentence shipped English
    in every language; measured, not assumed. `localizedGaps` failed by name on exactly this
    and a catalog has no equivalent, so the extractor is the check. Extract first and the
    `git diff --exit-code` already there turns an unextracted string into a red build.
- **A new string goes in the `*-copy.ts` beside the module that reads it**, as a key on that
  module's one `Localized` table, in every language of `LANGS_READY`. In a table that is not yet migrated,
  that is the whole rule: no `.json` bundle and no extraction step (`lang.ts`'s header says why).
  In a migrated table (the list in the Lingui bullet above), a new string follows the Lingui rule
  there: a literal id, then `lingui extract`.
- **`localizedGaps` is what keeps `LANGS_READY` honest.** One test per workspace
  (`copy.i18n.test.ts`) hands it `import * as everything` and fails by name — "CHAT_COPY has no vi
  (Tiếng Việt)" — when a table is missing a language the list claims. A table nothing EXPORTS is a
  table it cannot see, which is the one way a language can be lost quietly; export it.
- **Fallback happens at the KEY, never at the screen.** `en` is required by `Localized<T>`, so
  `t(lang)` cannot return undefined. One untranslated button is a wart; a screen that throws is a
  process abort in a Release build.
- **THE UNIT SYSTEM IS NOT THE LANGUAGE.** `de` is metric, `en` is not automatically imperial, and
  nothing in a copy table may reach `targets.ts`. `Intl.NumberFormat` is asked for a decimal, never
  for a measurement — `LANG_TAG` moves a separator and cannot move a kilogram.
- **A unit SYMBOL beside a figure is `UNIT_KCAL`; a unit symbol on an axis is not.** Every sentence
  carries its own unit word in its template; the four places that CONCATENATE one onto a figure
  (the plan card, the diary headline, a Telegram meal line) read `UNIT_KCAL`, because a Russian plan
  card read "1 500 kcal" with "Порог — 1500 ккал." two lines under it. That table is a SPELLING and
  not a unit: the same quantity in every language, which is the `LANG_LABEL` situation and not the
  imperial one. `HEALTH_FIELDS.unit` stays SI and this does not license changing it.
- **Numbers and dates are `Intl`.** `numbers(lang)` keeps a tenth (a weight somebody typed);
  `wholeNumbers(lang)` rounds (a kcal from a photo, where a decimal claims a precision the analyzer
  does not have). `monthYear` is `Intl.DateTimeFormat` — CLDR's forms are not all "<month> <year>",
  and a table of ours got Spanish, Russian and Vietnamese wrong at once before it was deleted.
- **A TABLE THAT IS NOT `Localized<T>` IS INVISIBLE TO EVERY CHECK HERE.** `localizedGaps` detects
  a table by SHAPE, so English literals in an ordinary record are not a gap — they are not a table.
  The rule: words live in a `Localized<T>` table such as `HEALTH_COPY`, formatters are built from
  `LANG_TAG[lang]`, and `trendPeriods(lang)`, `trendBuckets(…, lang)` and `trendSummary(…, lang)` take
  the language. A function with no `lang` parameter cannot be found by making `lang` required. When
  you add a surface, ask whether its words are in a `Localized<T>`; if they are not, no test here
  is watching them.
- **A sentence is a TEMPLATE, never fragments joined by code** (§ Invariants a reviewer should check first). For `trendSummary` the sentence is the
  chart read aloud, so word order matters most there. It is one string per language with named placeholders. The same rule caught Russian's `по`,
  which governs the dative plural: `HealthCopy.periods[p].per` exists beside `noun` because one
  field cannot be both `неделя` and `неделям`.
- **A test refuses to let the Russian decide who the reader is.** Russian past tense agrees with
  the speaker's gender and has NO neutral form, so `Что ты ел?` greets every woman using this app
  as a man — and it shipped on the chat composer's placeholder, in three surfaces at once. Nothing
  about the string is wrong to a reviewer reading it: it is correct, idiomatic and complete, and
  English has no construction that behaves this way, so reviewing the English source could not
  catch it either. `genderedRussian` (`lang.ts`) walks every string in the graph — it needs no
  language bucket, because nothing but Russian has Cyrillic in it — and the three `copy.i18n`
  tests fail naming the key. Fifteen sentences, four of them in `fr`/`it`/`es`/`ru` where the
  adjective in "you're not alone" picks a gender too; those were rephrased around the situation
  rather than the person, which is the move that works in every language.

- **A COUNTRY'S NAME IS CLDR'S, NOT COPY.** `COUNTRY_CODES` is the complete ISO 3166-1 alpha-2
  list. Each country in each language would be a string of its own, so the labels are not content.
  - Source: `countryLabel` reads `COUNTRY_NAMES`, generated from `Intl.DisplayNames` at build time
    (`bun src/scripts/country-names.ts`). Hermes has no `Intl.DisplayNames`. `country-names.test.ts`
    fails on a missing language or country. The snapshot is one host's ICU, so there is deliberately
    no equality-with-runtime test.
  - `country-names.ts` deliberately overrides the host ICU for `cn`, `us`, `id` and `mx` where it would rename established shipped names.
  - Search: `countrySearchNames` is the local plus the English name.
  - Sort: `countryOptions` sorts with `Intl.Collator`, because Austria files under Ö in German and
    А in Russian.
  - `other` is the ONE option still written by hand. It is a sentinel, not a region, and "Somewhere
    else" is the product's voice.
  - `optionLabelIsData` is the single predicate the validator, the admin editor and the renderer
    all follow. None of them can disagree about which labels an admin owns.
  - The list is complete; if ISO itself changes, the change is one code in one array plus regenerating the names.
  - The PROMPT gets the name, never the code: `it`, `at`, `id` and `ca` read as an English pronoun,
    a preposition, a column and an abbreviation inside the line that decides which brands the
    analyzer expects on the plate.
- **`LANG_LABEL` is never translated.** A list of languages written in the language the reader is
  trying to leave is the one list they cannot read. It is also what the LLM prompt names the reply
  language with (`languageLine`), because a language's own name is the same string wherever it is
  read.
- **The largest text surface is in no table.** Meal names, the coach's answers and the
  follow-up chips are written by the model per turn. `languageLine` in `llm/prompt.ts` is the whole
  of what steers them, and it reaches every prompt that produces words a user reads.
- **A `Localized` table proves a language is PRESENT, never that it is complete.** `localizedGaps`
  stops at the table — `lang.ts` says so — so everything one level inside it is a test's job. That
  is where the remaining holes live: `HEALTH_COPY.labels` spreads the English underneath every
  language, so a new metric is present in every language and correct in one (`health-copy.test.ts`
  asserts the non-English labels DIFFER, with the genuine coincidences pinned as `lang.key` pairs);
  and the four `Record<…>` copy maps are keyed by their id union rather than by `string`, so the
  compiler names the language that forgets one instead of a `!` throwing inside a chat bubble.
- **The claims gate (`claims.ts`) reads every language for four families, and English only for the
  rest.** `?lang=` makes English-only patterns insufficient: `onboarding_content` and
  `notification_copy` are typed by an admin, stored per host, and outlive the binary — and one of
  them is a push notification, which arrives unasked on a lock screen with no review and no
  recall. `validateNotificationCopy` accepted *Garantierter Gewichtsverlust*.
  - COVERED IN EVERY LANGUAGE: `guarantee`, `weight-promise`, `lowers-marker`, `detox`.
  - STILL ENGLISH-ONLY: `disease-verb`, `treats-disease`, `disease-term`, `burns-fat`,
    `exclusivity`, `superiority`, `retired-no-email`, and the opt-in billing set —
    `unqualified-free`, `billing-promise`, `competitor`, `free-meals`, `price` — which only a
    surface that names them in `only` runs (onboarding's save gate does; the landing and
    notifications write "free trial" honestly, so they must never fire there). Two of the
    English-only rules are German-shaped risks with no
    German pattern — `disease-verb` is the sharpest HWG exposure there is, and `exclusivity` is
    the *Alleinstellungsbehauptung* the file's own comment cites §5 UWG for. They are out because
    each needs a native reading to write narrowly, and a guessed pattern is the kind that fires on
    ordinary prose and gets the linter switched off.
  - NO LANGUAGE IS THREADED IN. Every pattern runs over every string, exactly as `genderedRussian`
    does — `garantiert` cannot match English and `guaranteed` cannot match German, so the sets do
    not interfere, and an admin who types German into the English slot is still caught.
  - THE FALSE-POSITIVE HALF IS THE ONE THAT DECIDES THIS, and native review moved three rules.
    `guarantee` is OUTCOME-BOUND in every language, not just Vietnamese: the bare stem is the
    consumer-law noun a paid iOS app has to write (*Garantie légale de conformité*) and it is also
    this product's own voice (*Rien n'est garanti ici — ce sont des estimations*). Both were
    refused by the first draft, which is the sentence that gets a linter switched off. `lowers-
    marker` is decided by the MARKER and never the verb — Spanish `baja` is also an instruction,
    `tensión` is also stress, `pressione` is ordinary pressure and Russian `сахар` is the food, so
    the qualified form is required where English disambiguates itself. And `weight-promise` stops
    short of the PROGRESSIVE: `Estás adelgazando` describes, `adelgazar` promises, and that line is
    the best either Romance language offers.
  - `CHAT_COPY` AND `onboarding-chat-copy.ts` ARE NOT SWEPT, deliberately. The full set goes red on
    ten legitimate lines there — `Giảm cân` and `Похудеть` are the goal BUTTON, and neither
    language has a neutral/promissory split for it. They sit exactly where English's `lose weight`
    does, which is what `ONBOARDING_CLAIM_RULES` exists for; they are also code, reviewed in a PR
    rather than typed by an admin. Adding them would force the patterns to be narrowed until they
    stopped catching a marketer.
  - `\w` AND `\b` ARE ASCII IN JAVASCRIPT. `\bгарантия` and `сниж\w*` both silently match
    nothing. Cyrillic patterns use lookarounds and `[а-яё]`, which is the same trap
    `genderedRussian` fell into first.
- **THE iOS CLIENT RENDERS FROM THESE TABLES TOO, and that is why they are here rather than in the
  backend.** `src/mobile` is not in this repo and imports `@eait/shared` from the parent monorepo,
  so a table in `backend/` is a table the phone cannot read. **No "and the rest" below** — a client
  author cannot migrate against that, and the list is the deliverable.
  `ios-list.test.ts` fails when a name in these paragraphs is not an export.

  *Onboarding:* `onboardingContentFor` / `usableContentFor`, `askLines`, `askPlaceholder` (the one
  with NO language — it reads `content` only), `answerLabel`, `IDLE_PLACEHOLDER`, `UNDER_AGE_CARD`,
  `UNDER_AGE_LINES`, `AMBIGUOUS_AGE`, `belowHealthyCard`, `checkDirection`, `switchedLine`,
  `capNote`, `projectionLine`, `reconcileGoalEdit`, `checkNumber`.

  *Onboarding's option chips:* `screenOptionValues(screenId, lang)` for the VALUES and
  `content.options[value]?.label ?? optionLabel(screenId, value, lang)` for the label. Not
  `SCREEN_OPTIONS` and not the content alone — the country list is sorted by the reader's own
  alphabet and its names come from CLDR, so a client that indexes the constant renders the
  countries in code order and a client that trusts the content renders a blank per country.
  **AND NOT `ChatPrompt.options`, which the country prompt no longer carries.** It held a fourth
  copy of the list, `optionsFor` read it first, and growing `COUNTRY_CODES` changed nothing on
  either surface until it went — typecheck green, every unit test passing, three countries still
  on the page. A client that falls back to `prompt.options ?? []` renders an empty screen.

  *Chat:* `threadCopyFor` (incl. `coach.name`), `scriptedLine`, `capVerdictLines`,
  `startersFor`, `speakerOf`, `oneLiveProposal`, `verdictPillLabel`,
  `pendingLine` / `pendingSteps`. The look and the ticks: `CHAT`, `chatColors`, `moveDelivery`, `tickOfQueued`,
  `tickOfLine`, `quoteText`.

  *Health:* `healthLabel`, `correlationWords`, `trendPeriods`, `trendBuckets`, `trendSummary`,
  `compareSeriesLabels`, `formatHealthValue`. **This whole surface has zero non-test consumers in
  this repo** — it is mobile-only, so there is no reference implementation here to copy from and
  the phone is the only thing that will ever exercise it.

  *Notifications:* `notificationCopyFor` + `eveningPrescription`.

  *Every figure and date:* `numbers` (keeps a tenth — a weight somebody typed), `wholeNumbers`
  (rounds — a kcal or a gram from a photo), `monthYear`, `projectionMonth`, `UNIT_KCAL` for the
  places that concatenate the unit onto a figure, and **`LANG_TAG[lang]` for any `Intl` the phone
  builds itself** — relative times, date pickers, any axis outside `trendBuckets`.

  **`trendSummary`'s `format` callback must spell its unit with `spellUnit(lang, …)`**, which is
  what `formatHealthValue(spec, value, lang)` does — pass that, not a `toFixed`. The sentence is
  the chart read aloud, so a raw `HEALTH_FIELDS.unit` puts `kg` in the middle of a Russian clause.
  The AXIS keeps the SI symbol; only the spoken sentence does not.

  **Where the language comes from, and the one place it is NOT `profile.lang`.** Normally
  `ProfileResponse.profile.lang`; the picker writes it with `PATCH /v1/profile { lang }` and offers
  `LANGS_READY` labelled by `LANG_LABEL`. For ONBOARDING it is `OnboardingContentResponse.lang` —
  `GET /v1/onboarding?lang=` resolves the query FIRST and the account second, which is why that
  field exists. Pass the response's language into `askLines` / `answerLabel` / `usableContentFor`,
  or a client that asked `?lang=it` on a `de` account renders Italian questions with German cards.
  Nothing in the types couples them.

  **`POST /v1/auth/apple` and `/google` MUST SEND `locale`**, exactly as `/v1/auth/device` does. It
  is optional on the wire and read ONLY when the sign-in creates the account, so a fresh install
  that signs in before minting a device session and omits it gets `en` written at creation and
  nothing ever revisits it. No compiler catches an omitted optional field.
- **`lang` IS REQUIRED ON EVERY ONE OF THEM, and that is deliberately a breaking change.** `t()`
  falls back at the KEY, which is the wart this design accepts; a defaulted PARAMETER falls back at
  the SCREEN, and it does it where nothing can see — the call site that forgot it compiles, every
  test passes, and the screen is English. Removing the defaults made the compiler name three live
  ones no gate here could reach: `oneLiveProposal` in `chat-core.ts` (two call sites, one of them
  wrong, so every non-English reader saw "dropped" in English), `projectionMonth` in `coach.ts` (an
  English month handed to a model told to answer in Russian), and `scriptedLine` in `meals.ts`. So a
  `src/mobile` call site that has no language is a BUILD ERROR rather than a screen somebody
  eventually notices. Where the optional argument sat in front of the required one — `scriptedLine`,
  `checkNumber` — the order was swapped, because reaching the language must never cost a caller an
  argument it has no opinion about.
- **The phone's two LOCAL notifications must read `notificationCopyFor(lang)`, not the default.**
  `reminderPlan` says WHICH reminders to schedule and the words come from the table; scheduling
  them off `DEFAULT_NOTIFICATION_COPY` is an English lock screen on an account that asked for
  Italian, and nothing on the server would ever see it.
- **`Intl` must be real on the device — and exactly three constructors of it are.** Hermes ships
  `Collator`, `DateTimeFormat` and `NumberFormat`, nothing else: `new Intl.PluralRules`,
  `ListFormat`, `DisplayNames`, `RelativeTimeFormat` or `Segmenter` is `undefined` used as a
  constructor — a process abort on the phone that compiles, typechecks and passes every test on
  Node or bun, where ICU is full. The guarded helpers own the fallbacks — `countText` and
  `listConjunction` here — `countryLabel` needs none, it reads the baked `COUNTRY_NAMES` — because this workspace runs on the
  phone too, `src/shared/app/*-copy.ts` included. `projection.ts`'s old twelve-month table was written against
  a build that answered a numeric month, which is the thing to check if a device ever does — not
  these tables.
- **Admin-editable copy is stored per language in the SAME row.** `onboarding_content` and
  `notification_copy` hold a `Localized<…>` map rather than one revision: no column, no migration,
  and a row written before #358 is read as English, which is what it was. A save in one language
  carries every other language unchanged. `usableContentFor(lang, stored)` falls back to THAT
  language's compiled-in copy, never to English.

## Testing

`bun test ./src/shared` — no database, no simulator. A rule added here gets a `.test.ts` beside it:
this is the layer where a rule can be proven cheaply, so a rule that is only exercised through the app is in the wrong place.

TDD is the repo's rule and it is enforceable here more than anywhere: write the failing test, watch
it fail, implement, watch it pass.

## Adding to this workspace

A new domain rule or type both sides need → a file here, exported from `index.ts`. If only one side
will ever use it, it does not belong here — put it in that side and keep this the agreement.

## Dates, health arithmetic, and the onboarding contract

- **`HEALTH_RETENTION_DAYS` is one number with four jobs, and they must agree.** How old a health
  row may be and still be stored, the widest trend a client may read, how far the phone's first
  sync reaches, and — through `DIARY_WINDOW_DAYS` — how far the diary's per-day totals go, because
  the health screen draws intake on the same axis as energy burned. It was three constants on two
  sides once; the year view is what made the drift visible.
- **Every number on a health chart is `src/shared/trend.ts`.** `trendBuckets` (Monday weeks,
  calendar months, every stored year), `bucketSeries` (the MEAN of the days with a reading — a
  weekly total and a monthly total do not share an axis, an average per day does — and null stays
  null, a gap and never a zero), `correlate` (Pearson over the buckets known on both sides, and no
  answer under five of them) and `correlationWords`. `src/mobile/app/health.tsx` draws; it computes nothing.
  `src/mobile/lib/components/kit/charts.tsx` is hand-drawn on `react-native-svg`, which was already a dependency,
  and takes only theme tokens: the accent for the primary series, `textMuted` for the second, and
  a caption in words saying which is which.
- **The phone aggregates health in the ACCOUNT's timezone, never the device's own.**
  `ProfileResponse.timezone` carries it, and `dates.ts` lives in `shared` for that reason. Two zones
  means a day's meals and that same day's health describe two different twenty-four-hour windows — on one screen, invisibly,
  only for people who travel.
- **A meal's date changes ONLY via re-date.** `EditMealRequest` has no `date` field, so the manual
  editor cannot reach it. `MealPatch` does, for the one sanctioned path.
- **Onboarding is plain screens, one question each, and the design is `product/design/onboarding/`**
  (ruled in `product/design/DIRECTION.md` § The onboarding flow). `copy.md` quotes every sentence
  the phone shows, in English: change both in the same change. The answers are asked one at a time
  in the arm's order, `DEFAULT_ORDER` otherwise; `diet` and `medical` are two views of the one
  `restrictions` column.
  **A question earns its place by having a reader.** Something in `src/` must read the answer back
  to the user. A question nothing reads costs the user an answer and shows nothing in return. Name
  the reader before you write the question. Today `barriers` and `situations` have one: they pick the
  on-track caption one screen later and Chat's first starters.
- **Onboarding: the WORDS are editable, the QUESTIONS are not.** `src/shared/onboarding.ts` holds
  three layers and the line between them is the whole design. STEPS are the answer keys in
  `ONBOARDING_STEPS` — fixed in code. SCREENS are how those fields are grouped and the unit the
  copy is keyed by — fixed in code, and one may be switched off only when nothing on it reaches
  `explainTargets` (today: only `country`). CONTENT is `asks` (the words posing each field,
  one entry per bubble), the option labels, the front door and the plan — fully editable in the
  backend admin. `validateOnboardingContent` enforces that boundary ON THE WRITE, so bad copy never
  reaches a phone; an admin can rewrite every question and cannot produce a target computed from a
  value nobody chose. An experiment arm may change their ORDER within `ORDER_AFTER`
  (`onboarding-order.ts`), validated on the save; it cannot add, drop or reword a question.
- **The REPLIES and the support cards are code, not copy.** `src/shared/onboarding-chat.ts` holds
  the branch logic. An admin text box in front of a health statistic is an unsubstantiated claim
  one typo away from every phone, with no gate in front of it — the thing the private monorepo's `src/landing/claims.ts`
  exists to stop in public copy — so a cited figure stays code. Two percentages in that file are
  READ from `MAX_DEFICIT_SHARE`/`MAX_SURPLUS_SHARE` rather than typed. Three rules hold over every
  reply and each has a test: speak to the branch taken, deliver a stat once, and never lean on
  structure the user cannot see.
- **Onboarding content is fetched at runtime, so both directions of drift are normal.** A shipped
  app outlives its server. The app walks `CHAT_PROMPTS`, which is compiled in, so a screen from a
  newer server is carried and never rendered; `usableContent` discards a whole revision from an
  OLDER one when any question is missing its `asks` — a question with no sentence to ask it with is
  a conversation that stops, not a degraded screen. The app renders the compiled-in default first
  and upgrades in place — onboarding must never open on a spinner. The server runs the same guard
  on the read, so the admin editor opens on something that can be saved.
- **Onboarding analytics carry no answers.** `REPORTABLE_FIELDS` is the whitelist: enumerated
  choices only — the fields in the `REPORTABLE_FIELDS` constant in `onboarding.ts`. Never a weight, a
  height, a year of birth, the medical free text, or the conversation answer. Enforced
  on the client AND again in `recordOnboardingEvents`, because a client-side promise about what it
  sends is not a control. The funnel is erased with the account, which is a real analytics cost
  accepted deliberately.
