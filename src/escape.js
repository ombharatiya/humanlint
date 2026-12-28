// Escaping for text that came from the pull request: file names, matched
// phrases, headings, JSON keys. Everything that ends up in a Markdown
// comment, a job summary, a workflow command, or a log line goes through
// here.
//
// The Markdown rules below were checked against GitHub's own renderer, not
// only against the GFM spec. Two results shaped them:
//
//   - A numeric entity stops what the Markdown parser does (links,
//     autolinks, emphasis, code spans, table cells, HTML).
//   - It does not stop what GitHub does after parsing. "&#35;1" still
//     becomes a link to issue 1, "owner/repo&#35;1" a cross-repository
//     reference, and "&#58;tada&#58;" an emoji. Those run on the decoded
//     text, so the trigger has to be broken up with a zero-width space.

const ZWSP = "&#8203;";

const MD_ENTITIES = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
  "`": "&#96;",
  "@": "&#64;" + ZWSP, // mentions, owner/repo@sha, e-mail autolinks
  "#": "&#35;" + ZWSP, // issue and pull request references
  ":": "&#58;" + ZWSP, // URL schemes and :emoji:
  "|": "&#124;",
  "[": "&#91;",
  "]": "&#93;",
  "(": "&#40;",
  ")": "&#41;",
  "*": "&#42;",
  _: "&#95;",
  "~": "&#126;",
  "\\": "&#92;",
  "!": "&#33;",
  "$": "&#36;",
  "{": "&#123;",
  "}": "&#125;",
};

const MD_RE = /[&<>"'`@#|[\]()*_~\\!:${}]/g;

// C0 and C1 controls, line and paragraph separators.
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;
// Bidirectional overrides and zero-width characters. They can make a name
// read differently than it is, or hide a trigger from a simple check.
const INVISIBLE_RE = /[\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g;
// Half of a surrogate pair. A file name can hold one, and JSON for the API
// should not.
const LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/**
 * Neutralize untrusted text for inline use in GitHub Flavored Markdown.
 * The result renders as the literal text and nothing else: no mention, no
 * link, no reference, no formatting, no new block.
 */
export function md(value, maxLen = 200) {
  let s = String(value ?? "");
  s = s.replace(CONTROL_RE, " ").replace(INVISIBLE_RE, "").replace(LONE_SURROGATE_RE, "\ufffd");
  if (s.length > maxLen) {
    s = s.slice(0, maxLen - 3);
    if (/[\uD800-\uDBFF]$/.test(s)) s = s.slice(0, -1); // do not cut a pair in half
    s += "...";
  }
  // Seven or more hex digits in a row can resolve to a commit and become a
  // link. No run longer than six survives.
  s = s.replace(/[0-9a-fA-F]{6}(?=[0-9a-fA-F])/g, "$&\u200b");
  s = s.replace(MD_RE, (c) => MD_ENTITIES[c]);
  // "www." autolinks without a scheme, and the "GH-123" issue reference.
  s = s.replace(/www\./gi, (m) => m.slice(0, 3) + "&#46;");
  s = s.replace(/(gh)-(?=\d)/gi, "$1-\u200b");
  s = s.replace(/\u200b/g, ZWSP);
  return s;
}

/**
 * md() for text that opens a line of its own. There a leading dash, plus,
 * "1.", or run of spaces would start a list, a rule, or a code block, so
 * the line is made to start with a zero-width space instead.
 */
export function mdLine(value, maxLen = 200) {
  const s = md(value, maxLen);
  return /^(?:\s|[-+=]|\d{1,9}\.)/.test(s) ? ZWSP + s : s;
}

/**
 * Percent-encode one path for use inside a Markdown link destination. Each
 * segment is encoded on its own, and the characters encodeURIComponent
 * leaves alone but Markdown cares about are encoded too.
 */
export function urlPath(relPath) {
  return String(relPath)
    .split("/")
    .map((seg) => encodeURIComponent(seg).replace(/[!'()*~]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase()))
    .join("/");
}

// Workflow command message data: https://github.com/actions/toolkit
export function cmdData(value) {
  return String(value ?? "")
    .replace(/%/g, "%25")
    .replace(/\r/g, "%0D")
    .replace(/\n/g, "%0A");
}

// Workflow command property values additionally escape ':' and ','.
export function cmdProp(value) {
  return cmdData(value).replace(/:/g, "%3A").replace(/,/g, "%2C");
}

// Untrusted text on its way into a workflow command of our own. Control and
// invisible characters go, line breaks stay for cmdData() to encode. The
// older "##[name]" syntax is broken up here as well: our line starts with
// "::", which the runner reads first, but nothing should depend on that.
export function plainText(value) {
  return String(value ?? "")
    .replace(/[\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028\u2029]/g, " ")
    .replace(INVISIBLE_RE, "")
    .replace(/#(?=#\[)/g, "# ");
}

/**
 * A plain log line that the Actions runner cannot read as a command.
 *
 * The runner accepts two syntaxes: "::name::" at the start of a line, and
 * the older "##[name]" anywhere in a line. Both are broken with a visible
 * space. A zero-width character would not do: the runner compares strings
 * with culture rules, and those can ignore it. Control characters (which
 * include line breaks and terminal escape sequences) become spaces.
 */
export function logSafe(value) {
  return String(value ?? "")
    .replace(CONTROL_RE, " ")
    .replace(INVISIBLE_RE, "")
    .replace(/:(?=:)/g, ": ")
    .replace(/#(?=#\[)/g, "# ");
}
