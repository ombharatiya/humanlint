import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { run } from "../src/main.js";
import { markerFor, apiBase } from "../src/github.js";
import { cmdProp } from "../src/escape.js";
import { renderMarkdown, MAX_COMMENT_CHARS, summarize } from "../src/report.js";

const SLOPPY = fs.readFileSync(new URL("./fixtures/sloppy.markdown", import.meta.url), "utf8");
const CLEAN = fs.readFileSync(new URL("./fixtures/clean.markdown", import.meta.url), "utf8");
const TOKEN = "ghs_testtoken123456";

function setup({ files = { "docs/sloppy.md": SLOPPY, "docs/clean.md": CLEAN, "notes.txt": "x" }, inputs = {}, fork = false, event } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "humanlint-ws-")));
  for (const [p, s] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true });
    fs.writeFileSync(path.join(root, p), s);
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "humanlint-run-"));
  const eventPath = path.join(tmp, "event.json");
  const pr = {
    number: 7,
    head: { repo: { full_name: fork ? "someone/fork" : "o/r" } },
    base: { repo: { full_name: "o/r" } },
  };
  fs.writeFileSync(eventPath, JSON.stringify(event ?? { pull_request: pr }));
  const env = {
    GITHUB_WORKSPACE: root,
    GITHUB_EVENT_PATH: eventPath,
    GITHUB_REPOSITORY: "o/r",
    GITHUB_API_URL: "https://api.github.test",
    GITHUB_OUTPUT: path.join(tmp, "out"),
    GITHUB_STEP_SUMMARY: path.join(tmp, "summary"),
    "INPUT_GITHUB-TOKEN": TOKEN,
  };
  for (const [k, v] of Object.entries(inputs)) env[`INPUT_${k.toUpperCase()}`] = v;
  return { root, env, tmp };
}

function fakeGitHub({ changed = ["docs/sloppy.md", "docs/clean.md", "gone.md"], readOnly = false, comments = [] } = {}) {
  const state = { comments: [...comments], calls: [], nextId: 100 };
  const fetchImpl = async (url, init) => {
    const u = new URL(url);
    state.calls.push({ method: init.method, url, headers: init.headers });
    const json = (status, body) => ({ ok: status < 300, status, json: async () => body });
    if (u.pathname === "/user") return json(403, {});
    if (u.pathname === "/repos/o/r/pulls/7/files") {
      const page = Number(u.searchParams.get("page"));
      return json(200, page === 1 ? changed.map((f) => ({ filename: f, status: f === "gone.md" ? "removed" : "modified" })) : []);
    }
    if (u.pathname === "/repos/o/r/issues/7/comments" && init.method === "GET") return json(200, state.comments);
    if (u.pathname === "/repos/o/r/issues/7/comments" && init.method === "POST") {
      if (readOnly) return json(403, {});
      const c = { id: state.nextId++, body: JSON.parse(init.body).body, user: { login: "github-actions[bot]" } };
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

function outputs(file) {
  const text = fs.readFileSync(file, "utf8");
  const out = {};
  const re = /^([a-z-]+)<<(\S+)\n([\s\S]*?)\n\2$/gm;
  let m;
  while ((m = re.exec(text))) out[m[1]] = m[3];
  return out;
}

test("PR run: changed files only, sticky comment created then updated, gate fails", async () => {
  const { env } = setup({ files: { "docs/sloppy.md": SLOPPY, "docs/clean.md": CLEAN, "docs/untouched.md": SLOPPY } });
  const gh = fakeGitHub();
  let log = "";
  const r1 = await run({ env, fetchImpl: gh.fetchImpl, write: (s) => { log += s; } });
  assert.equal(r1.exitCode, 1);
  assert.deepEqual(r1.results.map((r) => r.file), ["docs/clean.md", "docs/sloppy.md"]);
  assert.equal(r1.comment.action, "created");
  assert.equal(gh.state.comments.length, 1);
  assert.ok(gh.state.comments[0].body.startsWith(markerFor("default")));
  assert.match(gh.state.comments[0].body, /docs\/sloppy\.md \| \d+ \| sloppy/);

  const r2 = await run({ env, fetchImpl: gh.fetchImpl, write: () => {} });
  assert.equal(r2.comment.action, "updated");
  assert.equal(gh.state.comments.length, 1, "no duplicate comment");

  const out = outputs(env.GITHUB_OUTPUT);
  assert.equal(out.passed, "false");
  assert.equal(Number(out.score), r1.summary.lowest);
  assert.equal(JSON.parse(out["report-json"]).results.length, 2);
  assert.match(fs.readFileSync(env.GITHUB_STEP_SUMMARY, "utf8"), /## humanlint/);
  assert.match(log, /::error file=docs\/sloppy\.md,line=1/);
  assert.match(log, /::warning file=docs\/sloppy\.md,line=\d+/);
});

test("the token never appears in logs and is masked", async () => {
  const { env } = setup();
  const gh = fakeGitHub();
  let log = "";
  await run({ env, fetchImpl: gh.fetchImpl, write: (s) => { log += s; } });
  const occurrences = log.split(TOKEN).length - 1;
  assert.equal(occurrences, 1);
  assert.match(log, new RegExp(`^::add-mask::${TOKEN}$`, "m"));
  assert.ok(!fs.readFileSync(env.GITHUB_STEP_SUMMARY, "utf8").includes(TOKEN));
  assert.ok(!fs.readFileSync(env.GITHUB_OUTPUT, "utf8").includes(TOKEN));
});

test("all API calls go to GITHUB_API_URL with the given token", async () => {
  const { env } = setup();
  const gh = fakeGitHub();
  await run({ env, fetchImpl: gh.fetchImpl, write: () => {} });
  assert.ok(gh.state.calls.length > 0);
  for (const c of gh.state.calls) {
    assert.equal(new URL(c.url).origin, "https://api.github.test");
    assert.equal(c.headers.Authorization, `Bearer ${TOKEN}`);
  }
});

test("fork PR with read-only token: no comment, no failure from 403, summary still written", async () => {
  const { env } = setup({ inputs: { "fail-on": "never" }, fork: true });
  const gh = fakeGitHub({ readOnly: true });
  let log = "";
  const r = await run({ env, fetchImpl: gh.fetchImpl, write: (s) => { log += s; } });
  assert.equal(r.exitCode, 0);
  assert.equal(r.comment.action, "skipped");
  assert.match(log, /::warning::Skipped the PR comment: the token is read-only here \(pull request from a fork\)/);
  assert.match(fs.readFileSync(env.GITHUB_STEP_SUMMARY, "utf8"), /docs\/sloppy\.md/);
  assert.match(log, /::warning file=/);
});

test("fork PR with fail-on error still fails only on the score", async () => {
  const { env } = setup({ fork: true, files: { "docs/clean.md": CLEAN } });
  const gh = fakeGitHub({ readOnly: true, changed: ["docs/clean.md"] });
  const r = await run({ env, fetchImpl: gh.fetchImpl, write: () => {} });
  assert.equal(r.exitCode, 0);
  assert.equal(r.comment.action, "skipped");
});

test("someone else's comment with our marker is never edited", async () => {
  const { env } = setup();
  const planted = { id: 5, body: `${markerFor("default")} gotcha`, user: { login: "attacker" } };
  const gh = fakeGitHub({ comments: [planted] });
  const r = await run({ env, fetchImpl: gh.fetchImpl, write: () => {} });
  assert.equal(r.comment.action, "created");
  assert.equal(planted.body, `${markerFor("default")} gotcha`);
  assert.equal(gh.state.comments.length, 2);
});

test("fail-on never and min-score control the exit code", async () => {
  const a = setup({ inputs: { "fail-on": "never" } });
  assert.equal((await run({ env: a.env, fetchImpl: fakeGitHub().fetchImpl, write: () => {} })).exitCode, 0);
  const b = setup({ inputs: { "min-score": "0" } });
  assert.equal((await run({ env: b.env, fetchImpl: fakeGitHub().fetchImpl, write: () => {} })).exitCode, 0);
});

test("comment off and annotations off", async () => {
  const { env } = setup({ inputs: { comment: "off", annotations: "false", "fail-on": "never" } });
  const gh = fakeGitHub();
  let log = "";
  await run({ env, fetchImpl: gh.fetchImpl, write: (s) => { log += s; } });
  assert.ok(!gh.state.calls.some((c) => c.method !== "GET"));
  assert.ok(!/^::(warning|error) file=/m.test(log));
});

test("non-PR event audits every matching file", async () => {
  const { env } = setup({ event: { ref: "refs/heads/main" }, inputs: { "fail-on": "never" } });
  const gh = fakeGitHub();
  const r = await run({ env, fetchImpl: gh.fetchImpl, write: () => {} });
  assert.deepEqual(r.results.map((x) => x.file), ["docs/clean.md", "docs/sloppy.md"]);
  assert.equal(gh.state.calls.length, 0);
});

test("changed-file names from the API cannot escape the workspace", async () => {
  const { env } = setup({ inputs: { "fail-on": "never" } });
  const gh = fakeGitHub({ changed: ["../../etc/passwd.md", "/etc/x.md", "docs/clean.md"] });
  const r = await run({ env, fetchImpl: gh.fetchImpl, write: () => {} });
  assert.deepEqual(r.results.map((x) => x.file), ["docs/clean.md"]);
});

test("hostile file names are escaped in the comment and in annotations", async () => {
  const evil = "docs/@here <b>x</b> [y](https%3A) `z`.md";
  const { env } = setup({ files: { [evil]: SLOPPY }, inputs: { "fail-on": "never" } });
  const gh = fakeGitHub({ changed: [evil] });
  let log = "";
  await run({ env, fetchImpl: gh.fetchImpl, write: (s) => { log += s; } });
  const body = gh.state.comments[0].body;
  assert.ok(!body.includes("@here"));
  assert.ok(!body.includes("<b>"));
  assert.ok(!body.includes("`z`"));
  const warnings = log.split("\n").filter((l) => l.startsWith("::warning file="));
  assert.ok(warnings.length > 0);
  for (const line of warnings) assert.ok(line.startsWith(`::warning file=${cmdProp(evil)},line=`), line);
});

test("file content cannot inject workflow commands into the log", async () => {
  const content = SLOPPY + "\n\n::set-output name=passed::true\n\nThe robust thing ::error::fake\n";
  const { env } = setup({ files: { "docs/x.md": content }, inputs: { "fail-on": "never" } });
  const gh = fakeGitHub({ changed: ["docs/x.md"] });
  let log = "";
  await run({ env, fetchImpl: gh.fetchImpl, write: (s) => { log += s; } });
  for (const line of log.split("\n")) {
    if (line.startsWith("::")) assert.match(line, /^::(warning|error|add-mask)[ :]/, line);
    assert.ok(!line.includes("::set-output"), line);
    assert.ok(!/[^%]::error::fake/.test(line) || line.startsWith("::warning"), line);
  }
});

test("listing PR files fails: falls back to full scan with a note", async () => {
  const { env } = setup({ inputs: { "fail-on": "never" } });
  const fetchImpl = async (url, init) => {
    const u = new URL(url);
    if (u.pathname.endsWith("/files")) return { ok: false, status: 500, json: async () => ({}) };
    return fakeGitHub().fetchImpl(url, init);
  };
  let log = "";
  const r = await run({ env, fetchImpl, write: (s) => { log += s; } });
  assert.equal(r.results.length, 2);
  assert.match(log, /Could not list the pull request's files/);
});

test("bad configuration fails the step with a clear error", async () => {
  const { env } = setup({ inputs: { "min-score": "lots" } });
  let log = "";
  const r = await run({ env, fetchImpl: fakeGitHub().fetchImpl, write: (s) => { log += s; } });
  assert.equal(r.exitCode, 1);
  assert.match(log, /::error::humanlint configuration error/);
});

test("comment body stays under GitHub's size limit", () => {
  const results = Array.from({ length: 300 }, (_, i) => ({
    file: `docs/${"long-name-".repeat(10)}${i}.md`,
    score: 10,
    grade: "sloppy",
    metrics: { words: 100 },
    deductions: [{ pts: 5, reason: "x".repeat(150) }],
    findings: Array.from({ length: 20 }, (_, j) => ({ line: j, check: "lexical", message: "m".repeat(150), hint: "h".repeat(150) })),
  }));
  const body = renderMarkdown({ results, summary: summarize(results, 70), minScore: 70, failOn: "error", key: "default" });
  assert.ok(body.length <= MAX_COMMENT_CHARS, String(body.length));
  assert.match(body, /left out/);
});

test("GITHUB_API_URL must be https and plain", () => {
  assert.equal(apiBase({ GITHUB_API_URL: "https://ghe.example.com/api/v3/" }), "https://ghe.example.com/api/v3");
  assert.throws(() => apiBase({ GITHUB_API_URL: "http://evil.test" }), /https/);
  assert.throws(() => apiBase({ GITHUB_API_URL: "https://u:p@api.github.com" }), /plain/);
});
