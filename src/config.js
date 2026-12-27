// Configuration: built-in defaults < `config` input < explicit inputs.
//
// action.yml declares every input (except github-token) with an empty default
// so the code can tell "not set" apart from "set to the default value". The
// real defaults live in DEFAULTS below and are documented in the README.

import { CHECKS, DEFAULT_THRESHOLDS } from "./engine.js";
import { parseYaml } from "./yaml.js";

export const DEFAULTS = Object.freeze({
  files: ["**/*.md", "**/*.mdx"],
  "changed-only": true,
  "min-score": 70,
  "fail-on": "error",
  "baseline-files": [],
  "meta-files": [],
  checks: [...CHECKS],
  "extra-phrases": [],
  "allow-phrases": [],
  thresholds: {},
  comment: "sticky",
  "comment-key": "default",
  annotations: true,
  "max-files": 200,
  "max-file-bytes": 1048576,
});

export const KEYS = Object.keys(DEFAULTS);

const LIST_KEYS = new Set(["files", "baseline-files", "meta-files", "checks", "extra-phrases", "allow-phrases"]);
const BOOL_KEYS = new Set(["changed-only", "annotations"]);
const INT_KEYS = { "min-score": [0, 100], "max-files": [1, 5000], "max-file-bytes": [1024, 10485760] };
const ENUMS = { "fail-on": ["error", "never"], comment: ["sticky", "off"] };

// Lists are newline separated, since globs ({a,b}) and phrases may contain
// commas. The checks list also accepts commas.
export function splitList(value, { commas = false } = {}) {
  if (Array.isArray(value)) return value.map((v) => String(v).trim()).filter(Boolean);
  return String(value)
    .split(commas ? /\r?\n|,/ : /\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s && !s.startsWith("#"));
}

function parseBool(key, v) {
  if (typeof v === "boolean") return v;
  const s = String(v).trim().toLowerCase();
  if (["true", "yes", "on", "1"].includes(s)) return true;
  if (["false", "no", "off", "0"].includes(s)) return false;
  throw new Error(`Input "${key}" must be true or false, got "${v}".`);
}

function parseNumber(key, v, [lo, hi]) {
  const n = typeof v === "number" ? v : Number(String(v).trim());
  if (!Number.isFinite(n) || n < lo || n > hi) {
    throw new Error(`Input "${key}" must be a number from ${lo} to ${hi}, got "${v}".`);
  }
  return n;
}

// Parse a thresholds value: a mapping (from config) or text in YAML/JSON.
export function parseThresholds(v) {
  let obj = v;
  if (typeof v === "string") obj = parseStructured(v, "thresholds");
  if (obj === null || obj === undefined) return {};
  if (typeof obj !== "object" || Array.isArray(obj)) throw new Error('Input "thresholds" must be a mapping of name: number.');
  const out = {};
  for (const [k, raw] of Object.entries(obj)) {
    if (!Object.prototype.hasOwnProperty.call(DEFAULT_THRESHOLDS, k)) {
      throw new Error(`Unknown threshold "${k}". Known thresholds: ${Object.keys(DEFAULT_THRESHOLDS).join(", ")}.`);
    }
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0 || n > 10000) throw new Error(`Threshold "${k}" must be a non-negative number.`);
    out[k] = n;
  }
  return out;
}

export function parseChecks(list) {
  const entries = splitList(list, { commas: true }).map((s) => s.toLowerCase());
  const positive = entries.filter((e) => !e.startsWith("-"));
  const set = new Set(positive.length === 0 || positive.includes("all") ? CHECKS : []);
  for (const e of entries) {
    const name = e.replace(/^[-+]/, "");
    if (name === "all") continue;
    if (!CHECKS.includes(name)) throw new Error(`Unknown check "${name}". Known checks: ${CHECKS.join(", ")}.`);
    if (e.startsWith("-")) set.delete(name);
    else set.add(name);
  }
  return set;
}

export function parseStructured(text, what = "config") {
  const t = String(text).trim();
  if (t === "") return {};
  if (t.startsWith("{")) {
    let obj;
    try {
      obj = JSON.parse(t);
    } catch (e) {
      throw new Error(`Input "${what}" is not valid JSON: ${e.message}`);
    }
    return stripDangerous(obj);
  }
  return parseYaml(t);
}

function stripDangerous(v) {
  if (Array.isArray(v)) return v.map(stripDangerous);
  if (v && typeof v === "object") {
    const out = {};
    for (const [k, x] of Object.entries(v)) {
      if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
      out[k] = stripDangerous(x);
    }
    return out;
  }
  return v;
}

function normalize(key, v) {
  if (LIST_KEYS.has(key)) return splitList(v, { commas: key === "checks" });
  if (BOOL_KEYS.has(key)) return parseBool(key, v);
  if (INT_KEYS[key]) return parseNumber(key, v, INT_KEYS[key]);
  if (ENUMS[key]) {
    const s = String(v).trim().toLowerCase();
    if (!ENUMS[key].includes(s)) throw new Error(`Input "${key}" must be one of ${ENUMS[key].join(", ")}, got "${v}".`);
    return s;
  }
  if (key === "thresholds") return parseThresholds(v);
  if (key === "comment-key") {
    const s = String(v).trim();
    if (!/^[A-Za-z0-9_.-]{1,64}$/.test(s)) throw new Error('Input "comment-key" may only use letters, digits, ".", "_", and "-".');
    return s;
  }
  return v;
}

/**
 * Resolve the effective configuration.
 * inputs: map of input name to raw string ("" means not set).
 */
export function resolveConfig(inputs) {
  const fromConfig = inputs.config ? parseStructured(inputs.config, "config") : {};
  if (typeof fromConfig !== "object" || Array.isArray(fromConfig) || fromConfig === null) {
    throw new Error('Input "config" must be a mapping.');
  }
  for (const k of Object.keys(fromConfig)) {
    if (!KEYS.includes(k)) throw new Error(`Unknown key "${k}" in config. Known keys: ${KEYS.join(", ")}.`);
  }
  const cfg = {};
  const source = {};
  for (const key of KEYS) {
    let v = DEFAULTS[key];
    source[key] = "default";
    if (fromConfig[key] !== undefined && fromConfig[key] !== null) {
      v = normalize(key, fromConfig[key]);
      source[key] = "config";
    }
    const raw = inputs[key];
    if (raw !== undefined && raw !== null && String(raw).trim() !== "") {
      if (key === "thresholds") {
        // Thresholds merge per key so config can set some and inputs others.
        v = { ...(source[key] === "config" ? v : {}), ...normalize(key, raw) };
      } else {
        v = normalize(key, raw);
      }
      source[key] = "input";
    }
    cfg[key] = v;
  }
  cfg.checkSet = parseChecks(cfg.checks);
  if (cfg.files.length === 0) throw new Error('Input "files" must list at least one glob.');
  return { config: cfg, source };
}
