// The engine's public surface. A front end imports from HERE and from nowhere deeper — that is the
// whole contract, and it is what keeps the HTTP API a front end rather than the engine itself.

export type { EngineDeps } from "./deps.ts";
export { forAccount } from "./zone.ts";
export { checkCaps, type CapScope } from "./caps.ts";
export { adminUserChat, adminUserDiary, adminRangeOf, adminWindowEcho, ADMIN_MEAL_ROWS, adminRecognitions, adminRecognition, type AdminDiary } from "./admin.ts";
export {
  adminUsers, adminUserSummary, applyRevenueCatEvent, applyRevenueCatTransfer, assistantsAllowed, dailyPhotoCap, entitlementFor, purchasedLive,
  freeAnalysesFor, setUserCap, userCap,
  type AdminUser, type AdminUserSummary, type AdminUsers, type ApplyOutcome, type RevenueCatEvent,
  type RevenueCatTransfer, type UserCap,
} from "./entitlement.ts";
export { attributeInstall, reaskPendingAttributions, logRevenueCatEvent } from "./acquisition.ts";
export {
  logPhotoMeal, logFoodMeal, logNumbersMeal, editMeal, applyCorrection, attachPhotos, changeLine, confirmPendingMeal, cancelPendingMeal, pendingMeals, reanalyzeMeal, redateMeal, focusMeal, logSavedMeal, saveMealFromLog, sumTotals,
  toAnalysis, type LogPhotoInput,
} from "./meals.ts";
export {
  MCP_PATH, allowMcpAuthorization, connections, denyMcpAuthorization, disconnect, mcpAccess, mcpClientListed, mcpEnabled, mcpEnabledFor,
  mcpToken, readMcpAuthorization, revokeMcpToken,
} from "./mcp.ts";
export { undoChange, undoTicket, type UndoResult } from "./undo.ts";
export { handleText, type HandleTextInput } from "./text.ts";
export { holdUnpaidText, type HoldTextInput, type HoldOutcome } from "./held.ts";
export { releaseHeldMessagesAfterAccess } from "./held-release.ts";
export { mealCard, preloadMealCardAtBoot } from "./meal-card-lazy.ts";
export type { MealCardImage, MealCardInput } from "./meal-card.ts";
export { drainJobs, startJobs, followPhotoJob, listJobs, photoJob, queuePhoto, queueMealUpdate, releaseHeldMessages, removePhotoJob } from "./photo-queue.ts";
export { deleteLine, deleteMealById, editLine, type EditLineInput } from "./lines.ts";
export { coachTurn, coachTools, recentLines, COACH_HISTORY_LINES } from "./coach.ts";
export { appendLines, chatHistory } from "./chat.ts";
export { sendAdminPush, type AdminPushResult } from "./admin-push.ts";
export { day, days, diaryFingerprints, mealDates, average, week, MAX_WINDOW_DAYS } from "./diary.ts";
export { weights, mergedWeights, changeWeighIn } from "./weights.ts";
export { milestones, markSeen, evaluateMilestones, unseenBadges } from "./milestones.ts";
export {
  collectPushReceipts, dailyNotification, isStaffAccount, pushTick, sendLogged, sendTestPush, notificationCopy,
  RECEIPT_DELAY_MS,
  type DailyNotification, type TickResult, type TestPushResult,
} from "./notify.ts";
export { mealSlotTick, type MealSlotTickResult } from "./meal-slots.ts";
export {
  campaignOverview, createCampaign, dryRunCampaign, runCampaigns, setCampaignStatus, setCampaignsKilled,
  testSendCampaign, updateCampaign,
  type CampaignOverview, type CampaignRunResult, type CampaignTestResult, type DryRunResult,
} from "./campaign.ts";
export { recordPushOpen, recordPushDelivered, pushOpenView, pushRecentView, adminUserPushLog, PUSH_STATS_MAX_DAYS, ADMIN_PUSH_LOG_MAX, type PushOpenView, type UserPushLogSend } from "./push-open.ts";
export { pushConsent, setPushConsent, pushOffersAllowed, pushDevices } from "./push-consent.ts";
export { profileView, patchProfile, paywallOf, exitOfferEnabledOf, hasLoggedMeal, type PatchOutcome } from "./profile.ts";
export { promoOf, promoWindow } from "./promo.ts";
export { checkoutPromo, normalizePromoCode, redeemPromo, type CheckoutPromo, type PromoRefusal } from "./promo-code.ts";
export { promoStats } from "./promo-stats.ts";
export { createAdminPromoCode, disableAdminPromoCode, listAdminPromoCodes } from "./promo-admin.ts";
export {
  isLinkPreview, openInvite, redeemReferral, referralAdminView, referralLink, referralRewardDays, referralView, shareReferral,
  type RedeemRefusal, type ReferralAdminView,
} from "./referral.ts";
export { mintPairingCode } from "./pairing.ts";
export { recordHealthDays, healthTrend, healthWorkouts, pruneAgedHealthDays } from "./health.ts";
export {
  completeSignIn, signInWithProvider, identitiesFor, isAnonymous, linkTelegram, revokeAppleIdentity, unlinkIdentity,
} from "./identity.ts";
export {
  EMAIL_ADDRESS, EMAIL_CODE_ATTEMPTS, EMAIL_CODE_TTL_MS, EMAIL_RESEND_SEC,
  newEmailCode, normalizeEmail, sendEmailCode, verifyEmailCode,
} from "./email.ts";
export {
  addOnboardingVariant, assignVariant, createOnboardingExperiment, onboardingContent, welcomeHeroFor,
  onboardingContentFor, onboardingExperiments, onboardingServedFor, serveOnboarding, orderRefusalText, saveOnboardingContent,
  saveOnboardingVariant, saveOnboardingVariantFirstVerdict, saveOnboardingVariantOrder,
  resetOnboardingContent, recordOnboardingEvents, sanitizeExperimentRules, setOnboardingExperiment,
  startOnboardingExperiment, stopOnboardingExperiment, wilsonInterval,
  adminMetrics,
  onboardingFunnel, adminOnboardingUsers, adminUserOnboarding, onboardingRuns,
  type AdminOnboardingRun, type AdminOnboardingUserRow, type OnboardingExperimentView, type OnboardingSignals,
} from "./onboarding.ts";
export {
  listScreenTemplates, saveOnboardingVariantScreens, saveScreenTemplate, screenTemplateRevision, templateAsset, uploadTemplateAsset,
} from "./screen-templates.ts";
export { onboardingExamples, saveOnboardingExamples, servedExample } from "./examples.ts";
export { adminSwitches, saveSwitch, switchOn, type FlipView, type SwitchView } from "./switches.ts";
export { adminValueOf, adminValues, saveValue, type SetView, type ValueView } from "./values.ts";
export { livePrompts, promptHistory, savePrompt, type PromptView, type PromptSave } from "./prompts.ts";
export { foodSearch, productByBarcode } from "./foods.ts";
export { listPushTemplates, reviewPushTemplate, savePushTemplate, type PushTemplateListing } from "./push-templates.ts";
// The onboarding sequence lives in `@eait/shared` so the app derives the same "what's next" the
// server validates against. Re-exported here only so engine callers have one import.
export { stepApplies, ONBOARDING_STEPS, type OnboardingStep } from "@eait/shared";
export { grantSponsor, sponsorDays } from "./sponsor.ts";
