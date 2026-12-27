// Built-in pattern lists.
//
// Every regex here was reviewed for catastrophic backtracking: none nests a
// quantifier inside another quantifier over overlapping characters, and every
// open-ended span is bounded ({m,n}) or anchored by a required literal.
// Consumer-supplied phrases never become regex source; see buildLexicon().

export const LEXICAL_PATTERNS = [
  { regex: /\bcrucially\b/gi, label: "crucially", hint: "Drop it or state the consequence directly." },
  { regex: /\bequally important\b/gi, label: "equally important", hint: "Cut the transition and start the point." },
  { regex: /\bimportantly,/gi, label: "importantly,", hint: "State the fact plainly without announcing importance." },
  { regex: /\bsignificantly\b/gi, label: "significantly", hint: "Give the concrete number or cut the adverb." },
  { regex: /\bfurthermore\b/gi, label: "furthermore", hint: "Use 'and', 'also', or start a clean sentence." },
  { regex: /\bmoreover\b/gi, label: "moreover", hint: "Cut formal transitions and move to the next point." },
  { regex: /\bnotably\b/gi, label: "notably", hint: "Show what is notable instead of labeling it." },
  { regex: /\bworth noting\b/gi, label: "worth noting", hint: "Just say the thing." },
  { regex: /\bmoving forward\b/gi, label: "moving forward", hint: "Corporate filler. Say what changes next." },
  { regex: /\bat the end of the day\b/gi, label: "at the end of the day", hint: "Cut the cliche." },
  { regex: /\bin today's\b/gi, label: "in today's", hint: "Cut the throat-clearing opener." },
  { regex: /\bwhen it comes to\b/gi, label: "when it comes to", hint: "Start with the subject directly." },
  { regex: /\bneedless to say\b/gi, label: "needless to say", hint: "Then don't say it." },
  { regex: /\bit is important to note\b/gi, label: "it is important to note", hint: "Delete and lead with the point." },
  { regex: /\bit should be noted\b/gi, label: "it should be noted", hint: "Delete and lead with the point." },
  { regex: /\bin order to\b/gi, label: "in order to", hint: "Use 'to'." },
  { regex: /\bdue to the fact that\b/gi, label: "due to the fact that", hint: "Use 'because'." },
  { regex: /\brobust\b/gi, label: "robust", hint: "Say what failure it actually survives." },
  { regex: /\bcomprehensive\b/gi, label: "comprehensive", hint: "Say what is actually covered." },
  { regex: /\bseamlessly\b/gi, label: "seamlessly", hint: "Empty marketing adverb. Cut it." },
  { regex: /\bholistic\b/gi, label: "holistic", hint: "Vague buzzword. Be concrete." },
  { regex: /\bpivotal\b/gi, label: "pivotal", hint: "Overdramatic. State the effect." },
  { regex: /\bunderscores?\b/gi, label: "underscore", hint: "Use 'shows' or state it directly." },
  { regex: /\bdelves?\b/gi, label: "delve", hint: "A well-known machine tell. Use 'looks into' or cut." },
  { regex: /\btapestry\b/gi, label: "tapestry", hint: "A well-known machine tell. Delete." },
  { regex: /\bever-evolving\b/gi, label: "ever-evolving", hint: "Empty cliche. Cut." },
  { regex: /\bdouble-edged\b/gi, label: "double-edged", hint: "State the trade-off concretely." },
  { regex: /\bgame-changer\b/gi, label: "game-changer", hint: "Hype cliche. Cut." },
  { regex: /\btestament to\b/gi, label: "testament to", hint: "Rephrase plainly." },
  { regex: /\bplays a (?:crucial|key|vital|critical) role\b/gi, label: "plays a key role", hint: "Say what it does with an active verb." },
  { regex: /\bserves as a\b/gi, label: "serves as a", hint: "Use 'is a' or an active verb." },
  { regex: /\bstands as\b/gi, label: "stands as", hint: "Use 'is'." },
  { regex: /\bpaid huge dividends\b/gi, label: "paid huge dividends", hint: "Cliche. State the actual payoff." },
  { regex: /\bdead on arrival\b/gi, label: "dead on arrival", hint: "Stock idiom. Say why it broke." },
  { regex: /\bcleanly (?:solved|unified|separated|handled)\b/gi, label: "cleanly solved", hint: "Describe the result plainly." },
  { regex: /\bvastly (?:cheaper|better|simpler|easier)\b/gi, label: "vastly better", hint: "Give a concrete comparison or drop 'vastly'." },
  { regex: /\butilize[sd]?\b/gi, label: "utilize", hint: "Use 'use'." },
  { regex: /\bfacilitate[sd]?\b/gi, label: "facilitate", hint: "Use a plain active verb." },
  { regex: /\bleverage[sd]?\b/gi, label: "leverage", hint: "Use 'use' unless you mean finance." },
  { regex: /\bstreamline[sd]?\b/gi, label: "streamline", hint: "Say what step you removed." },
  { regex: /\bmission-critical\b/gi, label: "mission-critical", hint: "Say what breaks if it fails." },
  { regex: /\bbattle-tested\b/gi, label: "battle-tested", hint: "Say how long it has run and where." },
  { regex: /\bfirst-class\b/gi, label: "first-class", hint: "Describe the concrete property." },
  { regex: /\bin practice,/gi, label: "in practice,", hint: "Often stronger without the hedge." },
  { regex: /\bin reality,/gi, label: "in reality,", hint: "State the fact directly." },
  { regex: /\bthe short version:/gi, label: "the short version:", hint: "Formulaic framing. Just state it." },
  { regex: /\blet's (?:unpack|explore|dive|walk through)\b/gi, label: "let's dive in", hint: "Narrator voice. Go straight to the content." },
  { regex: /\bensure that\b/gi, label: "ensure that", hint: "Often stiffer than 'make sure' or an active verb." },
];

export const STRUCTURAL_LINE_PATTERNS = [
  {
    id: "italic_series_deck",
    regex: /^\*Part \d+ of \d+\b.*\*$/,
    weight: 5,
    message: "Italic '*Part X of Y...*' teaser deck.",
    hint: "Cut the teaser and open with a concrete hook or scene.",
  },
  {
    id: "enumerated_announcer",
    regex: /^(?:Here (?:is|are) (?:the )?(?:exact|\d+|two|three|four|five|six)|(?:Two|Three|Four|Five|Six) (?:real|concrete|key|core|honest|main|distinct|practical) )/i,
    weight: 2.5,
    message: "Enumerated lead-in ('Here are the N...', 'Three key...').",
    hint: "Drop the announcer sentence and enter the first point in prose.",
  },
  {
    id: "corporate_subheading",
    headingOnly: true,
    regex: /^#{2,3}\s+(?:Key\s+Takeaways|Conclusion|In\s+Conclusion|Summary|Final\s+Thoughts|Wrapping\s+Up|Implementation\s+Checklist|Final\s+Verdict)\s*$/i,
    weight: 4,
    message: "Generic whitepaper subheading.",
    hint: "Use a subhead that names the concrete tension or lesson.",
  },
  {
    id: "negation_contrast",
    regex: /\b(?:is not|isn't|are not|aren't|was not|wasn't|not just|rarely)\s+[^.;?!]{3,60}[;,]\s*(?:it is|it's|they are|they're|that is|that's|but rather)\b/i,
    message: "Negation-contrast framing ('not X; it is Y'). Fine once, robotic when repeated.",
    hint: "Vary sentence structure instead of leaning on 'not X, it's Y'.",
  },
];

export const IMPERATIVE_CLOSERS =
  /^(?:Verify|Split|Treat|Run|Keep|Build|Put|Start|Stop|Use|Add|Make|Give|Lock|Pin|Strip|Block|Test|Scan|Gate|Move|Write|Review|Audit)\b/;

// Em dash, en dash, and the four curly quotes.
export const TYPOGRAPHY_RE = /[\u2014\u2013\u2018\u2019\u201C\u201D]/g;

export const STRUCTURAL_WEIGHTS = {
  italic_series_deck: 5,
  formulaic_imperative_closing: 5,
  corporate_subheading: 4,
  enumerated_announcer: 2.5,
};

const MAX_PHRASES = 200;
const MAX_PHRASE_LEN = 100;

export function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&");
}

// Build the active lexical list. extra and allow are plain strings.
// Extra phrases are escaped so they match literally, which rules out ReDoS
// from consumer input. Allow entries remove built-ins by label or by a
// case-insensitive literal match against the label.
export function buildLexicon({ extra = [], allow = [] } = {}) {
  const allowSet = new Set(allow.map((a) => a.trim().toLowerCase()).filter(Boolean));
  const out = [];
  for (const p of LEXICAL_PATTERNS) {
    if (allowSet.has(p.label.toLowerCase())) continue;
    let allowed = false;
    for (const a of allowSet) {
      p.regex.lastIndex = 0;
      if (p.regex.test(a)) { allowed = true; break; }
    }
    p.regex.lastIndex = 0;
    if (!allowed) out.push(p);
  }
  const seen = new Set();
  for (const raw of extra.slice(0, MAX_PHRASES)) {
    const phrase = String(raw).trim().slice(0, MAX_PHRASE_LEN);
    const key = phrase.toLowerCase();
    if (!phrase || seen.has(key) || allowSet.has(key)) continue;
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
