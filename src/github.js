// Minimal GitHub REST client. It talks only to the host in GITHUB_API_URL,
// sends only the token it was given, refuses redirects, and never logs the
// token or response bodies.

export class GitHubError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

export function apiBase(env = process.env) {
  const raw = env.GITHUB_API_URL || "https://api.github.com";
  let u;
  try {
    u = new URL(raw);
  } catch {
    throw new Error("GITHUB_API_URL is not a valid URL.");
  }
  const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
  if (u.protocol !== "https:" && !(local && u.protocol === "http:")) {
    throw new Error("GITHUB_API_URL must use https.");
  }
  if (u.username || u.password || u.search || u.hash) throw new Error("GITHUB_API_URL must be a plain base URL.");
  return u.origin + u.pathname.replace(/\/+$/, "");
}

export function createClient({ token, base, fetchImpl = globalThis.fetch, timeoutMs = 15000 }) {
  const origin = new URL(base).origin;
  async function request(method, path, body) {
    if (!path.startsWith("/")) throw new Error("API path must be absolute.");
    const url = base + path;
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
      throw new GitHubError(`${method} ${path} failed: ${e.name === "TimeoutError" ? "timed out" : "network error"}`, 0);
    }
    if (!res.ok) {
      throw new GitHubError(`${method} ${path} returned HTTP ${res.status}`, res.status);
    }
    if (res.status === 204) return null;
    return res.json();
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

  return { request, paginate };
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

// Changed files in a PR. GitHub caps this endpoint at 3000 files.
export async function listPullFiles(client, repo, number) {
  const files = await client.paginate(`${repoPath(repo)}/pulls/${prNumber(number)}/files`);
  return files
    .filter((f) => f && typeof f.filename === "string" && f.status !== "removed")
    .map((f) => f.filename);
}

export function markerFor(key) {
  return `<!-- humanlint:sticky:${key} -->`;
}

// Identity used to recognise our own comment. A personal token can ask
// /user; the default GITHUB_TOKEN cannot, and posts as github-actions[bot].
async function whoAmI(client) {
  try {
    const u = await client.request("GET", "/user");
    if (u && typeof u.login === "string") return u.login;
  } catch {
    // Installation tokens get 403 here. Fall through.
  }
  return "github-actions[bot]";
}

/**
 * Create or update the single sticky comment.
 * Returns { action: "created" | "updated" | "skipped", reason? }.
 */
export async function upsertStickyComment(client, { repo, number, key, body, createIfMissing = true }) {
  const marker = markerFor(key);
  const base = `${repoPath(repo)}/issues/${prNumber(number)}/comments`;
  const login = await whoAmI(client);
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
