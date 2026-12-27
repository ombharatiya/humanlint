import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveConfig, parseChecks, DEFAULTS } from "../src/config.js";
import { parseYaml } from "../src/yaml.js";
import { readInputs } from "../src/main.js";

test("defaults apply when nothing is set", () => {
  const { config, source } = resolveConfig({});
  assert.deepEqual(config.files, DEFAULTS.files);
  assert.equal(config["min-score"], 70);
  assert.equal(config["changed-only"], true);
  assert.equal(source["min-score"], "default");
});

test("config fills unset inputs, explicit inputs win", () => {
  const cfg = "min-score: 80\nfail-on: never\nfiles:\n  - docs/**/*.md\n  - '!docs/drafts/**'\nthresholds:\n  min-cv: 0.4\n  max-mean-length: 25\n";
  const { config, source } = resolveConfig({ config: cfg, "min-score": "90", thresholds: "min-cv: 0.3" });
  assert.equal(config["min-score"], 90);
  assert.equal(source["min-score"], "input");
  assert.equal(config["fail-on"], "never");
  assert.equal(source["fail-on"], "config");
  assert.deepEqual(config.files, ["docs/**/*.md", "!docs/drafts/**"]);
  assert.deepEqual(config.thresholds, { "min-cv": 0.3, "max-mean-length": 25 });
});

test("config accepts JSON", () => {
  const { config } = resolveConfig({ config: '{"min-score": 55, "checks": ["-typography"]}' });
  assert.equal(config["min-score"], 55);
  assert.ok(!config.checkSet.has("typography"));
});

test("invalid values are rejected with a clear message", () => {
  assert.throws(() => resolveConfig({ "min-score": "abc" }), /min-score/);
  assert.throws(() => resolveConfig({ "min-score": "101" }), /min-score/);
  assert.throws(() => resolveConfig({ "fail-on": "warn" }), /fail-on/);
  assert.throws(() => resolveConfig({ config: "bogus-key: 1" }), /Unknown key/);
  assert.throws(() => resolveConfig({ thresholds: "nope: 1" }), /Unknown threshold/);
  assert.throws(() => resolveConfig({ checks: "spelling" }), /Unknown check/);
  assert.throws(() => resolveConfig({ "comment-key": "a b" }), /comment-key/);
  assert.throws(() => resolveConfig({ "changed-only": "maybe" }), /changed-only/);
});

test("checks: negations remove, plain names select", () => {
  assert.ok(!parseChecks("-typography, -bold").has("bold"));
  assert.equal(parseChecks("-typography").size, 9);
  assert.deepEqual([...parseChecks("lexical\nrhythm")].sort(), ["lexical", "rhythm"]);
});

test("lists split on newlines so globs with braces survive", () => {
  const { config } = resolveConfig({ files: "docs/**/*.{md,mdx}\n# comment\n\n*.md" });
  assert.deepEqual(config.files, ["docs/**/*.{md,mdx}", "*.md"]);
});

test("yaml subset parser", () => {
  assert.deepEqual(parseYaml("a: 1\nb: true\nc: 'x # y'\nd: [1, \"two\"]\ne:\n  f: null\n"), { a: 1, b: true, c: "x # y", d: [1, "two"], e: { f: null } });
  assert.deepEqual(parseYaml("p: |\n  line one\n  line two\nq: 2\n"), { p: "line one\nline two", q: 2 });
  assert.throws(() => parseYaml("a: &x 1"), /anchors/);
  assert.throws(() => parseYaml("__proto__: 1"), /not allowed/);
  assert.throws(() => parseYaml("a:\n\tb: 1"), /tabs/);
});

test("prototype keys in JSON config are dropped", () => {
  const { config } = resolveConfig({ config: '{"__proto__": {"polluted": 1}, "min-score": 60}' });
  assert.equal(config["min-score"], 60);
  assert.equal({}.polluted, undefined);
});

test("readInputs maps INPUT_ variables, keeping hyphens", () => {
  const inputs = readInputs({ "INPUT_MIN-SCORE": "88", "INPUT_GITHUB-TOKEN": "t" });
  assert.equal(inputs["min-score"], "88");
  assert.equal(inputs["github-token"], "t");
  assert.equal(inputs.files, "");
});
