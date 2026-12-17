// The "How we calculate · Sources" page's words: one heading and one plain sentence per topic in
// `SOURCE_TOPIC_ORDER`, then food values. The citations themselves are `sources.ts`; `{cite}` in
// `opens` is one of them. No sentence here may make a health claim (`claims.test.ts` walks it).

import { t, type Localized } from "../lang.ts";
import type { Lang } from "../types.ts";
import type { SourceTopic } from "../sources.ts";

export interface SourcesCopy {
  /** The row under a meal result that opens the page. */
  entry: string;
  /** Settings' permanent entry. */
  settingsEntry: string;
  /** The page title. */
  title: string;
  /** The Back control's aria-label. */
  back: string;
  /** Under the title. */
  estimate: string;
  /** One heading + one plain sentence per topic, in SOURCE_TOPIC_ORDER, then food values. */
  topics: Record<SourceTopic | "foods", { title: string; body: string }>;
  /** Aria label for the page's links: "{cite}, opens in a new window" — keep {cite}. */
  opens: string;
}

export const SOURCES_COPY: Localized<SourcesCopy> = {
  en: {
    entry: "How we calculate · Sources", settingsEntry: "Sources & methodology", title: "How we calculate", back: "Back",
    estimate: "Meal numbers are estimates, not medical advice.",
    topics: {
      target: { title: "Daily calorie target", body: "Your resting energy from age, height, weight and sex, times your activity. To weigh less, we take off at most a fifth of that; to weigh more, we add at most 15%. Both caps are our own rule. The target never goes below a minimum." },
      macros: { title: "Protein, fat and carbs", body: "Protein from your body weight, fat as a share of calories, carbs from what is left." },
      score: { title: "Health score", body: "Protein, fibre, saturated fat, sugar and salt per calorie. Saturated fat, salt and fibre are measured against the guidance below; the protein and sugar lines and all the points are our own rule." },
      verdicts: { title: "Meal notes", body: "A meal above a third of your day's calories reads high; even above half, calories never read very high. Those splits are our own rule. Saturated fat and salt notes appear only for a limit you told us about, measured against these daily limits." },
      foods: { title: "Food values", body: "Nutrients per ingredient come from national food composition tables." },
    },
    opens: "{cite}, opens in a new window",
  },
  fr: {
    entry: "Comment on calcule · Sources", settingsEntry: "Sources et méthodologie", title: "Comment on calcule", back: "Retour",
    estimate: "Les chiffres des repas sont des estimations, pas un avis médical.",
    topics: {
      target: { title: "Objectif calorique du jour", body: "Ta dépense au repos selon ton âge, ta taille, ton poids et ton sexe, multipliée par ton activité. Pour peser moins, on retire au plus un cinquième ; pour peser plus, on ajoute au plus 15 %. Ces deux plafonds sont notre propre règle. L’objectif ne descend jamais sous un minimum." },
      macros: { title: "Protéines, lipides et glucides", body: "Les protéines selon ton poids, les lipides en part des calories, les glucides avec le reste." },
      score: { title: "Score santé", body: "Protéines, fibres, graisses saturées, sucre et sel par calorie. Les graisses saturées, le sel et les fibres sont comparés aux recommandations ci-dessous ; les seuils de protéines et de sucre et tous les points sont notre propre règle." },
      verdicts: { title: "Notes sur les repas", body: "Un repas au-delà d’un tiers des calories de ta journée est noté élevé ; même au-delà de la moitié, les calories ne sont jamais notées très élevées. Ce découpage est notre propre règle. Les notes sur les graisses saturées et le sel n’apparaissent que pour une limite que tu nous as indiquée, comparée à ces limites journalières." },
      foods: { title: "Valeurs des aliments", body: "Les nutriments de chaque ingrédient viennent des tables nationales de composition des aliments." },
    },
    opens: "{cite}, s’ouvre dans une nouvelle fenêtre",
  },
  de: {
    entry: "So rechnen wir · Quellen", settingsEntry: "Quellen und Methodik", title: "So rechnen wir", back: "Zurück",
    estimate: "Die Zahlen zu Mahlzeiten sind Schätzungen, keine medizinische Beratung.",
    topics: {
      target: { title: "Tägliches Kalorienziel", body: "Dein Ruheumsatz aus Alter, Größe, Gewicht und Geschlecht, mal deine Aktivität. Um weniger zu wiegen, ziehen wir höchstens ein Fünftel davon ab; um mehr zu wiegen, legen wir höchstens 15 % drauf. Beide Grenzen sind unsere eigene Regel. Das Ziel fällt nie unter ein Minimum." },
      macros: { title: "Eiweiß, Fett und Kohlenhydrate", body: "Eiweiß nach deinem Körpergewicht, Fett als Anteil der Kalorien, Kohlenhydrate aus dem Rest." },
      score: { title: "Gesundheitsscore", body: "Eiweiß, Ballaststoffe, gesättigte Fette, Zucker und Salz pro Kalorie. Gesättigte Fette, Salz und Ballaststoffe werden an den Empfehlungen unten gemessen; die Schwellen für Eiweiß und Zucker und alle Punkte sind unsere eigene Regel." },
      verdicts: { title: "Hinweise zu Mahlzeiten", body: "Eine Mahlzeit über einem Drittel deiner Tageskalorien gilt als hoch; selbst über der Hälfte gelten Kalorien nie als sehr hoch. Diese Einteilung ist unsere eigene Regel. Hinweise zu gesättigten Fetten und Salz erscheinen nur für einen Grenzwert, den du uns genannt hast, gemessen an diesen Tageswerten." },
      foods: { title: "Nährwerte", body: "Die Nährstoffe jeder Zutat stammen aus nationalen Lebensmitteltabellen." },
    },
    opens: "{cite}, öffnet in einem neuen Fenster",
  },
  it: {
    entry: "Come calcoliamo · Fonti", settingsEntry: "Fonti e metodologia", title: "Come calcoliamo", back: "Indietro",
    estimate: "I numeri dei pasti sono stime, non consigli medici.",
    topics: {
      target: { title: "Obiettivo calorico giornaliero", body: "Il tuo dispendio a riposo da età, altezza, peso e sesso, moltiplicato per la tua attività. Per pesare meno togliamo al massimo un quinto; per pesare di più aggiungiamo al massimo il 15%. Entrambi i limiti sono una nostra regola. L’obiettivo non scende mai sotto un minimo." },
      macros: { title: "Proteine, grassi e carboidrati", body: "Le proteine dal tuo peso, i grassi come quota delle calorie, i carboidrati da ciò che resta." },
      score: { title: "Punteggio salute", body: "Proteine, fibre, grassi saturi, zuccheri e sale per caloria. Grassi saturi, sale e fibre sono confrontati con le linee guida qui sotto; le soglie di proteine e zuccheri e tutti i punti sono una nostra regola." },
      verdicts: { title: "Note sui pasti", body: "Un pasto sopra un terzo delle calorie della giornata risulta alto; anche sopra la metà, le calorie non risultano mai molto alte. Questa soglia è una nostra regola. Le note su grassi saturi e sale compaiono solo per un limite che ci hai indicato, misurato su questi limiti giornalieri." },
      foods: { title: "Valori degli alimenti", body: "I nutrienti di ogni ingrediente vengono dalle tabelle nazionali di composizione degli alimenti." },
    },
    opens: "{cite}, si apre in una nuova finestra",
  },
  es: {
    entry: "Cómo calculamos · Fuentes", settingsEntry: "Fuentes y metodología", title: "Cómo calculamos", back: "Atrás",
    estimate: "Los números de las comidas son estimaciones, no consejo médico.",
    topics: {
      target: { title: "Objetivo diario de calorías", body: "Tu gasto en reposo según edad, altura, peso y sexo, por tu actividad. Para pesar menos, restamos como máximo una quinta parte; para pesar más, sumamos como máximo un 15 %. Ambos topes son una regla nuestra. El objetivo nunca baja de un mínimo." },
      macros: { title: "Proteína, grasa y carbohidratos", body: "La proteína según tu peso, la grasa como parte de las calorías y los carbohidratos con lo que queda." },
      score: { title: "Puntuación de salud", body: "Proteína, fibra, grasa saturada, azúcar y sal por caloría. La grasa saturada, la sal y la fibra se comparan con las pautas de abajo; los umbrales de proteína y azúcar y todos los puntos son una regla nuestra." },
      verdicts: { title: "Notas de comidas", body: "Una comida por encima de un tercio de las calorías del día se marca como alta; incluso por encima de la mitad, las calorías nunca se marcan como muy altas. Ese reparto es una regla nuestra. Las notas sobre grasa saturada y sal solo aparecen para un límite que nos indicaste, medido con estos límites diarios." },
      foods: { title: "Valores de los alimentos", body: "Los nutrientes de cada ingrediente vienen de las tablas nacionales de composición de alimentos." },
    },
    opens: "{cite}, se abre en una ventana nueva",
  },
  vi: {
    entry: "Cách chúng tôi tính · Nguồn", settingsEntry: "Nguồn và phương pháp", title: "Cách chúng tôi tính", back: "Quay lại",
    estimate: "Số liệu bữa ăn là ước tính, không phải lời khuyên y tế.",
    topics: {
      target: { title: "Mục tiêu calo mỗi ngày", body: "Năng lượng nghỉ của bạn theo tuổi, chiều cao, cân nặng và giới tính, nhân với mức vận động. Với mục tiêu cân nặng thấp hơn, chúng tôi bớt tối đa một phần năm; với mục tiêu cân nặng cao hơn, chúng tôi thêm tối đa 15%. Cả hai mức trần là quy tắc riêng của chúng tôi. Mục tiêu không bao giờ thấp hơn một mức tối thiểu." },
      macros: { title: "Đạm, chất béo và tinh bột", body: "Đạm theo cân nặng của bạn, chất béo theo tỷ lệ calo, tinh bột từ phần còn lại." },
      score: { title: "Điểm sức khỏe", body: "Đạm, chất xơ, chất béo bão hòa, đường và muối trên mỗi calo. Chất béo bão hòa, muối và chất xơ được so với các hướng dẫn bên dưới; ngưỡng đạm và đường cùng toàn bộ cách cho điểm là quy tắc riêng của chúng tôi." },
      verdicts: { title: "Ghi chú bữa ăn", body: "Bữa ăn vượt một phần ba lượng calo trong ngày được ghi là cao; ngay cả khi vượt một nửa, calo cũng không bao giờ được ghi là rất cao. Cách chia này là quy tắc riêng của chúng tôi. Ghi chú về chất béo bão hòa và muối chỉ hiện với giới hạn bạn đã cho chúng tôi biết, đo theo các giới hạn hằng ngày này." },
      foods: { title: "Giá trị thực phẩm", body: "Dưỡng chất của từng nguyên liệu lấy từ bảng thành phần thực phẩm quốc gia." },
    },
    opens: "{cite}, mở trong cửa sổ mới",
  },
  id: {
    entry: "Cara kami menghitung · Sumber", settingsEntry: "Sumber dan metodologi", title: "Cara kami menghitung", back: "Kembali",
    estimate: "Angka makanan adalah perkiraan, bukan saran medis.",
    topics: {
      target: { title: "Target kalori harian", body: "Energi istirahatmu dari usia, tinggi, berat, dan jenis kelamin, dikali aktivitasmu. Untuk target berat lebih rendah, kami kurangi paling banyak seperlimanya; untuk target berat lebih tinggi, kami tambah paling banyak 15%. Kedua batas itu aturan kami sendiri. Target tidak pernah di bawah batas minimum." },
      macros: { title: "Protein, lemak, dan karbohidrat", body: "Protein dari berat badanmu, lemak sebagai porsi kalori, karbohidrat dari sisanya." },
      score: { title: "Skor kesehatan", body: "Protein, serat, lemak jenuh, gula, dan garam per kalori. Lemak jenuh, garam, dan serat diukur dengan panduan di bawah; ambang protein dan gula serta semua poinnya adalah aturan kami sendiri." },
      verdicts: { title: "Catatan makanan", body: "Makanan di atas sepertiga kalori harianmu tergolong tinggi; bahkan di atas setengahnya, kalori tidak pernah tergolong sangat tinggi. Pembagian itu aturan kami sendiri. Catatan lemak jenuh dan garam hanya muncul untuk batas yang kamu beri tahu, diukur dengan batas harian ini." },
      foods: { title: "Nilai makanan", body: "Nutrisi tiap bahan berasal dari tabel komposisi pangan nasional." },
    },
    opens: "{cite}, terbuka di jendela baru",
  },
  ru: {
    entry: "Как мы считаем · Источники", settingsEntry: "Источники и методология", title: "Как мы считаем", back: "Назад",
    estimate: "Цифры по еде — оценка, а не медицинская рекомендация.",
    topics: {
      target: { title: "Дневная норма калорий", body: "Расход в покое по возрасту, росту, весу и полу, умноженный на активность. Чтобы весить меньше, мы вычитаем не больше пятой части; чтобы весить больше — добавляем не больше 15%. Оба ограничения — наше собственное правило. Норма никогда не опускается ниже минимума." },
      macros: { title: "Белки, жиры и углеводы", body: "Белок — от массы тела, жиры — как доля калорий, углеводы — из остатка." },
      score: { title: "Оценка питания", body: "Белок, клетчатка, насыщенные жиры, сахар и соль на калорию. Насыщенные жиры, соль и клетчатка сверяются с рекомендациями ниже; пороги по белку и сахару и все баллы — наше собственное правило." },
      verdicts: { title: "Заметки о еде", body: "Приём пищи больше трети дневных калорий считается высоким; даже больше половины калории никогда не считаются очень высокими. Это деление — наше собственное правило. Заметки о насыщенных жирах и соли появляются только для лимита из твоих настроек и сверяются с этими дневными нормами." },
      foods: { title: "Состав продуктов", body: "Нутриенты каждого ингредиента взяты из национальных таблиц химического состава продуктов." },
    },
    opens: "{cite}, откроется в новом окне",
  },
  sq: {
    entry: "Si llogarisim · Burimet", settingsEntry: "Burimet dhe metodologjia", title: "Si llogarisim", back: "Mbrapa",
    estimate: "Numrat e vakteve janë vlerësime, jo këshillë mjekësore.",
    topics: {
      target: { title: "Objektivi ditor i kalorive", body: "Energjia jote në pushim nga mosha, gjatësia, pesha dhe gjinia, shumëzuar me aktivitetin. Për të peshuar më pak, heqim jo më shumë se një të pestën; për të peshuar më shumë, shtojmë jo më shumë se 15%. Të dy kufijtë janë rregulli ynë. Objektivi nuk zbret kurrë nën një minimum." },
      macros: { title: "Proteina, yndyrna dhe karbohidrate", body: "Proteina nga pesha jote, yndyrnat si pjesë e kalorive, karbohidratet nga ajo që mbetet." },
      score: { title: "Pikët e shëndetit", body: "Proteina, fibra, yndyrna të ngopura, sheqer dhe kripë për kalori. Yndyrnat e ngopura, kripa dhe fibrat maten me udhëzimet më poshtë; pragjet e proteinave dhe sheqerit dhe të gjitha pikët janë rregulli ynë." },
      verdicts: { title: "Shënime për vaktet", body: "Një vakt mbi një të tretën e kalorive të ditës shënohet i lartë; edhe mbi gjysmën, kaloritë nuk shënohen kurrë shumë të larta. Kjo ndarje është rregulli ynë. Shënimet për yndyrnat e ngopura dhe kripën shfaqen vetëm për një kufi që na ke treguar, matur me këta kufij ditorë." },
      foods: { title: "Vlerat e ushqimeve", body: "Lëndët ushqyese të çdo përbërësi vijnë nga tabelat kombëtare të përbërjes së ushqimeve." },
    },
    opens: "{cite}, hapet në një dritare të re",
  },
  bg: {
    entry: "Как изчисляваме · Източници", settingsEntry: "Източници и методология", title: "Как изчисляваме", back: "Назад",
    estimate: "Числата за храненията са оценки, а не медицински съвет.",
    topics: {
      target: { title: "Дневна цел за калории", body: "Разходът ти в покой по възраст, ръст, тегло и пол, умножен по активността ти. За по-ниско целево тегло изваждаме най-много една пета; за по-високо добавяме най-много 15%. И двете граници са наше собствено правило. Целта никога не пада под минимум." },
      macros: { title: "Белтъчини, мазнини и въглехидрати", body: "Белтъчините според теглото ти, мазнините като дял от калориите, въглехидратите от остатъка." },
      score: { title: "Оценка на храненето", body: "Белтъчини, фибри, наситени мазнини, захар и сол на калория. Наситените мазнини, солта и фибрите се сравняват с препоръките по-долу; праговете за белтъчини и захар и всички точки са наше собствено правило." },
      verdicts: { title: "Бележки за храненията", body: "Хранене над една трета от дневните ти калории се отбелязва като високо; дори над половината калориите никога не се отбелязват като много високи. Това деление е наше собствено правило. Бележките за наситени мазнини и сол се появяват само за лимит от твоите настройки, сравнен с тези дневни лимити." },
      foods: { title: "Стойности на храните", body: "Хранителните вещества на всяка съставка идват от националните таблици за състава на храните." },
    },
    opens: "{cite}, отваря се в нов прозорец",
  },
  te: {
    entry: "మేము ఎలా లెక్కిస్తాం · మూలాలు", settingsEntry: "మూలాలు మరియు పద్ధతి", title: "మేము ఎలా లెక్కిస్తాం", back: "వెనుకకు",
    estimate: "భోజన సంఖ్యలు అంచనాలు, వైద్య సలహా కాదు.",
    topics: {
      target: { title: "రోజువారీ కేలరీ లక్ష్యం", body: "మీ వయసు, ఎత్తు, బరువు, లింగం నుండి విశ్రాంతి శక్తి, మీ యాక్టివిటీతో గుణించి. తక్కువ బరువు లక్ష్యానికి గరిష్ఠంగా ఐదో వంతు తీసివేస్తాం; ఎక్కువ బరువు లక్ష్యానికి గరిష్ఠంగా 15% కలుపుతాం. ఈ రెండు పరిమితులు మా సొంత నియమం. లక్ష్యం ఎప్పుడూ కనిష్ఠ పరిమితి కంటే తగ్గదు." },
      macros: { title: "ప్రోటీన్, కొవ్వు, కార్బ్స్", body: "ప్రోటీన్ మీ శరీర బరువు నుండి, కొవ్వు కేలరీలలో వాటాగా, కార్బ్స్ మిగిలిన దాని నుండి." },
      score: { title: "హెల్త్ స్కోర్", body: "ప్రతి కేలరీకి ప్రోటీన్, ఫైబర్, సంతృప్త కొవ్వు, చక్కెర, ఉప్పు. సంతృప్త కొవ్వు, ఉప్పు, ఫైబర్‌ను కింది మార్గదర్శకాలతో కొలుస్తాం; ప్రోటీన్, చక్కెర పరిమితులు, అన్ని పాయింట్లు మా సొంత నియమం." },
      verdicts: { title: "భోజన గమనికలు", body: "రోజు కేలరీలలో మూడో వంతు కంటే ఎక్కువ ఉన్న భోజనం ఎక్కువగా చూపబడుతుంది; సగం కంటే ఎక్కువ ఉన్నా కేలరీలు ఎప్పుడూ చాలా ఎక్కువగా చూపబడవు. ఈ విభజన మా సొంత నియమం. సంతృప్త కొవ్వు, ఉప్పు గమనికలు మీరు మాకు చెప్పిన పరిమితికి మాత్రమే కనిపిస్తాయి, ఈ రోజువారీ పరిమితులతో కొలిచి." },
      foods: { title: "ఆహార విలువలు", body: "ప్రతి పదార్థంలోని పోషకాలు జాతీయ ఆహార కూర్పు పట్టికల నుండి వస్తాయి." },
    },
    opens: "{cite}, కొత్త విండోలో తెరుచుకుంటుంది",
  },
  ta: {
    entry: "நாங்கள் எப்படிக் கணக்கிடுகிறோம் · ஆதாரங்கள்", settingsEntry: "ஆதாரங்கள் மற்றும் முறையியல்", title: "நாங்கள் எப்படிக் கணக்கிடுகிறோம்", back: "பின் செல்",
    estimate: "உணவு எண்கள் மதிப்பீடுகள், மருத்துவ ஆலோசனை அல்ல.",
    topics: {
      target: { title: "தினசரி கலோரி இலக்கு", body: "உங்கள் வயது, உயரம், எடை, பாலினத்திலிருந்து ஓய்வு ஆற்றல், உங்கள் செயல்பாட்டால் பெருக்கி. குறைந்த எடை இலக்குக்கு அதிகபட்சம் ஐந்தில் ஒரு பங்கைக் கழிக்கிறோம்; அதிக எடை இலக்குக்கு அதிகபட்சம் 15% சேர்க்கிறோம். இந்த இரண்டு வரம்புகளும் எங்கள் சொந்த விதி. இலக்கு ஒருபோதும் குறைந்தபட்ச அளவுக்குக் கீழே போகாது." },
      macros: { title: "புரதம், கொழுப்பு, கார்ப்ஸ்", body: "புரதம் உங்கள் உடல் எடையிலிருந்து, கொழுப்பு கலோரிகளின் பங்காக, கார்ப்ஸ் மீதமுள்ளதிலிருந்து." },
      score: { title: "ஹெல்த் ஸ்கோர்", body: "ஒவ்வொரு கலோரிக்கும் புரதம், நார்ச்சத்து, நிறைவுற்ற கொழுப்பு, சர்க்கரை, உப்பு. நிறைவுற்ற கொழுப்பு, உப்பு, நார்ச்சத்து கீழே உள்ள வழிகாட்டுதல்களுடன் அளக்கப்படுகின்றன; புரதம், சர்க்கரை வரம்புகளும் எல்லாப் புள்ளிகளும் எங்கள் சொந்த விதி." },
      verdicts: { title: "உணவுக் குறிப்புகள்", body: "நாளின் கலோரிகளில் மூன்றில் ஒரு பங்கைத் தாண்டும் உணவு அதிகம் என்று காட்டப்படும்; பாதியைத் தாண்டினாலும் கலோரிகள் ஒருபோதும் மிக அதிகம் என்று காட்டப்படாது. இந்தப் பிரிவு எங்கள் சொந்த விதி. நிறைவுற்ற கொழுப்பு, உப்பு குறிப்புகள் நீங்கள் எங்களிடம் சொன்ன வரம்புக்கு மட்டுமே தோன்றும், இந்த தினசரி வரம்புகளுடன் அளந்து." },
      foods: { title: "உணவு மதிப்புகள்", body: "ஒவ்வொரு பொருளின் ஊட்டச்சத்துகளும் தேசிய உணவு கலவை அட்டவணைகளிலிருந்து வருகின்றன." },
    },
    opens: "{cite}, புதிய சாளரத்தில் திறக்கும்",
  },
  pa: {
    entry: "ਅਸੀਂ ਕਿਵੇਂ ਗਿਣਦੇ ਹਾਂ · ਸਰੋਤ", settingsEntry: "ਸਰੋਤ ਅਤੇ ਢੰਗ-ਵਿਧੀ", title: "ਅਸੀਂ ਕਿਵੇਂ ਗਿਣਦੇ ਹਾਂ", back: "ਪਿੱਛੇ",
    estimate: "ਭੋਜਨ ਦੇ ਅੰਕ ਅੰਦਾਜ਼ੇ ਹਨ, ਡਾਕਟਰੀ ਸਲਾਹ ਨਹੀਂ।",
    topics: {
      target: { title: "ਰੋਜ਼ਾਨਾ ਕੈਲੋਰੀ ਟੀਚਾ", body: "ਤੁਹਾਡੀ ਉਮਰ, ਕੱਦ, ਭਾਰ ਅਤੇ ਲਿੰਗ ਤੋਂ ਆਰਾਮ ਦੀ ਊਰਜਾ, ਤੁਹਾਡੀ ਸਰਗਰਮੀ ਨਾਲ ਗੁਣਾ। ਘੱਟ ਭਾਰ ਦੇ ਟੀਚੇ ਲਈ ਅਸੀਂ ਵੱਧ ਤੋਂ ਵੱਧ ਪੰਜਵਾਂ ਹਿੱਸਾ ਘਟਾਉਂਦੇ ਹਾਂ; ਵੱਧ ਭਾਰ ਦੇ ਟੀਚੇ ਲਈ ਵੱਧ ਤੋਂ ਵੱਧ 15% ਜੋੜਦੇ ਹਾਂ। ਦੋਵੇਂ ਹੱਦਾਂ ਸਾਡਾ ਆਪਣਾ ਨਿਯਮ ਹਨ। ਟੀਚਾ ਕਦੇ ਵੀ ਘੱਟੋ-ਘੱਟ ਹੱਦ ਤੋਂ ਹੇਠਾਂ ਨਹੀਂ ਜਾਂਦਾ।" },
      macros: { title: "ਪ੍ਰੋਟੀਨ, ਚਰਬੀ ਅਤੇ ਕਾਰਬਸ", body: "ਪ੍ਰੋਟੀਨ ਤੁਹਾਡੇ ਸਰੀਰ ਦੇ ਭਾਰ ਤੋਂ, ਚਰਬੀ ਕੈਲੋਰੀਆਂ ਦੇ ਹਿੱਸੇ ਵਜੋਂ, ਕਾਰਬਸ ਬਾਕੀ ਬਚੇ ਤੋਂ।" },
      score: { title: "ਹੈਲਥ ਸਕੋਰ", body: "ਹਰ ਕੈਲੋਰੀ ਪਿੱਛੇ ਪ੍ਰੋਟੀਨ, ਫਾਈਬਰ, ਸੰਤ੍ਰਿਪਤ ਚਰਬੀ, ਖੰਡ ਅਤੇ ਲੂਣ। ਸੰਤ੍ਰਿਪਤ ਚਰਬੀ, ਲੂਣ ਅਤੇ ਫਾਈਬਰ ਹੇਠਾਂ ਦਿੱਤੀਆਂ ਸੇਧਾਂ ਨਾਲ ਮਾਪੇ ਜਾਂਦੇ ਹਨ; ਪ੍ਰੋਟੀਨ ਅਤੇ ਖੰਡ ਦੀਆਂ ਹੱਦਾਂ ਅਤੇ ਸਾਰੇ ਅੰਕ ਸਾਡਾ ਆਪਣਾ ਨਿਯਮ ਹਨ।" },
      verdicts: { title: "ਭੋਜਨ ਦੇ ਨੋਟ", body: "ਦਿਨ ਦੀਆਂ ਕੈਲੋਰੀਆਂ ਦੇ ਤੀਜੇ ਹਿੱਸੇ ਤੋਂ ਵੱਧ ਵਾਲਾ ਭੋਜਨ ਉੱਚਾ ਗਿਣਿਆ ਜਾਂਦਾ ਹੈ; ਅੱਧੇ ਤੋਂ ਵੱਧ ਹੋਣ ਤੇ ਵੀ ਕੈਲੋਰੀਆਂ ਕਦੇ ਵੀ ਬਹੁਤ ਉੱਚੀਆਂ ਨਹੀਂ ਗਿਣੀਆਂ ਜਾਂਦੀਆਂ। ਇਹ ਵੰਡ ਸਾਡਾ ਆਪਣਾ ਨਿਯਮ ਹੈ। ਸੰਤ੍ਰਿਪਤ ਚਰਬੀ ਅਤੇ ਲੂਣ ਦੇ ਨੋਟ ਸਿਰਫ਼ ਉਸ ਹੱਦ ਲਈ ਦਿਖਦੇ ਹਨ ਜੋ ਤੁਸੀਂ ਸਾਨੂੰ ਦੱਸੀ, ਇਨ੍ਹਾਂ ਰੋਜ਼ਾਨਾ ਹੱਦਾਂ ਨਾਲ ਮਾਪ ਕੇ।" },
      foods: { title: "ਭੋਜਨ ਦੇ ਮੁੱਲ", body: "ਹਰ ਸਮੱਗਰੀ ਦੇ ਪੋਸ਼ਕ ਤੱਤ ਰਾਸ਼ਟਰੀ ਭੋਜਨ ਬਣਤਰ ਸਾਰਣੀਆਂ ਤੋਂ ਆਉਂਦੇ ਹਨ।" },
    },
    opens: "{cite}, ਨਵੀਂ ਵਿੰਡੋ ਵਿੱਚ ਖੁੱਲ੍ਹਦਾ ਹੈ",
  },
  or: {
    entry: "ଆମେ କିପରି ହିସାବ କରୁ · ଉତ୍ସ", settingsEntry: "ଉତ୍ସ ଏବଂ ପଦ୍ଧତି", title: "ଆମେ କିପରି ହିସାବ କରୁ", back: "ପଛକୁ",
    estimate: "ଭୋଜନ ସଂଖ୍ୟାଗୁଡ଼ିକ ଆକଳନ, ଡାକ୍ତରୀ ପରାମର୍ଶ ନୁହେଁ।",
    topics: {
      target: { title: "ଦୈନିକ କ୍ୟାଲୋରି ଲକ୍ଷ୍ୟ", body: "ଆପଣଙ୍କ ବୟସ, ଉଚ୍ଚତା, ଓଜନ ଓ ଲିଙ୍ଗରୁ ବିଶ୍ରାମ ଶକ୍ତି, ଆପଣଙ୍କ କାର୍ଯ୍ୟକଳାପ ସହ ଗୁଣନ। କମ୍ ଓଜନ ଲକ୍ଷ୍ୟ ପାଇଁ ଆମେ ସର୍ବାଧିକ ପାଞ୍ଚ ଭାଗରୁ ଏକ ଭାଗ କମାଉ; ଅଧିକ ଓଜନ ଲକ୍ଷ୍ୟ ପାଇଁ ସର୍ବାଧିକ 15% ଯୋଡୁ। ଦୁଇଟି ସୀମା ଆମର ନିଜ ନିୟମ। ଲକ୍ଷ୍ୟ କେବେ ସର୍ବନିମ୍ନ ସୀମାରୁ ତଳକୁ ଯାଏ ନାହିଁ।" },
      macros: { title: "ପ୍ରୋଟିନ, ଚର୍ବି ଓ କାର୍ବସ", body: "ପ୍ରୋଟିନ ଆପଣଙ୍କ ଶରୀର ଓଜନରୁ, ଚର୍ବି କ୍ୟାଲୋରିର ଅଂଶ ଭାବେ, କାର୍ବସ ବାକି ଅଂଶରୁ।" },
      score: { title: "ହେଲଥ ସ୍କୋର", body: "ପ୍ରତି କ୍ୟାଲୋରିରେ ପ୍ରୋଟିନ, ଫାଇବର, ସମ୍ପୃକ୍ତ ଚର୍ବି, ଚିନି ଓ ଲୁଣ। ସମ୍ପୃକ୍ତ ଚର୍ବି, ଲୁଣ ଓ ଫାଇବର ତଳେ ଥିବା ନିର୍ଦ୍ଦେଶିକା ସହ ମପାଯାଏ; ପ୍ରୋଟିନ ଓ ଚିନିର ସୀମା ଏବଂ ସମସ୍ତ ପଏଣ୍ଟ ଆମର ନିଜ ନିୟମ।" },
      verdicts: { title: "ଭୋଜନ ନୋଟ", body: "ଦିନର କ୍ୟାଲୋରିର ତିନି ଭାଗରୁ ଏକ ଭାଗରୁ ଅଧିକ ଭୋଜନ ଉଚ୍ଚ ଦେଖାଯାଏ; ଅଧାରୁ ଅଧିକ ହେଲେ ମଧ୍ୟ କ୍ୟାଲୋରିଗୁଡ଼ିକ କେବେ ବହୁତ ଉଚ୍ଚ ଭାବେ ଦେଖାଯାଏ ନାହିଁ। ଏହି ବିଭାଜନ ଆମର ନିଜ ନିୟମ। ସମ୍ପୃକ୍ତ ଚର୍ବି ଓ ଲୁଣ ନୋଟ କେବଳ ଆପଣ ଆମକୁ କହିଥିବା ସୀମା ପାଇଁ ଦେଖାଯାଏ, ଏହି ଦୈନିକ ସୀମା ସହ ମାପି।" },
      foods: { title: "ଖାଦ୍ୟ ମୂଲ୍ୟ", body: "ପ୍ରତ୍ୟେକ ଉପାଦାନର ପୋଷକ ତତ୍ତ୍ୱ ଜାତୀୟ ଖାଦ୍ୟ ଗଠନ ସାରଣୀରୁ ଆସେ।" },
    },
    opens: "{cite}, ନୂଆ ୱିଣ୍ଡୋରେ ଖୋଲିବ",
  },
  mr: {
    entry: "आम्ही कसे मोजतो · स्रोत", settingsEntry: "स्रोत आणि पद्धतशास्त्र", title: "आम्ही कसे मोजतो", back: "मागे",
    estimate: "जेवणाचे आकडे अंदाज आहेत, वैद्यकीय सल्ला नाही.",
    topics: {
      target: { title: "दैनिक कॅलरी लक्ष्य", body: "तुमचे वय, उंची, वजन आणि लिंग यावरून विश्रांतीतील ऊर्जा, तुमच्या हालचालींनी गुणून. कमी वजनाच्या लक्ष्यासाठी आम्ही जास्तीत जास्त पाचवा भाग वजा करतो; जास्त वजनाच्या लक्ष्यासाठी जास्तीत जास्त 15% जोडतो. या दोन्ही मर्यादा आमचा स्वतःचा नियम आहेत. लक्ष्य कधीच किमान मर्यादेच्या खाली जात नाही." },
      macros: { title: "प्रथिने, चरबी आणि कार्ब्स", body: "प्रथिने तुमच्या शरीराच्या वजनावरून, चरबी कॅलरीजचा वाटा म्हणून, कार्ब्स उरलेल्यातून." },
      score: { title: "हेल्थ स्कोअर", body: "प्रति कॅलरी प्रथिने, फायबर, संपृक्त चरबी, साखर आणि मीठ. संपृक्त चरबी, मीठ आणि फायबर खालील मार्गदर्शक तत्त्वांशी मोजले जातात; प्रथिने आणि साखरेच्या मर्यादा आणि सर्व गुण हा आमचा स्वतःचा नियम आहे." },
      verdicts: { title: "जेवणाच्या नोंदी", body: "दिवसाच्या कॅलरीजच्या एक तृतीयांशापेक्षा जास्त जेवण जास्त दाखवले जाते; अर्ध्यापेक्षा जास्त असलं तरी कॅलरीज कधीही खूप जास्त दाखवल्या जात नाहीत. ही विभागणी आमचा स्वतःचा नियम आहे. संपृक्त चरबी आणि मिठाच्या नोंदी फक्त तुम्ही आम्हाला सांगितलेल्या मर्यादेसाठी दिसतात, या दैनिक मर्यादांशी मोजून." },
      foods: { title: "अन्नाची मूल्ये", body: "प्रत्येक घटकातील पोषक तत्त्वे राष्ट्रीय अन्न रचना तक्त्यांमधून येतात." },
    },
    opens: "{cite}, नवीन विंडोमध्ये उघडते",
  },
  ml: {
    entry: "ഞങ്ങൾ എങ്ങനെ കണക്കാക്കുന്നു · ഉറവിടങ്ങൾ", settingsEntry: "ഉറവിടങ്ങളും രീതിശാസ്ത്രവും", title: "ഞങ്ങൾ എങ്ങനെ കണക്കാക്കുന്നു", back: "തിരികെ",
    estimate: "ഭക്ഷണ സംഖ്യകൾ ഏകദേശ കണക്കുകളാണ്, വൈദ്യോപദേശമല്ല.",
    topics: {
      target: { title: "ദിവസേനയുള്ള കലോറി ലക്ഷ്യം", body: "നിങ്ങളുടെ പ്രായം, ഉയരം, ഭാരം, ലിംഗം എന്നിവയിൽ നിന്നുള്ള വിശ്രമ ഊർജം, നിങ്ങളുടെ പ്രവർത്തനം കൊണ്ട് ഗുണിച്ച്. കുറഞ്ഞ ഭാര ലക്ഷ്യത്തിന് പരമാവധി അഞ്ചിലൊന്ന് കുറയ്ക്കും; കൂടിയ ഭാര ലക്ഷ്യത്തിന് പരമാവധി 15% കൂട്ടും. രണ്ട് പരിധികളും ഞങ്ങളുടെ സ്വന്തം നിയമമാണ്. ലക്ഷ്യം ഒരിക്കലും ഒരു കുറഞ്ഞ പരിധിക്ക് താഴെ പോകില്ല." },
      macros: { title: "പ്രോട്ടീൻ, കൊഴുപ്പ്, കാർബ്സ്", body: "പ്രോട്ടീൻ നിങ്ങളുടെ ശരീരഭാരത്തിൽ നിന്ന്, കൊഴുപ്പ് കലോറിയുടെ പങ്കായി, കാർബ്സ് ബാക്കിയുള്ളതിൽ നിന്ന്." },
      score: { title: "ഹെൽത്ത് സ്കോർ", body: "ഓരോ കലോറിക്കും പ്രോട്ടീൻ, നാര്, പൂരിത കൊഴുപ്പ്, പഞ്ചസാര, ഉപ്പ്. പൂരിത കൊഴുപ്പ്, ഉപ്പ്, നാര് എന്നിവ താഴെയുള്ള മാർഗ്ഗനിർദ്ദേശങ്ങളുമായി അളക്കുന്നു; പ്രോട്ടീന്റെയും പഞ്ചസാരയുടെയും പരിധികളും എല്ലാ പോയിന്റുകളും ഞങ്ങളുടെ സ്വന്തം നിയമമാണ്." },
      verdicts: { title: "ഭക്ഷണ കുറിപ്പുകൾ", body: "ദിവസത്തെ കലോറിയുടെ മൂന്നിലൊന്നിൽ കൂടുതലുള്ള ഭക്ഷണം ഉയർന്നതായി കാണിക്കും; പകുതിയിൽ കൂടുതലാണെങ്കിലും കലോറികൾ ഒരിക്കലും വളരെ ഉയർന്നതായി കാണിക്കില്ല. ഈ വിഭജനം ഞങ്ങളുടെ സ്വന്തം നിയമമാണ്. പൂരിത കൊഴുപ്പിന്റെയും ഉപ്പിന്റെയും കുറിപ്പുകൾ നിങ്ങൾ ഞങ്ങളോട് പറഞ്ഞ പരിധിക്ക് മാത്രമേ കാണിക്കൂ, ഈ ദിവസേനയുള്ള പരിധികളുമായി അളന്ന്." },
      foods: { title: "ഭക്ഷണ മൂല്യങ്ങൾ", body: "ഓരോ ചേരുവയിലെയും പോഷകങ്ങൾ ദേശീയ ഭക്ഷ്യ ഘടന പട്ടികകളിൽ നിന്നാണ്." },
    },
    opens: "{cite}, പുതിയ വിൻഡോയിൽ തുറക്കും",
  },
  kn: {
    entry: "ನಾವು ಹೇಗೆ ಲೆಕ್ಕ ಹಾಕುತ್ತೇವೆ · ಮೂಲಗಳು", settingsEntry: "ಮೂಲಗಳು ಮತ್ತು ಕ್ರಮವಿಧಾನ", title: "ನಾವು ಹೇಗೆ ಲೆಕ್ಕ ಹಾಕುತ್ತೇವೆ", back: "ಹಿಂದೆ",
    estimate: "ಊಟದ ಸಂಖ್ಯೆಗಳು ಅಂದಾಜುಗಳು, ವೈದ್ಯಕೀಯ ಸಲಹೆ ಅಲ್ಲ.",
    topics: {
      target: { title: "ದೈನಂದಿನ ಕ್ಯಾಲೊರಿ ಗುರಿ", body: "ನಿಮ್ಮ ವಯಸ್ಸು, ಎತ್ತರ, ತೂಕ ಮತ್ತು ಲಿಂಗದಿಂದ ವಿಶ್ರಾಂತಿ ಶಕ್ತಿ, ನಿಮ್ಮ ಚಟುವಟಿಕೆಯಿಂದ ಗುಣಿಸಿ. ಕಡಿಮೆ ತೂಕದ ಗುರಿಗೆ ಗರಿಷ್ಠ ಐದನೇ ಒಂದು ಭಾಗ ಕಳೆಯುತ್ತೇವೆ; ಹೆಚ್ಚು ತೂಕದ ಗುರಿಗೆ ಗರಿಷ್ಠ 15% ಸೇರಿಸುತ್ತೇವೆ. ಎರಡೂ ಮಿತಿಗಳು ನಮ್ಮದೇ ನಿಯಮ. ಗುರಿ ಎಂದಿಗೂ ಕನಿಷ್ಠ ಮಿತಿಗಿಂತ ಕೆಳಗೆ ಹೋಗುವುದಿಲ್ಲ." },
      macros: { title: "ಪ್ರೋಟೀನ್, ಕೊಬ್ಬು ಮತ್ತು ಕಾರ್ಬ್ಸ್", body: "ಪ್ರೋಟೀನ್ ನಿಮ್ಮ ದೇಹದ ತೂಕದಿಂದ, ಕೊಬ್ಬು ಕ್ಯಾಲೊರಿಗಳ ಪಾಲಾಗಿ, ಕಾರ್ಬ್ಸ್ ಉಳಿದದ್ದರಿಂದ." },
      score: { title: "ಹೆಲ್ತ್ ಸ್ಕೋರ್", body: "ಪ್ರತಿ ಕ್ಯಾಲೊರಿಗೆ ಪ್ರೋಟೀನ್, ನಾರು, ಸ್ಯಾಚುರೇಟೆಡ್ ಕೊಬ್ಬು, ಸಕ್ಕರೆ ಮತ್ತು ಉಪ್ಪು. ಸ್ಯಾಚುರೇಟೆಡ್ ಕೊಬ್ಬು, ಉಪ್ಪು ಮತ್ತು ನಾರನ್ನು ಕೆಳಗಿನ ಮಾರ್ಗಸೂಚಿಗಳೊಂದಿಗೆ ಅಳೆಯಲಾಗುತ್ತದೆ; ಪ್ರೋಟೀನ್ ಮತ್ತು ಸಕ್ಕರೆಯ ಮಿತಿಗಳು ಹಾಗೂ ಎಲ್ಲಾ ಅಂಕಗಳು ನಮ್ಮದೇ ನಿಯಮ." },
      verdicts: { title: "ಊಟದ ಟಿಪ್ಪಣಿಗಳು", body: "ದಿನದ ಕ್ಯಾಲೊರಿಗಳ ಮೂರನೇ ಒಂದು ಭಾಗಕ್ಕಿಂತ ಹೆಚ್ಚಿನ ಊಟವನ್ನು ಹೆಚ್ಚು ಎಂದು ತೋರಿಸಲಾಗುತ್ತದೆ; ಅರ್ಧಕ್ಕಿಂತ ಹೆಚ್ಚಿದ್ದರೂ ಕ್ಯಾಲೊರಿಗಳನ್ನು ಎಂದಿಗೂ ತುಂಬಾ ಹೆಚ್ಚು ಎಂದು ತೋರಿಸಲಾಗುವುದಿಲ್ಲ. ಈ ವಿಭಜನೆ ನಮ್ಮದೇ ನಿಯಮ. ಸ್ಯಾಚುರೇಟೆಡ್ ಕೊಬ್ಬು ಮತ್ತು ಉಪ್ಪಿನ ಟಿಪ್ಪಣಿಗಳು ನೀವು ನಮಗೆ ತಿಳಿಸಿದ ಮಿತಿಗೆ ಮಾತ್ರ ಕಾಣಿಸುತ್ತವೆ, ಈ ದೈನಂದಿನ ಮಿತಿಗಳೊಂದಿಗೆ ಅಳೆದು." },
      foods: { title: "ಆಹಾರದ ಮೌಲ್ಯಗಳು", body: "ಪ್ರತಿ ಪದಾರ್ಥದ ಪೋಷಕಾಂಶಗಳು ರಾಷ್ಟ್ರೀಯ ಆಹಾರ ಸಂಯೋಜನೆ ಕೋಷ್ಟಕಗಳಿಂದ ಬರುತ್ತವೆ." },
    },
    opens: "{cite}, ಹೊಸ ವಿಂಡೋದಲ್ಲಿ ತೆರೆಯುತ್ತದೆ",
  },
  gu: {
    entry: "અમે કેવી રીતે ગણીએ છીએ · સ્રોત", settingsEntry: "સ્રોતો અને પદ્ધતિશાસ્ત્ર", title: "અમે કેવી રીતે ગણીએ છીએ", back: "પાછળ",
    estimate: "ભોજનના આંકડા અંદાજ છે, તબીબી સલાહ નથી.",
    topics: {
      target: { title: "દૈનિક કેલરી લક્ષ્ય", body: "તમારી ઉંમર, ઊંચાઈ, વજન અને જાતિ પરથી આરામની ઊર્જા, તમારી પ્રવૃત્તિથી ગુણીને. ઓછા વજનના લક્ષ્ય માટે અમે વધુમાં વધુ પાંચમો ભાગ બાદ કરીએ છીએ; વધુ વજનના લક્ષ્ય માટે વધુમાં વધુ 15% ઉમેરીએ છીએ. બંને મર્યાદાઓ અમારો પોતાનો નિયમ છે. લક્ષ્ય ક્યારેય લઘુતમ મર્યાદાથી નીચે જતું નથી." },
      macros: { title: "પ્રોટીન, ચરબી અને કાર્બ્સ", body: "પ્રોટીન તમારા શરીરના વજન પરથી, ચરબી કેલરીના હિસ્સા તરીકે, કાર્બ્સ બાકી રહેલામાંથી." },
      score: { title: "હેલ્થ સ્કોર", body: "દરેક કેલરી દીઠ પ્રોટીન, ફાઇબર, સંતૃપ્ત ચરબી, ખાંડ અને મીઠું. સંતૃપ્ત ચરબી, મીઠું અને ફાઇબર નીચેના માર્ગદર્શન સામે માપવામાં આવે છે; પ્રોટીન અને ખાંડની મર્યાદાઓ અને બધા પોઇન્ટ્સ અમારો પોતાનો નિયમ છે." },
      verdicts: { title: "ભોજનની નોંધો", body: "દિવસની કેલરીના ત્રીજા ભાગથી વધુ ભોજન ઊંચું ગણાય છે; અડધાથી વધુ હોય તો પણ કેલરીઓ ક્યારેય ખૂબ ઊંચી તરીકે ચિહ્નિત થતી નથી. આ વિભાજન અમારો પોતાનો નિયમ છે. સંતૃપ્ત ચરબી અને મીઠાની નોંધ ફક્ત તમે અમને જણાવેલી મર્યાદા માટે દેખાય છે, આ દૈનિક મર્યાદાઓ સામે માપીને." },
      foods: { title: "ખોરાકનાં મૂલ્યો", body: "દરેક ઘટકના પોષક તત્ત્વો રાષ્ટ્રીય ખાદ્ય રચના કોષ્ટકોમાંથી આવે છે." },
    },
    opens: "{cite}, નવી વિન્ડોમાં ખૂલે છે",
  },
  bn: {
    entry: "আমরা কীভাবে হিসাব করি · উৎস", settingsEntry: "উৎস ও পদ্ধতি", title: "আমরা কীভাবে হিসাব করি", back: "ফিরে যান",
    estimate: "খাবারের সংখ্যাগুলো অনুমান, চিকিৎসা পরামর্শ নয়।",
    topics: {
      target: { title: "দৈনিক ক্যালরি লক্ষ্য", body: "আপনার বয়স, উচ্চতা, ওজন ও লিঙ্গ থেকে বিশ্রামের শক্তি, আপনার সক্রিয়তা দিয়ে গুণ করে। কম ওজনের লক্ষ্যে আমরা সর্বোচ্চ এক-পঞ্চমাংশ বাদ দিই; বেশি ওজনের লক্ষ্যে সর্বোচ্চ 15% যোগ করি। দুটি সীমাই আমাদের নিজস্ব নিয়ম। লক্ষ্য কখনো একটি ন্যূনতম সীমার নিচে নামে না।" },
      macros: { title: "প্রোটিন, চর্বি ও কার্বস", body: "প্রোটিন আপনার শরীরের ওজন থেকে, চর্বি ক্যালরির অংশ হিসেবে, কার্বস বাকি থেকে।" },
      score: { title: "হেলথ স্কোর", body: "প্রতি ক্যালরিতে প্রোটিন, ফাইবার, স্যাচুরেটেড ফ্যাট, চিনি ও লবণ। স্যাচুরেটেড ফ্যাট, লবণ ও ফাইবার নিচের নির্দেশিকার সঙ্গে মাপা হয়; প্রোটিন ও চিনির সীমা এবং সব পয়েন্ট আমাদের নিজস্ব নিয়ম।" },
      verdicts: { title: "খাবারের নোট", body: "দিনের ক্যালরির এক-তৃতীয়াংশের বেশি খাবারকে বেশি দেখানো হয়; অর্ধেকের বেশি হলেও ক্যালরি কখনও খুব বেশি দেখানো হয় না। এই ভাগ আমাদের নিজস্ব নিয়ম। স্যাচুরেটেড ফ্যাট ও লবণের নোট শুধু সেই সীমার জন্য দেখা যায় যা আপনি আমাদের জানিয়েছেন, এই দৈনিক সীমার সঙ্গে মেপে।" },
      foods: { title: "খাবারের মান", body: "প্রতিটি উপাদানের পুষ্টি উপাদান জাতীয় খাদ্য গঠন তালিকা থেকে আসে।" },
    },
    opens: "{cite}, নতুন উইন্ডোতে খোলে",
  },
  "pt-PT": {
    entry: "Como calculamos · Fontes", settingsEntry: "Fontes e metodologia", title: "Como calculamos", back: "Voltar",
    estimate: "Os números das refeições são estimativas, não conselhos médicos.",
    topics: {
      target: { title: "Objetivo diário de calorias", body: "O teu gasto em repouso a partir da idade, altura, peso e sexo, vezes a tua atividade. Para pesares menos, tiramos no máximo um quinto; para pesares mais, juntamos no máximo 15%. Os dois limites são uma regra nossa. O objetivo nunca desce abaixo de um mínimo." },
      macros: { title: "Proteína, gordura e hidratos", body: "A proteína a partir do teu peso, a gordura como parte das calorias, os hidratos com o que sobra." },
      score: { title: "Pontuação de saúde", body: "Proteína, fibra, gordura saturada, açúcar e sal por caloria. A gordura saturada, o sal e a fibra são medidos com as orientações abaixo; os limiares de proteína e açúcar e todos os pontos são uma regra nossa." },
      verdicts: { title: "Notas das refeições", body: "Uma refeição acima de um terço das calorias do teu dia é marcada como alta; mesmo acima de metade, as calorias nunca são marcadas como muito altas. Essa divisão é uma regra nossa. As notas sobre gordura saturada e sal só aparecem para um limite que nos indicaste, medido com estes limites diários." },
      foods: { title: "Valores dos alimentos", body: "Os nutrientes de cada ingrediente vêm das tabelas nacionais de composição dos alimentos." },
    },
    opens: "{cite}, abre numa nova janela",
  },
  ms: {
    entry: "Cara kami mengira · Sumber", settingsEntry: "Sumber dan metodologi", title: "Cara kami mengira", back: "Kembali",
    estimate: "Angka hidangan ialah anggaran, bukan nasihat perubatan.",
    topics: {
      target: { title: "Sasaran kalori harian", body: "Tenaga rehat anda daripada umur, tinggi, berat dan jantina, didarab dengan aktiviti anda. Untuk sasaran berat lebih rendah, kami tolak paling banyak satu perlima; untuk sasaran berat lebih tinggi, kami tambah paling banyak 15%. Kedua-dua had ialah peraturan kami sendiri. Sasaran tidak pernah di bawah had minimum." },
      macros: { title: "Protein, lemak dan karbohidrat", body: "Protein daripada berat badan anda, lemak sebagai bahagian kalori, karbohidrat daripada bakinya." },
      score: { title: "Skor kesihatan", body: "Protein, serat, lemak tepu, gula dan garam bagi setiap kalori. Lemak tepu, garam dan serat diukur dengan panduan di bawah; ambang protein dan gula serta semua mata ialah peraturan kami sendiri." },
      verdicts: { title: "Nota hidangan", body: "Hidangan melebihi satu pertiga kalori harian anda dikira tinggi; walaupun melebihi separuh, kalori tidak pernah dikira sangat tinggi. Pembahagian itu peraturan kami sendiri. Nota lemak tepu dan garam hanya muncul untuk had yang anda beritahu kami, diukur dengan had harian ini." },
      foods: { title: "Nilai makanan", body: "Nutrien bagi setiap bahan datang daripada jadual komposisi makanan kebangsaan." },
    },
    opens: "{cite}, dibuka dalam tetingkap baharu",
  },
  ca: {
    entry: "Com calculem · Fonts", settingsEntry: "Fonts i metodologia", title: "Com calculem", back: "Enrere",
    estimate: "Els números dels àpats són estimacions, no consells mèdics.",
    topics: {
      target: { title: "Objectiu diari de calories", body: "La teva despesa en repòs segons l’edat, l’alçada, el pes i el sexe, per la teva activitat. Per pesar menys, en traiem com a màxim una cinquena part; per pesar més, hi afegim com a màxim un 15 %. Tots dos topalls són una regla nostra. L’objectiu mai no baixa d’un mínim." },
      macros: { title: "Proteïna, greix i carbohidrats", body: "La proteïna segons el teu pes, el greix com a part de les calories i els carbohidrats amb el que queda." },
      score: { title: "Puntuació de salut", body: "Proteïna, fibra, greix saturat, sucre i sal per caloria. El greix saturat, la sal i la fibra es comparen amb les pautes de sota; els llindars de proteïna i sucre i tots els punts són una regla nostra." },
      verdicts: { title: "Notes dels àpats", body: "Un àpat per sobre d’un terç de les calories del dia es marca com a alt; fins i tot per sobre de la meitat, les calories mai no es marquen com a molt altes. Aquest repartiment és una regla nostra. Les notes sobre greix saturat i sal només apareixen per a un límit que ens has indicat, mesurat amb aquests límits diaris." },
      foods: { title: "Valors dels aliments", body: "Els nutrients de cada ingredient vénen de les taules nacionals de composició dels aliments." },
    },
    opens: "{cite}, s’obre en una finestra nova",
  },
  sl: {
    entry: "Kako računamo · Viri", settingsEntry: "Viri in metodologija", title: "Kako računamo", back: "Nazaj",
    estimate: "Številke obrokov so ocene, ne zdravniški nasvet.",
    topics: {
      target: { title: "Dnevni cilj kalorij", body: "Tvoja poraba v mirovanju glede na starost, višino, težo in spol, pomnožena s tvojo aktivnostjo. Za nižjo ciljno težo odštejemo največ petino; za višjo dodamo največ 15 %. Obe meji sta naše lastno pravilo. Cilj nikoli ne pade pod minimum." },
      macros: { title: "Beljakovine, maščobe in ogljikovi hidrati", body: "Beljakovine glede na tvojo telesno težo, maščobe kot delež kalorij, ogljikovi hidrati iz preostanka." },
      score: { title: "Ocena prehrane", body: "Beljakovine, vlaknine, nasičene maščobe, sladkor in sol na kalorijo. Nasičene maščobe, sol in vlaknine merimo s smernicami spodaj; meji za beljakovine in sladkor ter vse točke so naše lastno pravilo." },
      verdicts: { title: "Opombe o obrokih", body: "Obrok nad tretjino dnevnih kalorij velja za visokega; tudi nad polovico kalorije nikoli ne veljajo za zelo visoke. Ta delitev je naše lastno pravilo. Opombe o nasičenih maščobah in soli se pojavijo le za omejitev iz tvojih nastavitev, merjeno s temi dnevnimi omejitvami." },
      foods: { title: "Vrednosti živil", body: "Hranila vsake sestavine izhajajo iz nacionalnih tabel sestave živil." },
    },
    opens: "{cite}, odpre se v novem oknu",
  },
  hr: {
    entry: "Kako računamo · Izvori", settingsEntry: "Izvori i metodologija", title: "Kako računamo", back: "Natrag",
    estimate: "Brojevi obroka su procjene, a ne liječnički savjet.",
    topics: {
      target: { title: "Dnevni cilj kalorija", body: "Tvoja potrošnja u mirovanju prema dobi, visini, težini i spolu, pomnožena s tvojom aktivnošću. Za nižu ciljnu težinu oduzimamo najviše petinu; za višu dodajemo najviše 15 %. Obje granice naše su vlastito pravilo. Cilj nikad ne pada ispod minimuma." },
      macros: { title: "Proteini, masti i ugljikohidrati", body: "Proteini prema tvojoj tjelesnoj težini, masti kao udio kalorija, ugljikohidrati iz ostatka." },
      score: { title: "Ocjena prehrane", body: "Proteini, vlakna, zasićene masti, šećer i sol po kaloriji. Zasićene masti, sol i vlakna mjere se prema smjernicama ispod; pragovi za proteine i šećer te svi bodovi naše su vlastito pravilo." },
      verdicts: { title: "Bilješke o obrocima", body: "Obrok iznad trećine dnevnih kalorija smatra se visokim; čak i iznad polovice kalorije se nikad ne smatraju vrlo visokima. Ta podjela naše je vlastito pravilo. Bilješke o zasićenim mastima i soli pojavljuju se samo za ograničenje iz tvojih postavki, mjereno ovim dnevnim ograničenjima." },
      foods: { title: "Vrijednosti namirnica", body: "Hranjive tvari svakog sastojka dolaze iz nacionalnih tablica sastava namirnica." },
    },
    opens: "{cite}, otvara se u novom prozoru",
  },
  sk: {
    entry: "Ako počítame · Zdroje", settingsEntry: "Zdroje a metodika", title: "Ako počítame", back: "Späť",
    estimate: "Čísla jedál sú odhady, nie lekárska rada.",
    topics: {
      target: { title: "Denný cieľ kalórií", body: "Tvoj výdaj v pokoji podľa veku, výšky, hmotnosti a pohlavia, vynásobený tvojou aktivitou. Pre nižšiu cieľovú hmotnosť uberieme najviac pätinu; pre vyššiu pridáme najviac 15 %. Obe hranice sú naše vlastné pravidlo. Cieľ nikdy neklesne pod minimum." },
      macros: { title: "Bielkoviny, tuky a sacharidy", body: "Bielkoviny podľa tvojej hmotnosti, tuky ako podiel kalórií, sacharidy zo zvyšku." },
      score: { title: "Skóre stravy", body: "Bielkoviny, vláknina, nasýtené tuky, cukor a soľ na kalóriu. Nasýtené tuky, soľ a vláknina sa merajú odporúčaniami nižšie; hranice pre bielkoviny a cukor a všetky body sú naše vlastné pravidlo." },
      verdicts: { title: "Poznámky k jedlám", body: "Jedlo nad tretinu denných kalórií sa označí ako vysoké; aj nad polovicu sa kalórie nikdy neoznačia ako veľmi vysoké. Toto rozdelenie je naše vlastné pravidlo. Poznámky o nasýtených tukoch a soli sa zobrazia len pre limit z tvojich nastavení, meraný týmito dennými limitmi." },
      foods: { title: "Hodnoty potravín", body: "Živiny každej suroviny pochádzajú z národných tabuliek zloženia potravín." },
    },
    opens: "{cite}, otvorí sa v novom okne",
  },
  no: {
    entry: "Slik regner vi · Kilder", settingsEntry: "Kilder og metodikk", title: "Slik regner vi", back: "Tilbake",
    estimate: "Tallene for måltider er anslag, ikke medisinske råd.",
    topics: {
      target: { title: "Daglig kalorimål", body: "Hvileforbruket ditt ut fra alder, høyde, vekt og kjønn, ganget med aktiviteten din. For å veie mindre trekker vi fra høyst en femtedel; for å veie mer legger vi til høyst 15 %. Begge grensene er vår egen regel. Målet går aldri under et minimum." },
      macros: { title: "Protein, fett og karbohydrater", body: "Protein ut fra kroppsvekten din, fett som en andel av kaloriene, karbohydrater fra resten." },
      score: { title: "Helsescore", body: "Protein, fiber, mettet fett, sukker og salt per kalori. Mettet fett, salt og fiber måles mot rådene nedenfor; grensene for protein og sukker og alle poengene er vår egen regel." },
      verdicts: { title: "Måltidsnotater", body: "Et måltid over en tredjedel av dagens kalorier regnes som høyt; selv over halvparten regnes kalorier aldri som svært høye. Den inndelingen er vår egen regel. Merknader om mettet fett og salt vises bare for en grense du har oppgitt, målt mot disse daglige grensene." },
      foods: { title: "Matverdier", body: "Næringsstoffene i hver ingrediens kommer fra nasjonale matvaretabeller." },
    },
    opens: "{cite}, åpnes i et nytt vindu",
  },
  fi: {
    entry: "Näin laskemme · Lähteet", settingsEntry: "Lähteet ja menetelmät", title: "Näin laskemme", back: "Takaisin",
    estimate: "Aterioiden luvut ovat arvioita, eivät lääketieteellisiä neuvoja.",
    topics: {
      target: { title: "Päivän kaloritavoite", body: "Lepokulutuksesi iästä, pituudesta, painosta ja sukupuolesta kerrottuna aktiivisuudellasi. Pienempää tavoitepainoa varten vähennämme enintään viidesosan; suurempaa varten lisäämme enintään 15 %. Molemmat rajat ovat oma sääntömme. Tavoite ei koskaan mene minimin alle." },
      macros: { title: "Proteiini, rasva ja hiilihydraatit", body: "Proteiini painosi mukaan, rasva osuutena kaloreista, hiilihydraatit siitä, mitä jää jäljelle." },
      score: { title: "Terveyspisteet", body: "Proteiini, kuitu, tyydyttynyt rasva, sokeri ja suola kaloria kohden. Tyydyttynyttä rasvaa, suolaa ja kuitua verrataan alla oleviin suosituksiin; proteiinin ja sokerin rajat sekä kaikki pisteet ovat oma sääntömme." },
      verdicts: { title: "Ateriahuomiot", body: "Ateria, joka ylittää kolmanneksen päivän kaloreista, merkitään korkeaksi; kalorimäärää ei merkitä erittäin korkeaksi edes puolen ylityksen jälkeen. Tämä jako on oma sääntömme. Huomiot tyydyttyneestä rasvasta ja suolasta näkyvät vain rajalle, jonka olet kertonut meille, mitattuna näitä päivärajoja vasten." },
      foods: { title: "Ruokien arvot", body: "Kunkin ainesosan ravintoaineet tulevat kansallisista elintarvikkeiden koostumustaulukoista." },
    },
    opens: "{cite}, avautuu uuteen ikkunaan",
  },
  da: {
    entry: "Sådan regner vi · Kilder", settingsEntry: "Kilder og metode", title: "Sådan regner vi", back: "Tilbage",
    estimate: "Tallene for måltider er skøn, ikke lægelig rådgivning.",
    topics: {
      target: { title: "Dagligt kaloriemål", body: "Dit hvileforbrug ud fra alder, højde, vægt og køn, ganget med din aktivitet. For at veje mindre trækker vi højst en femtedel fra; for at veje mere lægger vi højst 15 % til. Begge lofter er vores egen regel. Målet kommer aldrig under et minimum." },
      macros: { title: "Protein, fedt og kulhydrater", body: "Protein ud fra din kropsvægt, fedt som en andel af kalorierne, kulhydrater fra resten." },
      score: { title: "Sundhedsscore", body: "Protein, fibre, mættet fedt, sukker og salt pr. kalorie. Mættet fedt, salt og fibre måles mod anbefalingerne nedenfor; grænserne for protein og sukker og alle point er vores egen regel." },
      verdicts: { title: "Måltidsnoter", body: "Et måltid over en tredjedel af dagens kalorier regnes som højt; selv over halvdelen regnes kalorier aldrig som meget høje. Den opdeling er vores egen regel. Noter om mættet fedt og salt vises kun for en grænse, du har fortalt os om, målt mod disse daglige grænser." },
      foods: { title: "Fødevareværdier", body: "Næringsstofferne i hver ingrediens kommer fra nationale fødevaretabeller." },
    },
    opens: "{cite}, åbner i et nyt vindue",
  },
  hu: {
    entry: "Így számolunk · Források", settingsEntry: "Források és módszertan", title: "Így számolunk", back: "Vissza",
    estimate: "Az étkezések számai becslések, nem orvosi tanácsok.",
    topics: {
      target: { title: "Napi kalóriacél", body: "A nyugalmi energiaigényed korból, magasságból, testsúlyból és nemből, szorozva az aktivitásoddal. Alacsonyabb céltestsúlyhoz legfeljebb az ötödét vonjuk le; magasabbhoz legfeljebb 15%-ot adunk hozzá. Mindkét korlát a saját szabályunk. A cél sosem megy egy minimum alá." },
      macros: { title: "Fehérje, zsír és szénhidrát", body: "A fehérje a testsúlyod alapján, a zsír a kalóriák arányaként, a szénhidrát a maradékból." },
      score: { title: "Egészségpontszám", body: "Fehérje, rost, telített zsír, cukor és só kalóriánként. A telített zsírt, a sót és a rostot az alábbi ajánlásokhoz mérjük; a fehérje és a cukor határai és minden pont a saját szabályunk." },
      verdicts: { title: "Étkezési megjegyzések", body: "A napi kalória harmadánál több étkezés magasnak számít; a kalóriák a nap felénél többnél sem számítanak soha nagyon magasnak. Ez a felosztás a saját szabályunk. A telített zsírról és sóról szóló megjegyzések csak olyan korlátnál jelennek meg, amelyet megadtál nekünk, ezekhez a napi korlátokhoz mérve." },
      foods: { title: "Élelmiszer-értékek", body: "Az egyes összetevők tápanyagai nemzeti élelmiszer-összetételi táblázatokból származnak." },
    },
    opens: "{cite}, új ablakban nyílik meg",
  },
  el: {
    entry: "Πώς υπολογίζουμε · Πηγές", settingsEntry: "Πηγές και μεθοδολογία", title: "Πώς υπολογίζουμε", back: "Πίσω",
    estimate: "Οι αριθμοί των γευμάτων είναι εκτιμήσεις, όχι ιατρική συμβουλή.",
    topics: {
      target: { title: "Ημερήσιος στόχος θερμίδων", body: "Η ενέργειά σου σε ηρεμία από ηλικία, ύψος, βάρος και φύλο, επί τη δραστηριότητά σου. Για χαμηλότερο βάρος-στόχο αφαιρούμε το πολύ ένα πέμπτο· για υψηλότερο προσθέτουμε το πολύ 15%. Και τα δύο όρια είναι δικός μας κανόνας. Ο στόχος δεν πέφτει ποτέ κάτω από ένα ελάχιστο." },
      macros: { title: "Πρωτεΐνη, λιπαρά και υδατάνθρακες", body: "Η πρωτεΐνη από το σωματικό σου βάρος, τα λιπαρά ως μερίδιο των θερμίδων, οι υδατάνθρακες από ό,τι απομένει." },
      score: { title: "Βαθμολογία υγείας", body: "Πρωτεΐνη, φυτικές ίνες, κορεσμένα λιπαρά, ζάχαρη και αλάτι ανά θερμίδα. Τα κορεσμένα λιπαρά, το αλάτι και οι φυτικές ίνες μετριούνται με τις οδηγίες παρακάτω· τα όρια πρωτεΐνης και ζάχαρης και όλοι οι πόντοι είναι δικός μας κανόνας." },
      verdicts: { title: "Σημειώσεις γευμάτων", body: "Ένα γεύμα πάνω από το ένα τρίτο των θερμίδων της ημέρας σου θεωρείται υψηλό· ακόμη και πάνω από το μισό, οι θερμίδες δεν θεωρούνται ποτέ πολύ υψηλές. Αυτός ο διαχωρισμός είναι δικός μας κανόνας. Οι σημειώσεις για κορεσμένα λιπαρά και αλάτι εμφανίζονται μόνο για ένα όριο που μας έχεις πει, μετρημένο με αυτά τα ημερήσια όρια." },
      foods: { title: "Τιμές τροφίμων", body: "Τα θρεπτικά συστατικά κάθε υλικού προέρχονται από εθνικούς πίνακες σύστασης τροφίμων." },
    },
    opens: "{cite}, ανοίγει σε νέο παράθυρο",
  },
  ro: {
    entry: "Cum calculăm · Surse", settingsEntry: "Surse și metodologie", title: "Cum calculăm", back: "Înapoi",
    estimate: "Cifrele meselor sunt estimări, nu sfaturi medicale.",
    topics: {
      target: { title: "Ținta zilnică de calorii", body: "Consumul tău în repaus din vârstă, înălțime, greutate și sex, înmulțit cu activitatea ta. Pentru o greutate-țintă mai mică scădem cel mult o cincime; pentru una mai mare adăugăm cel mult 15%. Ambele plafoane sunt regula noastră. Ținta nu coboară niciodată sub un minim." },
      macros: { title: "Proteine, grăsimi și carbohidrați", body: "Proteinele după greutatea ta, grăsimile ca parte din calorii, carbohidrații din ce rămâne." },
      score: { title: "Scor de sănătate", body: "Proteine, fibre, grăsimi saturate, zahăr și sare pe calorie. Grăsimile saturate, sarea și fibrele sunt măsurate cu recomandările de mai jos; pragurile pentru proteine și zahăr și toate punctele sunt regula noastră." },
      verdicts: { title: "Note despre mese", body: "O masă de peste o treime din caloriile zilei apare ca ridicată; chiar și peste jumătate, caloriile nu apar niciodată ca foarte ridicate. Această împărțire este regula noastră. Notele despre grăsimi saturate și sare apar doar pentru o limită pe care ne-ai spus-o, măsurată cu aceste limite zilnice." },
      foods: { title: "Valorile alimentelor", body: "Nutrienții fiecărui ingredient provin din tabelele naționale de compoziție a alimentelor." },
    },
    opens: "{cite}, se deschide într-o fereastră nouă",
  },
  cs: {
    entry: "Jak počítáme · Zdroje", settingsEntry: "Zdroje a metodika", title: "Jak počítáme", back: "Zpět",
    estimate: "Čísla jídel jsou odhady, ne lékařská rada.",
    topics: {
      target: { title: "Denní cíl kalorií", body: "Tvůj výdej v klidu podle věku, výšky, hmotnosti a pohlaví, vynásobený tvou aktivitou. Pro nižší cílovou hmotnost ubereme nejvýš pětinu; pro vyšší přidáme nejvýš 15 %. Obě hranice jsou naše vlastní pravidlo. Cíl nikdy neklesne pod minimum." },
      macros: { title: "Bílkoviny, tuky a sacharidy", body: "Bílkoviny podle tvé hmotnosti, tuky jako podíl kalorií, sacharidy ze zbytku." },
      score: { title: "Skóre stravy", body: "Bílkoviny, vláknina, nasycené tuky, cukr a sůl na kalorii. Nasycené tuky, sůl a vláknina se měří doporučeními níže; hranice pro bílkoviny a cukr a všechny body jsou naše vlastní pravidlo." },
      verdicts: { title: "Poznámky k jídlům", body: "Jídlo nad třetinu denních kalorií se označí jako vysoké; i nad polovinu se kalorie nikdy neoznačí jako velmi vysoké. Toto rozdělení je naše vlastní pravidlo. Poznámky o nasycených tucích a soli se zobrazí jen pro limit z tvého nastavení, měřený těmito denními limity." },
      foods: { title: "Hodnoty potravin", body: "Živiny každé suroviny pocházejí z národních tabulek složení potravin." },
    },
    opens: "{cite}, otevře se v novém okně",
  },
  hi: {
    entry: "हम कैसे गिनते हैं · स्रोत", settingsEntry: "स्रोत और कार्यप्रणाली", title: "हम कैसे गिनते हैं", back: "वापस",
    estimate: "भोजन के आंकड़े अनुमान हैं, चिकित्सा सलाह नहीं।",
    topics: {
      target: { title: "रोज़ का कैलोरी लक्ष्य", body: "आपकी उम्र, लंबाई, वज़न और लिंग से आराम की ऊर्जा, आपकी गतिविधि से गुणा। कम वज़न के लक्ष्य के लिए हम ज़्यादा से ज़्यादा पाँचवाँ हिस्सा घटाते हैं; ज़्यादा वज़न के लक्ष्य के लिए ज़्यादा से ज़्यादा 15% जोड़ते हैं। दोनों सीमाएँ हमारा अपना नियम हैं। लक्ष्य कभी एक न्यूनतम सीमा से नीचे नहीं जाता।" },
      macros: { title: "प्रोटीन, फ़ैट और कार्ब्स", body: "प्रोटीन आपके शरीर के वज़न से, फ़ैट कैलोरी के हिस्से के रूप में, कार्ब्स बाकी बचे से।" },
      score: { title: "हेल्थ स्कोर", body: "हर कैलोरी पर प्रोटीन, फ़ाइबर, सैचुरेटेड फ़ैट, चीनी और नमक। सैचुरेटेड फ़ैट, नमक और फ़ाइबर को नीचे दी गई गाइडलाइन से मापा जाता है; प्रोटीन और चीनी की सीमाएँ और सभी पॉइंट्स हमारा अपना नियम हैं।" },
      verdicts: { title: "भोजन के नोट", body: "दिन की कैलोरी के एक-तिहाई से ज़्यादा वाला भोजन ज़्यादा माना जाता है; आधे से ज़्यादा होने पर भी कैलोरी कभी बहुत ज़्यादा नहीं मानी जाती। यह बँटवारा हमारा अपना नियम है। सैचुरेटेड फ़ैट और नमक के नोट सिर्फ़ उस सीमा के लिए दिखते हैं जो आपने हमें बताई है, इन रोज़ की सीमाओं से मापकर।" },
      foods: { title: "खाने के मान", body: "हर सामग्री के पोषक तत्व राष्ट्रीय खाद्य संरचना तालिकाओं से आते हैं।" },
    },
    opens: "{cite}, नई विंडो में खुलता है",
  },
  th: {
    entry: "เราคำนวณอย่างไร · แหล่งอ้างอิง", settingsEntry: "แหล่งอ้างอิงและวิธีการ", title: "เราคำนวณอย่างไร", back: "ย้อนกลับ",
    estimate: "ตัวเลขของมื้ออาหารเป็นค่าประมาณ ไม่ใช่คำแนะนำทางการแพทย์",
    topics: {
      target: { title: "เป้าหมายแคลอรี่ต่อวัน", body: "พลังงานขณะพักของคุณจากอายุ ส่วนสูง น้ำหนัก และเพศ คูณด้วยระดับกิจกรรม หากเป้าหมายคือน้ำหนักที่น้อยลง เราหักออกไม่เกินหนึ่งในห้า หากเป้าหมายคือน้ำหนักที่มากขึ้น เราเพิ่มไม่เกิน 15% เพดานทั้งสองเป็นกฎของเราเอง เป้าหมายจะไม่ต่ำกว่าขั้นต่ำ" },
      macros: { title: "โปรตีน ไขมัน และคาร์บ", body: "โปรตีนตามน้ำหนักตัวของคุณ ไขมันเป็นสัดส่วนของแคลอรี่ คาร์บจากส่วนที่เหลือ" },
      score: { title: "คะแนนสุขภาพ", body: "โปรตีน ใยอาหาร ไขมันอิ่มตัว น้ำตาล และเกลือต่อแคลอรี่ ไขมันอิ่มตัว เกลือ และใยอาหารวัดเทียบกับแนวทางด้านล่าง ส่วนเกณฑ์โปรตีนและน้ำตาลรวมถึงคะแนนทั้งหมดเป็นกฎของเราเอง" },
      verdicts: { title: "หมายเหตุมื้ออาหาร", body: "มื้อที่เกินหนึ่งในสามของแคลอรี่ทั้งวันจะถือว่าสูง แม้เกินครึ่งแคลอรี่ก็ไม่เคยถือว่าสูงมาก การแบ่งนี้เป็นกฎของเราเอง หมายเหตุเรื่องไขมันอิ่มตัวและเกลือจะแสดงเฉพาะขีดจำกัดที่คุณบอกเรา โดยวัดเทียบกับขีดจำกัดต่อวันเหล่านี้" },
      foods: { title: "ค่าของอาหาร", body: "สารอาหารของแต่ละวัตถุดิบมาจากตารางองค์ประกอบอาหารระดับชาติ" },
    },
    opens: "{cite} เปิดในหน้าต่างใหม่",
  },
  sv: {
    entry: "Så räknar vi · Källor", settingsEntry: "Källor och metodik", title: "Så räknar vi", back: "Tillbaka",
    estimate: "Siffrorna för måltider är uppskattningar, inte medicinska råd.",
    topics: {
      target: { title: "Dagligt kalorimål", body: "Din viloförbrukning utifrån ålder, längd, vikt och kön, gånger din aktivitet. För att väga mindre drar vi av högst en femtedel; för att väga mer lägger vi till högst 15 %. Båda taken är vår egen regel. Målet går aldrig under ett minimum." },
      macros: { title: "Protein, fett och kolhydrater", body: "Protein utifrån din kroppsvikt, fett som andel av kalorierna, kolhydrater av det som blir över." },
      score: { title: "Hälsopoäng", body: "Protein, fiber, mättat fett, socker och salt per kalori. Mättat fett, salt och fiber mäts mot råden nedan; gränserna för protein och socker och alla poäng är vår egen regel." },
      verdicts: { title: "Måltidsanteckningar", body: "En måltid över en tredjedel av dagens kalorier räknas som hög; även över hälften räknas kalorier aldrig som mycket höga. Den indelningen är vår egen regel. Noteringar om mättat fett och salt visas bara för en gräns du har berättat om, mätt mot dessa dagliga gränser." },
      foods: { title: "Livsmedelsvärden", body: "Näringsämnena i varje ingrediens kommer från nationella livsmedelstabeller." },
    },
    opens: "{cite}, öppnas i ett nytt fönster",
  },
  uk: {
    entry: "Як ми рахуємо · Джерела", settingsEntry: "Джерела та методологія", title: "Як ми рахуємо", back: "Назад",
    estimate: "Цифри щодо їжі — оцінка, а не медична порада.",
    topics: {
      target: { title: "Денна норма калорій", body: "Витрата в спокої за віком, зростом, вагою і статтю, помножена на активність. Щоб важити менше, ми віднімаємо не більше п’ятої частини; щоб важити більше — додаємо не більше 15%. Обидва обмеження — наше власне правило. Норма ніколи не опускається нижче мінімуму." },
      macros: { title: "Білки, жири й вуглеводи", body: "Білок — від маси тіла, жири — як частка калорій, вуглеводи — із залишку." },
      score: { title: "Оцінка харчування", body: "Білок, клітковина, насичені жири, цукор і сіль на калорію. Насичені жири, сіль і клітковина звіряються з рекомендаціями нижче; пороги для білка й цукру та всі бали — наше власне правило." },
      verdicts: { title: "Нотатки про їжу", body: "Прийом їжі понад третину денних калорій вважається високим; навіть понад половину калорії ніколи не вважаються дуже високими. Цей поділ — наше власне правило. Нотатки про насичені жири й сіль з’являються лише для ліміту з твоїх налаштувань і звіряються з цими денними нормами." },
      foods: { title: "Склад продуктів", body: "Поживні речовини кожного інгредієнта взято з національних таблиць хімічного складу продуктів." },
    },
    opens: "{cite}, відкриється в новому вікні",
  },
  nl: {
    entry: "Zo rekenen we · Bronnen", settingsEntry: "Bronnen en methodologie", title: "Zo rekenen we", back: "Terug",
    estimate: "Maaltijdcijfers zijn schattingen, geen medisch advies.",
    topics: {
      target: { title: "Dagelijks caloriedoel", body: "Je rustverbruik op basis van leeftijd, lengte, gewicht en geslacht, maal je activiteit. Om minder te wegen halen we er hooguit een vijfde af; om meer te wegen tellen we er hooguit 15% bij op. Beide grenzen zijn onze eigen regel. Het doel komt nooit onder een minimum." },
      macros: { title: "Eiwit, vet en koolhydraten", body: "Eiwit op basis van je lichaamsgewicht, vet als deel van de calorieën, koolhydraten uit wat overblijft." },
      score: { title: "Gezondheidsscore", body: "Eiwit, vezels, verzadigd vet, suiker en zout per calorie. Verzadigd vet, zout en vezels worden gemeten aan de richtlijnen hieronder; de grenzen voor eiwit en suiker en alle punten zijn onze eigen regel." },
      verdicts: { title: "Maaltijdnotities", body: "Een maaltijd boven een derde van je dagcalorieën telt als hoog; zelfs boven de helft tellen calorieën nooit als zeer hoog. Die verdeling is onze eigen regel. Opmerkingen over verzadigd vet en zout verschijnen alleen bij een grens die je ons hebt doorgegeven, gemeten aan deze daglimieten." },
      foods: { title: "Voedingswaarden", body: "De voedingsstoffen per ingrediënt komen uit nationale voedingsmiddelentabellen." },
    },
    opens: "{cite}, opent in een nieuw venster",
  },
  pl: {
    entry: "Jak liczymy · Źródła", settingsEntry: "Źródła i metodologia", title: "Jak liczymy", back: "Wstecz",
    estimate: "Liczby posiłków to szacunki, a nie porada medyczna.",
    topics: {
      target: { title: "Dzienny cel kalorii", body: "Twój wydatek spoczynkowy z wieku, wzrostu, wagi i płci, pomnożony przez twoją aktywność. Przy niższej wadze docelowej odejmujemy najwyżej jedną piątą; przy wyższej dodajemy najwyżej 15%. Oba limity to nasza własna reguła. Cel nigdy nie spada poniżej minimum." },
      macros: { title: "Białko, tłuszcz i węglowodany", body: "Białko według twojej masy ciała, tłuszcz jako część kalorii, węglowodany z reszty." },
      score: { title: "Ocena odżywiania", body: "Białko, błonnik, tłuszcze nasycone, cukier i sól na kalorię. Tłuszcze nasycone, sól i błonnik mierzymy zaleceniami poniżej; progi białka i cukru oraz wszystkie punkty to nasza własna reguła." },
      verdicts: { title: "Uwagi o posiłkach", body: "Posiłek powyżej jednej trzeciej dziennych kalorii jest oznaczany jako wysoki; nawet powyżej połowy kalorie nigdy nie są oznaczane jako bardzo wysokie. Ten podział to nasza własna reguła. Uwagi o tłuszczach nasyconych i soli pojawiają się tylko dla limitu z twoich ustawień, mierzonego tymi dziennymi limitami." },
      foods: { title: "Wartości produktów", body: "Składniki odżywcze każdego składnika pochodzą z krajowych tabel składu żywności." },
    },
    opens: "{cite}, otwiera się w nowym oknie",
  },
  tr: {
    entry: "Nasıl hesaplıyoruz · Kaynaklar", settingsEntry: "Kaynaklar ve metodoloji", title: "Nasıl hesaplıyoruz", back: "Geri",
    estimate: "Öğün sayıları tahmindir, tıbbi tavsiye değildir.",
    topics: {
      target: { title: "Günlük kalori hedefi", body: "Yaşından, boyundan, kilondan ve cinsiyetinden dinlenme enerjin, aktivitenle çarpılır. Daha düşük bir kilo hedefi için en fazla beşte birini düşeriz; daha yüksek bir kilo hedefi için en fazla %15 ekleriz. İki sınır da bizim kendi kuralımız. Hedef asla bir alt sınırın altına inmez." },
      macros: { title: "Protein, yağ ve karbonhidrat", body: "Protein vücut ağırlığından, yağ kalorilerin bir payı olarak, karbonhidrat kalandan." },
      score: { title: "Sağlık puanı", body: "Kalori başına protein, lif, doymuş yağ, şeker ve tuz. Doymuş yağ, tuz ve lif aşağıdaki önerilere göre ölçülür; protein ve şeker eşikleri ile tüm puanlar bizim kendi kuralımız." },
      verdicts: { title: "Öğün notları", body: "Günlük kalorinin üçte birini aşan bir öğün yüksek sayılır; yarısını aşsa bile kaloriler asla çok yüksek sayılmaz. Bu ayrım bizim kendi kuralımız. Doymuş yağ ve tuz notları yalnızca bize bildirdiğin bir sınır için görünür, bu günlük sınırlarla ölçülür." },
      foods: { title: "Besin değerleri", body: "Her malzemenin besin öğeleri ulusal besin kompozisyon tablolarından gelir." },
    },
    opens: "{cite}, yeni pencerede açılır",
  },
  "zh-Hant": {
    entry: "我們如何計算 · 資料來源", settingsEntry: "資料來源與方法", title: "我們如何計算", back: "返回",
    estimate: "餐點數字是估算，不是醫療建議。",
    topics: {
      target: { title: "每日熱量目標", body: "依你的年齡、身高、體重和性別算出靜止能量，乘以你的活動量。目標體重較低時，我們最多減去五分之一；目標體重較高時，最多加上15%。這兩個上限是我們自己的規則。目標永遠不會低於下限。" },
      macros: { title: "蛋白質、脂肪與碳水", body: "蛋白質依你的體重，脂肪按熱量比例，碳水取其餘部分。" },
      score: { title: "健康分數", body: "每單位熱量的蛋白質、纖維、飽和脂肪、糖和鹽。飽和脂肪、鹽和纖維以下方的指引衡量；蛋白質與糖的門檻以及所有計分都是我們自己的規則。" },
      verdicts: { title: "餐點提示", body: "一餐超過當天熱量的三分之一標為偏高；即使超過一半，熱量也絕不標為很高。這個劃分是我們自己的規則。 飽和脂肪和鹽的提示只會針對你告訴我們的上限出現，並以這些每日上限衡量。" },
      foods: { title: "食物數值", body: "每種食材的營養素來自各國的食品成分表。" },
    },
    opens: "{cite}，在新視窗中開啟",
  },
  "zh-Hans": {
    entry: "我们如何计算 · 来源", settingsEntry: "来源与方法", title: "我们如何计算", back: "返回",
    estimate: "餐食数字是估算，不是医疗建议。",
    topics: {
      target: { title: "每日热量目标", body: "根据你的年龄、身高、体重和性别算出静息能量，乘以你的活动量。目标体重较低时，我们最多减去五分之一；目标体重较高时，最多加上15%。这两个上限是我们自己的规则。目标永远不会低于下限。" },
      macros: { title: "蛋白质、脂肪和碳水", body: "蛋白质按你的体重，脂肪按热量占比，碳水取其余部分。" },
      score: { title: "健康分", body: "每单位热量的蛋白质、膳食纤维、饱和脂肪、糖和盐。饱和脂肪、盐和膳食纤维以下方的指南衡量；蛋白质和糖的门槛以及所有计分都是我们自己的规则。" },
      verdicts: { title: "餐食提示", body: "一餐超过当天热量的三分之一标为偏高；即使超过一半，热量也绝不标为很高。这个划分是我们自己的规则。 饱和脂肪和盐的提示只针对你告诉我们的上限出现，并以这些每日上限衡量。" },
      foods: { title: "食物数值", body: "每种食材的营养素来自各国的食物成分表。" },
    },
    opens: "{cite}，在新窗口中打开",
  },
  ko: {
    entry: "계산 방식 · 출처", settingsEntry: "출처 및 방법론", title: "계산 방식", back: "뒤로",
    estimate: "식사 수치는 추정치이며 의학적 조언이 아니에요.",
    topics: {
      target: { title: "하루 칼로리 목표", body: "나이, 키, 체중, 성별로 구한 휴식 에너지에 활동량을 곱해요. 목표 체중이 더 낮으면 최대 5분의 1까지 빼고, 더 높으면 최대 15%까지 더해요. 두 상한 모두 저희 자체 규칙이에요. 목표는 최솟값 아래로 내려가지 않아요." },
      macros: { title: "단백질, 지방, 탄수화물", body: "단백질은 체중으로, 지방은 칼로리 비율로, 탄수화물은 나머지로 정해요." },
      score: { title: "건강 점수", body: "칼로리당 단백질, 식이섬유, 포화지방, 당, 나트륨. 포화지방, 나트륨, 식이섬유는 아래 가이드라인으로 재고, 단백질과 당 기준선과 모든 점수는 저희 자체 규칙이에요." },
      verdicts: { title: "식사 메모", body: "하루 칼로리의 3분의 1을 넘는 식사는 높음으로 표시돼요. 절반을 넘어도 칼로리는 매우 높음으로 표시되지 않아요. 이 구분은 저희 자체 규칙이에요. 포화지방과 나트륨 안내는 알려 주신 한도에만 표시되며, 아래 하루 한도를 기준으로 해요." },
      foods: { title: "식품 수치", body: "재료별 영양소는 각국의 식품 성분표에서 가져와요." },
    },
    opens: "{cite}, 새 창에서 열림",
  },
  ja: {
    entry: "計算方法・出典", settingsEntry: "出典と方法", title: "計算方法", back: "戻る",
    estimate: "食事の数値は推定で、医療上の助言ではありません。",
    topics: {
      target: { title: "1日のカロリー目標", body: "年齢・身長・体重・性別から安静時エネルギーを出し、活動量を掛けます。目標体重が低いときは最大で5分の1を引き、高いときは最大で15%を足します。どちらの上限も私たち独自のルールです。目標が下限を下回ることはありません。" },
      macros: { title: "たんぱく質・脂質・炭水化物", body: "たんぱく質は体重から、脂質はカロリーの割合で、炭水化物は残りから決めます。" },
      score: { title: "ヘルススコア", body: "カロリーあたりのたんぱく質・食物繊維・飽和脂肪・糖・塩。飽和脂肪・塩・食物繊維は下のガイドラインで測り、たんぱく質と糖の基準線とすべての配点は私たち独自のルールです。" },
      verdicts: { title: "食事メモ", body: "1日のカロリーの3分の1を超える食事は「多め」と表示され、カロリーは半分を超えても「かなり多め」と表示されません。この区切りは私たち独自のルールです。飽和脂肪と塩のメモは、教えてもらった上限についてだけ表示され、これらの1日の上限で測ります。" },
      foods: { title: "食品の値", body: "食材ごとの栄養素は各国の食品成分表によります。" },
    },
    opens: "{cite}、新しいウィンドウで開きます",
  },
  "pt-BR": {
    entry: "Como calculamos · Fontes", settingsEntry: "Fontes e metodologia", title: "Como calculamos", back: "Voltar",
    estimate: "Os números das refeições são estimativas, não conselho médico.",
    topics: {
      target: { title: "Meta diária de calorias", body: "Seu gasto em repouso a partir de idade, altura, peso e sexo, vezes a sua atividade. Para pesar menos, tiramos no máximo um quinto; para pesar mais, somamos no máximo 15%. Os dois limites são uma regra nossa. A meta nunca fica abaixo de um mínimo." },
      macros: { title: "Proteína, gordura e carboidratos", body: "A proteína pelo seu peso, a gordura como parte das calorias, os carboidratos com o que sobra." },
      score: { title: "Pontuação de saúde", body: "Proteína, fibra, gordura saturada, açúcar e sal por caloria. A gordura saturada, o sal e a fibra são medidos pelas orientações abaixo; os limites de proteína e açúcar e todos os pontos são uma regra nossa." },
      verdicts: { title: "Notas das refeições", body: "Uma refeição acima de um terço das calorias do seu dia aparece como alta; mesmo acima da metade, as calorias nunca aparecem como muito altas. Essa divisão é uma regra nossa. As notas sobre gordura saturada e sal só aparecem para um limite que você nos informou, medido com estes limites diários." },
      foods: { title: "Valores dos alimentos", body: "Os nutrientes de cada ingrediente vêm das tabelas nacionais de composição de alimentos." },
    },
    opens: "{cite}, abre em uma nova janela",
  },
};

export const sourcesCopyFor = (lang: Lang): SourcesCopy => t(lang)(SOURCES_COPY);
