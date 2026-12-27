# Security

## Reporting a problem

Please report security issues privately through GitHub's private vulnerability reporting on this repository: open the Security tab and choose "Report a vulnerability". Do not open a public issue for them.

Include the version or commit, the workflow you used, and the smallest input that shows the problem. I will reply within a week and credit you in the release notes unless you would rather stay anonymous.

## Supported versions

Fixes land on the latest release and move the `v1` tag. Older tags are not patched.

## Threat model

The action reads files from pull requests. Anyone who can open a PR controls those files, their names, and their headings. Everything below follows from treating that content as hostile.

### Triggers and permissions

Use the `pull_request` trigger with this block:

```yaml
permissions:
  contents: read
  pull-requests: write
```

On a PR from a fork, GitHub gives the job a read-only token. The comment write fails with 403. humanlint logs a warning, skips the comment, and still writes the job summary and annotations. That 403 never fails the job. Only `min-score` and `fail-on` decide the exit code.

Do not use `pull_request_target` together with a checkout of the PR head. That combination hands a write token and repository secrets to a job reading attacker-controlled files. humanlint does not need either.

When you check out the code for humanlint, set `persist-credentials: false`. The action calls the API with its own token input and never needs the git credential.

### What the action does not do

It does not execute, import, require, or evaluate any file from the audited repository. It reads files as UTF-8 text.

It contains no `eval`, no `new Function`, and starts no child processes.

It sends no telemetry. The only network calls go to the origin in `GITHUB_API_URL`, with the token from the `github-token` input. Redirects are refused, and a non-https API URL is rejected outside localhost.

### Untrusted text

File names, headings, matched phrases, and snippets pass through one escaping function before they appear in a PR comment or job summary. It turns the characters that drive mentions, HTML, links, autolinks, emphasis, code spans, table cells, issue references, and math into numeric entities. It collapses line breaks and strips bidirectional control characters.

Workflow command messages escape `%`, CR, and LF. Properties such as `file=` and `title=` also escape `:` and `,`. Plain log lines break up `::` and line breaks, so content cannot start a command of its own. The token is registered with `add-mask` before anything else is logged.

The sticky comment is found by a hidden marker and the author's login. A comment that someone else wrote with the same marker is ignored, never edited.

Comment bodies are capped below GitHub's 65536-character limit. The `report-json` output is capped too.

### Regular expressions

Phrases from `extra-phrases` and `allow-phrases` are escaped and matched as literal text, so consumer input cannot introduce a regex with catastrophic backtracking. The built-in patterns were reviewed for nested quantifiers over overlapping characters. Lines longer than 5000 characters are cut before matching. The test suite runs adversarial lines against every built-in pattern.

Glob patterns are not compiled to regex. A segment matcher with a single backtrack point handles `*`, `?`, and classes, and brace expansion is capped at 64 alternatives.

### File system

Globs must be relative. Patterns containing `..`, a leading `/`, a drive letter, or a backslash are rejected. Discovery walks `GITHUB_WORKSPACE` without following symlinks and skips `.git` and `node_modules`. Each path from the PR files API is checked one segment at a time: no symlinks anywhere on the path, a regular file at the end, and a real path that stays inside the workspace.

`max-files` and `max-file-bytes` bound the work per run. Files that contain NUL bytes are skipped as binary.

### This repository's own workflows

Third-party actions are pinned to full commit SHAs. Each workflow declares the smallest `permissions` it needs.
