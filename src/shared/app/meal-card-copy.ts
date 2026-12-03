// The server-rendered share card's own copy (#3876). One table so `localizedGaps` watches every
// language the card can be generated in; the card's fixed marks — kcal, g, calodex, the link —
// are symbols or brand text rather than copy.

import { t, type Localized, type Lang } from "../lang.ts";

export interface MealCardCopy {
  /** The kcal basis until portions land with creator 3/3: this meal, exactly as it was logged. */
  basisMeal: string;
  /** The ⋯ menu row and the preview's title — one phrase because the board uses the same two words. */
  shareCard: string;
  /** The card-preview toggle: whether the dish name is drawn on the image. */
  showMealName: string;
}

export const MEAL_CARD_COPY: Localized<MealCardCopy> = {
  en: { basisMeal: "meal as logged", shareCard: "Share card", showMealName: "Show meal name" },
  fr: { basisMeal: "repas tel qu’enregistré", shareCard: "Partager la carte", showMealName: "Afficher le nom du plat" },
  de: { basisMeal: "Mahlzeit wie erfasst", shareCard: "Karte teilen", showMealName: "Gerichtsname anzeigen" },
  it: { basisMeal: "pasto come registrato", shareCard: "Condividi scheda", showMealName: "Mostra il nome del piatto" },
  es: { basisMeal: "comida tal como se registró", shareCard: "Compartir tarjeta", showMealName: "Mostrar el nombre del plato" },
  vi: { basisMeal: "bữa ăn như đã ghi", shareCard: "Chia sẻ thẻ", showMealName: "Hiện tên món ăn" },
  id: { basisMeal: "makanan seperti dicatat", shareCard: "Bagikan kartu", showMealName: "Tampilkan nama hidangan" },
  ru: { basisMeal: "записанный приём пищи", shareCard: "Поделиться карточкой", showMealName: "Показывать название блюда" },
  "pt-BR": { basisMeal: "refeição como registrada", shareCard: "Compartilhar cartão", showMealName: "Mostrar nome do prato" },
  ja: { basisMeal: "記録された食事", shareCard: "カードを共有", showMealName: "料理名を表示" },
  ko: { basisMeal: "기록된 식사", shareCard: "카드 공유", showMealName: "요리 이름 표시" },
  "zh-Hans": { basisMeal: "按记录的餐食", shareCard: "分享卡片", showMealName: "显示菜品名称" },
  "zh-Hant": { basisMeal: "按記錄的餐點", shareCard: "分享卡片", showMealName: "顯示菜餚名稱" },
  tr: { basisMeal: "kaydedilen öğün", shareCard: "Kartı paylaş", showMealName: "Yemek adını göster" },
  pl: { basisMeal: "zapisany posiłek", shareCard: "Udostępnij kartę", showMealName: "Pokaż nazwę dania" },
  nl: { basisMeal: "maaltijd zoals vastgelegd", shareCard: "Kaart delen", showMealName: "Gerechtnaam weergeven" },
  uk: { basisMeal: "записаний прийом їжі", shareCard: "Поділитися карткою", showMealName: "Показувати назву страви" },
  sv: { basisMeal: "måltid som loggats", shareCard: "Dela kort", showMealName: "Visa rättens namn" },
  th: { basisMeal: "มื้ออาหารตามที่บันทึก", shareCard: "แชร์การ์ด", showMealName: "แสดงชื่อจานอาหาร" },
  hi: { basisMeal: "दर्ज किया गया भोजन", shareCard: "कार्ड साझा करें", showMealName: "भोजन का नाम दिखाएँ" },
  cs: { basisMeal: "zaznamenané jídlo", shareCard: "Sdílet kartu", showMealName: "Zobrazit název jídla" },
  ro: { basisMeal: "masa așa cum a fost înregistrată", shareCard: "Partajează cardul", showMealName: "Afișează numele preparatului" },
  el: { basisMeal: "γεύμα όπως καταγράφηκε", shareCard: "Κοινοποίηση κάρτας", showMealName: "Εμφάνιση ονόματος πιάτου" },
  hu: { basisMeal: "rögzített étkezés", shareCard: "Kártya megosztása", showMealName: "Étel nevének megjelenítése" },
  da: { basisMeal: "måltid som registreret", shareCard: "Del kort", showMealName: "Vis rettens navn" },
  fi: { basisMeal: "ateria kirjattuna", shareCard: "Jaa kortti", showMealName: "Näytä annoksen nimi" },
  no: { basisMeal: "måltid som registrert", shareCard: "Del kort", showMealName: "Vis rettens navn" },
  sk: { basisMeal: "zaznamenané jedlo", shareCard: "Zdieľať kartu", showMealName: "Zobraziť názov jedla" },
  hr: { basisMeal: "zabilježeni obrok", shareCard: "Podijeli karticu", showMealName: "Prikaži naziv jela" },
  sl: { basisMeal: "zabeležen obrok", shareCard: "Deli kartico", showMealName: "Prikaži ime jedi" },
  ca: { basisMeal: "àpat tal com s’ha registrat", shareCard: "Comparteix la targeta", showMealName: "Mostra el nom del plat" },
  ms: { basisMeal: "hidangan seperti direkodkan", shareCard: "Kongsi kad", showMealName: "Tunjukkan nama hidangan" },
  "pt-PT": { basisMeal: "refeição como registada", shareCard: "Partilhar cartão", showMealName: "Mostrar nome do prato" },
  bn: { basisMeal: "লেখা খাবার অনুযায়ী", shareCard: "কার্ড শেয়ার করুন", showMealName: "খাবারের নাম দেখান" },
  gu: { basisMeal: "નોંધેલું ભોજન", shareCard: "કાર્ડ શેર કરો", showMealName: "ભોજનનું નામ બતાવો" },
  kn: { basisMeal: "ದಾಖಲಿಸಿದ ಊಟ", shareCard: "ಕಾರ್ಡ್ ಹಂಚಿಕೊಳ್ಳಿ", showMealName: "ಊಟದ ಹೆಸರನ್ನು ತೋರಿಸಿ" },
  ml: { basisMeal: "രേഖപ്പെടുത്തിയ ഭക്ഷണം", shareCard: "കാർഡ് പങ്കിടുക", showMealName: "ഭക്ഷണത്തിന്റെ പേര് കാണിക്കുക" },
  mr: { basisMeal: "नोंदवलेले जेवण", shareCard: "कार्ड शेअर करा", showMealName: "जेवणाचे नाव दाखवा" },
  or: { basisMeal: "ଲେଖାଯାଇଥିବା ଖାଦ୍ୟ", shareCard: "କାର୍ଡ ସେୟାର କରନ୍ତୁ", showMealName: "ଖାଦ୍ୟର ନାମ ଦେଖାନ୍ତୁ" },
  pa: { basisMeal: "ਦਰਜ ਕੀਤਾ ਭੋਜਨ", shareCard: "ਕਾਰਡ ਸਾਂਝਾ ਕਰੋ", showMealName: "ਭੋਜਨ ਦਾ ਨਾਮ ਦਿਖਾਓ" },
  ta: { basisMeal: "பதிவுசெய்யப்பட்ட உணவு", shareCard: "அட்டையைப் பகிர்", showMealName: "உணவின் பெயரைக் காட்டு" },
  te: { basisMeal: "నమోదు చేసిన భోజనం", shareCard: "కార్డ్ షేర్ చేయండి", showMealName: "భోజనం పేరును చూపండి" },
  bg: { basisMeal: "записаното хранене", shareCard: "Сподели картата", showMealName: "Показвай името на ястието" },
  sq: { basisMeal: "vaktin si u regjistrua", shareCard: "Ndaj kartën", showMealName: "Shfaq emrin e pjatës" },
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
