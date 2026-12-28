// Minimal GitHub API client. It talks only to the host in GITHUB_API_URL,
// sends only the token it was given, refuses redirects, and never logs the
// token or response bodies.

export class GitHubError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

function plainBase(raw, name) {
  let u;
  try {
    u = new URL(raw);
  } catch {
    throw new Error(`${name} is not a valid URL.`);
  }
  const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
  if (u.protocol !== "https:" && !(local && u.protocol === "http:")) {
    throw new Error(`${name} must use https.`);
  }
  if (u.username || u.password || u.search || u.hash) throw new Error(`${name} must be a plain base URL.`);
  return u.origin + u.pathname.replace(/\/+$/, "");
}

export function apiBase(env = process.env) {
  return plainBase(env.GITHUB_API_URL || "https://api.github.com", "GITHUB_API_URL");
}

// The GraphQL endpoint, or null when it is unset, malformed, or on another
// host than the REST API. The token never goes to a second host.
export function graphqlUrl(env = process.env, base = apiBase(env)) {
  const raw = env.GITHUB_GRAPHQL_URL || (base === "https://api.github.com" ? "https://api.github.com/graphql" : "");
  if (!raw) return null;
  try {
    const url = plainBase(raw, "GITHUB_GRAPHQL_URL");
    return new URL(url).origin === new URL(base).origin ? url : null;
  } catch {
    return null;
  }
}

const RETRY_DELAYS_MS = [500, 1500];
const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function createClient({ token, base, graphql = null, fetchImpl = globalThis.fetch, timeoutMs = 15000, sleep = defaultSleep }) {
  const origin = new URL(base).origin;

  async function send(method, url, label, body) {
    if (new URL(url).origin !== origin) throw new Error("Refusing to call a host other than GITHUB_API_URL.");
    const headers = {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "humanlint",
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    let res;
    try {
      res = await fetchImpl(url, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      throw new GitHubError(`${label} failed: ${e && e.name === "TimeoutError" ? "timed out" : "network error"}`, 0);
    }
    if (!res.ok) throw new GitHubError(`${label} returned HTTP ${res.status}`, res.status);
    if (res.status === 204) return null;
    try {
      return await res.json();
    } catch {
      // The parser's own message quotes the body. Ours does not.
      throw new GitHubError(`${label} returned a response that is not JSON`, res.status);
    }
  }

  // Reads are retried on a network error, a rate limit, or a server error.
  // Writes are not: a comment that was created must not be created twice.
  async function request(method, path, body) {
    if (!path.startsWith("/")) throw new Error("API path must be absolute.");
    const retries = method === "GET" ? RETRY_DELAYS_MS.length : 0;
    for (let attempt = 0; ; attempt++) {
      try {
        return await send(method, base + path, `${method} ${path}`, body);
      } catch (e) {
        const transient = e instanceof GitHubError && (e.status === 0 || e.status === 429 || e.status >= 500);
        if (!transient || attempt >= retries) throw e;
        await sleep(RETRY_DELAYS_MS[attempt]);
      }
    }
  }

  async function paginate(path, { perPage = 100, maxPages = 30 } = {}) {
    const out = [];
    const sep = path.includes("?") ? "&" : "?";
    for (let page = 1; page <= maxPages; page++) {
      const batch = await request("GET", `${path}${sep}per_page=${perPage}&page=${page}`);
      if (!Array.isArray(batch)) break;
      out.push(...batch);
      if (batch.length < perPage) break;
    }
    return out;
  }

  // Login of the account behind the token. Unlike REST /user, this answers
  // for the Actions token and for GitHub App tokens too.
  async function viewer() {
    if (!graphql) return null;
    const res = await send("POST", graphql, "POST /graphql", { query: "query { viewer { login } }" });
    const login = res && res.data && res.data.viewer && res.data.viewer.login;
    return typeof login === "string" && login ? login : null;
  }

  return { request, paginate, viewer };
}

function repoPath(repo) {
  const m = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/.exec(repo || "");
  if (!m) throw new Error("GITHUB_REPOSITORY is not in owner/name form.");
  return `/repos/${encodeURIComponent(m[1])}/${encodeURIComponent(m[2])}`;
}

function prNumber(n) {
  if (!Number.isInteger(n) || n <= 0) throw new Error("Invalid pull request number.");
  return n;
}

// GitHub lists at most this many files for one pull request.
export const MAX_PULL_FILES = 3000;

// Files a pull request adds or changes.
export async function listPullFiles(client, repo, number) {
  const files = await client.paginate(`${repoPath(repo)}/pulls/${prNumber(number)}/files`);
  const names = files
    .filter((f) => f && typeof f.filename === "string" && f.status !== "removed")
    .map((f) => f.filename);
  return { names, truncated: files.length >= MAX_PULL_FILES };
}

export function markerFor(key) {
  return `<!-- humanlint:sticky:${key} -->`;
}

const isTransient = (e) => !(e instanceof GitHubError) || e.status === 0 || e.status === 429 || e.status >= 500;

// Identity used to recognise our own comment. GraphQL knows it for every
// token type. REST /user is the fallback for a server without GraphQL.
// When both say "not for this token", it is the Actions token on such a
// server. When either merely failed to answer, the identity is unknown, and
// null says so: guessing could touch another account's comment.
async function whoAmI(client) {
  let unsure = false;
  try {
    const login = await client.viewer();
    if (login) return login;
  } catch (e) {
    if (isTransient(e)) unsure = true;
  }
  try {
    const u = await client.request("GET", "/user");
    if (u && typeof u.login === "string") return u.login;
  } catch (e) {
    // Installation tokens get 403 here.
    if (isTransient(e)) unsure = true;
  }
  return unsure ? null : "github-actions[bot]";
}

/**
 * Create or update the single sticky comment.
 * Returns { action: "created" | "updated" | "skipped", reason?, warn? }.
 */
export async function upsertStickyComment(client, { repo, number, key, body, createIfMissing = true }) {
  const marker = markerFor(key);
  const base = `${repoPath(repo)}/issues/${prNumber(number)}/comments`;
  const login = await whoAmI(client);
  if (!login) return { action: "skipped", reason: "could not confirm which account the token belongs to", warn: true };
  const comments = await client.paginate(base);
  // Only a comment that carries the marker AND was written by us counts.
  // Anyone can paste the marker into their own comment; we never edit those.
  const mine = comments.filter(
    (c) => c && typeof c.body === "string" && c.body.includes(marker) && c.user && c.user.login === login,
  );
  if (mine.length > 0) {
    const target = mine[0];
    if (!Number.isInteger(target.id)) throw new Error("Unexpected comment id.");
    await client.request("PATCH", `${repoPath(repo)}/issues/comments/${target.id}`, { body });
    return { action: "updated", id: target.id };
  }
  if (!createIfMissing) return { action: "skipped", reason: "nothing to report and no earlier comment" };
  const created = await client.request("POST", base, { body });
  return { action: "created", id: created && created.id };
}
