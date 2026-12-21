import { expect, test } from "bun:test";
import type { Lang } from "./index.ts";
import { countryOptions, countrySearchNames, rankCountries, countrySearchFold } from "./onboarding.ts";

function search(query: string, lang: Lang = "en") {
  return rankCountries(countryOptions(lang), query, c => countrySearchNames(c, lang), countrySearchFold);
}

test("whole, prefix, contains, stable ties and sentinel", () => {
  expect(search(" Sudan ").options).toEqual(["sd", "ss", "other"]);
  expect(search("an").options.slice(0, 3)).toEqual(["ad", "ao", "ai"]);
  expect(search("  ").options).toEqual(countryOptions("en"));
  expect(search("cote d'ivoire").options[0]).toBe("ci");
  expect(search("Germany", "de").options[0]).toBe("de");
  expect(search("Deutschland").options).toEqual(["other"]);
});

test("only full names one edit away after five characters and no literal hits", () => {
  for (const q of ["Germny", "Germmany", "Germony", "Germnay"]) {
    expect(search(q)).toEqual({ options: ["de", "other"], suggestions: true });
  }
  expect(search("Germn").options).toEqual(["other"]);
  expect(search("Perx").options).toEqual(["other"]);
  expect(search("Germ").suggestions).toBe(false);
  expect(search("zzzzzz").options).toEqual(["other"]);
});
