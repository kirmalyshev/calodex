// The plan reveal's own words (#402); the rest is `summary.*` and `youCopyFor(lang).phone`, and `{kg}` arrives unit-formatted.

import { t, type Localized } from "../lang.ts";
import type { Lang } from "../types.ts";

export interface PlanCopy {
  /** The journey card's title. */
  goalLine: string;
  /** The "Your weight" card's title (#2046, Cal AI's order). */
  weightTitle: string;
  /** The daily-targets card's title: "Every day". */
  everyDay: string;
  /** Under `everyDay`: "You can change this anytime". */
  changeAnytime: string;
  /** The answers card's title: "Your info". */
  infoTitle: string;
  /** The maintain card's title. */
  goalStay: string;
  /** The maintain card's band under its title (#1694); `{range}` is `maintainRange`'s "78–82kg". */
  goalRange: string;
  /** The declared saturated-fat limit's column label, beside its "≤ 13g". */
  satFat: string;
  /** The burn bar's heading: "You burn". */
  youBurn: string;
  /** The burn bar's resting segment label: "Rest". */
  rest: string;
  /** The weekly pace caption under the gap/surplus: "{rate} / week". */
  pacePerWeek: string;
  /** The button slot's label while the screen settles. */
  building: string;
  /** The date axis' first tick. */
  today: string;
  /** The plan's headline for lose and gain (#2050): "Goal: lose {kg} by {month}". `{kg}` is the distance. */
  goalLose: string;
  goalGain: string;
  /** The answers card's rows (#2050). */
  startWeight: string;
  goalWeight: string;
  activity: string;
  target: string;
  /** The `target` row's value: "lose {kg} by {month}". */
  targetLose: string;
  targetGain: string;
  /** The last card on the plan (polish §21): its title and its one line; `{kcal}` is the day's target, formatted. */
  firstTitle: string;
  firstStep: string;
  /** The loader's goal caption (17, ieat-app#2050): "Your goal · −6kg by January 2027". */
  yourGoal: string;
  loaderLose: string;
  loaderGain: string;
  /** Under "Your info" (18b): "Based on your answers". */
  basedOn: string;
  /** The declared saturated-fat limit's row (18b): "Saturated fat · you asked: ≤ 13g a day"; `{g}` is formatted. */
  satFatAsked: string;
  satFatPerDay: string;
}

export const PLAN_COPY: Localized<PlanCopy> = {
  en: {
    goalLine: "Goal: {kg}, around {month}", goalStay: "Goal: stay around {kg}", goalRange: "Range: {range}",
    weightTitle: "Your weight", everyDay: "Every day", changeAnytime: "You can change this anytime", infoTitle: "Your info",
    satFat: "sat fat", youBurn: "You burn", rest: "Rest", pacePerWeek: "{rate} / week",
    building: "Building your plan", today: "Today",
    goalLose: "Goal: lose {kg} by {month}", goalGain: "Goal: gain {kg} by {month}", startWeight: "Starting weight", goalWeight: "Goal weight", activity: "Activity", target: "Target",
    targetLose: "lose {kg} by {month}", targetGain: "gain {kg} by {month}", firstTitle: "Your first step", firstStep: "Photograph your next meal. {app_name} checks it against {kcal}kcal.",
    yourGoal: "Your goal", loaderLose: "−{kg} by {month}", loaderGain: "+{kg} by {month}",
    basedOn: "Based on your answers", satFatAsked: "Saturated fat · you asked", satFatPerDay: "≤ {g} a day",
  },
  fr: {
    goalLine: "Objectif : {kg}, vers {month}", goalStay: "Objectif : rester autour de {kg}", goalRange: "Fourchette : {range}",
    weightTitle: "Ton poids", everyDay: "Chaque jour", changeAnytime: "Tu peux changer ça quand tu veux", infoTitle: "Tes infos",
    satFat: "graisses sat.", youBurn: "Tu brûles", rest: "Repos", pacePerWeek: "{rate} / semaine",
    building: "Création de ton plan", today: "Aujourd’hui",
    goalLose: "Objectif : −{kg} d’ici {month}", goalGain: "Objectif : +{kg} d’ici {month}", startWeight: "Poids de départ", goalWeight: "Poids visé", activity: "Activité", target: "Objectif",
    targetLose: "−{kg} d’ici {month}", targetGain: "+{kg} d’ici {month}", firstTitle: "Ta première étape", firstStep: "Photographie ton prochain repas. {app_name} le compare à {kcal}kcal.",
    yourGoal: "Ton objectif", loaderLose: "−{kg} d’ici {month}", loaderGain: "+{kg} d’ici {month}",
    basedOn: "D’après tes réponses", satFatAsked: "Graisses saturées · ta demande", satFatPerDay: "≤ {g} par jour",
  },
  de: {
    goalLine: "Ziel: {kg}, etwa {month}", goalStay: "Ziel: bei etwa {kg} bleiben", goalRange: "Bereich: {range}",
    weightTitle: "Dein Gewicht", everyDay: "Jeden Tag", changeAnytime: "Du kannst das jederzeit ändern", infoTitle: "Deine Angaben",
    satFat: "ges. Fett", youBurn: "Du verbrennst", rest: "Ruhe", pacePerWeek: "{rate} / Woche",
    building: "Dein Plan entsteht", today: "Heute",
    goalLose: "Ziel: −{kg} bis {month}", goalGain: "Ziel: +{kg} bis {month}", startWeight: "Startgewicht", goalWeight: "Zielgewicht", activity: "Aktivität", target: "Ziel",
    targetLose: "−{kg} bis {month}", targetGain: "+{kg} bis {month}", firstTitle: "Dein erster Schritt", firstStep: "Fotografiere deine nächste Mahlzeit. {app_name} prüft sie gegen {kcal}kcal.",
    yourGoal: "Dein Ziel", loaderLose: "−{kg} bis {month}", loaderGain: "+{kg} bis {month}",
    basedOn: "Basierend auf deinen Antworten", satFatAsked: "Gesättigte Fette · dein Wunsch", satFatPerDay: "≤ {g} am Tag",
  },
  it: {
    goalLine: "Obiettivo: {kg}, intorno a {month}", goalStay: "Obiettivo: restare intorno a {kg}", goalRange: "Intervallo: {range}",
    weightTitle: "Il tuo peso", everyDay: "Ogni giorno", changeAnytime: "Puoi cambiarlo quando vuoi", infoTitle: "I tuoi dati",
    satFat: "grassi sat.", youBurn: "Bruci", rest: "Riposo", pacePerWeek: "{rate} / settimana",
    building: "Creo il tuo piano", today: "Oggi",
    goalLose: "Obiettivo: −{kg} entro {month}", goalGain: "Obiettivo: +{kg} entro {month}", startWeight: "Peso di partenza", goalWeight: "Peso obiettivo", activity: "Attività", target: "Obiettivo",
    targetLose: "−{kg} entro {month}", targetGain: "+{kg} entro {month}", firstTitle: "Il tuo primo passo", firstStep: "Fotografa il tuo prossimo pasto. {app_name} lo confronta con {kcal}kcal.",
    yourGoal: "Il tuo obiettivo", loaderLose: "−{kg} entro {month}", loaderGain: "+{kg} entro {month}",
    basedOn: "In base alle tue risposte", satFatAsked: "Grassi saturi · la tua richiesta", satFatPerDay: "≤ {g} al giorno",
  },
  es: {
    goalLine: "Objetivo: {kg}, hacia {month}", goalStay: "Objetivo: mantenerte en torno a {kg}", goalRange: "Rango: {range}",
    weightTitle: "Tu peso", everyDay: "Cada día", changeAnytime: "Puedes cambiarlo cuando quieras", infoTitle: "Tus datos",
    satFat: "grasa sat.", youBurn: "Quemas", rest: "Reposo", pacePerWeek: "{rate} / semana",
    building: "Creando tu plan", today: "Hoy",
    goalLose: "Objetivo: −{kg} para {month}", goalGain: "Objetivo: +{kg} para {month}", startWeight: "Peso inicial", goalWeight: "Peso objetivo", activity: "Actividad", target: "Objetivo",
    targetLose: "−{kg} para {month}", targetGain: "+{kg} para {month}", firstTitle: "Tu primer paso", firstStep: "Fotografía tu próxima comida. {app_name} la compara con {kcal}kcal.",
    yourGoal: "Tu objetivo", loaderLose: "−{kg} para {month}", loaderGain: "+{kg} para {month}",
    basedOn: "Según tus respuestas", satFatAsked: "Grasas saturadas · lo que pediste", satFatPerDay: "≤ {g} al día",
  },
  vi: {
    goalLine: "Mục tiêu: {kg}, khoảng {month}", goalStay: "Mục tiêu: giữ quanh {kg}", goalRange: "Khoảng: {range}",
    weightTitle: "Cân nặng của bạn", everyDay: "Mỗi ngày", changeAnytime: "Bạn có thể đổi bất cứ lúc nào", infoTitle: "Thông tin của bạn",
    satFat: "chất béo bão hòa", youBurn: "Bạn tiêu hao", rest: "Nghỉ", pacePerWeek: "{rate} / tuần",
    building: "Đang tạo kế hoạch", today: "Hôm nay",
    goalLose: "Mục tiêu: −{kg} trước {month}", goalGain: "Mục tiêu: +{kg} trước {month}", startWeight: "Cân nặng ban đầu", goalWeight: "Cân nặng mục tiêu", activity: "Mức vận động", target: "Mục tiêu",
    targetLose: "−{kg} trước {month}", targetGain: "+{kg} trước {month}", firstTitle: "Bước đầu tiên của bạn", firstStep: "Chụp ảnh bữa ăn tiếp theo. {app_name} sẽ đối chiếu nó với {kcal}kcal.",
    yourGoal: "Mục tiêu của bạn", loaderLose: "−{kg} trước {month}", loaderGain: "+{kg} trước {month}",
    basedOn: "Dựa trên câu trả lời của bạn", satFatAsked: "Chất béo bão hòa · bạn yêu cầu", satFatPerDay: "≤ {g} mỗi ngày",
  },
  id: {
    goalLine: "Target: {kg}, sekitar {month}", goalStay: "Target: tetap di sekitar {kg}", goalRange: "Rentang: {range}",
    weightTitle: "Berat badanmu", everyDay: "Setiap hari", changeAnytime: "Kamu bisa mengubahnya kapan saja", infoTitle: "Data dirimu",
    satFat: "lemak jenuh", youBurn: "Kamu membakar", rest: "Istirahat", pacePerWeek: "{rate} / minggu",
    building: "Menyusun rencanamu", today: "Hari ini",
    goalLose: "Target: −{kg} sebelum {month}", goalGain: "Target: +{kg} sebelum {month}", startWeight: "Berat awal", goalWeight: "Berat target", activity: "Aktivitas", target: "Target",
    targetLose: "−{kg} sebelum {month}", targetGain: "+{kg} sebelum {month}", firstTitle: "Langkah pertamamu", firstStep: "Foto makananmu berikutnya. {app_name} memeriksanya terhadap {kcal}kkal.",
    yourGoal: "Tujuanmu", loaderLose: "−{kg} sebelum {month}", loaderGain: "+{kg} sebelum {month}",
    basedOn: "Berdasarkan jawabanmu", satFatAsked: "Lemak jenuh · permintaanmu", satFatPerDay: "≤ {g} sehari",
  },
  ru: {
    goalLine: "Цель: {kg} · ориентир — {month}", goalStay: "Цель: держаться около {kg}", goalRange: "Диапазон: {range}",
    weightTitle: "Твой вес", everyDay: "Каждый день", changeAnytime: "Это можно изменить в любой момент", infoTitle: "Твои данные",
    satFat: "насыщ. жиры", youBurn: "Ты сжигаешь", rest: "Покой", pacePerWeek: "{rate} / нед.",
    building: "Составляю твой план", today: "Сегодня",
    goalLose: "Цель: −{kg} · ориентир — {month}", goalGain: "Цель: +{kg} · ориентир — {month}", startWeight: "Начальный вес", goalWeight: "Целевой вес", activity: "Активность", target: "Цель",
    targetLose: "−{kg} · ориентир — {month}", targetGain: "+{kg} · ориентир — {month}", firstTitle: "Твой первый шаг", firstStep: "Сфотографируй, что будешь есть. {app_name} сверит это с твоей нормой: {kcal}ккал.",
    yourGoal: "Твоя цель", loaderLose: "−{kg} · ориентир — {month}", loaderGain: "+{kg} · ориентир — {month}",
    basedOn: "По твоим ответам", satFatAsked: "Насыщенные жиры · по твоей просьбе", satFatPerDay: "≤ {g} в день",
  },
  sq: {
    goalLine: "Qëllimi: {kg}, rreth {month}", goalStay: "Qëllimi: mbaje rreth {kg}", goalRange: "Diapazoni: {range}",
    weightTitle: "Pesha jote", everyDay: "Çdo ditë", changeAnytime: "Mund ta ndryshosh kurdo", infoTitle: "Të dhënat e tua",
    satFat: "yndyrë e ngopur", youBurn: "Ti djeg", rest: "Pushim", pacePerWeek: "{rate} / javë",
    building: "Po ndërtoj planin tënd", today: "Sot",
    goalLose: "Qëllimi: −{kg} deri {month}", goalGain: "Qëllimi: +{kg} deri {month}", startWeight: "Pesha fillestare", goalWeight: "Pesha e qëllimit", activity: "Aktiviteti", target: "Qëllimi",
    targetLose: "−{kg} deri {month}", targetGain: "+{kg} deri {month}", firstTitle: "Hapi yt i parë", firstStep: "Fotografo vaktin tënd të radhës. {app_name} e krahason me {kcal}kcal.",
    yourGoal: "Qëllimi yt", loaderLose: "−{kg} deri {month}", loaderGain: "+{kg} deri {month}",
    basedOn: "Bazuar në përgjigjet e tua", satFatAsked: "Yndyrë e ngopur · sipas kërkesës sate", satFatPerDay: "≤ {g} në ditë",
  },
  bg: {
    goalLine: "Цел: {kg} · около {month}", goalStay: "Цел: задържане около {kg}", goalRange: "Диапазон: {range}",
    weightTitle: "Твоето тегло", everyDay: "Всеки ден", changeAnytime: "Можеш да го промениш по всяко време", infoTitle: "Твоите данни",
    satFat: "насит. мазнини", youBurn: "Ти изгаряш", rest: "Покой", pacePerWeek: "{rate} / седм.",
    building: "Съставям плана ти", today: "Днес",
    goalLose: "Цел: −{kg} · до {month}", goalGain: "Цел: +{kg} · до {month}", startWeight: "Начално тегло", goalWeight: "Целево тегло", activity: "Активност", target: "Цел",
    targetLose: "−{kg} · до {month}", targetGain: "+{kg} · до {month}", firstTitle: "Първата ти стъпка", firstStep: "Снимай следващия си оброк. {app_name} ще го свери с {kcal}ккал.",
    yourGoal: "Твоята цел", loaderLose: "−{kg} · до {month}", loaderGain: "+{kg} · до {month}",
    basedOn: "Въз основа на отговорите ти", satFatAsked: "Наситени мазнини · по твоя заявка", satFatPerDay: "≤ {g} на ден",
  },
  te: {
    goalLine: "లక్ష్యం: {kg}, సుమారు {month} నాటికి", goalStay: "లక్ష్యం: సుమారు {kg} వద్ద ఉండటం", goalRange: "పరిధి: {range}",
    weightTitle: "మీ బరువు", everyDay: "ప్రతిరోజూ", changeAnytime: "దీన్ని ఎప్పుడైనా మార్చవచ్చు", infoTitle: "మీ సమాచారం",
    satFat: "సంతృప్త కొవ్వు", youBurn: "మీ శక్తి ఖర్చు", rest: "విశ్రాంతి", pacePerWeek: "{rate} / వారం",
    building: "మీ ప్లాన్ రూపొందుతోంది", today: "ఈరోజు",
    goalLose: "లక్ష్యం: −{kg} · {month} నాటికి", goalGain: "లక్ష్యం: +{kg} · {month} నాటికి", startWeight: "మొదటి బరువు", goalWeight: "లక్ష్య బరువు", activity: "కార్యకలాపం", target: "లక్ష్యం",
    targetLose: "−{kg} · {month} నాటికి", targetGain: "+{kg} · {month} నాటికి", firstTitle: "మీ మొదటి అడుగు", firstStep: "మీ తదుపరి భోజనాన్ని ఫోటో తీయండి. {app_name} దాన్ని {kcal}kcalతో పోలుస్తుంది.",
    yourGoal: "మీ లక్ష్యం", loaderLose: "−{kg} · {month} నాటికి", loaderGain: "+{kg} · {month} నాటికి",
    basedOn: "మీ సమాధానాల ఆధారంగా", satFatAsked: "సంతృప్త కొవ్వు · మీరు అడిగారు", satFatPerDay: "రోజుకు ≤ {g}",
  },
  ta: {
    goalLine: "இலக்கு: {kg}, சுமார் {month}", goalStay: "இலக்கு: சுமார் {kg} அளவில் இருப்பது", goalRange: "வரம்பு: {range}",
    weightTitle: "உங்கள் எடை", everyDay: "ஒவ்வொரு நாளும்", changeAnytime: "இதை எப்போது வேண்டுமானாலும் மாற்றலாம்", infoTitle: "உங்கள் தகவல்",
    satFat: "நிறை. கொழுப்பு", youBurn: "நீங்கள் எரிப்பது", rest: "ஓய்வு", pacePerWeek: "{rate} / வாரம்",
    building: "உங்கள் திட்டம் உருவாகிறது", today: "இன்று",
    goalLose: "இலக்கு: −{kg} · {month} வரை", goalGain: "இலக்கு: +{kg} · {month} வரை", startWeight: "தொடக்க எடை", goalWeight: "இலக்கு எடை", activity: "செயல்பாடு", target: "இலக்கு",
    targetLose: "−{kg} · {month} வரை", targetGain: "+{kg} · {month} வரை", firstTitle: "உங்கள் முதல் படி", firstStep: "உங்கள் அடுத்த உணவைப் புகைப்படம் எடுங்கள். {app_name} அதை {kcal}kcal உடன் ஒப்பிடுகிறது.",
    yourGoal: "உங்கள் இலக்கு", loaderLose: "−{kg} · {month} வரை", loaderGain: "+{kg} · {month} வரை",
    basedOn: "உங்கள் பதில்களின் அடிப்படையில்", satFatAsked: "நிறைவுற்ற கொழுப்பு · நீங்கள் கேட்டது", satFatPerDay: "≤ {g} / நாள்",
  },
  pa: {
    goalLine: "ਟੀਚਾ: {kg}, ਲਗਭਗ {month} ਤੱਕ", goalStay: "ਟੀਚਾ: ਲਗਭਗ {kg} 'ਤੇ ਬਣੇ ਰਹੋ", goalRange: "ਦਾਇਰਾ: {range}",
    weightTitle: "ਤੁਹਾਡਾ ਭਾਰ", everyDay: "ਹਰ ਦਿਨ", changeAnytime: "ਇਸ ਨੂੰ ਕਦੇ ਵੀ ਬਦਲਿਆ ਜਾ ਸਕਦਾ ਹੈ", infoTitle: "ਤੁਹਾਡੀ ਜਾਣਕਾਰੀ",
    satFat: "ਸੈਚੁ. ਫ਼ੈਟ", youBurn: "ਤੁਹਾਡੀ ਖਪਤ", rest: "ਆਰਾਮ", pacePerWeek: "{rate} / ਹਫ਼ਤਾ",
    building: "ਤੁਹਾਡਾ ਪਲਾਨ ਬਣ ਰਿਹਾ ਹੈ", today: "ਅੱਜ",
    goalLose: "ਟੀਚਾ: −{kg} · {month} ਤੱਕ", goalGain: "ਟੀਚਾ: +{kg} · {month} ਤੱਕ", startWeight: "ਸ਼ੁਰੂਆਤੀ ਭਾਰ", goalWeight: "ਟੀਚਾ ਭਾਰ", activity: "ਸਰਗਰਮੀ", target: "ਟੀਚਾ",
    targetLose: "−{kg} · {month} ਤੱਕ", targetGain: "+{kg} · {month} ਤੱਕ", firstTitle: "ਤੁਹਾਡਾ ਪਹਿਲਾ ਕਦਮ", firstStep: "ਆਪਣੇ ਅਗਲੇ ਖਾਣੇ ਦੀ ਫ਼ੋਟੋ ਲਓ। {app_name} ਇਸਨੂੰ {kcal}kcal ਨਾਲ ਤੁਲਨਾ ਕਰਦਾ ਹੈ।",
    yourGoal: "ਤੁਹਾਡਾ ਟੀਚਾ", loaderLose: "−{kg} · {month} ਤੱਕ", loaderGain: "+{kg} · {month} ਤੱਕ",
    basedOn: "ਤੁਹਾਡੇ ਜਵਾਬਾਂ ਦੇ ਆਧਾਰ 'ਤੇ", satFatAsked: "ਸੈਚੁਰੇਟਿਡ ਫ਼ੈਟ · ਤੁਹਾਡੇ ਕਹਿਣ 'ਤੇ", satFatPerDay: "≤ {g} ਪ੍ਰਤੀ ਦਿਨ",
  },
  or: {
    goalLine: "ଲକ୍ଷ୍ୟ: {kg}, ପ୍ରାୟ {month} ସୁଦ୍ଧା", goalStay: "ଲକ୍ଷ୍ୟ: ପ୍ରାୟ {kg} ରେ ରହିବା", goalRange: "ପରିସର: {range}",
    weightTitle: "ଆପଣଙ୍କ ଓଜନ", everyDay: "ପ୍ରତିଦିନ", changeAnytime: "ଏହା ଯେକୌଣସି ସମୟରେ ବଦଳାଇପାରିବେ", infoTitle: "ଆପଣଙ୍କ ତଥ୍ୟ",
    satFat: "ସାଚୁ. ଫ୍ୟାଟ୍", youBurn: "ଆପଣଙ୍କ ଖର୍ଚ୍ଚ", rest: "ବିଶ୍ରାମ", pacePerWeek: "{rate} / ସପ୍ତାହ",
    building: "ଆପଣଙ୍କ ପ୍ଲାନ୍ ତିଆରି ହେଉଛି", today: "ଆଜି",
    goalLose: "ଲକ୍ଷ୍ୟ: −{kg} · {month} ସୁଦ୍ଧା", goalGain: "ଲକ୍ଷ୍ୟ: +{kg} · {month} ସୁଦ୍ଧା", startWeight: "ଆରମ୍ଭ ଓଜନ", goalWeight: "ଲକ୍ଷ୍ୟ ଓଜନ", activity: "ସକ୍ରିୟତା", target: "ଲକ୍ଷ୍ୟ",
    targetLose: "−{kg} · {month} ସୁଦ୍ଧା", targetGain: "+{kg} · {month} ସୁଦ୍ଧା", firstTitle: "ଆପଣଙ୍କ ପ୍ରଥମ ପଦକ୍ଷେପ", firstStep: "ଆପଣଙ୍କ ପରବର୍ତ୍ତୀ ଭୋଜନର ଫଟୋ ନିଅନ୍ତୁ। {app_name} ଏହାକୁ {kcal}kcal ସହ ତୁଳନା କରେ।",
    yourGoal: "ଆପଣଙ୍କ ଲକ୍ଷ୍ୟ", loaderLose: "−{kg} · {month} ସୁଦ୍ଧା", loaderGain: "+{kg} · {month} ସୁଦ୍ଧା",
    basedOn: "ଆପଣଙ୍କ ଉତ୍ତର ଆଧାରରେ", satFatAsked: "ସାଚୁରେଟେଡ୍ ଫ୍ୟାଟ୍ · ଆପଣଙ୍କ ଅନୁରୋଧରେ", satFatPerDay: "ଦିନକୁ ≤ {g}",
  },
  mr: {
    goalLine: "ध्येय: {kg}, साधारण {month} पर्यंत", goalStay: "ध्येय: सुमारे {kg} वर राहणे", goalRange: "श्रेणी: {range}",
    weightTitle: "तुमचे वजन", everyDay: "दररोज", changeAnytime: "हे तुम्ही कधीही बदलू शकता", infoTitle: "तुमची माहिती",
    satFat: "सॅच. फॅट", youBurn: "तुम्ही खर्च करता", rest: "विश्रांती", pacePerWeek: "{rate} / आठवडा",
    building: "तुमचा प्लॅन तयार होत आहे", today: "आज",
    goalLose: "ध्येय: −{kg} · {month} पर्यंत", goalGain: "ध्येय: {kg} वाढ · {month} पर्यंत", startWeight: "सुरुवातीचे वजन", goalWeight: "ध्येय वजन", activity: "ॲक्टिव्हिटी", target: "लक्ष्य",
    targetLose: "−{kg} · {month} पर्यंत", targetGain: "{kg} वाढ · {month} पर्यंत", firstTitle: "तुमची पहिली पायरी", firstStep: "तुमच्या पुढील जेवणाचा फोटो काढा. {app_name} ते {kcal}kcal शी तपासते.",
    yourGoal: "तुमचे ध्येय", loaderLose: "−{kg} · {month} पर्यंत", loaderGain: "+{kg} · {month} पर्यंत",
    basedOn: "तुमच्या उत्तरांवर आधारित", satFatAsked: "सॅच्युरेटेड फॅट · तुम्ही विचारले", satFatPerDay: "दिवसाला ≤ {g}",
  },
  ml: {
    goalLine: "ലക്ഷ്യം: {kg}, ഏകദേശം {month}", goalStay: "ലക്ഷ്യം: ഏകദേശം {kg} നിലനിർത്തുക", goalRange: "ശ്രേണി: {range}",
    weightTitle: "നിങ്ങളുടെ ഭാരം", everyDay: "എല്ലാ ദിവസവും", changeAnytime: "ഇത് എപ്പോൾ വേണമെങ്കിലും മാറ്റാം", infoTitle: "നിങ്ങളുടെ വിവരങ്ങൾ",
    satFat: "പൂരിത കൊഴുപ്പ്", youBurn: "നിങ്ങൾ ചെലവഴിക്കുന്നത്", rest: "വിശ്രമം", pacePerWeek: "{rate} / ആഴ്ച",
    building: "നിങ്ങളുടെ പ്ലാൻ തയ്യാറാക്കുന്നു", today: "ഇന്ന്",
    goalLose: "ലക്ഷ്യം: −{kg} · {month} ആകുമ്പോഴേക്കും", goalGain: "ലക്ഷ്യം: +{kg} · {month} ആകുമ്പോഴേക്കും", startWeight: "തുടക്കത്തിലെ ഭാരം", goalWeight: "ലക്ഷ്യ ഭാരം", activity: "പ്രവർത്തനനില", target: "ലക്ഷ്യം",
    targetLose: "−{kg} · {month} ആകുമ്പോഴേക്കും", targetGain: "+{kg} · {month} ആകുമ്പോഴേക്കും", firstTitle: "നിങ്ങളുടെ ആദ്യ ചുവട്", firstStep: "നിങ്ങളുടെ അടുത്ത ഭക്ഷണത്തിന്റെ ഫോട്ടോ എടുക്കൂ. {app_name} അതിനെ {kcal}kcal-നോട് താരതമ്യം ചെയ്യും.",
    yourGoal: "നിങ്ങളുടെ ലക്ഷ്യം", loaderLose: "−{kg} · {month} ആകുമ്പോഴേക്കും", loaderGain: "+{kg} · {month} ആകുമ്പോഴേക്കും",
    basedOn: "നിങ്ങളുടെ ഉത്തരങ്ങളെ അടിസ്ഥാനമാക്കി", satFatAsked: "പൂരിത കൊഴുപ്പ് · നിങ്ങൾ ആവശ്യപ്പെട്ടത്", satFatPerDay: "ദിവസം ≤ {g}",
  },
  kn: {
    goalLine: "ಗುರಿ: {kg}, ಸುಮಾರು {month}", goalStay: "ಗುರಿ: ಸುಮಾರು {kg} ಕಾಯ್ದುಕೊಳ್ಳುವುದು", goalRange: "ವ್ಯಾಪ್ತಿ: {range}",
    weightTitle: "ನಿಮ್ಮ ತೂಕ", everyDay: "ಪ್ರತಿದಿನ", changeAnytime: "ಇದನ್ನು ಯಾವಾಗ ಬೇಕಾದರೂ ಬದಲಿಸಬಹುದು", infoTitle: "ನಿಮ್ಮ ಮಾಹಿತಿ",
    satFat: "ಸ್ಯಾಚುರೇಟೆಡ್ ಕೊಬ್ಬು", youBurn: "ನೀವು ಖರ್ಚು ಮಾಡುವುದು", rest: "ವಿಶ್ರಾಂತಿ", pacePerWeek: "{rate} / ವಾರ",
    building: "ನಿಮ್ಮ ಪ್ಲಾನ್ ಸಿದ್ಧವಾಗುತ್ತಿದೆ", today: "ಇಂದು",
    goalLose: "ಗುರಿ: −{kg} · {month} ವೇಳೆಗೆ", goalGain: "ಗುರಿ: +{kg} · {month} ವೇಳೆಗೆ", startWeight: "ಆರಂಭಿಕ ತೂಕ", goalWeight: "ಗುರಿ ತೂಕ", activity: "ಚಟುವಟಿಕೆ", target: "ಗುರಿ",
    targetLose: "−{kg} · {month} ವೇಳೆಗೆ", targetGain: "+{kg} · {month} ವೇಳೆಗೆ", firstTitle: "ನಿಮ್ಮ ಮೊದಲ ಹೆಜ್ಜೆ", firstStep: "ನಿಮ್ಮ ಮುಂದಿನ ಊಟದ ಫೋಟೋ ತೆಗೆಯಿರಿ. {app_name} ಅದನ್ನು {kcal}kcal ವಿರುದ್ಧ ಪರಿಶೀಲಿಸುತ್ತದೆ.",
    yourGoal: "ನಿಮ್ಮ ಗುರಿ", loaderLose: "−{kg} · {month} ವೇಳೆಗೆ", loaderGain: "+{kg} · {month} ವೇಳೆಗೆ",
    basedOn: "ನಿಮ್ಮ ಉತ್ತರಗಳನ್ನು ಆಧರಿಸಿ", satFatAsked: "ಸ್ಯಾಚುರೇಟೆಡ್ ಕೊಬ್ಬು · ನೀವು ಕೇಳಿದ್ದು", satFatPerDay: "ದಿನಕ್ಕೆ ≤ {g}",
  },
  gu: {
    goalLine: "ધ્યેય: {kg}, લગભગ {month} સુધીમાં", goalStay: "ધ્યેય: લગભગ {kg} પર રહેવું", goalRange: "શ્રેણી: {range}",
    weightTitle: "તમારું વજન", everyDay: "દરરોજ", changeAnytime: "આ ગમે ત્યારે બદલી શકાય છે", infoTitle: "તમારી માહિતી",
    satFat: "સેચ્યુ. ફેટ", youBurn: "તમે બાળો છો", rest: "આરામ", pacePerWeek: "{rate} / અઠવાડિયું",
    building: "તમારો પ્લાન બની રહ્યો છે", today: "આજે",
    goalLose: "ધ્યેય: −{kg} · {month} સુધીમાં", goalGain: "ધ્યેય: +{kg} · {month} સુધીમાં", startWeight: "શરૂઆતનું વજન", goalWeight: "લક્ષ્ય વજન", activity: "પ્રવૃત્તિ", target: "લક્ષ્ય",
    targetLose: "−{kg} · {month} સુધીમાં", targetGain: "+{kg} · {month} સુધીમાં", firstTitle: "તમારું પહેલું પગલું", firstStep: "તમારા આગલા ભોજનનો ફોટો લો. {app_name} તેને {kcal}kcal સામે તપાસે છે.",
    yourGoal: "તમારું ધ્યેય", loaderLose: "−{kg} · {month} સુધીમાં", loaderGain: "+{kg} · {month} સુધીમાં",
    basedOn: "તમારા જવાબોના આધારે", satFatAsked: "સેચ્યુરેટેડ ફેટ · તમારી વિનંતી પર", satFatPerDay: "≤ {g} પ્રતિ દિવસ",
  },
  bn: {
    goalLine: "লক্ষ্য: {kg}, {month} নাগাদ", goalStay: "লক্ষ্য: প্রায় {kg}-এ থাকা", goalRange: "পরিসর: {range}",
    weightTitle: "আপনার ওজন", everyDay: "প্রতিদিন", changeAnytime: "এটি যেকোনো সময় বদলাতে পারেন", infoTitle: "আপনার তথ্য",
    satFat: "স্যাচু. ফ্যাট", youBurn: "আপনার খরচ", rest: "বিশ্রাম", pacePerWeek: "{rate} / সপ্তাহ",
    building: "আপনার প্ল্যান তৈরি হচ্ছে", today: "আজ",
    goalLose: "লক্ষ্য: −{kg} · {month} নাগাদ", goalGain: "লক্ষ্য: +{kg} · {month} নাগাদ", startWeight: "শুরুর ওজন", goalWeight: "লক্ষ্য ওজন", activity: "কার্যকলাপ", target: "লক্ষ্যমাত্রা",
    targetLose: "−{kg} · {month} নাগাদ", targetGain: "+{kg} · {month} নাগাদ", firstTitle: "আপনার প্রথম ধাপ", firstStep: "পরের খাবারের ছবি তুলুন। {app_name} সেটি {kcal}kcal-এর সঙ্গে মিলিয়ে দেখে।",
    yourGoal: "আপনার লক্ষ্য", loaderLose: "−{kg} · {month} নাগাদ", loaderGain: "+{kg} · {month} নাগাদ",
    basedOn: "আপনার উত্তরের ভিত্তিতে", satFatAsked: "স্যাচুরেটেড ফ্যাট · আপনার অনুরোধে", satFatPerDay: "দিনে ≤ {g}",
  },
  "pt-PT": {
    goalLine: "Objetivo: {kg}, por volta de {month}", goalStay: "Objetivo: ficar perto de {kg}", goalRange: "Intervalo: {range}",
    weightTitle: "O teu peso", everyDay: "Todos os dias", changeAnytime: "Podes mudar isto quando quiseres", infoTitle: "Os teus dados",
    satFat: "gord. saturada", youBurn: "Gastas", rest: "Repouso", pacePerWeek: "{rate} / semana",
    building: "A preparar o teu plano", today: "Hoje",
    goalLose: "Objetivo: −{kg} até {month}", goalGain: "Objetivo: +{kg} até {month}", startWeight: "Peso inicial", goalWeight: "Peso-alvo", activity: "Atividade", target: "Alvo",
    targetLose: "−{kg} até {month}", targetGain: "+{kg} até {month}", firstTitle: "O teu primeiro passo", firstStep: "Fotografa a tua próxima refeição. {app_name} compara-a com {kcal}kcal.",
    yourGoal: "O teu objetivo", loaderLose: "−{kg} até {month}", loaderGain: "+{kg} até {month}",
    basedOn: "Com base nas tuas respostas", satFatAsked: "Gordura saturada · a teu pedido", satFatPerDay: "≤ {g} por dia",
  },
  ms: {
    goalLine: "Matlamat: {kg}, sekitar {month}", goalStay: "Matlamat: kekal sekitar {kg}", goalRange: "Julat: {range}",
    weightTitle: "Berat anda", everyDay: "Setiap hari", changeAnytime: "Anda boleh menukar ini bila-bila masa", infoTitle: "Maklumat anda",
    satFat: "lemak tepu", youBurn: "Anda membakar", rest: "Rehat", pacePerWeek: "{rate} / minggu",
    building: "Membina pelan anda", today: "Hari ini",
    goalLose: "Matlamat: −{kg} menjelang {month}", goalGain: "Matlamat: +{kg} menjelang {month}", startWeight: "Berat permulaan", goalWeight: "Berat matlamat", activity: "Aktiviti", target: "Sasaran",
    targetLose: "−{kg} menjelang {month}", targetGain: "+{kg} menjelang {month}", firstTitle: "Langkah pertama anda", firstStep: "Ambil foto hidangan anda seterusnya. {app_name} menyemaknya dengan {kcal}kcal.",
    yourGoal: "Matlamat anda", loaderLose: "−{kg} menjelang {month}", loaderGain: "+{kg} menjelang {month}",
    basedOn: "Berdasarkan jawapan anda", satFatAsked: "Lemak tepu · permintaan anda", satFatPerDay: "≤ {g} sehari",
  },
  ca: {
    goalLine: "Meta: {kg}, cap a {month}", goalStay: "Meta: mantenir-se al voltant de {kg}", goalRange: "Interval: {range}",
    weightTitle: "El teu pes", everyDay: "Cada dia", changeAnytime: "Pots canviar-ho quan vulguis", infoTitle: "Les teves dades",
    satFat: "greix sat.", youBurn: "Cremes", rest: "Repòs", pacePerWeek: "{rate} / setmana",
    building: "Creant el teu pla", today: "Avui",
    goalLose: "Meta: −{kg} cap a {month}", goalGain: "Meta: +{kg} cap a {month}", startWeight: "Pes inicial", goalWeight: "Pes objectiu", activity: "Activitat", target: "Objectiu",
    targetLose: "−{kg} cap a {month}", targetGain: "+{kg} cap a {month}", firstTitle: "El teu primer pas", firstStep: "Fes una foto al teu proper àpat. {app_name} el compara amb {kcal}kcal.",
    yourGoal: "La teva meta", loaderLose: "−{kg} cap a {month}", loaderGain: "+{kg} cap a {month}",
    basedOn: "Segons les teves respostes", satFatAsked: "Greix saturat · ho has demanat", satFatPerDay: "≤ {g} al dia",
  },
  sl: {
    goalLine: "Cilj: {kg}, predvidoma {month}", goalStay: "Cilj: ostati okoli {kg}", goalRange: "Razpon: {range}",
    weightTitle: "Tvoja teža", everyDay: "Vsak dan", changeAnytime: "To lahko kadar koli spremeniš", infoTitle: "Tvoji podatki",
    satFat: "nas. maščobe", youBurn: "Porabiš", rest: "Mirovanje", pacePerWeek: "{rate} / teden",
    building: "Sestavljam tvoj načrt", today: "Danes",
    goalLose: "Cilj: −{kg} · predvidoma {month}", goalGain: "Cilj: +{kg} · predvidoma {month}", startWeight: "Začetna teža", goalWeight: "Ciljna teža", activity: "Aktivnost", target: "Ciljna vrednost",
    targetLose: "−{kg} · predvidoma {month}", targetGain: "+{kg} · predvidoma {month}", firstTitle: "Tvoj prvi korak", firstStep: "Fotografiraj naslednji obrok. {app_name} ga preveri glede na {kcal}kcal.",
    yourGoal: "Tvoj cilj", loaderLose: "−{kg} · predvidoma {month}", loaderGain: "+{kg} · predvidoma {month}",
    basedOn: "Na podlagi tvojih odgovorov", satFatAsked: "Nasičene maščobe · na tvojo željo", satFatPerDay: "≤ {g} na dan",
  },
  hr: {
    goalLine: "Cilj: {kg}, procjena {month}", goalStay: "Cilj: ostati oko {kg}", goalRange: "Raspon: {range}",
    weightTitle: "Tvoja težina", everyDay: "Svaki dan", changeAnytime: "Ovo možeš promijeniti bilo kada", infoTitle: "Tvoji podaci",
    satFat: "zasićene masti", youBurn: "Trošiš", rest: "Mirovanje", pacePerWeek: "{rate} / tjedan",
    building: "Izrađujemo tvoj plan", today: "Danas",
    goalLose: "Cilj: −{kg} · {month}", goalGain: "Cilj: +{kg} · {month}", startWeight: "Početna težina", goalWeight: "Ciljna težina", activity: "Aktivnost", target: "Ciljna vrijednost",
    targetLose: "−{kg} · {month}", targetGain: "+{kg} · {month}", firstTitle: "Tvoj prvi korak", firstStep: "Fotografiraj sljedeći obrok. {app_name} ga provjerava u odnosu na {kcal}kcal.",
    yourGoal: "Tvoj cilj", loaderLose: "−{kg} · {month}", loaderGain: "+{kg} · {month}",
    basedOn: "Na temelju tvojih odgovora", satFatAsked: "Zasićene masti · na tvoj zahtjev", satFatPerDay: "≤ {g} dnevno",
  },
  sk: {
    goalLine: "Cieľ: {kg} · približne {month}", goalStay: "Cieľ: zostať okolo {kg}", goalRange: "Rozsah: {range}",
    weightTitle: "Tvoja váha", everyDay: "Každý deň", changeAnytime: "Môžeš to kedykoľvek zmeniť", infoTitle: "Tvoje údaje",
    satFat: "nas. tuky", youBurn: "Spaľuješ", rest: "Pokoj", pacePerWeek: "{rate} / týždeň",
    building: "Tvoj plán sa pripravuje", today: "Dnes",
    goalLose: "Cieľ: −{kg} · {month}", goalGain: "Cieľ: +{kg} · {month}", startWeight: "Počiatočná váha", goalWeight: "Cieľová váha", activity: "Aktivita", target: "Cieľ",
    targetLose: "−{kg} · {month}", targetGain: "+{kg} · {month}", firstTitle: "Tvoj prvý krok", firstStep: "Odfoť svoje ďalšie jedlo. {app_name} ho porovná s {kcal}kcal.",
    yourGoal: "Tvoj cieľ", loaderLose: "−{kg} · {month}", loaderGain: "+{kg} · {month}",
    basedOn: "Podľa tvojich odpovedí", satFatAsked: "Nasýtené tuky · na tvoju žiadosť", satFatPerDay: "≤ {g} denne",
  },
  no: {
    goalLine: "Mål: {kg}, rundt {month}", goalStay: "Mål: hold deg rundt {kg}", goalRange: "Intervall: {range}",
    weightTitle: "Vekten din", everyDay: "Hver dag", changeAnytime: "Du kan endre dette når som helst", infoTitle: "Opplysningene dine",
    satFat: "mettet fett", youBurn: "Du forbrenner", rest: "Hvile", pacePerWeek: "{rate} / uke",
    building: "Lager planen din", today: "I dag",
    goalLose: "Mål: −{kg} innen {month}", goalGain: "Mål: +{kg} innen {month}", startWeight: "Startvekt", goalWeight: "Målvekt", activity: "Aktivitet", target: "Målsetting",
    targetLose: "−{kg} innen {month}", targetGain: "+{kg} innen {month}", firstTitle: "Ditt første steg", firstStep: "Ta bilde av ditt neste måltid. {app_name} sjekker det mot {kcal}kcal.",
    yourGoal: "Målet ditt", loaderLose: "−{kg} innen {month}", loaderGain: "+{kg} innen {month}",
    basedOn: "Basert på svarene dine", satFatAsked: "Mettet fett · du ba om det", satFatPerDay: "≤ {g} om dagen",
  },
  fi: {
    goalLine: "Tavoite: {kg}, arviolta {month}", goalStay: "Tavoite: ylläpito, noin {kg}", goalRange: "Vaihteluväli: {range}",
    weightTitle: "Painosi", everyDay: "Joka päivä", changeAnytime: "Voit muuttaa tätä milloin vain", infoTitle: "Tietosi",
    satFat: "tyyd. rasva", youBurn: "Kulutat", rest: "Lepo", pacePerWeek: "{rate} / viikko",
    building: "Rakennetaan suunnitelmaasi", today: "Tänään",
    goalLose: "Tavoite: −{kg} · {month}", goalGain: "Tavoite: +{kg} · {month}", startWeight: "Lähtöpaino", goalWeight: "Tavoitepaino", activity: "Aktiivisuus", target: "Tavoitetaso",
    targetLose: "−{kg} · {month}", targetGain: "+{kg} · {month}", firstTitle: "Ensimmäinen askeleesi", firstStep: "Kuvaa seuraava ateriasi. {app_name} vertaa sitä lukuun {kcal}kcal.",
    yourGoal: "Tavoitteesi", loaderLose: "−{kg} · {month}", loaderGain: "+{kg} · {month}",
    basedOn: "Vastaustesi perusteella", satFatAsked: "Tyydyttynyt rasva · toiveesi", satFatPerDay: "≤ {g} päivässä",
  },
  da: {
    goalLine: "Mål: {kg}, omkring {month}", goalStay: "Mål: hold dig omkring {kg}", goalRange: "Interval: {range}",
    weightTitle: "Din vægt", everyDay: "Hver dag", changeAnytime: "Du kan ændre det når som helst", infoTitle: "Dine oplysninger",
    satFat: "mættet fedt", youBurn: "Du forbrænder", rest: "Hvile", pacePerWeek: "{rate} / uge",
    building: "Din plan bliver lavet", today: "I dag",
    goalLose: "Mål: −{kg} inden {month}", goalGain: "Mål: +{kg} inden {month}", startWeight: "Startvægt", goalWeight: "Målvægt", activity: "Aktivitet", target: "Målværdi",
    targetLose: "−{kg} inden {month}", targetGain: "+{kg} inden {month}", firstTitle: "Dit første skridt", firstStep: "Tag et foto af dit næste måltid. {app_name} tjekker det mod {kcal}kcal.",
    yourGoal: "Dit mål", loaderLose: "−{kg} inden {month}", loaderGain: "+{kg} inden {month}",
    basedOn: "Baseret på dine svar", satFatAsked: "Mættet fedt · du bad om det", satFatPerDay: "≤ {g} om dagen",
  },
  hu: {
    goalLine: "Cél: {kg}, nagyjából {month}", goalStay: "Cél: {kg} körül maradni", goalRange: "Tartomány: {range}",
    weightTitle: "A súlyod", everyDay: "Minden nap", changeAnytime: "Ezt bármikor módosíthatod", infoTitle: "Az adataid",
    satFat: "tel. zsír", youBurn: "Ennyit égetsz el", rest: "Nyugalom", pacePerWeek: "{rate} / hét",
    building: "A terved készül", today: "Ma",
    goalLose: "Cél: −{kg} · határidő: {month}", goalGain: "Cél: +{kg} · határidő: {month}", startWeight: "Kezdő súly", goalWeight: "Célsúly", activity: "Aktivitás", target: "Célérték",
    targetLose: "−{kg} · határidő: {month}", targetGain: "+{kg} · határidő: {month}", firstTitle: "Az első lépésed", firstStep: "Fotózd le a következő étkezésedet. {Az} {app_name} {kcal}kcal-hoz hasonlítja.",
    yourGoal: "A célod", loaderLose: "−{kg} · határidő: {month}", loaderGain: "+{kg} · határidő: {month}",
    basedOn: "A válaszaid alapján", satFatAsked: "Telített zsír · te kérted", satFatPerDay: "≤ {g} naponta",
  },
  el: {
    goalLine: "Στόχος: {kg} · περίπου {month}", goalStay: "Στόχος: να μείνεις γύρω στα {kg}", goalRange: "Εύρος: {range}",
    weightTitle: "Το βάρος σου", everyDay: "Κάθε μέρα", changeAnytime: "Μπορείς να το αλλάξεις όποτε θες", infoTitle: "Τα στοιχεία σου",
    satFat: "κορ. λιπαρά", youBurn: "Καις", rest: "Ηρεμία", pacePerWeek: "{rate} / εβδ.",
    building: "Το πλάνο σου ετοιμάζεται", today: "Σήμερα",
    goalLose: "Στόχος: −{kg} · {month}", goalGain: "Στόχος: +{kg} · {month}", startWeight: "Αρχικό βάρος", goalWeight: "Βάρος-στόχος", activity: "Δραστηριότητα", target: "Στόχος",
    targetLose: "−{kg} · {month}", targetGain: "+{kg} · {month}", firstTitle: "Το πρώτο σου βήμα", firstStep: "Φωτογράφισε το επόμενο γεύμα σου. Το {app_name} το συγκρίνει με {kcal}kcal.",
    yourGoal: "Ο στόχος σου", loaderLose: "−{kg} · {month}", loaderGain: "+{kg} · {month}",
    basedOn: "Με βάση τις απαντήσεις σου", satFatAsked: "Κορεσμένα λιπαρά · το ζήτησες", satFatPerDay: "≤ {g} την ημέρα",
  },
  ro: {
    goalLine: "Obiectiv: {kg}, pe la {month}", goalStay: "Obiectiv: să rămâi în jur de {kg}", goalRange: "Interval: {range}",
    weightTitle: "Greutatea ta", everyDay: "În fiecare zi", changeAnytime: "Poți schimba asta oricând", infoTitle: "Datele tale",
    satFat: "grăsimi sat.", youBurn: "Arzi", rest: "Repaus", pacePerWeek: "{rate} / săpt.",
    building: "Îți construim planul", today: "Azi",
    goalLose: "Obiectiv: −{kg} până în {month}", goalGain: "Obiectiv: +{kg} până în {month}", startWeight: "Greutatea de pornire", goalWeight: "Greutatea țintă", activity: "Activitate", target: "Țintă",
    targetLose: "−{kg} până în {month}", targetGain: "+{kg} până în {month}", firstTitle: "Primul tău pas", firstStep: "Fotografiază următoarea masă. {app_name} o verifică față de {kcal}kcal.",
    yourGoal: "Obiectivul tău", loaderLose: "−{kg} până în {month}", loaderGain: "+{kg} până în {month}",
    basedOn: "Pe baza răspunsurilor tale", satFatAsked: "Grăsimi saturate · la cererea ta", satFatPerDay: "≤ {g} pe zi",
  },
  cs: {
    goalLine: "Cíl: {kg} · orientačně {month}", goalStay: "Cíl: držet se kolem {kg}", goalRange: "Rozmezí: {range}",
    weightTitle: "Tvoje váha", everyDay: "Každý den", changeAnytime: "Tohle můžeš kdykoli změnit", infoTitle: "Tvoje údaje",
    satFat: "nas. tuky", youBurn: "Tvůj výdej", rest: "Klid", pacePerWeek: "{rate} / týden",
    building: "Sestavuju tvůj plán", today: "Dnes",
    goalLose: "Cíl: −{kg} · orientačně {month}", goalGain: "Cíl: +{kg} · orientačně {month}", startWeight: "Počáteční váha", goalWeight: "Cílová váha", activity: "Aktivita", target: "Cíl",
    targetLose: "−{kg} · orientačně {month}", targetGain: "+{kg} · orientačně {month}", firstTitle: "Tvůj první krok", firstStep: "Vyfoť svoje příští jídlo. {app_name} ho zkontroluje proti {kcal}kcal.",
    yourGoal: "Tvůj cíl", loaderLose: "−{kg} · orientačně {month}", loaderGain: "+{kg} · orientačně {month}",
    basedOn: "Podle tvých odpovědí", satFatAsked: "Nasycené tuky · na tvoje přání", satFatPerDay: "≤ {g} denně",
  },
  hi: {
    goalLine: "लक्ष्य: {kg}, लगभग {month} तक", goalStay: "लक्ष्य: लगभग {kg} पर बने रहें", goalRange: "दायरा: {range}",
    weightTitle: "आपका वज़न", everyDay: "हर दिन", changeAnytime: "इसे कभी भी बदला जा सकता है", infoTitle: "आपकी जानकारी",
    satFat: "सैच. फ़ैट", youBurn: "आपकी खपत", rest: "आराम", pacePerWeek: "{rate} / हफ़्ता",
    building: "आपका प्लान बन रहा है", today: "आज",
    goalLose: "लक्ष्य: −{kg} · {month} तक", goalGain: "लक्ष्य: +{kg} · {month} तक", startWeight: "शुरुआती वज़न", goalWeight: "लक्ष्य वज़न", activity: "गतिविधि", target: "लक्ष्य",
    targetLose: "−{kg} · {month} तक", targetGain: "+{kg} · {month} तक", firstTitle: "आपका पहला क़दम", firstStep: "अपने अगले भोजन की फ़ोटो लें। {app_name} इसे {kcal}kcal से तुलना करेगा।",
    yourGoal: "आपका लक्ष्य", loaderLose: "−{kg} · {month} तक", loaderGain: "+{kg} · {month} तक",
    basedOn: "आपके जवाबों के आधार पर", satFatAsked: "सैचुरेटेड फ़ैट · आपके कहने पर", satFatPerDay: "≤ {g} प्रति दिन",
  },
  th: {
    goalLine: "เป้าหมาย: {kg} ราว {month}", goalStay: "เป้าหมาย: คงไว้ราว {kg}", goalRange: "ช่วง: {range}",
    weightTitle: "น้ำหนักของคุณ", everyDay: "ทุกวัน", changeAnytime: "เปลี่ยนได้ทุกเมื่อ", infoTitle: "ข้อมูลของคุณ",
    satFat: "ไขมันอิ่มตัว", youBurn: "คุณเผาผลาญ", rest: "พัก", pacePerWeek: "{rate} / สัปดาห์",
    building: "กำลังสร้างแผนของคุณ", today: "วันนี้",
    goalLose: "เป้าหมาย: −{kg} ภายใน {month}", goalGain: "เป้าหมาย: +{kg} ภายใน {month}", startWeight: "น้ำหนักเริ่มต้น", goalWeight: "น้ำหนักเป้าหมาย", activity: "กิจกรรม", target: "เป้า",
    targetLose: "−{kg} ภายใน {month}", targetGain: "+{kg} ภายใน {month}", firstTitle: "ก้าวแรกของคุณ", firstStep: "ถ่ายรูปมื้อถัดไปของคุณ {app_name} จะเช็กเทียบกับ {kcal}kcal",
    yourGoal: "เป้าหมายของคุณ", loaderLose: "−{kg} ภายใน {month}", loaderGain: "+{kg} ภายใน {month}",
    basedOn: "จากคำตอบของคุณ", satFatAsked: "ไขมันอิ่มตัว · ตามที่คุณขอ", satFatPerDay: "≤ {g} ต่อวัน",
  },
  sv: {
    goalLine: "Mål: {kg}, runt {month}", goalStay: "Mål: ligga kvar runt {kg}", goalRange: "Intervall: {range}",
    weightTitle: "Din vikt", everyDay: "Varje dag", changeAnytime: "Du kan ändra det när du vill", infoTitle: "Dina uppgifter",
    satFat: "mättat fett", youBurn: "Du förbränner", rest: "Vila", pacePerWeek: "{rate} / vecka",
    building: "Din plan byggs", today: "I dag",
    goalLose: "Mål: −{kg} till {month}", goalGain: "Mål: +{kg} till {month}", startWeight: "Startvikt", goalWeight: "Målvikt", activity: "Aktivitet", target: "Mål",
    targetLose: "−{kg} till {month}", targetGain: "+{kg} till {month}", firstTitle: "Ditt första steg", firstStep: "Fotografera din nästa måltid. {app_name} kollar den mot {kcal}kcal.",
    yourGoal: "Ditt mål", loaderLose: "−{kg} till {month}", loaderGain: "+{kg} till {month}",
    basedOn: "Utifrån dina svar", satFatAsked: "Mättat fett · du bad om det", satFatPerDay: "≤ {g} per dag",
  },
  uk: {
    goalLine: "Мета: {kg}, орієнтир — {month}", goalStay: "Мета: триматися близько {kg}", goalRange: "Діапазон: {range}",
    weightTitle: "Твоя вага", everyDay: "Щодня", changeAnytime: "Це можна змінити будь-коли", infoTitle: "Твої дані",
    satFat: "нас. жири", youBurn: "Ти спалюєш", rest: "Спокій", pacePerWeek: "{rate} / тижд.",
    building: "Складаю твій план", today: "Сьогодні",
    goalLose: "Мета: −{kg} · орієнтир — {month}", goalGain: "Мета: +{kg} · орієнтир — {month}", startWeight: "Початкова вага", goalWeight: "Бажана вага", activity: "Активність", target: "Ціль",
    targetLose: "−{kg} · орієнтир — {month}", targetGain: "+{kg} · орієнтир — {month}", firstTitle: "Твій перший крок", firstStep: "Сфотографуй свій наступний прийом їжі. {app_name} звірить його з {kcal}ккал.",
    yourGoal: "Твоя мета", loaderLose: "−{kg} · орієнтир — {month}", loaderGain: "+{kg} · орієнтир — {month}",
    basedOn: "За твоїми відповідями", satFatAsked: "Насичені жири · твій запит", satFatPerDay: "≤ {g} на день",
  },
  nl: {
    goalLine: "Doel: {kg}, rond {month}", goalStay: "Doel: rond {kg} blijven", goalRange: "Bereik: {range}",
    weightTitle: "Je gewicht", everyDay: "Elke dag", changeAnytime: "Je kunt dit altijd aanpassen", infoTitle: "Je gegevens",
    satFat: "verz. vet", youBurn: "Je verbrandt", rest: "Rust", pacePerWeek: "{rate} / week",
    building: "Je plan wordt gemaakt", today: "Vandaag",
    goalLose: "Doel: {kg} afvallen vóór {month}", goalGain: "Doel: {kg} aankomen vóór {month}", startWeight: "Startgewicht", goalWeight: "Streefgewicht", activity: "Activiteit", target: "Doel",
    targetLose: "{kg} afvallen vóór {month}", targetGain: "{kg} aankomen vóór {month}", firstTitle: "Je eerste stap", firstStep: "Maak een foto van je volgende maaltijd. {app_name} checkt hem tegen {kcal}kcal.",
    yourGoal: "Je doel", loaderLose: "−{kg} vóór {month}", loaderGain: "+{kg} vóór {month}",
    basedOn: "Op basis van je antwoorden", satFatAsked: "Verzadigd vet · op jouw verzoek", satFatPerDay: "≤ {g} per dag",
  },
  pl: {
    goalLine: "Cel: {kg} · orientacyjnie {month}", goalStay: "Cel: utrzymać około {kg}", goalRange: "Zakres: {range}",
    weightTitle: "Twoja waga", everyDay: "Każdego dnia", changeAnytime: "Możesz to zmienić w dowolnej chwili", infoTitle: "Twoje dane",
    satFat: "tł. nasycone", youBurn: "Spalasz", rest: "Spoczynek", pacePerWeek: "{rate} / tydz.",
    building: "Układam twój plan", today: "Dziś",
    goalLose: "Cel: −{kg} · orientacyjnie {month}", goalGain: "Cel: +{kg} · orientacyjnie {month}", startWeight: "Waga początkowa", goalWeight: "Waga docelowa", activity: "Aktywność", target: "Cel",
    targetLose: "−{kg} · orientacyjnie {month}", targetGain: "+{kg} · orientacyjnie {month}", firstTitle: "Twój pierwszy krok", firstStep: "Sfotografuj kolejny posiłek. {app_name} porówna go z {kcal}kcal.",
    yourGoal: "Twój cel", loaderLose: "−{kg} · orientacyjnie {month}", loaderGain: "+{kg} · orientacyjnie {month}",
    basedOn: "Na podstawie twoich odpowiedzi", satFatAsked: "Tłuszcze nasycone · na twoją prośbę", satFatPerDay: "≤ {g} dziennie",
  },
  tr: {
    goalLine: "Hedef: {kg}, {month} civarı", goalStay: "Hedef: {kg} civarında kalmak", goalRange: "Aralık: {range}",
    weightTitle: "Kilon", everyDay: "Her gün", changeAnytime: "Bunu istediğin zaman değiştirebilirsin", infoTitle: "Bilgilerin",
    satFat: "doymuş yağ", youBurn: "Yaktığın", rest: "Dinlenme", pacePerWeek: "{rate} / hafta",
    building: "Planın hazırlanıyor", today: "Bugün",
    goalLose: "Hedef: {month} tarihine kadar {kg} vermek", goalGain: "Hedef: {month} tarihine kadar {kg} almak", startWeight: "Başlangıç kilosu", goalWeight: "Hedef kilo", activity: "Aktivite", target: "Hedef",
    targetLose: "{month} tarihine kadar {kg} vermek", targetGain: "{month} tarihine kadar {kg} almak", firstTitle: "İlk adımın", firstStep: "Bir sonraki öğününün fotoğrafını çek. {app_name} onu {kcal}kcal ile karşılaştırır.",
    yourGoal: "Hedefin", loaderLose: "−{kg} · {month}", loaderGain: "+{kg} · {month}",
    basedOn: "Yanıtlarına göre", satFatAsked: "Doymuş yağ · senin isteğin", satFatPerDay: "günde ≤ {g}",
  },
  "zh-Hant": {
    goalLine: "目標：{kg}，約在 {month}", goalStay: "目標：維持在 {kg} 左右", goalRange: "範圍：{range}",
    weightTitle: "你的體重", everyDay: "每天", changeAnytime: "你可以隨時更改", infoTitle: "你的資料",
    satFat: "飽和脂肪", youBurn: "你消耗", rest: "靜息", pacePerWeek: "{rate} / 週",
    building: "正在建立你的計畫", today: "今天",
    goalLose: "目標：{month}前減少 {kg}", goalGain: "目標：{month}前增加 {kg}", startWeight: "起始體重", goalWeight: "目標體重", activity: "活動量", target: "目標",
    targetLose: "{month}前減少 {kg}", targetGain: "{month}前增加 {kg}", firstTitle: "你的第一步", firstStep: "拍下你的下一餐。{app_name} 會以 {kcal}大卡檢查它。",
    yourGoal: "你的目標", loaderLose: "{month}前 −{kg}", loaderGain: "{month}前 +{kg}",
    basedOn: "根據你的回答", satFatAsked: "飽和脂肪 · 依你的要求", satFatPerDay: "每天 ≤ {g}",
  },
  "zh-Hans": {
    goalLine: "目标：{kg}，约在{month}", goalStay: "目标：保持在 {kg} 左右", goalRange: "范围：{range}",
    weightTitle: "你的体重", everyDay: "每天", changeAnytime: "你可以随时更改", infoTitle: "你的信息",
    satFat: "饱和脂肪", youBurn: "你的消耗", rest: "静息", pacePerWeek: "{rate} / 周",
    building: "正在制定你的计划", today: "今天",
    goalLose: "目标：减 {kg}，预计{month}", goalGain: "目标：增 {kg}，预计{month}", startWeight: "起始体重", goalWeight: "目标体重", activity: "活动量", target: "目标",
    targetLose: "减 {kg}，预计{month}", targetGain: "增 {kg}，预计{month}", firstTitle: "你的第一步", firstStep: "拍下你的下一餐。{app_name} 会按 {kcal}千卡 检查它。",
    yourGoal: "你的目标", loaderLose: "−{kg}，预计{month}", loaderGain: "+{kg}，预计{month}",
    basedOn: "基于你的回答", satFatAsked: "饱和脂肪 · 按你的要求", satFatPerDay: "每天 ≤ {g}",
  },
  ko: {
    goalLine: "목표: {kg}, {month}쯤", goalStay: "목표: {kg} 정도 유지", goalRange: "범위: {range}",
    weightTitle: "내 체중", everyDay: "매일", changeAnytime: "언제든 바꿀 수 있어요", infoTitle: "내 정보",
    satFat: "포화 지방", youBurn: "소모 칼로리", rest: "휴식", pacePerWeek: "{rate} / 주",
    building: "플랜을 만드는 중", today: "오늘",
    goalLose: "목표: {month}까지 {kg} 감량", goalGain: "목표: {month}까지 {kg} 증량", startWeight: "시작 체중", goalWeight: "목표 체중", activity: "활동량", target: "목표",
    targetLose: "{month}까지 {kg} 감량", targetGain: "{month}까지 {kg} 증량", firstTitle: "첫 번째 단계", firstStep: "다음 식사를 사진으로 찍어 보세요. {app_name}이 {kcal}kcal와 비교해 확인해요.",
    yourGoal: "내 목표", loaderLose: "{month}까지 −{kg}", loaderGain: "{month}까지 +{kg}",
    basedOn: "내 답변을 바탕으로", satFatAsked: "포화 지방 · 요청한 항목", satFatPerDay: "하루 {g} 이하",
  },
  ja: {
    goalLine: "目標：{kg}、{month}ごろ", goalStay: "目標：{kg}前後をキープ", goalRange: "範囲：{range}",
    weightTitle: "あなたの体重", everyDay: "毎日", changeAnytime: "いつでも変更できます", infoTitle: "あなたの情報",
    satFat: "飽和脂肪酸", youBurn: "消費カロリー", rest: "安静時", pacePerWeek: "{rate} / 週",
    building: "プランを作成中", today: "今日",
    goalLose: "目標：{month}までに{kg}減", goalGain: "目標：{month}までに{kg}増", startWeight: "開始時の体重", goalWeight: "目標体重", activity: "活動量", target: "目標",
    targetLose: "{month}までに{kg}減", targetGain: "{month}までに{kg}増", firstTitle: "最初の一歩", firstStep: "次の食事を撮影してください。{app_name}が{kcal}kcalと照合します。",
    yourGoal: "あなたの目標", loaderLose: "{month}までに−{kg}", loaderGain: "{month}までに+{kg}",
    basedOn: "あなたの回答にもとづいています", satFatAsked: "飽和脂肪酸 · ご希望により", satFatPerDay: "1日{g}以下",
  },
  "pt-BR": {
    goalLine: "Meta: {kg}, por volta de {month}", goalStay: "Meta: ficar em torno de {kg}", goalRange: "Faixa: {range}",
    weightTitle: "Seu peso", everyDay: "Todo dia", changeAnytime: "Você pode mudar isso quando quiser", infoTitle: "Seus dados",
    satFat: "gord. saturada", youBurn: "Você queima", rest: "Repouso", pacePerWeek: "{rate} / semana",
    building: "Montando seu plano", today: "Hoje",
    goalLose: "Meta: perder {kg} até {month}", goalGain: "Meta: ganhar {kg} até {month}", startWeight: "Peso inicial", goalWeight: "Peso-meta", activity: "Atividade", target: "Meta",
    targetLose: "perder {kg} até {month}", targetGain: "ganhar {kg} até {month}", firstTitle: "Seu primeiro passo", firstStep: "Fotografe sua próxima refeição. {app_name} a compara com {kcal}kcal.",
    yourGoal: "Sua meta", loaderLose: "−{kg} até {month}", loaderGain: "+{kg} até {month}",
    basedOn: "Com base nas suas respostas", satFatAsked: "Gordura saturada · você pediu", satFatPerDay: "≤ {g} por dia",
  },
};

export const planCopyFor = (lang: Lang): PlanCopy => t(lang)(PLAN_COPY);
