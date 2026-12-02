// The server-rendered share card's own copy (#3876). One table so `localizedGaps` watches every
// language the card can be generated in; the card's fixed marks — kcal, g, calodex, the link —
// are symbols or brand text rather than copy.

import { t, type Localized, type Lang } from "../lang.ts";

export interface MealCardCopy {
  /** The kcal basis until portions land with creator 3/3: this meal, exactly as it was logged. */
  basisMeal: string;
  /** The ⋯ menu row and the preview's title — one phrase because the board uses the same two words. */
  shareCard: string;
}

export const MEAL_CARD_COPY: Localized<MealCardCopy> = {
  en: { basisMeal: "meal as logged", shareCard: "Share card" },
  fr: { basisMeal: "repas tel qu’enregistré", shareCard: "Partager la carte" },
  de: { basisMeal: "Mahlzeit wie erfasst", shareCard: "Karte teilen" },
  it: { basisMeal: "pasto come registrato", shareCard: "Condividi scheda" },
  es: { basisMeal: "comida tal como se registró", shareCard: "Compartir tarjeta" },
  vi: { basisMeal: "bữa ăn như đã ghi", shareCard: "Chia sẻ thẻ" },
  id: { basisMeal: "makanan seperti dicatat", shareCard: "Bagikan kartu" },
  ru: { basisMeal: "записанный приём пищи", shareCard: "Поделиться карточкой" },
  "pt-BR": { basisMeal: "refeição como registrada", shareCard: "Compartilhar cartão" },
  ja: { basisMeal: "記録された食事", shareCard: "カードを共有" },
  ko: { basisMeal: "기록된 식사", shareCard: "카드 공유" },
  "zh-Hans": { basisMeal: "按记录的餐食", shareCard: "分享卡片" },
  "zh-Hant": { basisMeal: "按記錄的餐點", shareCard: "分享卡片" },
  tr: { basisMeal: "kaydedilen öğün", shareCard: "Kartı paylaş" },
  pl: { basisMeal: "zapisany posiłek", shareCard: "Udostępnij kartę" },
  nl: { basisMeal: "maaltijd zoals vastgelegd", shareCard: "Kaart delen" },
  uk: { basisMeal: "записаний прийом їжі", shareCard: "Поділитися карткою" },
  sv: { basisMeal: "måltid som loggats", shareCard: "Dela kort" },
  th: { basisMeal: "มื้ออาหารตามที่บันทึก", shareCard: "แชร์การ์ด" },
  hi: { basisMeal: "दर्ज किया गया भोजन", shareCard: "कार्ड साझा करें" },
  cs: { basisMeal: "zaznamenané jídlo", shareCard: "Sdílet kartu" },
  ro: { basisMeal: "masa așa cum a fost înregistrată", shareCard: "Partajează cardul" },
  el: { basisMeal: "γεύμα όπως καταγράφηκε", shareCard: "Κοινοποίηση κάρτας" },
  hu: { basisMeal: "rögzített étkezés", shareCard: "Kártya megosztása" },
  da: { basisMeal: "måltid som registreret", shareCard: "Del kort" },
  fi: { basisMeal: "ateria kirjattuna", shareCard: "Jaa kortti" },
  no: { basisMeal: "måltid som registrert", shareCard: "Del kort" },
  sk: { basisMeal: "zaznamenané jedlo", shareCard: "Zdieľať kartu" },
  hr: { basisMeal: "zabilježeni obrok", shareCard: "Podijeli karticu" },
  sl: { basisMeal: "zabeležen obrok", shareCard: "Deli kartico" },
  ca: { basisMeal: "àpat tal com s’ha registrat", shareCard: "Comparteix la targeta" },
  ms: { basisMeal: "hidangan seperti direkodkan", shareCard: "Kongsi kad" },
  "pt-PT": { basisMeal: "refeição como registada", shareCard: "Partilhar cartão" },
  bn: { basisMeal: "লেখা খাবার অনুযায়ী", shareCard: "কার্ড শেয়ার করুন" },
  gu: { basisMeal: "નોંધેલું ભોજન", shareCard: "કાર્ડ શેર કરો" },
  kn: { basisMeal: "ದಾಖಲಿಸಿದ ಊಟ", shareCard: "ಕಾರ್ಡ್ ಹಂಚಿಕೊಳ್ಳಿ" },
  ml: { basisMeal: "രേഖപ്പെടുത്തിയ ഭക്ഷണം", shareCard: "കാർഡ് പങ്കിടുക" },
  mr: { basisMeal: "नोंदवलेले जेवण", shareCard: "कार्ड शेअर करा" },
  or: { basisMeal: "ଲେଖାଯାଇଥିବା ଖାଦ୍ୟ", shareCard: "କାର୍ଡ ସେୟାର କରନ୍ତୁ" },
  pa: { basisMeal: "ਦਰਜ ਕੀਤਾ ਭੋਜਨ", shareCard: "ਕਾਰਡ ਸਾਂਝਾ ਕਰੋ" },
  ta: { basisMeal: "பதிவுசெய்யப்பட்ட உணவு", shareCard: "அட்டையைப் பகிர்" },
  te: { basisMeal: "నమోదు చేసిన భోజనం", shareCard: "కార్డ్ షేర్ చేయండి" },
  bg: { basisMeal: "записаното хранене", shareCard: "Сподели картата" },
  sq: { basisMeal: "vaktin si u regjistrua", shareCard: "Ndaj kartën" },
};

export const mealCardCopyFor = (lang: Lang): MealCardCopy => t(lang)(MEAL_CARD_COPY);

/**
 * The scripts the card renderer can actually draw. resvg shapes NO complex script (proven at the
 * font work for #3876: no Indic reordering, no Arabic joining, not even a Latin ligature), so the
 * Indic locales and `ar` get no card — their Share is the text line (#3875), which renders in the
 * client itself. Indic shaping is ieat-app#3884. Cyrillic, Greek, CJK and Thai need no reordering
 * and render correctly; a dish name typed in an unsupported script under a SUPPORTED locale is the
 * known, accepted edge — the row stays because the locale's own copy renders.
 */
export const shareCardSupported = (lang: Lang): boolean =>
  !(["hi", "mr", "bn", "gu", "kn", "ml", "or", "pa", "ta", "te", "ar"] as readonly Lang[]).includes(lang);
