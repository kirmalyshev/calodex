// The share card's renderer carries generated fonts, harfbuzz and a native raster worker. None of
// that may cost a backend its boot: a server that never renders a card — the a11y demo binary is
// one — still has to answer every other route. So the engine surface loads that module on the
// first card request, not when `engine/index.ts` is imported. A REAL server preloads it before it
// opens its database or listener: there the generated assets are part of the image, and a missing one is a
// boot failure the healthcheck must see rather than a surprise on the first share.

type Renderer = Pick<typeof import("./meal-card.ts"), "mealCard">;
type MealCardResult = Awaited<ReturnType<Renderer["mealCard"]>>;
type MealCard = (...args: Parameters<Renderer["mealCard"]>) => Promise<MealCardResult>;
type LazyMealCard = MealCard & { preload: () => Promise<void> };

/** A lazy `mealCard` with the module loader injectable, so the boundary itself is testable. */
export const lazyMealCard = (
  load: () => Promise<Renderer> = () => import("./meal-card.ts"),
): LazyMealCard => {
  let loaded: Promise<Renderer> | undefined;
  const loadOnce = () => loaded ??= load();
  const card: MealCard = async (...args) => (await loadOnce()).mealCard(...args);
  return Object.assign(card, {
    preload: async () => {
      await loadOnce();
    },
  });
};

const renderer = lazyMealCard();
export const mealCard = renderer;
export const preloadMealCard = renderer.preload;

/** The boot decision: real servers fail early on a renderer asset; demo servers stay asset-free. */
export const preloadMealCardAtBoot = async (
  demo: boolean,
  preload: () => Promise<void> = preloadMealCard,
): Promise<void> => {
  if (!demo) await preload();
};
