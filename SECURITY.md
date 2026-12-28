# Security

## Reporting a problem

Please report security issues privately through GitHub's private vulnerability reporting on this repository: open the Security tab and choose "Report a vulnerability". Do not open a public issue for them.

Include the version or commit, the workflow you used, and the smallest input that shows the problem. I will reply within a week and credit you in the release notes unless you would rather stay anonymous.

## Supported versions

Fixes land on the latest release and move the `v1` tag. Older tags are not patched.

## Threat model

The action reads files from pull requests. Anyone who can open a PR controls those files, their names, and their headings. Everything below follows from treating that content as hostile.

The person who writes the workflow is trusted. Inputs such as `config`, `thresholds`, and `extra-phrases` come from them, not from the PR.

### Triggers and permissions

Use the `pull_request` trigger with this block:

```yaml
permissions:
  contents: read
  pull-requests: write
```

On a PR from a fork, GitHub gives the job a read-only token. The comment write fails with 403. humanlint logs a warning, skips the comment, and still writes the job summary and annotations. That 403 never fails the job. Only `min-score` and `fail-on` decide the exit code.

Do not use `pull_request_target` together with a checkout of the PR head. That combination hands a write token and repository secrets to a job reading attacker-controlled files. humanlint does not need either, and it logs a warning when it runs under that trigger.

When you check out the code for humanlint, set `persist-credentials: false`. The action calls the API with its own token input and never needs the git credential.

### What the action does not do

It does not execute, import, require, or evaluate any file from the audited repository. It reads files as UTF-8 text.

It contains no `eval`, no `new Function`, and starts no child processes.

It sends no telemetry. The only network calls go to the origin in `GITHUB_API_URL`, with the token from the `github-token` input. The GraphQL endpoint is used only when it is on that same origin. Redirects are refused, and a non-https API URL is rejected outside localhost.

### Untrusted text in comments

File names, headings, matched phrases, and JSON keys pass through one escaping function before they appear in a PR comment or job summary. It turns the characters that drive HTML, links, autolinks, emphasis, code spans, table cells, and math into numeric entities. It collapses line breaks and strips control, zero-width, and bidirectional characters.

An entity alone does not stop everything. GitHub resolves mentions, issue and pull request references, commit references, and emoji codes after it has decoded the entities, so `&#35;1` still becomes a link to issue 1. For those, the escaping also puts a zero-width space after `@`, `#`, and `:`, inside `GH-123`, and into any run of seven or more hex digits, which could otherwise resolve to a commit. This behavior was checked against GitHub's own renderer, not only against the Markdown spec.

Text that opens a line of its own, such as a note about a skipped file, gets one more guard. A name like `- x.json` or `1. x.json` would start a list there, so the line is made to start with a zero-width space.

One kind of link is left alone: autolink references that a repository sets up for itself, such as `TICKET-123`. Their prefixes are not knowable from here, and the repository's own admins chose where they point.

Links in the comment are built by humanlint from the server URL, the repository name, and the commit SHA, each of which is validated. File paths in those links are percent-encoded one segment at a time.

The sticky comment is found by a hidden marker and the author's login. A comment that someone else wrote with the same marker is ignored, never edited. If humanlint cannot confirm which account its token belongs to, because the lookup failed, it writes no comment in that run. It does not guess.

Comment bodies are capped below GitHub's 65536-character limit, and the cap never cuts a block in half. The `report-json` output is capped too.

### Untrusted text in logs

The runner reads two command syntaxes from a step's output: `::name::` at the start of a line, and the older `##[name]` anywhere in a line. Plain log lines break up both with a visible space, and remove control characters, so content from a PR cannot start a command or draw terminal escape sequences. The break is a real space on purpose: the runner compares strings with culture rules, which can skip a zero-width character.

Workflow commands that humanlint writes itself escape `%`, CR, and LF in their message. Properties such as `file=` and `title=` also escape `:` and `,`. The token is registered with `add-mask` before anything else is logged.

A JSON file that does not parse is reported with a fixed message. The parser's own message can quote the file, so it is not shown. The same goes for an API response that is not JSON.

### Outputs

`report-json` contains text from the audited files. Treat it as untrusted in later steps: pass it through `env:`, never write the expression into a `run:` script.

### Running time

Scoring a file takes time in proportion to its size, whatever it contains. The parser is a single forward scan. Where a construct needs a closing character further on, the answer comes from a table built in one pass, not from a new search for every opener. Regular expressions only run where their cost is bounded.

The test suite scores one megabyte of each of thirty hostile shapes, such as a paragraph of nothing but `![` or `(`, and fails if any takes more than a few seconds. In practice each takes a fraction of a second.

Memory is bounded the same way. A file keeps at most 1000 findings, the first ones in the document, and counts the rest. The path that names a value in a JSON file is cut to a fixed length, so a file nested thousands of levels deep cannot inflate the report.

Phrases from `extra-phrases` and `allow-phrases` are escaped and matched as literal text, so consumer input cannot introduce a regex with catastrophic backtracking.

Glob patterns are not compiled to regex. A segment matcher with a single backtrack point handles `*`, `?`, and classes, and brace expansion is capped at 64 alternatives.

### File system

Globs must be relative. Patterns containing `..`, a leading `/`, a drive letter, or a backslash are rejected. Discovery walks `GITHUB_WORKSPACE` without following symlinks and skips `.git` and `node_modules`. It does not enter folders that no glob can match. A walk and a list of changed files select the same files for the same globs, which the test suite checks on random trees.

Each path from the PR files API is checked one segment at a time: no symlinks anywhere on the path, a regular file at the end, and a real path that stays inside the workspace. The file is then opened with a flag that refuses a symlink, and read through that one handle, so it cannot be swapped between the check and the read.

`max-files` and `max-file-bytes` bound the work per run. No more than `max-file-bytes` is ever read from a file. Files that contain NUL bytes are skipped as binary. Every skipped file is reported as a warning. A PR that changes more files than `max-files` is only partly audited, and the comment says so.

## This repository's own workflows

Third-party actions are pinned to full commit SHAs, and Dependabot proposes updates to those pins. Each workflow declares the smallest `permissions` it needs.
