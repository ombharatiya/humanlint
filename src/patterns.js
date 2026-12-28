// Built-in pattern lists. Pure data and pure functions: this file runs in
// Node and in the browser.
//
// Every regex here is safe to run on untrusted text of any length: none nests
// a quantifier inside another over overlapping characters, and every
// open-ended span is bounded ({m,n}) or anchored by a required literal.
// Phrases supplied by the consumer never become regex source; see
// buildLexicon().

// Labels are what users see and what `allow-phrases` matches. A label names
// the phrase family; the regex also covers its inflections.
export const LEXICAL_PATTERNS = [
  { regex: /\bcrucially\b/gi, label: "crucially", hint: "Drop it or state the consequence directly." },
  { regex: /\bequally important\b/gi, label: "equally important", hint: "Cut the transition and start the point." },
  { regex: /\bimportantly,/gi, label: "importantly", hint: "State the fact plainly without announcing importance." },
  { regex: /\bsignificantly\b/gi, label: "significantly", hint: "Give the concrete number or cut the adverb." },
  { regex: /\bfurthermore\b/gi, label: "furthermore", hint: "Use 'and', 'also', or start a clean sentence." },
  { regex: /\bmoreover\b/gi, label: "moreover", hint: "Cut formal transitions and move to the next point." },
  { regex: /\bnotably\b/gi, label: "notably", hint: "Show what is notable instead of labeling it." },
  { regex: /\bworth noting\b/gi, label: "worth noting", hint: "Just say the thing." },
  { regex: /\bmoving forward\b/gi, label: "moving forward", hint: "Corporate filler. Say what changes next." },
  { regex: /\bat the end of the day\b/gi, label: "at the end of the day", hint: "Cut the cliche." },
  { regex: /\bin today['\u2019]s\b/gi, label: "in today's", hint: "Cut the throat-clearing opener." },
  { regex: /\bwhen it comes to\b/gi, label: "when it comes to", hint: "Start with the subject directly." },
  { regex: /\bneedless to say\b/gi, label: "needless to say", hint: "Then don't say it." },
  { regex: /\bit(?: is|['\u2019]s) important to note\b/gi, label: "it is important to note", hint: "Delete and lead with the point." },
  { regex: /\bit should be noted\b/gi, label: "it should be noted", hint: "Delete and lead with the point." },
  { regex: /\bin order to\b/gi, label: "in order to", hint: "Use 'to'." },
  { regex: /\bdue to the fact that\b/gi, label: "due to the fact that", hint: "Use 'because'." },
  { regex: /\brobust\b/gi, label: "robust", hint: "Say what failure it actually survives." },
  { regex: /\bcomprehensive\b/gi, label: "comprehensive", hint: "Say what is actually covered." },
  { regex: /\bseamless(?:ly)?\b/gi, label: "seamless", hint: "Empty marketing word. Say what the reader does not have to do." },
  { regex: /\bholistic(?:ally)?\b/gi, label: "holistic", hint: "Vague buzzword. Be concrete." },
  { regex: /\bpivotal\b/gi, label: "pivotal", hint: "Overdramatic. State the effect." },
  // The verb only. "An underscore" and "names with underscores" are the character.
  { regex: /\bunderscor(?:e|es|ed|ing)\s+(?:the|that|how|why|its|their|our|this|these|those|an?|just)\b/gi, label: "underscore", hint: "Use 'shows' or state it directly." },
  { regex: /\bdelv(?:e|es|ed|ing)\b/gi, label: "delve", hint: "A well-known machine tell. Use 'looks into' or cut." },
  { regex: /\btapestry\b/gi, label: "tapestry", hint: "A well-known machine tell. Delete." },
  { regex: /\bever[- ](?:evolving|changing)\b/gi, label: "ever-evolving", hint: "Empty cliche. Cut." },
  { regex: /\bdouble-edged\b/gi, label: "double-edged", hint: "State the trade-off concretely." },
  { regex: /\bgame[- ]chang(?:er|ers|ing)\b/gi, label: "game-changer", hint: "Hype cliche. Cut." },
  { regex: /\btestament to\b/gi, label: "testament to", hint: "Rephrase plainly." },
  { regex: /\bplay(?:s|ed|ing)? an? (?:crucial|key|vital|critical|pivotal|important|significant) role\b/gi, label: "plays a key role", hint: "Say what it does with an active verb." },
  { regex: /\bserv(?:e|es|ed|ing) as an?\b/gi, label: "serves as a", hint: "Use 'is a' or an active verb." },
  { regex: /\bst(?:ands?|ood) as\b/gi, label: "stands as", hint: "Use 'is'." },
  { regex: /\bpa(?:y|ys|id|ying) (?:huge |big |real |major |massive )?dividends\b/gi, label: "pays dividends", hint: "Cliche. State the actual payoff." },
  { regex: /\bdead on arrival\b/gi, label: "dead on arrival", hint: "Stock idiom. Say why it broke." },
  { regex: /\bcleanly (?:solved|unified|separated|handled)\b/gi, label: "cleanly solved", hint: "Describe the result plainly." },
  { regex: /\bvastly (?:cheaper|better|simpler|easier)\b/gi, label: "vastly better", hint: "Give a concrete comparison or drop 'vastly'." },
  { regex: /\butili[sz](?:e|es|ed|ing|ation)\b/gi, label: "utilize", hint: "Use 'use'." },
  { regex: /\bfacilitat(?:e|es|ed|ing)\b/gi, label: "facilitate", hint: "Use a plain active verb." },
  { regex: /\bleverag(?:e|es|ed|ing)\b/gi, label: "leverage", hint: "Use 'use' unless you mean finance." },
  { regex: /\bstreamlin(?:e|es|ed|ing)\b/gi, label: "streamline", hint: "Say what step you removed." },
  { regex: /\bmission[- ]critical\b/gi, label: "mission-critical", hint: "Say what breaks if it fails." },
  { regex: /\bbattle[- ]tested\b/gi, label: "battle-tested", hint: "Say how long it has run and where." },
  // Not the term of art ("first-class functions") or the travel class.
  { regex: /\bfirst-class\b(?!\s+(?:functions?|objects?|values?|types?|modules?|citizens?|continuations?|entit(?:y|ies)|constructs?|mail|post|stamps?|tickets?|cabins?|seats?)\b)/gi, label: "first-class", hint: "Describe the concrete property." },
  { regex: /\bin practice,/gi, label: "in practice", hint: "Often stronger without the hedge." },
  { regex: /\bin reality,/gi, label: "in reality", hint: "State the fact directly." },
  { regex: /\bthe short version:/gi, label: "the short version", hint: "Formulaic framing. Just state it." },
  { regex: /\blet(?:['\u2019]s| us) (?:unpack|explore|dive|delve|walk through)\b/gi, label: "let's dive in", hint: "Narrator voice. Go straight to the content." },
  { regex: /\bensur(?:e|es|ed|ing) that\b/gi, label: "ensure that", hint: "Often stiffer than 'make sure' or an active verb." },
];

// A sentence that announces a list instead of starting it. Tested against
// the start of each sentence.
export const ANNOUNCER_RE =
  /^(?:Here (?:is|are) (?:the |some |a few )?(?:\d+|two|three|four|five|six|seven|eight|nine|ten)\b|(?:Two|Three|Four|Five|Six|Seven|Eight|Nine|Ten) (?:real|concrete|key|core|honest|main|distinct|practical|simple|important|essential) )/i;

// Stock wrap-up headings. Tested against heading text.
export const STOCK_HEADING_RE =
  /^(?:\d+[.)]\s+)?(?:key takeaways|conclusion|in conclusion|summary|final thoughts|wrapping up|final verdict)[:.!]?$/i;

// "Summary" is also the usual name of an abstract at the top of a design
// doc, so it only counts near the end. See engine.js.
export const TOP_OK_HEADING_RE = /^(?:\d+[.)]\s+)?summary[:.!]?$/i;

// "It is not X, it is Y." The span between the two halves is bounded.
export const NEGATION_RE =
  /\b(?:is not|isn['\u2019]t|are not|aren['\u2019]t|was not|wasn['\u2019]t|not just|rarely)\s+[^.;?!]{3,60}[;,]\s*(?:it is|it['\u2019]s|they are|they['\u2019]re|that is|that['\u2019]s|but rather)\b/gi;

export const IMPERATIVE_CLOSERS =
  /^(?:Verify|Split|Treat|Run|Keep|Build|Put|Start|Stop|Use|Add|Make|Give|Lock|Pin|Strip|Block|Test|Scan|Gate|Move|Write|Review|Audit)\b/;

export const STRUCTURAL = Object.freeze({
  enumerated_announcer: {
    weight: 2.5,
    label: "list announcer",
    message: "Sentence that announces a list ('Here are the five...', 'Three key...').",
    hint: "Drop the announcer and start with the first point.",
  },
  corporate_subheading: {
    weight: 4,
    label: "stock heading",
    message: "Stock wrap-up heading.",
    hint: "Use a heading that names the actual point of the section.",
  },
  formulaic_imperative_closing: {
    weight: 5,
    label: "recap closing",
    message: "Closing sentence that recaps everything as a chain of commands ('Do A, do B, do C, and never D.').",
    hint: "End on one clear thought instead of repeating every point.",
  },
});

export const NEGATION = Object.freeze({
  message: "Contrast framing ('not X, it is Y'). Fine once, mechanical when repeated.",
  hint: "Vary the sentence shape instead of leaning on 'not X, it is Y'.",
});

// Em dash, en dash, and the four curly quotes.
export const TYPOGRAPHY_RE = /[\u2014\u2013\u2018\u2019\u201C\u201D]/g;
export const TYPOGRAPHY_NAMES = Object.freeze({
  "\u2014": "em dash",
  "\u2013": "en dash",
  "\u2018": "curly quote",
  "\u2019": "curly quote",
  "\u201C": "curly quote",
  "\u201D": "curly quote",
});

const MAX_PHRASES = 200;
const MAX_PHRASE_LEN = 100;

export function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&");
}

// Lower case, straight apostrophes, single spaces, no trailing "," or ":".
// Makes "Importantly," and "importantly" the same allow-phrases entry.
export function normalizePhrase(s) {
  return String(s)
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[,:]+$/, "");
}

function allowsPattern(p, entry) {
  if (normalizePhrase(p.label) === entry) return true;
  // The entry may also be any text the pattern matches, such as "utilizing".
  // Patterns that end in punctuation get it added for this test.
  for (const probe of [entry, entry + ",", entry + ":"]) {
    p.regex.lastIndex = 0;
    const m = p.regex.exec(probe);
    p.regex.lastIndex = 0;
    if (m && m.index === 0 && m[0].length >= entry.length) return true;
  }
  return false;
}

function cleanList(list) {
  return [...new Set((list || []).slice(0, MAX_PHRASES).map((x) => normalizePhrase(String(x).slice(0, MAX_PHRASE_LEN))).filter(Boolean))];
}

/**
 * Build the active lexical list. `extra` and `allow` are plain strings.
 * Extra phrases are escaped so they match literally, which rules out ReDoS
 * from consumer input. An allow entry removes a built-in pattern when it
 * equals the pattern's label or is text the pattern matches, and removes an
 * extra phrase when it equals it.
 */
export function buildLexicon({ extra = [], allow = [] } = {}) {
  const allowList = cleanList(allow);
  const out = [];
  for (const p of LEXICAL_PATTERNS) {
    if (!allowList.some((a) => allowsPattern(p, a))) out.push(p);
  }
  const seen = new Set();
  for (const raw of (extra || []).slice(0, MAX_PHRASES)) {
    const phrase = String(raw).replace(/\s+/g, " ").trim().slice(0, MAX_PHRASE_LEN);
    const key = normalizePhrase(phrase);
    if (!key || seen.has(key) || allowList.includes(key)) continue;
    seen.add(key);
    out.push({
      regex: new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(phrase)}(?![A-Za-z0-9])`, "gi"),
      label: phrase,
      hint: "Listed in extra-phrases.",
      custom: true,
    });
  }
  return out;
}

// Allow entries that remove nothing. Almost always a typo worth reporting.
export function unusedAllowPhrases({ extra = [], allow = [] } = {}) {
  const extras = new Set(cleanList(extra));
  return cleanList(allow).filter((a) => !extras.has(a) && !LEXICAL_PATTERNS.some((p) => allowsPattern(p, a)));
}
