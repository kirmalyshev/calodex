// The shared package's public surface. The backend and the app import from HERE and from nowhere
// deeper — that is the whole contract, and it is what keeps them peers rather than one being a
// special case of the other.

export * from "./types.ts";
export * from "./targets.ts";
export * from "./restrictions.ts";
export * from "./projection.ts";
export * from "./personal-road.ts";
export * from "./personal-road-copy.ts";
export * from "./results.ts";
export * from "./onboarding.ts";
export * from "./onboarding-chat-copy.ts";
export * from "./onboarding-content.ts";
export * from "./onboarding-chat.ts";
export * from "./onboarding-example.ts";
export * from "./onboarding-order.ts";
export * from "./screen-template.ts";
export * from "./contract.ts";
export * from "./foods.ts";
export * from "./perf.ts";
export * from "./dates.ts";
export * from "./health.ts";
export * from "./workout-kinds.ts";
export * from "./workout-copy.ts";
export * from "./workout-format.ts";
export * from "./health-copy.ts";
export * from "./trend.ts";
export * from "./scores.ts";
export * from "./milestones.ts";
export * from "./micro-goals.ts";
export * from "./app/scores-copy.ts";
export * from "./sources.ts";
export * from "./app/sources-copy.ts";
export * from "./entitlement.ts";
export * from "./referral.ts";
export * from "./chat.ts";
export * from "./chat-copy.ts";
export * from "./brand.ts";
export * from "./lang.ts";
// The Lingui runtime. Exported because copy is migrating OUT of the `Localized<T>` tables and into
// the catalogs: a module that renders a migrated string needs `i18nFor`, and it may not reach past
// this barrel to get it.
export * from "./i18n.ts";
export * from "./verdicts.ts";
export * from "./thread.ts";
export * from "./thread-order.ts";
export * from "./chat-core.ts";
export * from "./notifications.ts";
export * from "./push-templates.ts";
export * from "./claims.ts";
export * from "./stream.ts";
export * from "./typing.ts";
export * from "./budget.ts";
export * from "./meal-edit.ts";
export * from "./meal-names.ts";
export * from "./meal-share.ts";
export * from "./meal-portions.ts";
export * from "./outbox.ts";
export * from "./paywall.ts";
export * from "./free-analyses.ts";
export * from "./progress.ts";
export * from "./average.ts";
// THE DESIGN SYSTEM (#28). Exported from the barrel AND available as `@eait/shared/design`: the
// subpath is for the two readers that must not pull the barrel in — `app.config.ts`, which runs
// under Node inside Expo's config loader, and the app's own `palette.ts`, which imports nothing
// that touches react-native.
export * from "./design.ts";
export * from "./ui/charts.ts";
export * from "./ui/units.ts";
export * from "./ui/kit.ts";
// The icon set (#79). Same deal as the design tokens: in the barrel, and directly at
// `@eait/shared/ui/icons` for a renderer that wants the data without the barrel.
export * from "./ui/icons.ts";
// The per-surface copy tables both clients read (#87's W0 first): `app/<surface>-copy.ts` holds
// every string a surface shows, in all eight languages, so no client writes its own.
export * from "./app/log-copy.ts";
export * from "./app/home-copy.ts";
export * from "./app/proposal-lead.ts";
export * from "./app/update-copy.ts";
export * from "./app/meal-copy.ts";
export * from "./app/meal-card-copy.ts";
export * from "./app/ingredient-source.ts";
export * from "./app/bmi-copy.ts";
export * from "./app/progress-copy.ts";
export * from "./app/weigh-history-copy.ts";
export * from "./app/milestones-copy.ts";
export * from "./app/badge-copy.ts";
export * from "./app/micro-goals-copy.ts";
export * from "./app/shell-copy.ts";
export * from "./app/food-search-copy.ts";
export * from "./app/numbers-copy.ts";
export * from "./app/average-copy.ts";
export * from "./app/goal-copy.ts";
export * from "./app/error-copy.ts";
export * from "./app/signup-copy.ts";
export * from "./app/chat-copy.ts";
export * from "./app/pay-copy.ts";
export * from "./app/redeem-copy.ts";
export * from "./app/pay-lines.ts";
export * from "./app/plan-copy.ts";
export * from "./plan-screen.ts";
export * from "./plan-reveal.ts";
export * from "./app/you-copy.ts";
export * from "./push.ts";
export * from "./campaign.ts";
export * from "./meal-reminders.ts";
export * from "./analytics.ts";
export * from "./voice.ts";
export * from "./attempt.ts";
export * from "./photo-queue.ts";
export * from "./ui/chat.ts";
export * from "./ticks.ts";
export * from "./chat-pin.ts";
