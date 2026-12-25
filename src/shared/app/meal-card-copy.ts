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
  /** The preview's switches and field (q168): the viewfinder corners, the kcal badge, and the custom headline. */
  showFrame: string;
  showCalories: string;
  yourText: string;
}

export const MEAL_CARD_COPY: Localized<MealCardCopy> = {
  en: { basisMeal: "meal as logged", shareCard: "Share card", showMealName: "Show meal name", showFrame: "Frame", showCalories: "Calories", yourText: "Your text (optional)" },
  fr: { basisMeal: "repas tel qu’enregistré", shareCard: "Partager la carte", showMealName: "Afficher le nom du plat", showFrame: "Cadre", showCalories: "Calories", yourText: "Votre texte (facultatif)" },
  de: { basisMeal: "Mahlzeit wie erfasst", shareCard: "Karte teilen", showMealName: "Gerichtsname anzeigen", showFrame: "Rahmen", showCalories: "Kalorien", yourText: "Dein Text (optional)" },
  it: { basisMeal: "pasto come registrato", shareCard: "Condividi scheda", showMealName: "Mostra il nome del piatto", showFrame: "Cornice", showCalories: "Calorie", yourText: "Il tuo testo (facoltativo)" },
  es: { basisMeal: "comida tal como se registró", shareCard: "Compartir tarjeta", showMealName: "Mostrar el nombre del plato", showFrame: "Marco", showCalories: "Calorías", yourText: "Tu texto (opcional)" },
  vi: { basisMeal: "bữa ăn như đã ghi", shareCard: "Chia sẻ thẻ", showMealName: "Hiện tên món ăn", showFrame: "Khung", showCalories: "Calo", yourText: "Văn bản của bạn (tùy chọn)" },
  id: { basisMeal: "makanan seperti dicatat", shareCard: "Bagikan kartu", showMealName: "Tampilkan nama hidangan", showFrame: "Bingkai", showCalories: "Kalori", yourText: "Teks Anda (opsional)" },
  ru: { basisMeal: "записанный приём пищи", shareCard: "Поделиться карточкой", showMealName: "Показывать название блюда", showFrame: "Рамка", showCalories: "Калории", yourText: "Твой текст (необязательно)" },
  "pt-BR": { basisMeal: "refeição como registrada", shareCard: "Compartilhar cartão", showMealName: "Mostrar nome do prato", showFrame: "Moldura", showCalories: "Calorias", yourText: "Seu texto (opcional)" },
  ja: { basisMeal: "記録された食事", shareCard: "カードを共有", showMealName: "料理名を表示", showFrame: "フレーム", showCalories: "カロリー", yourText: "テキスト（任意）" },
  ko: { basisMeal: "기록된 식사", shareCard: "카드 공유", showMealName: "요리 이름 표시", showFrame: "프레임", showCalories: "칼로리", yourText: "내 문구 (선택)" },
  "zh-Hans": { basisMeal: "按记录的餐食", shareCard: "分享卡片", showMealName: "显示菜品名称", showFrame: "边框", showCalories: "热量", yourText: "自定义文字（可选）" },
  "zh-Hant": { basisMeal: "按記錄的餐點", shareCard: "分享卡片", showMealName: "顯示菜餚名稱", showFrame: "邊框", showCalories: "熱量", yourText: "自訂文字（選填）" },
  tr: { basisMeal: "kaydedilen öğün", shareCard: "Kartı paylaş", showMealName: "Yemek adını göster", showFrame: "Çerçeve", showCalories: "Kalori", yourText: "Metniniz (isteğe bağlı)" },
  pl: { basisMeal: "zapisany posiłek", shareCard: "Udostępnij kartę", showMealName: "Pokaż nazwę dania", showFrame: "Ramka", showCalories: "Kalorie", yourText: "Twój tekst (opcjonalnie)" },
  nl: { basisMeal: "maaltijd zoals vastgelegd", shareCard: "Kaart delen", showMealName: "Gerechtnaam weergeven", showFrame: "Kader", showCalories: "Calorieën", yourText: "Jouw tekst (optioneel)" },
  uk: { basisMeal: "записаний прийом їжі", shareCard: "Поділитися карткою", showMealName: "Показувати назву страви", showFrame: "Рамка", showCalories: "Калорії", yourText: "Ваш текст (необов’язково)" },
  sv: { basisMeal: "måltid som loggats", shareCard: "Dela kort", showMealName: "Visa rättens namn", showFrame: "Ram", showCalories: "Kalorier", yourText: "Din text (valfritt)" },
  th: { basisMeal: "มื้ออาหารตามที่บันทึก", shareCard: "แชร์การ์ด", showMealName: "แสดงชื่อจานอาหาร", showFrame: "กรอบ", showCalories: "แคลอรี่", yourText: "ข้อความของคุณ (ไม่บังคับ)" },
  hi: { basisMeal: "दर्ज किया गया भोजन", shareCard: "कार्ड साझा करें", showMealName: "भोजन का नाम दिखाएँ", showFrame: "फ़्रेम", showCalories: "कैलोरी", yourText: "आपका टेक्स्ट (वैकल्पिक)" },
  cs: { basisMeal: "zaznamenané jídlo", shareCard: "Sdílet kartu", showMealName: "Zobrazit název jídla", showFrame: "Rámeček", showCalories: "Kalorie", yourText: "Váš text (volitelné)" },
  ro: { basisMeal: "masa așa cum a fost înregistrată", shareCard: "Partajează cardul", showMealName: "Afișează numele preparatului", showFrame: "Cadru", showCalories: "Calorii", yourText: "Textul tău (opțional)" },
  el: { basisMeal: "γεύμα όπως καταγράφηκε", shareCard: "Κοινοποίηση κάρτας", showMealName: "Εμφάνιση ονόματος πιάτου", showFrame: "Πλαίσιο", showCalories: "Θερμίδες", yourText: "Το κείμενό σας (προαιρετικό)" },
  hu: { basisMeal: "rögzített étkezés", shareCard: "Kártya megosztása", showMealName: "Étel nevének megjelenítése", showFrame: "Keret", showCalories: "Kalória", yourText: "Saját szöveged (nem kötelező)" },
  da: { basisMeal: "måltid som registreret", shareCard: "Del kort", showMealName: "Vis rettens navn", showFrame: "Ramme", showCalories: "Kalorier", yourText: "Din tekst (valgfri)" },
  fi: { basisMeal: "ateria kirjattuna", shareCard: "Jaa kortti", showMealName: "Näytä annoksen nimi", showFrame: "Kehys", showCalories: "Kalorit", yourText: "Oma tekstisi (valinnainen)" },
  no: { basisMeal: "måltid som registrert", shareCard: "Del kort", showMealName: "Vis rettens navn", showFrame: "Ramme", showCalories: "Kalorier", yourText: "Din tekst (valgfritt)" },
  sk: { basisMeal: "zaznamenané jedlo", shareCard: "Zdieľať kartu", showMealName: "Zobraziť názov jedla", showFrame: "Rámček", showCalories: "Kalórie", yourText: "Váš text (voliteľné)" },
  hr: { basisMeal: "zabilježeni obrok", shareCard: "Podijeli karticu", showMealName: "Prikaži naziv jela", showFrame: "Okvir", showCalories: "Kalorije", yourText: "Vaš tekst (neobavezno)" },
  sl: { basisMeal: "zabeležen obrok", shareCard: "Deli kartico", showMealName: "Prikaži ime jedi", showFrame: "Okvir", showCalories: "Kalorije", yourText: "Vaše besedilo (neobvezno)" },
  ca: { basisMeal: "àpat tal com s’ha registrat", shareCard: "Comparteix la targeta", showMealName: "Mostra el nom del plat", showFrame: "Marc", showCalories: "Calories", yourText: "El teu text (opcional)" },
  ms: { basisMeal: "hidangan seperti direkodkan", shareCard: "Kongsi kad", showMealName: "Tunjukkan nama hidangan", showFrame: "Bingkai", showCalories: "Kalori", yourText: "Teks anda (pilihan)" },
  "pt-PT": { basisMeal: "refeição como registada", shareCard: "Partilhar cartão", showMealName: "Mostrar nome do prato", showFrame: "Moldura", showCalories: "Calorias", yourText: "O seu texto (opcional)" },
  bn: { basisMeal: "লেখা খাবার অনুযায়ী", shareCard: "কার্ড শেয়ার করুন", showMealName: "খাবারের নাম দেখান", showFrame: "ফ্রেম", showCalories: "ক্যালরি", yourText: "আপনার লেখা (ঐচ্ছিক)" },
  gu: { basisMeal: "નોંધેલું ભોજન", shareCard: "કાર્ડ શેર કરો", showMealName: "ભોજનનું નામ બતાવો", showFrame: "ફ્રેમ", showCalories: "કેલરી", yourText: "તમારું લખાણ (વૈકલ્પિક)" },
  kn: { basisMeal: "ದಾಖಲಿಸಿದ ಊಟ", shareCard: "ಕಾರ್ಡ್ ಹಂಚಿಕೊಳ್ಳಿ", showMealName: "ಊಟದ ಹೆಸರನ್ನು ತೋರಿಸಿ", showFrame: "ಫ್ರೇಮ್", showCalories: "ಕ್ಯಾಲೊರಿಗಳು", yourText: "ನಿಮ್ಮ ಪಠ್ಯ (ಐಚ್ಛಿಕ)" },
  ml: { basisMeal: "രേഖപ്പെടുത്തിയ ഭക്ഷണം", shareCard: "കാർഡ് പങ്കിടുക", showMealName: "ഭക്ഷണത്തിന്റെ പേര് കാണിക്കുക", showFrame: "ഫ്രെയിം", showCalories: "കലോറി", yourText: "നിങ്ങളുടെ വാചകം (ഓപ്ഷണൽ)" },
  mr: { basisMeal: "नोंदवलेले जेवण", shareCard: "कार्ड शेअर करा", showMealName: "जेवणाचे नाव दाखवा", showFrame: "फ्रेम", showCalories: "कॅलरी", yourText: "तुमचा मजकूर (ऐच्छिक)" },
  or: { basisMeal: "ଲେଖାଯାଇଥିବା ଖାଦ୍ୟ", shareCard: "କାର୍ଡ ସେୟାର କରନ୍ତୁ", showMealName: "ଖାଦ୍ୟର ନାମ ଦେଖାନ୍ତୁ", showFrame: "ଫ୍ରେମ୍", showCalories: "କ୍ୟାଲୋରୀ", yourText: "ଆପଣଙ୍କ ଲେଖା (ଇଚ୍ଛାଧୀନ)" },
  pa: { basisMeal: "ਦਰਜ ਕੀਤਾ ਭੋਜਨ", shareCard: "ਕਾਰਡ ਸਾਂਝਾ ਕਰੋ", showMealName: "ਭੋਜਨ ਦਾ ਨਾਮ ਦਿਖਾਓ", showFrame: "ਫਰੇਮ", showCalories: "ਕੈਲੋਰੀ", yourText: "ਤੁਹਾਡਾ ਲਿਖਤ (ਵਿਕਲਪਿਕ)" },
  ta: { basisMeal: "பதிவுசெய்யப்பட்ட உணவு", shareCard: "அட்டையைப் பகிர்", showMealName: "உணவின் பெயரைக் காட்டு", showFrame: "சட்டம்", showCalories: "கலோரிகள்", yourText: "உங்கள் உரை (விருப்பம்)" },
  te: { basisMeal: "నమోదు చేసిన భోజనం", shareCard: "కార్డ్ షేర్ చేయండి", showMealName: "భోజనం పేరును చూపండి", showFrame: "ఫ్రేమ్", showCalories: "కేలరీలు", yourText: "మీ వచనం (ఐచ్ఛికం)" },
  bg: { basisMeal: "записаното хранене", shareCard: "Сподели картата", showMealName: "Показвай името на ястието", showFrame: "Рамка", showCalories: "Калории", yourText: "Вашият текст (по избор)" },
  sq: { basisMeal: "vaktin si u regjistrua", shareCard: "Ndaj kartën", showMealName: "Shfaq emrin e pjatës", showFrame: "Korniza", showCalories: "Kaloritë", yourText: "Teksti juaj (opsional)" },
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
