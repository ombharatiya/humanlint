import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { run } from "../src/main.js";
import { markerFor, apiBase, graphqlUrl } from "../src/github.js";
import { cmdProp } from "../src/escape.js";
import { renderMarkdown, annotationLines, textReport, makeLinks, verdict, MAX_COMMENT_CHARS, MAX_ANNOTATIONS_PER_LEVEL, summarize } from "../src/report.js";
import { analyzeText } from "../src/engine.js";

const SLOPPY = fs.readFileSync(new URL("./fixtures/sloppy.markdown", import.meta.url), "utf8");
const CLEAN = fs.readFileSync(new URL("./fixtures/clean.markdown", import.meta.url), "utf8");
const TOKEN = "ghs_testtoken123456";
const SHA = "a".repeat(40);

function setup({ files = { "docs/sloppy.md": SLOPPY, "docs/clean.md": CLEAN, "notes.txt": "x" }, inputs = {}, fork = false, event, env: extra = {} } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "humanlint-ws-")));
  for (const [p, s] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true });
    fs.writeFileSync(path.join(root, p), s);
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "humanlint-run-"));
  const eventPath = path.join(tmp, "event.json");
  const pr = {
    number: 7,
    head: { sha: SHA, repo: { full_name: fork ? "someone/fork" : "o/r" } },
    base: { repo: { full_name: "o/r" } },
  };
  fs.writeFileSync(eventPath, JSON.stringify(event ?? { pull_request: pr }));
  const env = {
    GITHUB_WORKSPACE: root,
    GITHUB_EVENT_PATH: eventPath,
    GITHUB_EVENT_NAME: "pull_request",
    GITHUB_REPOSITORY: "o/r",
    GITHUB_API_URL: "https://api.github.test",
    GITHUB_OUTPUT: path.join(tmp, "out"),
    GITHUB_STEP_SUMMARY: path.join(tmp, "summary"),
    "INPUT_GITHUB-TOKEN": TOKEN,
    ...extra,
  };
  for (const [k, v] of Object.entries(inputs)) env[`INPUT_${k.toUpperCase()}`] = v;
  return { root, env, tmp };
}

function fakeGitHub({ changed = ["docs/sloppy.md", "docs/clean.md", "gone.md"], readOnly = false, comments = [], login = "github-actions[bot]", viewer = null, failFiles = 0, identityDown = false, htmlComments = false } = {}) {
  const state = { comments: [...comments], calls: [], nextId: 100, filesFailures: failFiles };
  const fetchImpl = async (url, init) => {
    const u = new URL(url);
    state.calls.push({ method: init.method, url, headers: init.headers, redirect: init.redirect });
    const json = (status, body) => ({ ok: status < 300, status, json: async () => body });
    if (identityDown && (u.pathname === "/graphql" || u.pathname === "/user")) return json(503, {});
    if (htmlComments && u.pathname === "/repos/o/r/issues/7/comments") {
      return { ok: true, status: 200, json: async () => JSON.parse("<html>secret body</html>") };
    }
    if (u.pathname === "/graphql") return viewer ? json(200, { data: { viewer: { login: viewer } } }) : json(404, {});
    if (u.pathname === "/user") return json(403, {});
    if (u.pathname === "/repos/o/r/pulls/7/files") {
      if (state.filesFailures > 0) {
        state.filesFailures--;
        return json(502, {});
      }
      const page = Number(u.searchParams.get("page"));
      return json(200, page === 1 ? changed.map((f) => ({ filename: f, status: f === "gone.md" ? "removed" : "modified" })) : []);
    }
    if (u.pathname === "/repos/o/r/issues/7/comments" && init.method === "GET") return json(200, state.comments);
    if (u.pathname === "/repos/o/r/issues/7/comments" && init.method === "POST") {
      if (readOnly) return json(403, {});
      const c = { id: state.nextId++, body: JSON.parse(init.body).body, user: { login } };
      state.comments.push(c);
      return json(201, c);
    }
    const m = u.pathname.match(/^\/repos\/o\/r\/issues\/comments\/(\d+)$/);
    if (m && init.method === "PATCH") {
      if (readOnly) return json(403, {});
      const c = state.comments.find((x) => x.id === Number(m[1]));
      c.body = JSON.parse(init.body).body;
      return json(200, c);
    }
    return json(404, {});
  };
  return { state, fetchImpl };
}

const noSleep = async () => {};

async function go(setupOpts, ghOpts) {
  const s = setup(setupOpts);
  const gh = fakeGitHub(ghOpts);
  let log = "";
  const result = await run({ env: s.env, fetchImpl: gh.fetchImpl, sleep: noSleep, write: (x) => { log += x; } });
  return { ...s, gh, log, result, lines: log.split("\n") };
}

function outputs(file) {
  const text = fs.readFileSync(file, "utf8");
  const out = {};
  const re = /^([a-z-]+)<<(\S+)\n([\s\S]*?)\n\2$/gm;
  let m;
  while ((m = re.exec(text))) out[m[1]] = m[3];
  return out;
}

// Stand-in results for tests that need many files without scoring many files.
const fake = (file, score, findings = 3) => ({
  file,
  kind: "markdown",
  score,
  grade: score >= 85 ? "human" : score >= 70 ? "mixed" : "sloppy",
  metrics: { words: 100, sentences: 12, meanSentenceLen: 9, burstinessCV: 0.6, shortSentencePct: 30, rhythmApplied: true },
  deductions: score < 100 ? [{ check: "lexical", pts: 100 - score, reason: "x".repeat(150) }] : [],
  findings: Array.from({ length: findings }, (_, j) => ({ line: j * 2 + 1, check: ["lexical", "structural", "rhythm"][j % 3], message: "m".repeat(120), hint: "h".repeat(120), phrase: `p${j}` })),
});

test("PR run: changed files only, sticky comment created then updated, gate fails", async () => {
  const { env } = setup({ files: { "docs/sloppy.md": SLOPPY, "docs/clean.md": CLEAN, "docs/untouched.md": SLOPPY } });
  const gh = fakeGitHub();
  let log = "";
  const r1 = await run({ env, fetchImpl: gh.fetchImpl, write: (s) => { log += s; } });
  assert.equal(r1.exitCode, 1);
  assert.deepEqual(r1.results.map((r) => r.file), ["docs/clean.md", "docs/sloppy.md"]);
  assert.equal(r1.comment.action, "created");
  assert.equal(gh.state.comments.length, 1);
  const body = gh.state.comments[0].body;
  assert.ok(body.startsWith(markerFor("default")));
  assert.match(body, /\*\*Failed\.\*\* 1 of 2 files scored below 70\./);
  assert.match(body, /docs\/sloppy\.md \| \d+ \| sloppy \| \d+ \| Below 70 \|/);
  assert.ok(body.indexOf("docs/sloppy.md |") < body.indexOf("docs/clean.md |"), "worst file first");

  const r2 = await run({ env, fetchImpl: gh.fetchImpl, write: () => {} });
  assert.equal(r2.comment.action, "updated");
  assert.equal(gh.state.comments.length, 1, "no duplicate comment");

  const out = outputs(env.GITHUB_OUTPUT);
  assert.equal(out.passed, "false");
  assert.equal(Number(out.score), r1.summary.lowest);
  assert.equal(JSON.parse(out["report-json"]).results.length, 2);
  assert.match(fs.readFileSync(env.GITHUB_STEP_SUMMARY, "utf8"), /## humanlint/);
  assert.match(log, /::error file=docs\/sloppy\.md,line=1,title=humanlint%3A \d+%2C minimum 70::/);
  assert.match(log, /::warning file=docs\/sloppy\.md,line=\d+/);
  assert.equal(log.split("\n").filter((l) => l.startsWith("::error")).length, 1, "one error annotation, not a second generic one");
});

test("the token never appears in logs and is masked", async () => {
  const { env, log } = await go();
  assert.equal(log.split(TOKEN).length - 1, 1);
  assert.match(log, new RegExp(`^::add-mask::${TOKEN}$`, "m"));
  assert.ok(log.startsWith("::add-mask::"), "masked before anything else is written");
  assert.ok(!fs.readFileSync(env.GITHUB_STEP_SUMMARY, "utf8").includes(TOKEN));
  assert.ok(!fs.readFileSync(env.GITHUB_OUTPUT, "utf8").includes(TOKEN));
});

test("all API calls go to GITHUB_API_URL with the given token, and refuse redirects", async () => {
  const { gh } = await go({ env: { GITHUB_GRAPHQL_URL: "https://api.github.test/graphql" } });
  assert.ok(gh.state.calls.length > 0);
  for (const c of gh.state.calls) {
    assert.equal(new URL(c.url).origin, "https://api.github.test");
    assert.equal(c.headers.Authorization, `Bearer ${TOKEN}`);
    assert.equal(c.redirect, "error");
  }
  // A GraphQL URL on another host is ignored. The token stays on one host.
  const other = await go({ env: { GITHUB_GRAPHQL_URL: "https://evil.test/graphql" } });
  assert.ok(other.gh.state.calls.every((c) => new URL(c.url).origin === "https://api.github.test"));
});

test("fork PR with read-only token: no comment, no failure from 403, summary still written", async () => {
  const { env, log, result } = await go({ inputs: { "fail-on": "never" }, fork: true }, { readOnly: true });
  assert.equal(result.exitCode, 0);
  assert.equal(result.comment.action, "skipped");
  assert.match(log, /::warning::Skipped the PR comment: the token is read-only here \(pull request from a fork\)/);
  assert.match(fs.readFileSync(env.GITHUB_STEP_SUMMARY, "utf8"), /docs\/sloppy\.md/);
  assert.match(log, /::warning file=/);
});

test("fork PR with fail-on error still fails only on the score", async () => {
  const { result } = await go({ fork: true, files: { "docs/clean.md": CLEAN } }, { readOnly: true, changed: ["docs/clean.md"] });
  assert.equal(result.exitCode, 0);
  assert.equal(result.comment.action, "skipped");
});

test("someone else's comment with our marker is never edited", async () => {
  const planted = { id: 5, body: `${markerFor("default")} gotcha`, user: { login: "attacker" } };
  const { gh, result } = await go({}, { comments: [planted] });
  assert.equal(result.comment.action, "created");
  assert.equal(planted.body, `${markerFor("default")} gotcha`);
  assert.equal(gh.state.comments.length, 2);
});

test("a GitHub App token finds its own sticky comment", async () => {
  // REST /user refuses app tokens. GraphQL tells us who we are, so the
  // comment the app wrote last time is updated, not duplicated.
  const mine = { id: 9, body: `${markerFor("default")} old`, user: { login: "docs-bot[bot]" } };
  const env = { GITHUB_GRAPHQL_URL: "https://api.github.test/graphql" };
  const { gh, result } = await go({ env }, { comments: [mine], viewer: "docs-bot[bot]", login: "docs-bot[bot]" });
  assert.equal(result.comment.action, "updated");
  assert.equal(gh.state.comments.length, 1);
  assert.match(mine.body, /## humanlint/);
});

test("when the token's identity cannot be confirmed, no comment is touched", async () => {
  // Both identity lookups are down. Guessing "the Actions bot" could edit a
  // comment that belongs to another account, so this run writes none.
  const other = { id: 3, body: `${markerFor("default")} theirs`, user: { login: "github-actions[bot]" } };
  const env = { GITHUB_GRAPHQL_URL: "https://api.github.test/graphql" };
  const { gh, log, result } = await go({ env, inputs: { "fail-on": "never" } }, { comments: [other], identityDown: true });
  assert.equal(result.exitCode, 0);
  assert.equal(result.comment.action, "skipped");
  assert.equal(other.body, `${markerFor("default")} theirs`);
  assert.ok(!gh.state.calls.some((c) => c.method === "POST" && !c.url.endsWith("/graphql")));
  assert.ok(!gh.state.calls.some((c) => c.method === "PATCH"));
  assert.match(log, /^::warning::Skipped the PR comment this time: could not confirm which account the token belongs to\./m);
});

test("a response that is not JSON is reported without quoting it", async () => {
  const { log, result } = await go({ inputs: { "fail-on": "never" } }, { htmlComments: true });
  assert.equal(result.exitCode, 0);
  assert.match(log, /^::warning::Could not write the PR comment: GET .* returned a response that is not JSON$/m);
  assert.doesNotMatch(log, /secret body|<html>/);
});

test("fail-on never and min-score control the exit code", async () => {
  const never = await go({ inputs: { "fail-on": "never" } });
  assert.equal(never.result.exitCode, 0);
  assert.ok(!never.lines.some((l) => l.startsWith("::error")), "a report-only run raises no errors");
  assert.ok(never.lines.some((l) => l.startsWith("::warning file=docs/sloppy.md,line=1,title=humanlint%3A")));
  assert.match(never.gh.state.comments[0].body, /This run only reports, so the check still passes\./);
  assert.equal((await go({ inputs: { "min-score": "0" } })).result.exitCode, 0);
});

test("comment off and annotations off", async () => {
  const { gh, log, result } = await go({ inputs: { comment: "off", annotations: "false" } });
  assert.ok(!gh.state.calls.some((c) => c.method !== "GET"));
  assert.ok(!/^::(warning|error|notice) file=/m.test(log));
  assert.equal(result.exitCode, 1);
  assert.match(log, /^::error::humanlint: 1 of 2 files scored below 70\./m, "without annotations the failure is still explained");
});

test("non-PR event audits every matching file", async () => {
  const { gh, result } = await go({ event: { ref: "refs/heads/main" }, inputs: { "fail-on": "never" } });
  assert.deepEqual(result.results.map((x) => x.file), ["docs/clean.md", "docs/sloppy.md"]);
  assert.equal(gh.state.calls.length, 0);
});

test("changed-file names from the API cannot escape the workspace", async () => {
  const { result } = await go({ inputs: { "fail-on": "never" } }, { changed: ["../../etc/passwd.md", "/etc/x.md", "docs/clean.md"] });
  assert.deepEqual(result.results.map((x) => x.file), ["docs/clean.md"]);
});

test("changed files that are not in the workspace are reported, not silently passed", async () => {
  const { gh, log, result } = await go({ files: { "docs/clean.md": CLEAN } }, { changed: ["docs/clean.md", "docs/new.md", "docs/other.md"] });
  assert.equal(result.exitCode, 0);
  assert.match(log, /::warning::2 changed files could not be found in the workspace, starting with docs\/new\.md\. Check that actions\/checkout runs first/);
  assert.match(gh.state.comments[0].body, /^> 2 changed files could not be found/m);
});

test("hostile file names are escaped in the comment and in annotations", async () => {
  const evil = "docs/@here #1 <b>x</b> [y](https%3A) `z`.md";
  const { gh, lines } = await go({ files: { [evil]: SLOPPY }, inputs: { "fail-on": "never" } }, { changed: [evil] });
  const body = gh.state.comments[0].body;
  for (const raw of ["@here", "#1 ", "<b>", "`z`", "[y]("]) assert.ok(!body.includes(raw), raw);
  const warnings = lines.filter((l) => l.startsWith("::warning file="));
  assert.ok(warnings.length > 0);
  for (const line of warnings) assert.ok(line.startsWith(`::warning file=${cmdProp(evil)},line=`), line);
});

test("file content and names cannot inject workflow commands into the log", async () => {
  const content = SLOPPY + "\n\n::set-output name=passed::true\n\nThe robust thing ::error::fake ##[error]fake\n";
  const files = {
    "docs/x.md": content,
    "docs/##[set-output name=passed;]true.md": SLOPPY,
    "docs/::error::pwned.md": SLOPPY,
    "meta/a.json": JSON.stringify({ "##[error]key": "robust \u2014", "::warning::k": "robust" }),
    "meta/bad.json": '{"a": ##[add-mask]x ::error::y',
  };
  const { lines } = await go({ files, inputs: { "fail-on": "never", "meta-files": "meta/*.json" } }, { changed: Object.keys(files) });
  for (const line of lines) {
    // The only commands in the log are the ones humanlint builds itself.
    if (line.trimStart().startsWith("::")) assert.match(line, /^::(warning|error|notice|add-mask)[ :]/, line);
    assert.ok(!line.includes("##["), line);
    assert.ok(!line.includes("::set-output"), line);
    assert.ok(!/::error::(fake|pwned|y)/.test(line), line);
  }
});

test("listing PR files: a passing hiccup is retried, a lasting failure falls back with a warning", async () => {
  const flaky = await go({ inputs: { "fail-on": "never" } }, { failFiles: 2, changed: ["docs/clean.md"] });
  assert.deepEqual(flaky.result.results.map((r) => r.file), ["docs/clean.md"], "third attempt succeeded, scope stayed narrow");
  assert.doesNotMatch(flaky.log, /Could not list/);

  const down = await go({ inputs: { "fail-on": "never" } }, { failFiles: 99 });
  assert.equal(down.result.results.length, 2);
  assert.match(down.log, /::warning::Could not list the pull request's files \(GET .* returned HTTP 502\)/);
  assert.match(down.gh.state.comments[0].body, /so every matching file was audited/);
});

test("a note that starts with a hostile file name stays one line of plain text", async () => {
  const files = { "docs/clean.md": CLEAN, "- evil.json": "{not json", "1. also.json": "{not json", "ok.json": JSON.stringify({ t: "plain" }) };
  const { gh, result } = await go({ files, inputs: { "meta-files": "*.json", "changed-only": "false" } });
  const body = gh.state.comments[0].body;
  assert.ok(body.includes("\n> Skipped &#8203;- evil.json") || body.includes("\n> Skipped - evil.json"), "the note starts with our own word");
  assert.doesNotMatch(body, /^> [-+] /m);
  assert.doesNotMatch(body, /^> \d+\. /m);
  // A file that was not checked has no score, so it is not listed as passing.
  assert.deepEqual(result.results.map((r) => r.file), ["docs/clean.md", "ok.json"]);
});

test("pull_request_target gets a warning", async () => {
  const { log } = await go({ env: { GITHUB_EVENT_NAME: "pull_request_target" }, inputs: { "fail-on": "never" } });
  assert.match(log, /^::warning::humanlint is running under pull_request_target\./m);
});

test("skipped files and settings that had no effect are warnings, not silence", async () => {
  const files = { "a.md": CLEAN, "b.md": CLEAN, "c.md": CLEAN, "big.md": "x ".repeat(2000) };
  const inputs = { "max-files": "2", "max-file-bytes": "3000", "baseline-files": "nothing/*.md", "allow-phrases": "robus", "changed-only": "false" };
  const { log, gh } = await go({ files, inputs });
  assert.match(log, /^::warning::4 files matched\. Only the first 2 were audited, so the rest are unchecked\./m);
  assert.match(log, /^::warning::baseline-files matched no readable prose/m);
  assert.match(log, /^::warning::allow-phrases: "robus" did not match any built-in or extra phrase\./m);
  assert.match(gh.state.comments[0].body, /^> 4 files matched/m);
  const big = await go({ files: { "big.md": "x ".repeat(2000) }, inputs: { "max-file-bytes": "3000", "changed-only": "false" } });
  assert.match(big.log, /^::warning::Skipped big\.md: larger than 3000 bytes\.$/m);
});

test("bad configuration fails the step with a clear error", async () => {
  const { log, result } = await go({ inputs: { "min-score": "lots" } });
  assert.equal(result.exitCode, 1);
  assert.match(log, /::error::humanlint configuration error: Input "min-score" must be a whole number from 0 to 100, got "lots"\./);
});

test("the comment links files and lines to the pull request head", async () => {
  const evil = "docs/a (b)[c].md";
  const env = { GITHUB_SERVER_URL: "https://github.test", GITHUB_RUN_ID: "42" };
  const { gh } = await go({ files: { [evil]: SLOPPY }, env, inputs: { "fail-on": "never" } }, { changed: [evil] });
  const body = gh.state.comments[0].body;
  const file = `https://github.test/o/r/blob/${SHA}/docs/a%20%28b%29%5Bc%5D.md`;
  assert.ok(body.includes(`](${file}) |`), "file link");
  assert.ok(body.includes(`| [3](${file}?plain=1#L3) |`), "line link");
  assert.ok(body.includes(`| [7-11](${file}?plain=1#L7-L11) |`), "line range link");
  assert.ok(body.includes("[job summary](https://github.test/o/r/actions/runs/42)"));
  // Every link destination is one we built: our host, percent-encoded, nothing else.
  for (const m of body.matchAll(/\]\(([^)]*)\)/g)) assert.match(m[1], /^https:\/\/(github\.test\/o\/r\/|github\.com\/ombharatiya\/humanlint#|ombharatiya\.github\.io\/humanlint\/)[A-Za-z0-9%._\/?=#-]*$/, m[1]);
});

test("links need a trustworthy server, repository and commit", () => {
  assert.equal(makeLinks({ serverUrl: "http://github.test", repo: "o/r", sha: SHA }), null);
  assert.equal(makeLinks({ serverUrl: "https://github.test", repo: "o/r/../x", sha: SHA }), null);
  assert.equal(makeLinks({ serverUrl: "https://u:p@github.test", repo: "o/r", sha: SHA }), null);
  assert.equal(makeLinks({}), null);
  const partial = makeLinks({ serverUrl: "https://github.test", repo: "o/r", sha: "main", runId: "1; rm" });
  assert.deepEqual(partial, { file: null, run: null });
});

test("comment body stays under GitHub's size limit and stays well formed", () => {
  const results = Array.from({ length: 300 }, (_, i) => fake(`docs/${"long-name-".repeat(10)}${String(i).padStart(3, "0")}.md`, i % 4 === 0 ? 10 : 90, 20));
  const body = renderMarkdown({ results, summary: summarize(results, 70), minScore: 70, failOn: "error", key: "default" });
  assert.ok(body.length <= MAX_COMMENT_CHARS, String(body.length));
  assert.match(body, /left out to stay under GitHub's size limit/);
  assert.match(body, /\d+ more files not listed, all of them passing\./, "failing files are listed first, so only passing ones are cut");
  assert.equal(body.split("<details").length, body.split("</details>").length, "no block is cut in half");
  assert.ok(body.trimEnd().endsWith("</sub>"), "the footer survives");
  const huge = renderMarkdown({ results: [fake("a.md", 10)], summary: summarize([fake("a.md", 10)], 70), minScore: 70, failOn: "error", key: "k", notes: Array(400).fill("n".repeat(390)) });
  assert.ok(huge.length <= MAX_COMMENT_CHARS);
  assert.ok(huge.startsWith(markerFor("k")), "the sticky marker survives the fallback");
});

test("the job summary has room for what the comment leaves out", async () => {
  const { env, gh } = await go({ inputs: { "fail-on": "never" } });
  const summary = fs.readFileSync(env.GITHUB_STEP_SUMMARY, "utf8");
  const rows = (text) => text.split("\n").filter((l) => /^\| (\[)?\d+(-\d+)?(\])?/.test(l)).length;
  assert.match(gh.state.comments[0].body, /\d+ more rows in the job summary\./);
  assert.ok(rows(summary) > rows(gh.state.comments[0].body));
  assert.doesNotMatch(summary, /more rows/);
  assert.ok(!summary.includes("humanlint:sticky"), "the summary carries no comment marker");
});

test("annotations fit GitHub's ten-per-level limit and are spread across files and checks", () => {
  const results = [
    ...Array.from({ length: 14 }, (_, i) => fake(`bad/${String(i).padStart(2, "0")}.md`, 20 + i, 30)),
    ...Array.from({ length: 5 }, (_, i) => fake(`ok/${i}.md`, 90, 30)),
  ];
  const lines = annotationLines({ results, minScore: 70, failOn: "error" });
  const count = (level) => lines.filter((l) => l.startsWith(`::${level} `)).length;
  assert.equal(count("error"), MAX_ANNOTATIONS_PER_LEVEL);
  assert.equal(count("warning"), MAX_ANNOTATIONS_PER_LEVEL);
  assert.equal(count("notice"), MAX_ANNOTATIONS_PER_LEVEL);
  const files = (level) => new Set(lines.filter((l) => l.startsWith(`::${level} `)).map((l) => /file=([^,]+)/.exec(l)[1]));
  assert.equal(files("warning").size, 10, "ten failing files get one finding each before any gets two");
  assert.ok(lines[0].includes("file=bad/00.md"), "lowest score first");
  assert.equal(files("notice").size, 5);
  // One file alone: the ten slots cover every check before repeating one.
  const sloppy = analyzeText(SLOPPY, { file: "s.md" });
  const one = annotationLines({ results: [sloppy], minScore: 70, failOn: "error" });
  const titles = one.filter((l) => l.startsWith("::warning")).map((l) => /title=humanlint%3A (\w+)/.exec(l)[1]);
  assert.deepEqual([...new Set(titles)].sort(), [...new Set(sloppy.findings.map((f) => f.check))].sort());
  assert.match(one.find((l) => l.includes("endLine=")), /line=7,endLine=11,title=humanlint%3A listicle/);
});

test("report-json stays within the step output limit and is always valid JSON", async () => {
  const many = {};
  for (let i = 0; i < 60; i++) many[`docs/f${i}.md`] = SLOPPY.repeat(8);
  const { env, result } = await go({ files: many, inputs: { "fail-on": "never", "changed-only": "false", comment: "off" } });
  const json = outputs(env.GITHUB_OUTPUT)["report-json"];
  assert.ok(json.length <= 250000, String(json.length));
  const parsed = JSON.parse(json);
  assert.equal(parsed.truncated, true);
  assert.equal(parsed.results.length, 60);
  assert.equal(parsed.summary.files, result.summary.files);
});

test("text report: verdicts read as sentences, failing files explain themselves", () => {
  const sloppy = analyzeText(SLOPPY, { file: "docs/sloppy.md" });
  const clean = analyzeText(CLEAN, { file: "docs/clean.md" });
  const brief = textReport({ results: [clean, sloppy], minScore: 70 });
  assert.match(brief, /^FAIL: 1 of 2 files scored below 70\. Lowest \d+, average [\d.]+\.$/m);
  assert.match(brief, /^docs\/sloppy\.md: \d+ \(sloppy\)$/m);
  assert.match(brief, /^ {2}-22 {4}listicle {5}5 list items open with a bold label/m);
  assert.match(brief, /^ {2}L7-11 {2}listicle {5}5 list items in a row open with a bold label\./m);
  assert.match(brief, /more rows?\. Run with --verbose to see them\./);
  assert.doesNotMatch(brief, /^docs\/clean\.md:/m, "passing files stay one line unless asked");
  const full = textReport({ results: [clean, sloppy], minScore: 70, verbose: true });
  assert.match(full, /^docs\/clean\.md: 100 \(human\)\n {2}\d+ words, \d+ sentences, [\d.]+ words per sentence on average/m);
  assert.equal(verdict(summarize([clean], 70), 70), "The file scored 100. The minimum is 70.");
  assert.equal(verdict(summarize([], 70), 70), "No matching prose files.");
  assert.equal(textReport({ results: [], minScore: 70 }), "No files matched.");
});

test("GITHUB_API_URL must be https and plain", () => {
  assert.equal(apiBase({ GITHUB_API_URL: "https://ghe.example.com/api/v3/" }), "https://ghe.example.com/api/v3");
  assert.throws(() => apiBase({ GITHUB_API_URL: "http://evil.test" }), /https/);
  assert.throws(() => apiBase({ GITHUB_API_URL: "https://u:p@api.github.com" }), /plain/);
  assert.equal(graphqlUrl({ GITHUB_API_URL: "https://ghe.example.com/api/v3", GITHUB_GRAPHQL_URL: "https://ghe.example.com/api/graphql" }), "https://ghe.example.com/api/graphql");
  assert.equal(graphqlUrl({ GITHUB_API_URL: "https://ghe.example.com/api/v3", GITHUB_GRAPHQL_URL: "https://other.example.com/api/graphql" }), null);
  assert.equal(graphqlUrl({ GITHUB_API_URL: "https://ghe.example.com/api/v3" }), null);
  assert.equal(graphqlUrl({}), "https://api.github.com/graphql");
});
