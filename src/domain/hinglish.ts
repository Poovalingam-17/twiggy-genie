import { extractRequestBudgetInr } from "./budget";
import { normalizeAllergens } from "./safety";
import type { Diet } from "./types";

export interface HinglishConstraints {
  allergens: string[];
  diet: Diet | null;
  budget_inr: number | null;
  spice_preference: "spicy" | "mild" | null;
  is_hinglish: boolean;
}

const ALLERGEN_TERMS: ReadonlyArray<{ canonical: string; terms: readonly string[] }> = [
  {
    canonical: "peanut",
    terms: ["peanuts", "peanut", "moongfali", "moongphali", "mungfali", "singdana", "groundnuts", "groundnut"],
  },
  {
    canonical: "tree_nut",
    terms: [
      "tree nuts",
      "tree nut",
      "tree_nut",
      "pistachios",
      "pistachio",
      "almonds",
      "almond",
      "cashews",
      "cashew",
      "walnuts",
      "walnut",
      "badam",
      "kaju",
      "pista",
      "akhrot",
      "nuts",
      "nut",
    ],
  },
  {
    canonical: "soy",
    terms: ["soy sauce", "soya sauce", "soybeans", "soybean", "soya", "soy"],
  },
  {
    canonical: "dairy",
    terms: ["dairy", "lactose", "doodh", "dudh", "milk", "makkhan", "butter", "cheese", "cream", "malai", "ghee", "curd", "dahi", "paneer"],
  },
  {
    canonical: "gluten",
    terms: ["gluten", "maida", "gehun", "gehu", "wheat", "atta"],
  },
  {
    canonical: "egg",
    terms: ["eggs", "egg", "andaa", "ande", "anda"],
  },
  {
    canonical: "shellfish",
    terms: ["shellfish", "jheenga", "jhinga", "prawns", "prawn", "shrimp", "kekda", "crab", "lobster"],
  },
];

// Escape regex metacharacters cleanly
function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const PRE_NEGATION_RE =
  /\b(?:bina|bagair|begair|without|no|avoid|skip|dont\s+add|don't\s+add|do\s+not\s+add|not|exclude|allergic\s+to|allergy\s+to)\s+(?:any\s+|extra\s+)?$/i;

const POST_NEGATION_RE =
  /^(?:\s*(?:mat|nahi|nahin|nai|na\s+dalna|na\s+daalna|bhi\s+nahi|bhi\s+nahin|mat\s+dalna|mat\s+daalna|mat\s+rakhna|mat\s+add|mat\s+lagana|nahi\s+chahiye|nahin\s+chahiye|nahi\s+khaa?ta|nahi\s+khaa?ti|se\s+allergy|allergy\s+hai|se\s+dikkat|se\s+problem|mana\s+hai|hata\s*do|hatao|hatana|ke\s+bina|ka\s+bina|ki\s+bina)|(?:\s+|-)free)\b/i;

const LIST_CONJUNCTION_RE = /^\s*(?:aur|and|or|ya|nor|&|\/)\s*$/i;

const HINGLISH_MARKER_RE =
  /\b(kuch|teekha|tikha|ke\s+andar|se\s+kam|ke\s+neeche|mat\s+dalna|mat\s+daalna|nahi|nahin|bina|bagair|chahiye|mangao|mangwa|bhejo|khana|shakahari|moongfali|moongphali|mungfali|jhinga|badam|kaju|doodh|dahi|anda|ande|pyaz|pyaaz|lahsun|lehsun|halka|haan|rupaye|rupee|laao|lao|kar\s+do|kardo|banao)\b/i;

interface TermHit {
  canonical: string;
  start: number;
  end: number;
  preNegated: boolean;
  postNegated: boolean;
}

const SORTED_TERM_ENTRIES: ReadonlyArray<{ canonical: string; term: string; re: RegExp }> =
  ALLERGEN_TERMS.flatMap(({ canonical, terms }) =>
    terms.map((term) => ({
      canonical,
      term,
      re: new RegExp(`\\b${escapeRe(term)}\\b`, "gi"),
    })),
  ).sort((a, b) => b.term.length - a.term.length);

/**
 * Extracts negated allergen restrictions expressed in Hinglish or English
 * (e.g., "peanut mat dalna", "bina kaju aur badam ke", "jhinga se allergy hai",
 * "dairy-free", "eggless", "peanut aur soy mat dalna").
 * Conjunction propagation strictly skips commas so "paneer tikka, peanut mat dalna"
 * and "no peanuts, extra paneer please" do NOT falsely block dairy.
 */
export function extractNegatedAllergens(text: string): string[] {
  const normalized = text.trim().toLowerCase().replace(/[,.;!?]/g, " , ");
  const found: string[] = [];

  if (/\beggless\b/i.test(normalized)) {
    found.push("egg");
  }

  // Collect longest non-overlapping allergen term mentions in source order
  const hits: TermHit[] = [];
  for (const entry of SORTED_TERM_ENTRIES) {
    entry.re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = entry.re.exec(normalized)) !== null) {
      const start = m.index;
      const end = m.index + m[0].length;
      if (hits.some((h) => start < h.end && end > h.start)) continue;

      const before = normalized.slice(Math.max(0, start - 45), start);
      const after = normalized.slice(end, end + 45);
      const preNegated = PRE_NEGATION_RE.test(before);
      const postNegated =
        POST_NEGATION_RE.test(after) ||
        /^\s*(?:wal[aei]|ka|ki|ke)?\s*se\s+allergy\b/i.test(after);

      hits.push({ canonical: entry.canonical, start, end, preNegated, postNegated });
    }
  }

  hits.sort((a, b) => a.start - b.start);

  // Propagate pre-negation forward and post-negation backward ONLY across explicit conjunctions
  // (aur/and/or/ya/nor/&//) — never across commas or dish phrases.
  for (let i = 0; i < hits.length - 1; i += 1) {
    const curr = hits[i]!;
    const next = hits[i + 1]!;
    if (curr.preNegated && LIST_CONJUNCTION_RE.test(normalized.slice(curr.end, next.start))) {
      next.preNegated = true;
    }
  }
  for (let i = hits.length - 2; i >= 0; i -= 1) {
    const curr = hits[i]!;
    const next = hits[i + 1]!;
    if (next.postNegated && LIST_CONJUNCTION_RE.test(normalized.slice(curr.end, next.start))) {
      curr.postNegated = true;
    }
  }

  for (const hit of hits) {
    if (hit.preNegated || hit.postNegated) found.push(hit.canonical);
  }

  return normalizeAllergens(found);
}

/**
 * Extracts tighten-only Hinglish diet preferences.
 * Never returns a looser diet from casual dish words.
 */
export function extractHinglishDiet(text: string): Diet | null {
  const lower = text.toLowerCase();

  // Jain: strictest (veg AND jain_friendly)
  if (
    /\bjain\b/.test(lower) ||
    /\b(?:bina|bagair|begair|no|without)\s+(?:pya?az|onion|lahsun|lehsun|garlic)\b/.test(lower) ||
    /\b(?:pya?az|onion|lahsun|lehsun|garlic)(?:\s*(?:aur|and|or|ya|,|\s)\s*(?:pya?az|onion|lahsun|lehsun|garlic))*\s+(?:mat|nahi|nahin|mana)\b/.test(
      lower,
    )
  ) {
    return "jain";
  }

  // Veg: explicit vegetarian Hinglish markers or negating meat/non-veg
  const meatTerm = "(?:non[-\\s]?veg|meat|chicken|mutton|gosht|machh?li|fish)";
  if (
    /\bshakahari\b/.test(lower) ||
    /\bpure\s+veg\b/.test(lower) ||
    /\bveg\s+(?:hi|only|chahiye|hoon|hun)\b/.test(lower) ||
    new RegExp(
      `\\b${meatTerm}(?:\\s*(?:aur|and|or|ya|&|/)\\s*${meatTerm})*\\s+(?:mat|nahi|nahin|bhi\\s+nahi|nahi\\s+chahiye|nahin\\s+chahiye|nahi\\s+khata|nahi\\s+khati)\\b`,
    ).test(lower) ||
    new RegExp(`\\b(?:bina|bagair|begair)\\s+${meatTerm}\\b`).test(lower)
  ) {
    return "veg";
  }

  return null;
}

const DIET_STRICTNESS: Readonly<Record<Diet, number>> = {
  nonveg: 0,
  eggetarian: 1,
  veg: 2,
  jain: 3,
};

/**
 * Diet rules can ONLY tighten within a session/turn, never loosen a stricter profile diet.
 * Example: a Jain user saying "veg chahiye" remains Jain; a nonveg user saying "shakahari"
 * tightens to veg.
 */
export function tightenDiet(profileDiet: Diet, requestedDiet: Diet | null): Diet {
  if (!requestedDiet) return profileDiet;
  return DIET_STRICTNESS[requestedDiet] > DIET_STRICTNESS[profileDiet]
    ? requestedDiet
    : profileDiet;
}

export function extractSpicePreference(text: string): "spicy" | "mild" | null {
  const lower = text.toLowerCase();
  if (
    /\b(?:kam|less|low|no|bina|without|mat|nahi|nahin)\s+(?:teekha|tikha|mirch|mirchi|spicy|spice)\b/.test(
      lower,
    ) ||
    /\b(?:teekha|tikha|mirch|mirchi|spicy)\s+(?:mat|nahi|nahin|kam)\b/.test(lower) ||
    /\b(?:halka|mild|light)\b/.test(lower)
  ) {
    return "mild";
  }
  if (/\b(?:teekha|tikha|spicy|masaledar|chatpata|jhatpat\s+teekha)\b/.test(lower)) {
    return "spicy";
  }
  return null;
}

export function parseHinglishConstraints(text: string): HinglishConstraints {
  return {
    allergens: extractNegatedAllergens(text),
    diet: extractHinglishDiet(text),
    budget_inr: extractRequestBudgetInr(text),
    spice_preference: extractSpicePreference(text),
    is_hinglish: HINGLISH_MARKER_RE.test(text),
  };
}
