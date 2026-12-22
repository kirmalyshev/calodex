// The workout kinds Apple Health can send, keyed by HealthKit's number.
//
// The design's workout icon table, shared by both renderers: number, HealthKit type, Apple symbol
// and web icon. The server stores the number and never interprets it; a kind Apple adds after this
// table is still stored as sent and rendered through the fallback, so an older build drops nothing.

export interface WorkoutKind {
  /** HealthKit's type name, without its `HKWorkoutActivityType` prefix. */
  type: string;
  /** The SF Symbol the iPhone draws. */
  sf: string;
  /** The web icon key. */
  web: string;
}

/** What a kind this build does not know draws as. */
export const WORKOUT_KIND_FALLBACK: WorkoutKind = {
  type: "other",
  sf: "figure.mixed.cardio",
  web: "sports",
};

export const WORKOUT_KINDS: Readonly<Record<number, WorkoutKind>> = {
  1: { type: "americanFootball", sf: "figure.american.football", web: "sports_football" },
  2: { type: "archery", sf: "figure.archery", web: "target" },
  3: { type: "australianFootball", sf: "figure.australian.football", web: "sports_rugby" },
  4: { type: "badminton", sf: "figure.badminton", web: "sports_tennis" },
  5: { type: "baseball", sf: "figure.baseball", web: "sports_baseball" },
  6: { type: "basketball", sf: "figure.basketball", web: "sports_basketball" },
  7: { type: "bowling", sf: "figure.bowling", web: "sports" },
  8: { type: "boxing", sf: "figure.boxing", web: "sports_mma" },
  9: { type: "climbing", sf: "figure.climbing", web: "mountain_flag" },
  10: { type: "cricket", sf: "figure.cricket", web: "sports_cricket" },
  11: { type: "crossTraining", sf: "figure.cross.training", web: "exercise" },
  12: { type: "curling", sf: "figure.curling", web: "sports" },
  13: { type: "cycling", sf: "figure.outdoor.cycle", web: "directions_bike" },
  14: { type: "dance", sf: "figure.dance", web: "music_note" },
  15: { type: "danceInspiredTraining", sf: "figure.dance", web: "music_note" },
  16: { type: "elliptical", sf: "figure.elliptical", web: "steps" },
  17: { type: "equestrianSports", sf: "figure.equestrian.sports", web: "sports" },
  18: { type: "fencing", sf: "figure.fencing", web: "sports" },
  19: { type: "fishing", sf: "figure.fishing", web: "phishing" },
  20: { type: "functionalStrengthTraining", sf: "figure.strengthtraining.functional", web: "exercise" },
  21: { type: "golf", sf: "figure.golf", web: "golf_course" },
  22: { type: "gymnastics", sf: "figure.gymnastics", web: "sports_gymnastics" },
  23: { type: "handball", sf: "figure.handball", web: "sports_handball" },
  24: { type: "hiking", sf: "figure.hiking", web: "hiking" },
  25: { type: "hockey", sf: "figure.hockey", web: "sports_hockey" },
  26: { type: "hunting", sf: "figure.hunting", web: "sports" },
  27: { type: "lacrosse", sf: "figure.lacrosse", web: "sports" },
  28: { type: "martialArts", sf: "figure.martial.arts", web: "sports_martial_arts" },
  29: { type: "mindAndBody", sf: "figure.mind.and.body", web: "stress_management" },
  30: { type: "mixedMetabolicCardioTraining", sf: "figure.mixed.cardio", web: "cardio_load" },
  31: { type: "paddleSports", sf: "figure.rower", web: "kayaking" },
  32: { type: "play", sf: "figure.play", web: "person_play" },
  33: { type: "preparationAndRecovery", sf: "figure.cooldown", web: "physical_therapy" },
  34: { type: "racquetball", sf: "figure.racquetball", web: "sports_tennis" },
  35: { type: "rowing", sf: "figure.rower", web: "rowing" },
  36: { type: "rugby", sf: "figure.rugby", web: "sports_rugby" },
  37: { type: "running", sf: "figure.run", web: "directions_run" },
  38: { type: "sailing", sf: "figure.sailing", web: "sailing" },
  39: { type: "skatingSports", sf: "figure.skating", web: "ice_skating" },
  40: { type: "snowSports", sf: "figure.skiing.downhill", web: "sledding" },
  41: { type: "soccer", sf: "figure.soccer", web: "sports_soccer" },
  42: { type: "softball", sf: "figure.softball", web: "sports_baseball" },
  43: { type: "squash", sf: "figure.squash", web: "sports_tennis" },
  44: { type: "stairClimbing", sf: "figure.stair.stepper", web: "stairs_2" },
  45: { type: "surfingSports", sf: "figure.surfing", web: "surfing" },
  46: { type: "swimming", sf: "figure.pool.swim", web: "pool" },
  47: { type: "tableTennis", sf: "figure.table.tennis", web: "sports_tennis" },
  48: { type: "tennis", sf: "figure.tennis", web: "sports_tennis" },
  49: { type: "trackAndField", sf: "figure.track.and.field", web: "sprint" },
  50: { type: "traditionalStrengthTraining", sf: "figure.strengthtraining.traditional", web: "fitness_center" },
  51: { type: "volleyball", sf: "figure.volleyball", web: "sports_volleyball" },
  52: { type: "walking", sf: "figure.walk", web: "directions_walk" },
  53: { type: "waterFitness", sf: "figure.water.fitness", web: "waves" },
  54: { type: "waterPolo", sf: "figure.waterpolo", web: "pool" },
  55: { type: "waterSports", sf: "figure.water.fitness", web: "kitesurfing" },
  56: { type: "wrestling", sf: "figure.wrestling", web: "sports_kabaddi" },
  57: { type: "yoga", sf: "figure.yoga", web: "self_improvement" },
  58: { type: "barre", sf: "figure.barre", web: "sports_gymnastics" },
  59: { type: "coreTraining", sf: "figure.core.training", web: "accessibility_new" },
  60: { type: "crossCountrySkiing", sf: "figure.skiing.crosscountry", web: "nordic_walking" },
  61: { type: "downhillSkiing", sf: "figure.skiing.downhill", web: "downhill_skiing" },
  62: { type: "flexibility", sf: "figure.flexibility", web: "accessibility_new" },
  63: { type: "highIntensityIntervalTraining", sf: "figure.highintensity.intervaltraining", web: "timer" },
  64: { type: "jumpRope", sf: "figure.jumprope", web: "sports" },
  65: { type: "kickboxing", sf: "figure.kickboxing", web: "sports_martial_arts" },
  66: { type: "pilates", sf: "figure.pilates", web: "sports_gymnastics" },
  67: { type: "snowboarding", sf: "figure.snowboarding", web: "snowboarding" },
  68: { type: "stairs", sf: "figure.stairs", web: "stairs_2" },
  69: { type: "stepTraining", sf: "figure.step.training", web: "steps" },
  70: { type: "wheelchairWalkPace", sf: "figure.roll", web: "accessible" },
  71: { type: "wheelchairRunPace", sf: "figure.roll.runningpace", web: "accessible_forward" },
  72: { type: "taiChi", sf: "figure.taichi", web: "taunt" },
  73: { type: "mixedCardio", sf: "figure.mixed.cardio", web: "cardio_load" },
  74: { type: "handCycling", sf: "figure.hand.cycling", web: "accessible_forward" },
  75: { type: "discSports", sf: "figure.disc.sports", web: "sports" },
  76: { type: "fitnessGaming", sf: "figure.play", web: "sports_esports" },
  77: { type: "cardioDance", sf: "figure.dance", web: "music_note" },
  78: { type: "socialDance", sf: "figure.socialdance", web: "music_note" },
  79: { type: "pickleball", sf: "figure.pickleball", web: "sports_tennis" },
  80: { type: "cooldown", sf: "figure.cooldown", web: "relax" },
  82: { type: "swimBikeRun", sf: "figure.run.square.stack", web: "sports_score" },
  83: { type: "transition", sf: "figure.mixed.cardio", web: "sports" },
  84: { type: "underwaterDiving", sf: "figure.open.water.swim", web: "scuba_diving" },
  2998: { type: "rest", sf: "figure.mixed.cardio", web: "sports" },
  2999: { type: "group", sf: "figure.mixed.cardio", web: "groups" },
  3000: { type: "other", sf: "figure.mixed.cardio", web: "sports" },
};

/** The presentation for one HealthKit kind number — its own row, or the fallback for a newer one. */
export function workoutKind(kind: number): WorkoutKind {
  return WORKOUT_KINDS[kind] ?? WORKOUT_KIND_FALLBACK;
}
