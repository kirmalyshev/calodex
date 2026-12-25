// The words of the screen after payment: thanks, and this person's road (`personal-road.ts`).
// The answer above a line is the survey's own label, from `onboarding-content.ts`, never retyped here.
// Every line fits one line of 17pt bold at 390pt where the language allows, never more than two.
// Every line says what the app does: a `remind*` or `evening*` line needs a push, `ask*` is Chat,
// `progress` is Progress.

import type { Localized } from "./lang.ts";

export interface PersonalRoadCopy {
  /** The title on the way to a target weight, also when no date can be computed. */
  titleReach: string;
  /** The title for a person keeping their weight. */
  titleKeep: string;
  /** The title when there is no weight or no target. */
  titleOpen: string;
  /** Under today's weight, at the start of the road. */
  today: string;
  /** Under the first kilogram (or 2 lb): `{date}` is a day and month. */
  aroundDate: string;
  /** Under the target weight: `{month}` is a month and year. */
  endByPlan: string;
  /** The keeper's stop a week from today. */
  weighIn: string;
  /** `{time}` is the person's own lunch reminder. */
  remindLunch: string;
  onePhoto: string;
  /** `{time}` is the server's evening line, as in `eveningSummary` and `gainEvening`. */
  eveningEvery: string;
  askHint: string;
  skipDay: string;
  askChat: string;
  watchProgress: string;
  gainEvening: string;
  cafePhoto: string;
  ownPortion: string;
  snackPhoto: string;
  eveningSummary: string;
}

export const PERSONAL_ROAD_COPY: Localized<PersonalRoadCopy> = {
  en: {
    titleReach: "Thank you! On to {weight}",
    titleKeep: "Thank you! Staying at {weight}",
    titleOpen: "Thank you!",
    today: "today",
    aroundDate: "around {date}",
    endByPlan: "{month}, per your plan",
    weighIn: "Weigh yourself",
    remindLunch: "At {time} we remind you about lunch",
    onePhoto: "One photo is enough",
    eveningEvery: "Your day summed up nightly at {time}",
    askHint: "We give you ideas in Chat",
    skipDay: "It's fine to skip a day",
    askChat: "Just ask in Chat",
    watchProgress: "Watch your weight in Progress",
    gainEvening: "At {time} we suggest what to add",
    cafePhoto: "Snap your food at the café",
    ownPortion: "Snap only your own plate",
    snackPhoto: "Snap coffee and cookies too",
    eveningSummary: "Your day summed up at {time}",
  },
  ru: {
    titleReach: "Спасибо! Идём к {weight}",
    titleKeep: "Спасибо! Держим {weight}",
    titleOpen: "Спасибо!",
    today: "сегодня",
    aroundDate: "около {date}",
    endByPlan: "{month}, по плану",
    weighIn: "Взвесься",
    remindLunch: "В {time} напомним записать обед",
    onePhoto: "Хватит одного фото",
    eveningEvery: "Итог дня каждый вечер в {time}",
    askHint: "Подскажем в чате",
    skipDay: "Один день можно пропустить",
    askChat: "Спрашивай в чате",
    watchProgress: "Следи за весом в Прогрессе",
    gainEvening: "В {time} подскажем, чем добрать",
    cafePhoto: "Сфоткай еду в кафе",
    ownPortion: "Сфоткай только свою порцию",
    snackPhoto: "Кофе и печенье тоже сфоткай",
    eveningSummary: "Итог дня в {time}",
  },
};
