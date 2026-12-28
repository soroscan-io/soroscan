import type { Span } from "@/lib/format";
import type { Labels, Project } from "@/lib/labels";
import { resolveMuxed } from "@/lib/muxed";
import { communityAwardsOf, groupOf, kindWord, placeOf } from "@/lib/projects";
import { classifySearch } from "@/lib/search";

/** Something of a project that a list does not always show. */
export interface Reason {
  what: "Token" | "Contract" | "Account" | "Website" | "Funded by";
  text: string;
}

/** Why a project is found. */
export interface Hit {
  /** how badly it fits, nothing being the best */
  misfit: number;
  /** what fits, where nothing does that is always shown */
  because?: Reason;
}

/** What a text leads to. */
export interface Findings {
  /** those that fit, by their id */
  hits: ReadonlyMap<string, Hit>;
  /** whether they have something for every word, and not only for the most */
  isWhole: boolean;
  /** what of a shown text fits, a name by any of its letters */
  marksIn: (shown: string, isName?: boolean) => Span[];
}

/** Finds the projects of a list by what somebody types. */
export interface ProjectSearch {
  find: (text: string) => Findings;
  /** the text without its slips of the finger, if that finds more */
  correct: (text: string) => string | undefined;
}

const LONG = 3; // letters, from where on a part of a word says enough

const ACCENTS = /\p{M}/gu;

/** Small letters without accents, each in the place of the one it was. */
function fold(text: string): string {
  return Array.from(text, (letter) => {
    const plain = letter.normalize("NFD").replace(ACCENTS, "").toLowerCase();
    return plain.length === letter.length ? plain : letter;
  }).join("");
}

const LINK = /^(?:https?:\/\/)?(?:www\.)?([^\s/?#]+\.[^\s/?#]+)(?:[/?#]\S*)?$/;
const EDGES = /^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu;

/** The website that a text leads to, if it is a link. */
function siteIn(text: string): string | undefined {
  return LINK.exec(fold(text).trim())?.[1];
}

/** What was typed, word by word. Of a link only the site counts. */
function wordsOf(text: string): string[] {
  const typed = fold(text.normalize("NFC"));
  return (siteIn(typed) ?? typed)
    .split(/[\s,;/|-]+/)
    .map((word) => word.replace(EDGES, ""))
    .filter((word) => word !== "");
}

// nothing here sets one project apart from another
const FILLERS =
  "a account an and any app apps are at best by can crypto do find for from get how i in is it me money my need of off on or place platform project projects protocol some stellar that the to use want what where which who with".split(
    " ",
  );

/** The words that a project has to have something for. */
function tellingWords(text: string): string[] {
  const words = wordsOf(text);
  // also one that is still being typed
  const telling = words.filter(
    (word) => !FILLERS.some((filler) => filler.startsWith(word)),
  );
  return telling.length > 0 ? telling : words;
}

const ENDING = /^(.{4,}?)(?:iz)?(?:ings?|in?|e[drs]?|ers|ies?|s|y)$/;
const DOUBLED = /^(.{3,})(.)\2$/;

/** What "swaps", "swapping" and "swappi" have in common. */
function stemOf(word: string): string {
  return word.replace(ENDING, "$1").replace(DOUBLED, "$1$2");
}

const SWAPS = ["swap"];
const LENDING = ["lend", "lent", "borrow"];
const INTEREST = ["interest", "return"];
const BETS = ["falling"];
const CASH = ["payments"];
const ELSEWHERE = ["other networks"];

/** What people of the trade say, in words that the list has. */
const MEANINGS = [
  ["amm", SWAPS],
  ["anchor", CASH],
  ["apy", INTEREST],
  ["btc", ["bitcoin"]],
  ["cex", ["exchange"]],
  ["chain", ["network"]],
  ["coin", ["token"]],
  ["cross", ELSEWHERE],
  ["crosschain", ELSEWHERE],
  ["dex", SWAPS],
  ["eth", ["ether"]],
  ["ethereum", ELSEWHERE],
  ["fiat", CASH],
  ["futures", BETS],
  ["lend", LENDING],
  ["leverage", BETS],
  ["liquidity", ["pool"]],
  ["loan", LENDING],
  ["mining", ["puzzle"]],
  ["offramp", CASH],
  ["onramp", CASH],
  ["passkey", ["fingerprint"]],
  ["perp", BETS],
  ["perpetual", BETS],
  ["play", ["game"]],
  ["ramp", CASH],
  ["remittance", CASH],
  ["rpc", ["node"]],
  ["saving", ["save"]],
  ["solana", ELSEWHERE],
  ["stake", ["reward"]],
  ["treasury", ["bond"]],
  ["usd", ["dollar"]],
  ["yield", INTEREST],
] as const;

/** Letters to look for in place of a word, which can still be typed. */
function formsOf(word: string): string[] {
  const stem = stemOf(word);
  const meant = MEANINGS.filter(
    ([said]) =>
      stemOf(said) === stem || (word.length >= LONG && said.startsWith(word)),
  ).flatMap(([, meanings]) => meanings);
  return [word, stem, ...meant];
}

/** Something that a project can be found by. */
interface Part {
  text: string;
  /** names are looked through letter by letter, a sentence word by word */
  isName?: boolean;
  /** how badly a word fits at its beginning, and further on */
  misfits: [number, number];
  /** what it is, if it is not always shown */
  hidden?: Reason;
}

const FAR = 5; // how badly a word fits that only one of the addresses has

const BETWEEN = /[^\p{L}\p{N}]+/gu;

function reasonOf(address: string, names: Labels["names"]): Reason {
  return {
    what: address.startsWith("C") ? "Contract" : "Account",
    text: names.get(address)!.name,
  };
}

function partsOf(project: Project, names: Labels["names"]): Part[] {
  const { name, kind, about, tokens, addresses, website } = project;
  const title = fold(name);
  const far = addresses.map((address) => reasonOf(address, names));
  if (website !== undefined) {
    far.push({ what: "Website", text: placeOf(website) });
  }
  const funded: Part = {
    text: "scf",
    misfits: [FAR, FAR],
    hidden: { what: "Funded by", text: "Stellar Community Fund" },
  };
  return [
    // nobody types the dot in LI.FI
    ...[title, title.replace(BETWEEN, "")].map((text): Part => ({
      text,
      isName: true,
      misfits: [0, 2],
    })),
    ...tokens.map(({ code }): Part => ({
      text: fold(code),
      isName: true,
      misfits: [1, 2],
      hidden: { what: "Token", text: code },
    })),
    ...[kindWord(kind), kind, groupOf(project).title].map((text): Part => ({
      text: fold(text),
      misfits: [3, 3],
    })),
    { text: fold(about), misfits: [4, 4] },
    ...far.map((hidden): Part => ({
      text: fold(hidden.text),
      misfits: [FAR, FAR],
      hidden,
    })),
    ...(communityAwardsOf(project).length > 0 ? [funded] : []),
  ];
}

const LETTER = /[\p{L}\p{N}]/u;

/** Where some letters stand in a text, and whether they begin a word there. */
function placesOf(text: string, letters: string, isName = false) {
  const isLong = letters.length >= LONG;
  const places: { at: number; isStart: boolean }[] = [];
  let at = isName || isLong ? text.indexOf(letters) : -1;
  while (at !== -1) {
    const isStart = !LETTER.test(text.charAt(at - 1));
    if (isStart || (isName && isLong)) {
      places.push({ at, isStart });
    }
    at = text.indexOf(letters, at + 1);
  }
  return places;
}

/** How badly a part fits a word, if it fits at all. */
function misfitOf(
  { text, isName, misfits: [first, later] }: Part,
  forms: string[],
): number | undefined {
  const all = forms.flatMap((letters) =>
    placesOf(text, letters, isName).map(({ at, isStart }) => {
      const isWhole = !LETTER.test(text.charAt(at + letters.length));
      // what somebody swaps goes before what can be swapped back
      return (at === 0 ? first : later) + (isStart && isWhole ? 0 : 0.5);
    }),
  );
  return all.length === 0 ? undefined : Math.min(...all);
}

/** How a project fits a word, if it fits at all. */
function fit(parts: Part[], forms: string[]): Hit | undefined {
  const found = parts.flatMap((part) => {
    const misfit = misfitOf(part, forms);
    return misfit === undefined ? [] : [{ misfit, because: part.hidden }];
  });
  const [best] = found.toSorted((a, b) => a.misfit - b.misfit);
  const isShown = found.some(({ because }) => because === undefined);
  return best && isShown ? { misfit: best.misfit } : best;
}

/** How many slips there are between a text and how a word begins. */
function slipsBetween(typed: string, word: string): number {
  const rows = [Array.from({ length: word.length + 1 }, (_, at) => at)];
  for (let row = 1; row <= typed.length; row++) {
    const letter = typed[row - 1];
    const above = rows[row - 1];
    const current = [row];
    for (let at = 1; at <= word.length; at++) {
      const isSwapped =
        row > 1 && letter === word[at - 2] && typed[row - 2] === word[at - 1];
      current.push(
        Math.min(
          above[at] + 1,
          current[at - 1] + 1,
          above[at - 1] + Number(letter !== word[at - 1]),
          isSwapped ? rows[row - 2][at - 2] + 1 : Infinity,
        ),
      );
    }
    rows.push(current);
  }
  return Math.min(...rows[typed.length]);
}

// short words are so much alike that a slip can mean any of them
const SLIPS = [
  { from: 8, slips: 2 },
  { from: 5, slips: 1 },
];

/** The words of a list as they are written, those of the names first. */
function vocabularyOf(projects: Project[]): string[] {
  const names = projects.flatMap(({ name }) => [
    ...name.split(BETWEEN),
    name.replace(BETWEEN, ""),
  ]);
  const others = projects.flatMap(({ kind, about }) =>
    `${kindWord(kind)} ${about}`.split(BETWEEN),
  );
  return [...new Set([...names, ...others])];
}

/** The word that was meant, or none for one that tells nothing. */
function nearestTo(word: string, vocabulary: string[]): string {
  const allowed = SLIPS.find(({ from }) => word.length >= from)?.slips ?? 0;
  const [nearest] = [...FILLERS, ...vocabulary]
    .map((written) => ({ written, folded: fold(written) }))
    // hardly anybody misses the first letter
    .filter(({ folded }) => folded[0] === word[0])
    .map(({ written, folded }) => ({
      written: FILLERS.includes(folded) ? "" : written,
      slips: slipsBetween(word, folded),
    }))
    .filter(({ slips }) => slips <= allowed)
    .toSorted((a, b) => a.slips - b.slips);
  return nearest?.written ?? word;
}

/** Spans that touch each other become one. */
function joined(spans: Span[]): Span[] {
  const apart: Span[] = [];
  for (const [start, end] of spans.toSorted(([a], [b]) => a - b)) {
    const last = apart.at(-1);
    if (last !== undefined && start <= last[1]) {
      last[1] = Math.max(last[1], end);
    } else {
      apart.push([start, end]);
    }
  }
  return apart;
}

/** The address in a text that names one, or the issuer of its token. */
export function addressIn(text: string): string | undefined {
  const target = classifySearch(text);
  if (target.type === "asset") {
    return target.value.split("-")[1];
  }
  return target.type === "account" || target.type === "contract"
    ? (resolveMuxed(target.value)?.base ?? target.value)
    : undefined;
}

export function searchIn(
  projects: Project[],
  names: Labels["names"],
): ProjectSearch {
  const index = projects.map((project) => ({
    id: project.id,
    parts: partsOf(project, names),
  }));
  const websites = projects.flatMap(({ website }) =>
    website === undefined ? [] : [placeOf(website)],
  );

  /** The website of a project whose app or docs a link leads to. */
  function mainSiteIn(text: string): string | undefined {
    const site = siteIn(text);
    return websites.find((website) => site?.endsWith(`.${website}`));
  }

  function isKnown(word: string): boolean {
    const forms = formsOf(word);
    return index.some(({ parts }) => fit(parts, forms) !== undefined);
  }

  /** Those that have something for all words, or else for as many as any has. */
  function fittest(words: string[][]): Omit<Findings, "marksIn"> {
    const fitting = index
      .map(({ id, parts }) => ({
        id,
        fits: words
          .map((forms) => fit(parts, forms))
          .filter((hit) => hit !== undefined),
      }))
      .filter(({ fits }) => fits.length > 0);
    const most = Math.max(...fitting.map(({ fits }) => fits.length));
    const best = fitting.filter(({ fits }) => fits.length === most);
    const near = best.filter(({ fits }) =>
      fits.every(({ misfit }) => misfit < FAR),
    );
    const hits = (near.length > 0 ? near : best).map(
      ({ id, fits }): [string, Hit] => [
        id,
        {
          misfit: fits.reduce((sum, { misfit }) => sum + misfit, 0),
          because: fits.find(({ because }) => because !== undefined)?.because,
        },
      ],
    );
    return { hits: new Map(hits), isWhole: most === words.length };
  }

  function find(text: string): Findings {
    const address = addressIn(text);
    if (address !== undefined) {
      const { project } = names.get(address) ?? {};
      const hits = new Map<string, Hit>();
      if (project !== undefined) {
        hits.set(project, { misfit: 0, because: reasonOf(address, names) });
      }
      return { hits, isWhole: true, marksIn: () => [] };
    }
    const words = tellingWords(mainSiteIn(text) ?? text).map(formsOf);
    return {
      ...fittest(words),
      marksIn: (shown, isName) => {
        const folded = fold(shown);
        return joined(
          words
            .flat()
            .flatMap((letters) =>
              placesOf(folded, letters, isName).map(({ at }): Span => [
                at,
                at + letters.length,
              ]),
            ),
        );
      },
    };
  }

  function correct(text: string): string | undefined {
    if (addressIn(text) !== undefined) {
      return undefined;
    }
    const vocabulary = vocabularyOf(projects);
    const words = tellingWords(text);
    const better = words
      .map((word) => (isKnown(word) ? word : nearestTo(word, vocabulary)))
      .filter((word) => word !== "")
      .join(" ");
    if (better === "" || better === words.join(" ")) {
      return undefined;
    }
    const { hits, isWhole } = find(better);
    const isBetter = isWhole || (hits.size > 0 && find(text).hits.size === 0);
    return isBetter ? better : undefined;
  }

  return { find, correct };
}
