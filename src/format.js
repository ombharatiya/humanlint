// Small text helpers shared by the engine and the reports. Pure functions
// that use nothing from Node, so this file also runs in a browser.

/** "1 file", "3 files", "2 entries". */
export function plural(n, one, many = one + "s") {
  return `${n} ${n === 1 ? one : many}`;
}

const span = (a, b) => (a === b ? `${a}` : `${a}-${b}`);

/**
 * Collapse a file's findings into the rows a person wants to read.
 *
 * Twenty filler phrases on one line become one row that lists them, and so
 * do repeated contrasts. Five bold-lead list items on consecutive lines
 * become one row with a line range. Everything else stays one row per
 * finding. Rows come back in
 * document order, each as
 * { line, endLine, lines, check, text, hint, count, findings }.
 */
export function groupFindings(findings) {
  const rows = [];
  const open = new Map(); // check -> the row that may still grow
  for (const f of [...findings].sort((a, b) => a.line - b.line || (a.column || 0) - (b.column || 0))) {
    const last = open.get(f.check);
    const sameLine = last && last.endLine === f.line;
    const nextLine = last && f.line === last.endLine + 1;
    const mergeable =
      ((f.check === "lexical" || f.check === "negation") && sameLine) ||
      ((f.check === "listicle" || f.check === "typography") && (sameLine || nextLine));
    if (mergeable) {
      last.endLine = f.line;
      last.count++;
      last.findings.push(f);
      continue;
    }
    const row = { line: f.line, endLine: f.line, check: f.check, count: 1, findings: [f] };
    rows.push(row);
    open.set(f.check, row);
  }
  for (const row of rows) {
    const first = row.findings[0];
    row.lines = span(row.line, row.endLine);
    row.hint = first.hint || "";
    if (row.count === 1) {
      row.text = first.message;
    } else if (row.check === "lexical") {
      const tally = new Map();
      for (const f of row.findings) tally.set(f.phrase, (tally.get(f.phrase) || 0) + 1);
      const list = [...tally].map(([phrase, n]) => (n > 1 ? `${phrase} (${n})` : phrase)).join(", ");
      row.text = `${row.count} filler phrases: ${list}.`;
      row.hint = "Cut them or say the concrete thing.";
    } else if (row.check === "negation") {
      row.text = `${row.count} contrasts of the form 'not X, it is Y'.`;
    } else if (row.check === "listicle") {
      row.text = `${row.count} list items in a row open with a bold label.`;
    } else {
      row.text = `${plural(row.endLine - row.line + 1, "line")} with em dashes, en dashes, or curly quotes.`;
    }
  }
  return rows;
}
