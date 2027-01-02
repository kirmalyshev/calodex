// The HTTP surface as DATA: method, path, auth, request and response types per route.
//
// `ROUTES` names the paths and the doc comments beside them say the rest in prose. This table says
// the same in a shape a machine can read, and `src/scripts/openapi.ts` turns it and the types it names
// into `openapi.json`. Nothing here is a second source of truth: the paths come from `ROUTES` (the
// test checks each template against the function it names), and the schemas come from the types
// `shared/` already exports. What this adds is the METHOD and the wiring — which the server
// currently states only by the branch it takes in `backend/api/routes.ts`.
//
// Every `ROUTES` key appears here or in `UNDOCUMENTED` with a reason, and the test says so.

import { MEAL_CARD_BASES, MEAL_CARD_FORMATS, MEAL_CARD_NAME_FLAGS, MEAL_CARD_TEXT_MAX, REFUSAL_STATUS, ROUTES } from "./contract.ts";

export type Method = "GET" | "POST" | "PATCH" | "DELETE";

/** A JSON body: the name of an exported type. Multipart and form bodies list their fields. */
export type RequestBody =
  | { json: string }
  | { multipart: Record<string, "file[]" | "string"> }
  | { form: Record<string, string> };

/** A response body: the name of an exported type, or an inline schema for the few with no type.
 * A binary inline schema may carry `mime`; absent it is documented as `image/*`.
 */
export type ResponseBody = string | Record<string, unknown>;

export interface Endpoint {
  route: keyof typeof ROUTES;
  method: Method;
  /** OpenAPI template; `{name}` per path parameter. Checked against `ROUTES[route]` by the test. */
  path: string;
  auth: "none" | "bearer" | "optional";
  summary: string;
  request?: RequestBody;
  /** Query parameters, name → description, or a description plus the exact values the route accepts. */
  query?: Record<string, string | { description: string; enum: readonly string[] }>;
  /** Status → body. Refusals from `REFUSAL_STATUS` are added by `refuses`, not listed here. */
  responses: Record<number, ResponseBody>;
  /** Answers every kind in `REFUSAL_STATUS` as `ErrorResponse`, at its status. */
  refuses?: true;
  /** With `accept: application/x-ndjson` the answer streams; this names the type of ONE line. */
  stream?: string;
}

const ERROR = "ErrorResponse";
const SIGNED_OUT = { type: "object", properties: { signedOut: { const: true } }, required: ["signedOut"] };

export const API: readonly Endpoint[] = [
  { route: "health", method: "GET", path: "/health", auth: "none",
    summary: "Liveness. `demo` says whether the canned analyzer is serving.",
    responses: { 200: "LivenessResponse" } },

  // ── Sessions ──
  { route: "authDevice", method: "POST", path: "/v1/auth/device", auth: "none",
    summary: "Trade a client-generated device id for a bearer token. Creates the account on first sight.",
    request: { json: "AuthDeviceRequest" },
    responses: { 200: "AuthDeviceResponse", 400: ERROR, 429: ERROR } },
  { route: "authApple", method: "POST", path: "/v1/auth/apple", auth: "optional",
    summary: "Sign in with Apple. With a bearer, links the identity to the current account instead.",
    request: { json: "AuthProviderRequest" },
    responses: { 200: "AuthProviderResponse", 400: ERROR, 401: ERROR, 429: ERROR } },
  { route: "authGoogle", method: "POST", path: "/v1/auth/google", auth: "optional",
    summary: "Sign in with Google. With a bearer, links the identity to the current account instead.",
    request: { json: "AuthProviderRequest" },
    responses: { 200: "AuthProviderResponse", 400: ERROR, 401: ERROR, 429: ERROR } },
  { route: "authEmailCode", method: "POST", path: "/v1/auth/email/code", auth: "none",
    summary: "Send a six-digit sign-in code to the address. Always 204, whether or not it has an account.",
    request: { json: "AuthEmailCodeRequest" },
    responses: { 204: { type: "null" }, 400: ERROR, 429: ERROR } },
  { route: "authEmailVerify", method: "POST", path: "/v1/auth/email/verify", auth: "optional",
    summary: "Trade the six-digit code for a session. With a bearer, links the identity to the current account instead.",
    request: { json: "AuthEmailVerifyRequest" },
    responses: { 200: "AuthProviderResponse", 400: ERROR, 401: ERROR, 410: ERROR, 429: ERROR } },
  { route: "authSignOut", method: "POST", path: "/v1/auth/signout", auth: "bearer",
    summary: "Drop the caller's own token.", responses: { 200: SIGNED_OUT } },
  { route: "authSignOutEverywhere", method: "POST", path: "/v1/auth/signout/all", auth: "bearer",
    summary: "Drop every token of the caller's account, this one included.", responses: { 200: SIGNED_OUT } },
  { route: "authPair", method: "POST", path: "/v1/auth/pair", auth: "bearer",
    summary: "Mint a short-lived code that hands a browser a session on the caller's account.",
    responses: { 200: "PairCodeResponse", 429: ERROR } },
  { route: "identities", method: "GET", path: "/v1/auth/identities", auth: "bearer",
    summary: "The identities linked to this account.", responses: { 200: "IdentitiesResponse" } },
  { route: "identity", method: "DELETE", path: "/v1/auth/identities/{provider}", auth: "bearer",
    summary: "Unlink one provider. Removing the last way in erases the account; the answer says which.",
    responses: { 200: "UnlinkResponse", 404: ERROR } },
  { route: "connections", method: "GET", path: "/v1/connections", auth: "bearer",
    summary: "The AI assistants connected to this account, and the MCP address to add in one. 404 while the MCP server is switched off.",
    responses: { 200: "ConnectionsResponse", 404: ERROR } },
  { route: "connection", method: "DELETE", path: "/v1/connections/{id}", auth: "bearer",
    summary: "Disconnect one assistant. Answers what is left.",
    responses: { 200: "ConnectionsResponse", 404: ERROR } },

  // ── Profile and onboarding ──
  { route: "profile", method: "GET", path: "/v1/profile", auth: "bearer",
    summary: "The caller's profile, targets and limits.", responses: { 200: "ProfileResponse", 403: ERROR } },
  { route: "profile", method: "PATCH", path: "/v1/profile", auth: "bearer",
    summary: "Edit the profile. Targets are recomputed; a rejected field comes back as 422.",
    request: { json: "PatchProfileRequest" },
    responses: { 200: "ProfileResponse", 403: ERROR, 422: "ProfileRejected" } },
  { route: "onboarding", method: "GET", path: "/v1/onboarding", auth: "bearer",
    // READ BY THE HANDLER (`api/routes.ts`), so it belongs here: the response carries `lang` for
    // the sole purpose of answering this, and a client generated from `openapi.json` could not
    // express the ask at all while only the response half was declared.
    query: {
      lang: "A Lang code. The account's language when absent, English when unknown.",
      order: "The order capability this client can walk (`ONBOARDING_ORDER_VERSION`). Absent is 0: no experiment with an ordered arm enrolls it, and `order` is never sent.",
      verdict: "The first-verdict capability this client can render (`FIRST_VERDICT_VERSION`, ieat-app#3165). Absent is 0: no experiment whose arms carry a first verdict enrolls it, and `firstVerdict` is never sent.",
      renderer: "The template renderer this client can draw (`TEMPLATE_RENDERER_VERSION`). Absent is 0: no experiment with template screens enrolls it, and `screens` is never sent.",
      country: "A CountryCode (#4021): picks the `example` meal's row. Absent or unknown falls back to `region`, then the default row.",
    },
    summary: "The onboarding copy this server is serving.", responses: { 200: "OnboardingContentResponse" } },
  { route: "onboardingAsset", method: "GET", path: "/v1/onboarding/assets/{sha256}", auth: "none",
    summary: "One image a screen template shows. Content-addressed and immutable; bytes with their mime.",
    responses: { 200: { type: "string", format: "binary" }, 404: ERROR } },
  { route: "onboardingEvents", method: "POST", path: "/v1/onboarding/events", auth: "bearer",
    summary: "A batch of onboarding funnel events.",
    request: { json: "OnboardingEventsRequest" }, responses: { 200: "OnboardingEventsResponse" } },

  // ── Meals ──
  { route: "photo", method: "POST", path: "/v1/meals/photo", auth: "bearer",
    summary: "Log a meal from one to four photos. Charged. Streams progress with `accept: application/x-ndjson`.",
    request: { multipart: { photo: "file[]", caption: "string", label: "string", compression: "string", maxEdge: "string" } },
    responses: { 200: "PhotoResponse", 400: ERROR, 411: ERROR, 413: ERROR }, refuses: true, stream: "PhotoProgress" },
  { route: "photoQueue", method: "POST", path: "/v1/meals/photo/queue", auth: "bearer",
    summary: "Queue a photo meal: 202 once the upload is in; the analysis runs on server-side. `clientId` is required and is the job id.",
    request: { multipart: { photo: "file[]", caption: "string", label: "string", clientId: "string", capturedAt: "string", compression: "string", maxEdge: "string" } },
    responses: { 202: "PhotoQueuedResponse", 400: ERROR, 411: ERROR, 413: ERROR } },
  { route: "mealUpdateQueue", method: "POST", path: "/v1/meals/update/queue", auth: "bearer",
    summary: "Queue a change to a logged meal: an ingredient edit, a chat correction or a re-read of the photo. 202 once queued; follow it on the photo job route. `clientId` is required and is the job id.",
    request: { json: "MealUpdateRequest" },
    responses: { 202: "MealUpdateQueuedResponse", 400: ERROR, 429: ERROR } },
  { route: "photoJob", method: "GET", path: "/v1/meals/photo/queue/{id}", auth: "bearer",
    summary: "A queued photo's state. Streams a snapshot per change with `accept: application/x-ndjson`, the settled one last.",
    responses: { 200: "PhotoJob", 404: ERROR }, stream: "PhotoJob" },
  { route: "photoJob", method: "DELETE", path: "/v1/meals/photo/queue/{id}", auth: "bearer",
    summary: "Remove a queued photo: cancels a running job's meal, deletes a logged one's.",
    responses: { 200: "PhotoJob", 404: ERROR } },
  { route: "jobs", method: "GET", path: "/v1/jobs", auth: "bearer",
    summary: "Every queued job of the caller (photo, meal update, …), each the same snapshot the single-job route gives. Poll with `since`.",
    query: { state: "active (default), settled or all.", since: "ISO 8601: only jobs updated after it.", cursor: "The `cursor` of the previous page." },
    responses: { 200: "JobsResponse", 400: ERROR } },
  { route: "meal", method: "PATCH", path: "/v1/meals/{id}", auth: "bearer",
    summary: "The manual edit. Verdicts are recomputed, never accepted.",
    request: { json: "EditMealRequest" }, responses: { 200: "EditMealResponse", 400: ERROR, 409: ERROR, 429: ERROR } },
  { route: "meal", method: "DELETE", path: "/v1/meals/{id}", auth: "bearer",
    summary: "Delete the meal, its photos and cards, and the user line that carried it.",
    responses: { 200: "DeleteLineResponse", 409: ERROR, 429: ERROR } },
  { route: "mealPhoto", method: "GET", path: "/v1/meals/{id}/photos/{n}", auth: "bearer",
    summary: "One stored photo of one of the caller's meals, by position. Bytes with their mime.",
    responses: { 200: { type: "string", format: "binary" }, 404: ERROR } },
  { route: "mealCard", method: "GET", path: "/v1/meals/{id}/card", auth: "bearer",
    summary: "The server-rendered share card of one of the caller's meals, as a PNG. No verdicts, score or goal.",
    query: {
      format: { description: "required: story (1080×1920) or post (1080×1350).", enum: MEAL_CARD_FORMATS },
      basis: { description: "optional portions basis: portion (default), whole or per100g.", enum: MEAL_CARD_BASES },
      name: { description: "1 draws the dish name on the image; absent or 0 leaves it off.", enum: MEAL_CARD_NAME_FLAGS },
      frame: { description: "0 removes the viewfinder corners; absent or 1 draws them.", enum: MEAL_CARD_NAME_FLAGS },
      kcal: { description: "0 removes the kcal badge; absent or 1 draws it.", enum: MEAL_CARD_NAME_FLAGS },
      text: `optional custom headline that replaces the dish name; at most ${MEAL_CARD_TEXT_MAX} characters.`,
    },
    responses: { 200: { type: "string", format: "binary", mime: "image/png" }, 400: ERROR, 404: ERROR, 422: ERROR, 429: ERROR } },
  { route: "mealPhotos", method: "POST", path: "/v1/meals/{id}/photos", auth: "bearer",
    summary: "Another angle of a logged meal. Stored, not analyzed, not charged. `clientId` is optional: carried, the turn is answered once per key.",
    request: { multipart: { photo: "file[]", clientId: "string", compression: "string", maxEdge: "string" } },
    responses: { 200: "AttachPhotosResponse", 400: ERROR, 409: ERROR, 411: ERROR, 413: ERROR }, refuses: true },
  { route: "mealReanalyze", method: "POST", path: "/v1/meals/{id}/reanalyze", auth: "bearer",
    summary: "Run the analyzer again over the stored photos. Charged like a photo.",
    responses: { 200: "MealUpdated", 409: ERROR }, refuses: true },
  { route: "mealRedate", method: "POST", path: "/v1/meals/{id}/redate", auth: "bearer",
    summary: "Move the meal back `dayOffset` days — the menu's 'Move to yesterday' as `1`. Unbilled; the same re-date the chat intent runs.",
    request: { json: "RedateMealRequest" },
    responses: { 200: "MealRedated", 400: ERROR, 409: ERROR } },
  { route: "mealFocus", method: "POST", path: "/v1/meals/{id}/focus", auth: "bearer",
    summary: "Record the phone break taken after the meal (15, 20 or 30 minutes, held to the end or not). A second write replaces the first. Free for every user.",
    request: { json: "FocusMealRequest" },
    responses: { 200: "MealRecord", 400: ERROR, 404: ERROR } },
  { route: "savedMeals", method: "GET", path: "/v1/saved-meals", auth: "bearer",
    summary: "The caller's saved meals, newest first.", responses: { 200: "SavedMealsResponse" } },
  { route: "savedMeals", method: "POST", path: "/v1/saved-meals", auth: "bearer",
    summary: "Bookmark one of the caller's logged meals as a named composition. Idempotent per source meal; unbilled.",
    request: { json: "SaveMealRequest" }, responses: { 200: "SaveMealResponse", 400: ERROR, 409: ERROR, 429: ERROR } },
  { route: "savedMeal", method: "DELETE", path: "/v1/saved-meals/{id}", auth: "bearer",
    summary: "Remove a saved meal. Meals already logged from it are untouched.",
    responses: { 200: { type: "object", properties: { ok: { const: true } }, required: ["ok"] }, 409: ERROR } },
  { route: "savedMealLog", method: "POST", path: "/v1/saved-meals/{id}/log", auth: "bearer",
    summary: "Log a saved meal as a NEW meal `dayOffset` days back (0 = today). Verdicts are computed now, never copied. Unbilled; does not spend the free sample, but refused (402 subscription-required) once it is gone and there is no entitlement.",
    request: { json: "SavedMealLogRequest" },
    responses: { 200: "MealLogged", 400: ERROR, 409: ERROR, 429: ERROR }, refuses: true },
  { route: "pending", method: "GET", path: "/v1/meals/pending", auth: "bearer",
    summary: "The caller's live proposals, oldest first.", responses: { 200: "PendingMealsResponse" } },
  { route: "pendingConfirm", method: "POST", path: "/v1/meals/pending/{id}/confirm", auth: "bearer",
    summary: "Log a proposed meal.", responses: { 200: "ConfirmMealResult", 410: ERROR }, refuses: true },
  { route: "pendingCancel", method: "POST", path: "/v1/meals/pending/{id}/cancel", auth: "bearer",
    summary: "Drop a proposed meal.",
    responses: { 200: { type: "object", properties: { kind: { const: "cancelled" } }, required: ["kind"] }, 410: ERROR } },

  // ── The thread ──
  { route: "messages", method: "GET", path: "/v1/messages", auth: "bearer",
    summary: "The thread, newest page first.",
    query: { before: "Page before this sequence number.", limit: "Page size." },
    responses: { 200: "ChatHistoryResponse" } },
  { route: "messages", method: "POST", path: "/v1/messages", auth: "bearer",
    summary: "One turn. Charged when it reaches the model. Streams with `accept: application/x-ndjson`.",
    request: { json: "MessageRequest" },
    responses: { 200: "MessageResponse", 400: ERROR, 409: ERROR }, refuses: true, stream: "MessageResponse" },
  { route: "messagesLines", method: "POST", path: "/v1/messages/lines", auth: "bearer",
    summary: "The user's own words and Calodex's scripted lines, by id. Not charged.",
    query: {
      order: "The order capability, the SAME value sent to `GET /v1/onboarding`: an onboarding ask line is quoted in the words a client with it was shown, so a different value quotes a line the screen did not show.",
      verdict: "The first-verdict capability, the SAME value sent to `GET /v1/onboarding`, for the same reason as `order`.",
    },
    request: { json: "AppendLinesRequest" }, responses: { 200: "AppendLinesResponse", 400: ERROR, 429: ERROR } },
  { route: "message", method: "DELETE", path: "/v1/messages/{id}", auth: "bearer",
    summary: "Delete the caller's own line. A photo line takes its meal with it.",
    responses: { 200: "DeleteLineResponse", 400: ERROR, 409: ERROR, 429: ERROR } },
  { route: "message", method: "PATCH", path: "/v1/messages/{id}", auth: "bearer",
    summary: "Re-caption a photo line and add angles; the analyzer re-reads every photo. Charged.",
    request: { multipart: { photo: "file[]", text: "string", compression: "string", maxEdge: "string" } },
    responses: { 200: "EditLineLast", 400: ERROR, 409: ERROR, 411: ERROR, 413: ERROR }, refuses: true, stream: "PhotoProgress" },

  // ── Push, diary, health, account ──
  { route: "pushToken", method: "POST", path: "/v1/push/token", auth: "bearer",
    summary: "Register this device's push token (an Expo token, or a Web Push subscription on web).",
    request: { json: "PushTokenRequest" }, responses: { 200: "PushTokenResponse", 400: ERROR, 429: ERROR } },
  { route: "pushToken", method: "DELETE", path: "/v1/push/token", auth: "bearer",
    summary: "Drop a push token.",
    request: { json: "PushTokenRequest" }, responses: { 200: "PushTokenResponse", 400: ERROR, 429: ERROR } },
  { route: "pushOpen", method: "POST", path: "/v1/push/open", auth: "bearer",
    summary: "Report that a push was opened. Recorded once per send; an id that is not this account's answers the same.",
    request: { json: "PushOpenRequest" }, responses: { 200: "PushOpenResponse", 400: ERROR, 429: ERROR } },
  { route: "pushDelivered", method: "POST", path: "/v1/push/delivered", auth: "bearer",
    summary: "Report that a push reached the device (sent by the notification extension). Recorded once per send; an id that is not this account's answers the same.",
    request: { json: "PushDeliveredRequest" }, responses: { 200: "PushOpenResponse", 400: ERROR, 429: ERROR } },
  { route: "attribution", method: "POST", path: "/v1/attribution", auth: "bearer",
    summary: "Send this install's Apple AdServices token. The server asks Apple and stores the answer on the account; the reply is only a status: resolved 200, pending 202 (send the same token again shortly), invalid 422, unavailable 503.",
    request: { json: "AttributionRequest" },
    responses: { 200: "AttributionResponse", 202: "AttributionResponse", 400: ERROR, 422: "AttributionResponse", 429: ERROR, 503: "AttributionResponse" } },
  { route: "pushConsent", method: "GET", path: "/v1/push/consent", auth: "bearer",
    summary: "Whether tips-and-offers pushes are allowed (default off) and since when.",
    responses: { 200: "PushConsentResponse" } },
  { route: "pushConsent", method: "POST", path: "/v1/push/consent", auth: "bearer",
    summary: "Turn tips-and-offers pushes on or off. Reminders do not depend on it.",
    request: { json: "PushConsentRequest" }, responses: { 200: "PushConsentResponse", 400: ERROR, 429: ERROR } },
  { route: "day", method: "GET", path: "/v1/diary/day", auth: "bearer",
    summary: "One day of the diary.", query: { date: "YYYY-MM-DD; today by default." },
    responses: { 200: "DayResponse", 400: ERROR, 403: ERROR } },
  { route: "week", method: "GET", path: "/v1/diary/week", auth: "bearer",
    summary: "Deprecated (#103): the App Store binary's rolling window of per-day totals. New work reads `/v1/diary/days`.",
    query: { days: "Window length in days." },
    responses: { 200: "WeekResponse", 400: ERROR, 403: ERROR } },
  { route: "days", method: "GET", path: "/v1/diary/days", auth: "bearer",
    summary: "Every calendar day of a `from`/`to` range — empty ones included — plus the logged-day streak.",
    query: { from: "YYYY-MM-DD.", to: "YYYY-MM-DD." },
    responses: { 200: "DaysResponse", 400: ERROR, 403: ERROR } },
  { route: "diaryFingerprints", method: "GET", path: "/v1/diary/fingerprints", auth: "bearer",
    summary: "The caller's meal fingerprints for the eight account-zoned days ending today, every day explicit.",
    responses: { 200: "DiaryFingerprintsResponse", 403: ERROR } },
  { route: "mealDates", method: "GET", path: "/v1/diary/meal-dates", auth: "bearer",
    summary: "Which day each asked meal id sits on now, `null` where the caller holds no such meal — a mirror's moved-vs-deleted answer.",
    query: { ids: "required: comma-separated uuids, at most 50; every id answered as an explicit key." },
    responses: { 200: "MealDatesResponse", 400: ERROR, 403: ERROR } },
  { route: "average", method: "GET", path: "/v1/diary/average", auth: "bearer",
    summary: "One week's daily average over the days that have meals, their macros, and burned beside eaten.",
    query: { week: "Weeks back from this one, 0 to 3; 0 when absent." },
    responses: { 200: "AverageResponse", 400: ERROR, 403: ERROR } },
  { route: "weights", method: "GET", path: "/v1/weights", auth: "bearer",
    summary: "The merged weigh-in log — health imports and typed entries — oldest first.",
    query: { range: "90D, 6M, 1Y or all; 90D when absent. The server resolves it in the account's timezone." },
    responses: { 200: "WeightsResponse", 400: ERROR, 403: ERROR } },
  { route: "weightDay", method: "PATCH", path: "/v1/weights/{date}", auth: "bearer",
    summary: "Correct the caller's own weigh-in of a day (YYYY-MM-DD); correcting the newest updates the profile weight like logging does. Apple Health's are read-only: 404.",
    request: { json: "WeightEditRequest" }, responses: { 200: "WeightsResponse", 400: ERROR, 403: ERROR, 404: ERROR } },
  { route: "weightDay", method: "DELETE", path: "/v1/weights/{date}", auth: "bearer",
    summary: "Remove the caller's own weigh-in of a day. Removing the newest re-derives the profile weight from the log.",
    responses: { 200: "WeightsResponse", 403: ERROR, 404: ERROR } },
  { route: "milestones", method: "GET", path: "/v1/milestones", auth: "bearer",
    summary: "The badge wall, the streak and the badges not yet seen. 404 while milestones are off.",
    responses: { 200: "MilestonesResponse", 403: ERROR, 404: ERROR } },
  { route: "milestonesSeen", method: "POST", path: "/v1/milestones/seen", auth: "bearer",
    summary: "Marks earned badges seen.",
    request: { json: "MilestonesSeenRequest" }, responses: { 200: "MilestonesResponse", 400: ERROR, 403: ERROR, 404: ERROR } },
  { route: "referralRedeem", method: "POST", path: "/v1/referral/redeem", auth: "bearer",
    summary: "Apply a friend's code or link, once per account. Starts the caller's free week; the referrer's week comes only from the purchase webhook.",
    request: { json: "ReferralRedeemRequest" },
    responses: { 200: "ProfileResponse", 409: ERROR, 422: ERROR, 429: ERROR } },
  { route: "promoRedeem", method: "POST", path: "/v1/promo/redeem", auth: "bearer",
    summary: "Redeem a campaign code. A free code grants its days through `bonus_until`, once per account; a discount code answers its percent and is applied at web checkout.",
    request: { json: "PromoRedeemRequest" },
    responses: { 200: "PromoRedeemResponse", 409: ERROR, 410: ERROR, 422: ERROR, 429: ERROR } },
  { route: "referralShared", method: "POST", path: "/v1/referral/shared", auth: "bearer",
    summary: "Count one share of the caller's link. `via` is a short channel label; nothing about the recipient is sent or stored.",
    request: { json: "ReferralSharedRequest" }, responses: { 204: { type: "null" }, 400: ERROR, 429: ERROR } },
  { route: "healthTrend", method: "GET", path: "/v1/health", auth: "bearer",
    summary: "The health trend this account has stored. Daily aggregates plus each day's workout count.",
    query: { days: "Window length in days." }, responses: { 200: "HealthResponse", 400: ERROR, 403: ERROR } },
  { route: "healthWorkouts", method: "GET", path: "/v1/health/workouts", auth: "bearer",
    summary: "The account's stored Apple Health workout lists, newest first.",
    query: { days: "Window length in days." }, responses: { 200: "HealthWorkoutsResponse", 400: ERROR, 403: ERROR } },
  { route: "healthDays", method: "POST", path: "/v1/health/days", auth: "bearer",
    summary: "A batch of daily health aggregates and authoritative workout lists. Upserted; a sent day's list replaces.",
    request: { json: "HealthDaysRequest" }, responses: { 200: "HealthDaysResponse", 400: ERROR, 403: ERROR } },
  { route: "account", method: "DELETE", path: "/v1/account", auth: "bearer",
    summary: "Erase the account and everything it holds.",
    responses: { 200: { type: "object", properties: { deleted: { const: true } }, required: ["deleted"] } } },

  // ── The food catalog ──
  { route: "foods", method: "GET", path: "/v1/foods", auth: "bearer",
    summary: "Search the generic-food catalog by name, in any language a source carries.",
    query: { q: "Name substring, case-insensitive.", limit: "Page size; capped server-side." },
    responses: { 200: "FoodSearchResponse", 400: ERROR, 429: ERROR } },
  { route: "foodLog", method: "POST", path: "/v1/foods/log", auth: "bearer",
    summary: "Log one catalog row as a meal — nothing is estimated and no model runs. The numbers are the row's per-100 g scaled to `grams` (default 100), read server-side.",
    request: { json: "FoodLogRequest" },
    responses: { 200: "MealLogged", 400: ERROR, 402: ERROR, 403: ERROR, 404: ERROR, 429: ERROR } },
  { route: "numbersLog", method: "POST", path: "/v1/meals/numbers", auth: "bearer",
    summary: "Log a meal from typed numbers — no model runs and the free sample is not spent. The verdicts are computed server-side; the day is today minus `dayOffset`.",
    request: { json: "NumbersLogRequest" },
    responses: { 200: "MealLogged", 400: ERROR, 402: ERROR, 403: ERROR, 429: ERROR } },
  { route: "product", method: "GET", path: "/v1/products/{barcode}", auth: "bearer",
    summary: "The barcoded product the catalog knows — a miss is `product: null`, not an error.",
    responses: { 200: "ProductResponse", 400: ERROR, 429: ERROR } },

];

/** `ROUTES` keys that are not JSON endpoints, with the reason each is left out. */
export const UNDOCUMENTED: Partial<Record<keyof typeof ROUTES, string>> = {
  webStart: "A server-rendered page, not an endpoint; the app never fetches it.",
  authAppleAndroid: "A browser redirect to Apple, not a JSON endpoint.",
  authAppleAndroidReturn: "Apple's form POST, answered with a redirect into the app.",
  authAppleAndroidApp: "An Android App Link's landing path, answered with a tap-through page.",
  assetlinks: "Android's domain-verification document, not an API endpoint.",
  adminPromoStats: "An operator admin endpoint, not part of the public client API.",
  adminPromoCodes: "An operator admin endpoint, not part of the public client API.",
  adminSponsors: "An operator admin endpoint, not part of the public client API.",
  adminPromoCodeDisable: "An operator admin endpoint, not part of the public client API.",
  adminOnboardingExamples: "An operator admin endpoint, not part of the public client API.",
};

/** Every refusal kind at its status, for the endpoints that can refuse. */
export const REFUSAL_RESPONSES: ReadonlyArray<[number, string]> =
  [...new Set(Object.values(REFUSAL_STATUS))].sort().map((s) => [s, ERROR]);
