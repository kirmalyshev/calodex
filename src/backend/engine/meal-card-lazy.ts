// The share card's renderer carries generated fonts, harfbuzz and a native raster worker. None of
// that may cost a backend its boot: a server that never renders a card — the a11y demo binary is
// one — still has to answer every other route. So the engine surface loads that module on the
// first card request, not when `engine/index.ts` is imported.

type Renderer = Pick<typeof import("./meal-card.ts"), "mealCard">;
type MealCardResult = Awaited<ReturnType<Renderer["mealCard"]>>;

/** A lazy `mealCard` with the module loader injectable, so the boundary itself is testable. */
export const lazyMealCard = (
  load: () => Promise<Renderer> = () => import("./meal-card.ts"),
): (...args: Parameters<Renderer["mealCard"]>) => Promise<MealCardResult> => {
  let loaded: Promise<Renderer> | undefined;
  return async (...args) => {
    loaded ??= load();
    return (await loaded).mealCard(...args);
  };
};

export const mealCard = lazyMealCard();
