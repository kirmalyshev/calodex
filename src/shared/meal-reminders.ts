// Per-meal reminders (ieat-app#902): up to three LOCAL notifications — breakfast, lunch, dinner —
// each with its own switch and time. They are independent of the 20:30 evening line in
// `notifications.ts`; both may be on.
//
// It lives in shared for the reason `reminderPlan` does: the phone schedules, and "which slots
// should exist right now" must be testable without a phone. The words are compiled in, not
// admin-editable — a local notification carries its text from the moment it is scheduled, so a
// stored copy could not reach a scheduled one anyway.
//
// THE READER. A slot fires only if its meal is not logged yet, and a notification cannot ask. So
// the plan is recomputed from today's logged meals on every launch and on every log: a slot whose
// meal is already in is simply not in the plan, and the phone cancels it.

import { dateMinus, localDate, localTime } from "./dates.ts";
import { t, type Localized } from "./lang.ts";
import type { Lang } from "./types.ts";

export const MEAL_SLOTS = ["breakfast", "lunch", "dinner"] as const;
export type MealSlot = (typeof MEAL_SLOTS)[number];

export interface MealReminder {
  on: boolean;
  /** `HH:MM`, 24-hour, in the account's zone. */
  time: string;
}
export type MealReminders = Record<MealSlot, MealReminder> & {
  /** The 20:30 evening line (a push). Absent = on, which is every account that never chose; `false` = off. */
  evening?: boolean;
};

/** What an account that never chose has: breakfast and lunch on, dinner off. */
export const DEFAULT_MEAL_REMINDERS: MealReminders = {
  breakfast: { on: true, time: "08:30" },
  lunch: { on: true, time: "12:30" },
  dinner: { on: false, time: "19:00" },
};

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

export function isMealReminders(v: unknown): v is MealReminders {
  if (typeof v !== "object" || v === null) return false;
  const o = v as Record<string, unknown>;
  if (o.evening !== undefined && typeof o.evening !== "boolean") return false;
  return MEAL_SLOTS.every((s) => {
    const r = o[s] as Record<string, unknown> | undefined;
    return typeof r === "object" && r !== null && typeof r.on === "boolean"
      && typeof r.time === "string" && HHMM.test(r.time);
  });
}

/** Days scheduled ahead, today included. Opening the app is what refills them. */
export const MEAL_REMINDER_DAYS = 2;

/** A meal logged this long BEFORE a slot's time already counts as that slot's meal. */
const EARLY_MINUTES = 90;

export interface PlannedMealReminder {
  slot: MealSlot;
  /** Stable per slot and day OFFSET (`meal-lunch-0` = today), so a re-sync replaces, never stacks. */
  id: string;
  /** `YYYY-MM-DD` in the server's zone. */
  date: string;
  hour: number;
  minute: number;
}

const minutesOf = (hhmm: string): number => {
  const [h, m] = hhmm.split(":").map(Number) as [number, number];
  return (h % 24) * 60 + m; // `hour12: false` may format midnight as 24
};

/** Every id this module can schedule — what a sync cancels before it schedules. */
export const MEAL_REMINDER_IDS: string[] = MEAL_SLOTS.flatMap((s) =>
  Array.from({ length: MEAL_REMINDER_DAYS }, (_, i) => `meal-${s}-${i}`));

interface SlotState {
  slot: MealSlot;
  on: boolean;
  /** Minutes after local midnight. */
  at: number;
  /** A meal already logged stands in for this slot. */
  covered: boolean;
}

/**
 * Where each slot stands right now. The ONE place "a logged meal covers a slot" is decided, so the
 * phone's local plan and the server's web push (#2149) cannot disagree about whether to remind.
 *
 * A slot is covered when a meal was logged today from 90 minutes before its time until 90 minutes
 * before the next slot's time (or the end of the day) — breakfast at 07:40 covers 08:30. Slot
 * boundaries run over ALL three slots, on or off: an off dinner still splits the afternoon.
 */
function slotStates(
  settings: MealReminders,
  mealTimestamps: readonly string[],
  timezone: string,
  now: Date,
): { states: SlotState[]; today: string; nowMin: number } {
  const today = localDate(timezone, now);
  const nowMin = minutesOf(localTime(timezone, now));
  const loggedMin = mealTimestamps
    .filter((ts) => localDate(timezone, new Date(ts)) === today)
    .map((ts) => minutesOf(localTime(timezone, new Date(ts))));
  const starts = MEAL_SLOTS.map((s) => minutesOf(settings[s].time) - EARLY_MINUTES);
  const states = MEAL_SLOTS.map((slot, i): SlotState => {
    const start = starts[i]!;
    const end = Math.min(24 * 60, ...starts.filter((s) => s > start));
    return {
      slot, on: settings[slot].on, at: minutesOf(settings[slot].time),
      covered: loggedMin.some((m) => m >= start && m < end),
    };
  });
  return { states, today, nowMin };
}

/**
 * The slots that should be on the device now.
 *
 * `mealTimestamps` are the ISO times of the meals logged (any day; other days are ignored). Future
 * days have nothing logged, and a time already gone today is dropped: iOS accepts such a trigger
 * and never fires it.
 */
export function mealReminderPlan(
  settings: MealReminders,
  mealTimestamps: readonly string[],
  timezone: string,
  now: Date = new Date(),
): PlannedMealReminder[] {
  const { states, today, nowMin } = slotStates(settings, mealTimestamps, timezone, now);
  const out: PlannedMealReminder[] = [];
  for (const { slot, on, at, covered } of states) {
    if (!on) continue;
    for (let d = 0; d < MEAL_REMINDER_DAYS; d++) {
      if (d === 0 && (covered || nowMin >= at)) continue;
      out.push({
        slot, id: `meal-${slot}-${d}`, date: dateMinus(today, -d),
        hour: Math.floor(at / 60), minute: at % 60,
      });
    }
  }
  return out;
}

/** How long after a slot's time the server's web push may still go out: a stale "breakfast" at noon is worse than none. */
export const MEAL_SLOT_CATCH_UP_MINUTES = 30;

/**
 * The meal slots at which streak-at-risk and week-one reminder-offer pushes fire (#4534): lunch and
 * dinner in the account's own local clock, never breakfast (almost nobody has logged by 08:30) and
 * never after dinner at 20:30.
 *
 * Only slots whose own meal reminder is OFF — and that do not share a clock minute with any
 * enabled meal reminder — are returned, so `streak-risk` never lands in the same minute as a
 * local iOS or web `mealSlotTick` reminder. With `DEFAULT_MEAL_REMINDERS` (lunch on at 12:30,
 * dinner off at 19:00), this selects 19:00; when both lunch and dinner reminders are on, streak-risk
 * is suppressed because the meal reminders already go out at both slots.
 */
export const STREAK_MEAL_SLOTS = ["lunch", "dinner"] as const;

export function hasAnyMealReminderOn(settings: MealReminders): boolean {
  return MEAL_SLOTS.some((slot) => settings[slot].on);
}

export function streakMealTimes(settings: MealReminders): { hour: number; minute: number }[] {
  const activeTimes = new Set(MEAL_SLOTS.filter((slot) => settings[slot].on).map((slot) => settings[slot].time));
  const seen = new Set<string>();
  const out: { hour: number; minute: number }[] = [];
  for (const slot of STREAK_MEAL_SLOTS) {
    if (settings[slot].on) continue;
    const raw = settings[slot].time;
    if (activeTimes.has(raw) || seen.has(raw)) continue;
    seen.add(raw);
    const [h, m] = raw.split(":").map(Number) as [number, number];
    out.push({ hour: h % 24, minute: m });
  }
  return out;
}

/**
 * The slots whose web push is due now (#2149): on, not covered by a logged meal, and inside
 * `[time, time + MEAL_SLOT_CATCH_UP_MINUTES)` on the account's own clock. The server's tick asks
 * this every minute; the claim (one per slot and day) is what makes asking twice harmless.
 */
export function mealSlotsDue(
  settings: MealReminders,
  mealTimestamps: readonly string[],
  timezone: string,
  now: Date = new Date(),
): MealSlot[] {
  const { states, nowMin } = slotStates(settings, mealTimestamps, timezone, now);
  return states
    .filter((s) => s.on && !s.covered && nowMin >= s.at && nowMin < s.at + MEAL_SLOT_CATCH_UP_MINUTES)
    .map((s) => s.slot);
}

export interface MealReminderCopy {
  breakfast: string;
  lunch: string;
  dinner: string;
  /** One body for all three: the reminder says what to do, never what was missed. */
  body: string;
}

export const MEAL_REMINDER_COPY: Localized<MealReminderCopy> = {
  en: { breakfast: "Breakfast", lunch: "Lunch", dinner: "Dinner", body: "A photo is enough to log it." },
  de: { breakfast: "Frühstück", lunch: "Mittagessen", dinner: "Abendessen", body: "Ein Foto genügt zum Eintragen." },
  fr: { breakfast: "Petit-déjeuner", lunch: "Déjeuner", dinner: "Dîner", body: "Une photo suffit pour l'enregistrer." },
  it: { breakfast: "Colazione", lunch: "Pranzo", dinner: "Cena", body: "Basta una foto per registrarlo." },
  es: { breakfast: "Desayuno", lunch: "Almuerzo", dinner: "Cena", body: "Una foto basta para registrarlo." },
  ru: { breakfast: "Завтрак", lunch: "Обед", dinner: "Ужин", body: "Чтобы записать, хватит одного фото." },
  sq: { breakfast: "Mëngjes", lunch: "Drekë", dinner: "Darkë", body: "Një foto mjafton për ta regjistruar." },
  bg: { breakfast: "Закуска", lunch: "Обяд", dinner: "Вечеря", body: "За запис стига една снимка." },
  te: { breakfast: "అల్పాహారం", lunch: "మధ్యాహ్న భోజనం", dinner: "రాత్రి భోజనం", body: "దీన్ని నమోదు చేయడానికి ఒక ఫోటో చాలు." },
  ta: { breakfast: "காலை உணவு", lunch: "மதிய உணவு", dinner: "இரவு உணவு", body: "இதைப் பதிவுசெய்ய ஒரு புகைப்படம் போதும்." },
  pa: { breakfast: "ਨਾਸ਼ਤਾ", lunch: "ਦੁਪਹਿਰ ਦਾ ਖਾਣਾ", dinner: "ਰਾਤ ਦਾ ਖਾਣਾ", body: "ਇਸ ਨੂੰ ਦਰਜ ਕਰਨ ਲਈ ਇੱਕ ਫ਼ੋਟੋ ਕਾਫ਼ੀ ਹੈ।" },
  or: { breakfast: "ଜଳଖିଆ", lunch: "ମଧ୍ୟାହ୍ନ ଭୋଜନ", dinner: "ରାତ୍ରି ଭୋଜନ", body: "ଲଗ୍ କରିବାକୁ ଗୋଟିଏ ଫଟୋ ଯଥେଷ୍ଟ।" },
  mr: { breakfast: "नाश्ता", lunch: "दुपारचे जेवण", dinner: "रात्रीचे जेवण", body: "नोंदवण्यासाठी एक फोटो पुरेसा आहे." },
  ml: { breakfast: "പ്രഭാതഭക്ഷണം", lunch: "ഉച്ചഭക്ഷണം", dinner: "അത്താഴം", body: "രേഖപ്പെടുത്താൻ ഒരു ഫോട്ടോ മതി." },
  kn: { breakfast: "ಬೆಳಗಿನ ಉಪಾಹಾರ", lunch: "ಮಧ್ಯಾಹ್ನದ ಊಟ", dinner: "ರಾತ್ರಿಯ ಊಟ", body: "ಇದನ್ನು ದಾಖಲಿಸಲು ಒಂದು ಫೋಟೋ ಸಾಕು." },
  gu: { breakfast: "નાસ્તો", lunch: "બપોરનું ભોજન", dinner: "રાતનું ભોજન", body: "તેને નોંધવા માટે એક ફોટો પૂરતો છે." },
  bn: { breakfast: "সকালের নাশতা", lunch: "দুপুরের খাবার", dinner: "রাতের খাবার", body: "লগ করতে একটি ছবিই যথেষ্ট।" },
  "pt-PT": { breakfast: "Pequeno-almoço", lunch: "Almoço", dinner: "Jantar", body: "Uma foto basta para a registar." },
  ms: { breakfast: "Sarapan", lunch: "Makan tengah hari", dinner: "Makan malam", body: "Sekeping foto sudah cukup untuk mencatatnya." },
  ca: { breakfast: "Esmorzar", lunch: "Dinar", dinner: "Sopar", body: "Amb una foto n'hi ha prou per registrar-lo." },
  sl: { breakfast: "Zajtrk", lunch: "Kosilo", dinner: "Večerja", body: "Fotografija je dovolj, da ga zabeležiš." },
  hr: { breakfast: "Doručak", lunch: "Ručak", dinner: "Večera", body: "Za bilježenje je dovoljna fotografija." },
  sk: { breakfast: "Raňajky", lunch: "Obed", dinner: "Večera", body: "Na zapísanie stačí fotka." },
  no: { breakfast: "Frokost", lunch: "Lunsj", dinner: "Middag", body: "Et bilde er nok til å logge det." },
  fi: { breakfast: "Aamiainen", lunch: "Lounas", dinner: "Päivällinen", body: "Kuva riittää kirjaamiseen." },
  da: { breakfast: "Morgenmad", lunch: "Frokost", dinner: "Aftensmad", body: "Et foto er nok til at registrere det." },
  hu: { breakfast: "Reggeli", lunch: "Ebéd", dinner: "Vacsora", body: "Egy fotó elég a rögzítéshez." },
  el: { breakfast: "Πρωινό", lunch: "Μεσημεριανό", dinner: "Βραδινό", body: "Μια φωτογραφία αρκεί για να το καταγράψεις." },
  ro: { breakfast: "Mic dejun", lunch: "Prânz", dinner: "Cină", body: "O fotografie e de ajuns ca s-o înregistrezi." },
  cs: { breakfast: "Snídaně", lunch: "Oběd", dinner: "Večeře", body: "K zapsání stačí fotka." },
  hi: { breakfast: "नाश्ता", lunch: "दोपहर का खाना", dinner: "रात का खाना", body: "इसे दर्ज करने के लिए एक फ़ोटो काफ़ी है।" },
  th: { breakfast: "มื้อเช้า", lunch: "มื้อกลางวัน", dinner: "มื้อเย็น", body: "รูปเดียวก็จดได้แล้ว" },
  sv: { breakfast: "Frukost", lunch: "Lunch", dinner: "Middag", body: "Ett foto räcker för att logga den." },
  uk: { breakfast: "Сніданок", lunch: "Обід", dinner: "Вечеря", body: "Щоб записати, вистачить одного фото." },
  nl: { breakfast: "Ontbijt", lunch: "Lunch", dinner: "Avondeten", body: "Een foto is genoeg om hem te loggen." },
  pl: { breakfast: "Śniadanie", lunch: "Obiad", dinner: "Kolacja", body: "Wystarczy zdjęcie, by go zapisać." },
  tr: { breakfast: "Kahvaltı", lunch: "Öğle yemeği", dinner: "Akşam yemeği", body: "Kaydetmek için bir fotoğraf yeter." },
  "zh-Hant": { breakfast: "早餐", lunch: "午餐", dinner: "晚餐", body: "拍張照片就能記錄。" },
  "zh-Hans": { breakfast: "早餐", lunch: "午餐", dinner: "晚餐", body: "拍张照片就能记录。" },
  ko: { breakfast: "아침", lunch: "점심", dinner: "저녁", body: "사진 한 장이면 기록돼요." },
  ja: { breakfast: "朝食", lunch: "昼食", dinner: "夕食", body: "写真1枚で記録できます。" },
  "pt-BR": { breakfast: "Café da manhã", lunch: "Almoço", dinner: "Jantar", body: "Uma foto basta para registrar." },
  id: { breakfast: "Sarapan", lunch: "Makan siang", dinner: "Makan malam", body: "Cukup satu foto untuk mencatatnya." },
  vi: { breakfast: "Bữa sáng", lunch: "Bữa trưa", dinner: "Bữa tối", body: "Chỉ cần chụp một tấm ảnh là xong." },
};

export const mealReminderCopyFor = (lang: Lang): MealReminderCopy => t(lang)(MEAL_REMINDER_COPY);
