// Escaping for text that came from the pull request: file names, matched
// phrases, headings, snippets. Everything that ends up in a Markdown comment,
// a job summary, a workflow command, or a log line goes through here.

const MD_ENTITIES = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
  "`": "&#96;",
  "@": "&#64;",
  "#": "&#35;",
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
  ":": "&#58;",
  "$": "&#36;",
  "{": "&#123;",
  "}": "&#125;",
};

const MD_RE = /[&<>"'`@#|[\]()*_~\\!:${}]/g;

// Neutralize untrusted text for inline use in GitHub Flavored Markdown.
// Mentions, HTML, links, autolinks (which need ':' or 'www.'), emphasis,
// table pipes, code spans, issue references, and math are all disabled by
// turning their trigger characters into numeric entities. Newlines and
// control characters collapse to spaces so a value cannot start a new block.
export function md(value, maxLen = 200) {
  let s = String(value ?? "");
  s = s.replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, " ");
  // Bidi overrides can make a file name read differently than it is.
  s = s.replace(/[\u202a-\u202e\u2066-\u2069]/g, "");
  if (s.length > maxLen) s = s.slice(0, maxLen - 3) + "...";
  s = s.replace(MD_RE, (c) => MD_ENTITIES[c]);
  // "www." autolinks without a scheme.
  s = s.replace(/www\./gi, (m) => m.slice(0, 3) + "&#46;");
  return s;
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

// A plain log line that cannot be read as a workflow command. The runner
// only treats "::" at the start of a line as a command, but we escape every
// occurrence and remove line breaks so nothing can smuggle a new line in.
export function logSafe(value) {
  return String(value ?? "")
    .replace(/[\r\n\u2028\u2029]/g, " ")
    .replace(/::/g, ":\u200b:");
}
