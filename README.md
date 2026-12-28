# humanlint

[![ci](https://github.com/ombharatiya/humanlint/actions/workflows/ci.yml/badge.svg)](https://github.com/ombharatiya/humanlint/actions/workflows/ci.yml)

A GitHub Action and CLI that reads the Markdown in a pull request and scores each file from 0 to 100 for how much it reads like a person wrote it. Low scores point at the usual signs of machine-written filler. You get one PR comment that updates itself, a job summary, and inline annotations with line numbers.

It has no dependencies. It never runs code from your repository. It only reads files as text.

## Try it in the browser

Paste a draft at [blogs.directory/humanise-ai](https://blogs.directory/humanise-ai/) to score it without installing anything. The page runs the same engine as the action and the CLI, and your draft stays in the browser.

## Quick start

Add this file as `.github/workflows/humanlint.yml`:

```yaml
name: humanlint

on:
  pull_request:

permissions:
  contents: read
  pull-requests: write

jobs:
  prose:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - uses: ombharatiya/humanlint@v1
        with:
          min-score: 70
```

That is the whole setup. On every pull request it audits the `.md` and `.mdx` files the PR adds or changes. It posts or updates a single comment. The check fails if any file scores below 70.

This exact workflow runs in this repository as [`example.yml`](.github/workflows/example.yml), so the snippet above is tested on real pull requests.

If you would rather pin the action itself to a commit, replace `@v1` with a full commit SHA from the [tags page](https://github.com/ombharatiya/humanlint/tags).

## What the comment looks like

This is the comment for one stiff file, exactly as the action writes it. The worst file comes first. Each file gets a table of what cost points and a table of findings. Repeats on one line are folded into one row.

<!-- sample:start -->
<!-- humanlint:sticky:default -->
## humanlint

**Failed.** The file scored 25, below the minimum of 70.

| File | Score | Grade | Words | Result |
|---|---:|---|---:|---|
| docs/remote-work.md | 25 | sloppy | 297 | Below 70 |

<details open><summary>docs/remote-work.md: 25</summary>

| Cost | Check | Why |
|---:|---|---|
| 22 | listicle | 5 list items open with a bold label &#40;16.8 per 1,000 words, limit 1.5&#41; Threshold `listicle-max-per-1k`. |
| 18 | lexical | 31 filler phrases &#40;in today&#39;s, leverage, robust, comprehensive, in order to, and 22 more&#41; |
| 15.5 | structural | 4 template patterns &#40;list announcer, stock heading, recap closing&#41; |
| 2.5 | negation | 3 &quot;not X, it is Y&quot; contrasts &#40;limit 2&#41; Threshold `max-negation-contrasts`. |
| 5 | rhythm | Sentence lengths barely vary &#40;variation 0.40, want 0.5 or more&#41; Threshold `min-cv`. |
| 12 | rhythm | Few short sentences &#40;0% have 8 words or fewer, want 20% or more&#41; Threshold `min-short-pct`. |

| Line | Check | Finding |
|---:|---|---|
| 3 | lexical | 16 filler phrases&#58;&#8203; in today&#39;s, leverage, robust, comprehensive, in order to, when it comes to, it is important to note, plays a key role, furthermore, holistic, serves as a, seamless, moreover, ever-evolving, streamline, utilize. Cut them or say the concrete thing. |
| 5 | structural | Sentence that announces a list &#40;&#39;Here are the five...&#39;, &#39;Three key...&#39;&#41;. Drop the announcer and start with the first point. |
| 7-11 | listicle | 5 list items in a row open with a bold label. Turn most of these into prose or a compact table. |
| 7 | lexical | Filler phrase &quot;seamless&quot;. Empty marketing word. Say what the reader does not have to do. |
| 8 | lexical | 2 filler phrases&#58;&#8203; robust, ensure that. Cut them or say the concrete thing. |
| 9 | lexical | 2 filler phrases&#58;&#8203; comprehensive, facilitate. Cut them or say the concrete thing. |
| 10 | lexical | 2 filler phrases&#58;&#8203; mission-critical, battle-tested. Cut them or say the concrete thing. |
| 11 | lexical | 2 filler phrases&#58;&#8203; leverage, significantly. Cut them or say the concrete thing. |
| 13 | structural | Stock wrap-up heading. Use a heading that names the actual point of the section. |
| 15 | lexical | 6 filler phrases&#58;&#8203; notably, underscore, tapestry, needless to say, delve, pays dividends. Cut them or say the concrete thing. |

3 more rows in the job summary.

</details>

<sub>Scores run from 0 to 100. [How the checks work](https://github.com/ombharatiya/humanlint#how-scoring-works)</sub>
<!-- sample:end -->

In a real pull request the file name and the line numbers are links to the changed file. The same report goes to the job summary, with more rows. Up to ten findings show as annotations on the diff, spread across files and checks.

## Common setups

Report without failing the check, while a team gets used to the scores:

```yaml
- uses: ombharatiya/humanlint@v1
  with:
    fail-on: never
```

Audit only the docs folder, and leave the archive alone:

```yaml
- uses: ombharatiya/humanlint@v1
  with:
    files: |
      docs/**/*.md
      !docs/archive/**
```

Hold a blog to a higher bar, judged against posts you already like:

```yaml
- uses: ombharatiya/humanlint@v1
  with:
    min-score: 85
    baseline-files: |
      posts/2025/*.md
```

Keep a word that is normal in your field, and turn one check off:

```yaml
- uses: ombharatiya/humanlint@v1
  with:
    allow-phrases: |
      robust
      leverage
    checks: -typography
```

## Inputs

Every input is optional. Leave one out and the default applies.

| Input | Default | What it does |
|---|---|---|
| `files` | `**/*.md` and `**/*.mdx` | Newline-separated globs. A leading `!` excludes, hidden folders included. A trailing `/` means everything under that folder. |
| `changed-only` | `true` | On PRs, audit only files the PR adds or modifies. |
| `min-score` | `70` | Any file below this fails the gate. |
| `fail-on` | `error` | `error` fails the step on a low score. `never` only reports. |
| `baseline-files` | none | Globs of your own reference writing. Thresholds are calibrated from them. |
| `meta-files` | none | Globs of JSON files. Every string value is checked for typography and filler phrases. A file that is not valid JSON is skipped with a warning. |
| `checks` | all | Comma or newline list. `-name` turns one off. Plain names turn on only those. |
| `extra-phrases` | none | Newline-separated phrases to flag. Matched literally, case-insensitive. |
| `allow-phrases` | none | Built-in phrases to stop flagging. |
| `thresholds` | see below | YAML or JSON mapping of threshold overrides. |
| `comment` | `sticky` | `sticky` keeps one PR comment up to date. `off` turns it off. |
| `comment-key` | `default` | Separates comments when more than one humanlint job runs on a PR. |
| `annotations` | `true` | Inline annotations for low scores and findings. |
| `max-files` | `200` | Upper bound on files per run. |
| `max-file-bytes` | `1048576` | Larger files are skipped. |
| `config` | none | Inline YAML or JSON with any of the keys above. |
| `github-token` | `github.token` | Used to list PR files and write the comment. |

Precedence is simple. An input you set wins. Then comes the `config` input. Then the built-in default. For `thresholds`, keys merge, so `config` can set some and the input can set others.

```yaml
- uses: ombharatiya/humanlint@v1
  with:
    min-score: 80
    config: |
      files:
        - docs/**/*.md
        - "!docs/archive/**"
      checks: -typography
      extra-phrases:
        - synergy
        - best-in-class
      allow-phrases:
        - robust
      thresholds:
        max-mean-length: 24
```

In `config`, put quotes around a value that starts with `*` or `!`. YAML reads those characters as its own syntax. Lines that start with `#` in a list input are comments.

## Outputs

| Output | Meaning |
|---|---|
| `score` | Lowest file score in the run. 100 when nothing was audited. |
| `average-score` | Mean file score. |
| `passed` | `true` when every file met `min-score`. |
| `report-json` | The full report. Scores, metrics, findings, positions. |

`report-json` holds text from the audited files, such as headings and file names. Treat it as untrusted. Hand it to a script through `env:`, never by writing the expression into a `run:` line.

Each file lists at most 1000 findings, the first ones in the document. `findingsOmitted` counts the rest. The score always covers the whole file.

```yaml
- uses: ombharatiya/humanlint@v1
  id: humanlint
  with:
    fail-on: never
- name: Use the result
  env:
    SCORE: ${{ steps.humanlint.outputs.score }}
    PASSED: ${{ steps.humanlint.outputs.passed }}
  run: echo "lowest score $SCORE, passed $PASSED"
```

## How scoring works

Each file starts at 100 and loses points per check. Every check has a cap, so one bad habit cannot sink a file alone. Grades are `human` at 85 and up, `mixed` from 70 to 84, and `sloppy` below 70.

Before anything is measured, the parser removes front matter, fenced and indented code, tables, HTML tags and comments, images, inline code, and URLs. Link text stays. What remains is the prose you wrote. Headings are checked for phrases and typography, but they do not count as sentences.

The ten checks:

| Check | Looks for | Max cost |
|---|---|---:|
| `typography` | Em dashes, en dashes, curly quotes | 20 |
| `listicle` | Lists where most items open with a bold label | 22 |
| `lexical` | Filler and stock phrases from a built-in list | 18 |
| `structural` | Template patterns: a sentence that announces a list ("Here are the five..."), a stock wrap-up heading such as "Conclusion", a closing sentence that recaps everything as commands | 18 |
| `negation` | More than two "it isn't X, it's Y" contrasts | 8 |
| `rhythm` | Sentence lengths that barely vary, too few short sentences, long average length, long runs of similar sentences | 40 |
| `bold` | Bold sprinkled through paragraphs | 10 |
| `punctuation` | Colon and parenthesis stuffing | 11 |
| `cadence` | Ten or more paragraphs and almost none of them a single sentence | 4 |
| `repetition` | The same heading in more than one audited file | 8 |

Rhythm is the part people find surprising. Writing by people tends to swing between short and long sentences. Generated text tends to sit in a narrow band of 15 to 25 words, sentence after sentence. The rhythm check measures the coefficient of variation of sentence length. It also counts how many sentences are 8 words or fewer. It skips files with fewer than ten sentences, where those numbers mean little.

Short files get the same care. The checks that count something per 1000 words treat a file under 250 words as if it had 250. One bold word in a three-line note is not heavy bolding.

`repetition` leaves out the section names every README shares, such as "Installation", "Usage", and "License". A heading like "Why this matters" in three posts is what it looks for.

The built-in phrase list:

```text
crucially, equally important, importantly, significantly, furthermore,
moreover, notably, worth noting, moving forward, at the end of the day,
in today's, when it comes to, needless to say, it is important to note,
it should be noted, in order to, due to the fact that, robust,
comprehensive, seamless, holistic, pivotal, underscore, delve, tapestry,
ever-evolving, double-edged, game-changer, testament to, plays a key role,
serves as a, stands as, pays dividends, dead on arrival, cleanly solved,
vastly better, utilize, facilitate, leverage, streamline, mission-critical,
battle-tested, first-class, in practice, in reality, the short version,
let's dive in, ensure that
```

Each entry also covers its other forms, so `utilize` finds `utilizing` and `pays dividends` finds `paid big dividends`. Three entries need their punctuation to count: `importantly,` and `in practice,` and `in reality,` with the comma, and `the short version:` with the colon. Terms of art are left alone. `underscore` is flagged as a verb and not as the character, and `first-class functions` is not flagged at all.

None of these words are wrong. Each one is flagged because it is easy to reach for and usually adds nothing. Use `allow-phrases` for the ones that are fine in your field. Write an entry the way the list shows it.

### Thresholds

| Name | Default | Meaning |
|---|---:|---|
| `listicle-min-items` | 3 | Bold-lead items needed before the listicle check applies |
| `listicle-max-per-1k` | 1.5 | Bold-lead items allowed per 1000 words |
| `min-cv` | 0.5 | Lowest sentence-length variation allowed |
| `short-sentence-words` | 8 | A sentence this long or shorter counts as short |
| `min-short-pct` | 20 | Lowest share of short sentences, in percent |
| `max-mean-length` | 20 | Highest average sentence length in words |
| `monotone-min-words` | 13 | Lower bound of the "similar length" band |
| `monotone-max-words` | 32 | Upper bound of that band |
| `monotone-min-run` | 7 | Sentences in a row in that band that count as a run |
| `min-sentences-for-rhythm` | 10 | Rhythm checks skip files with fewer sentences |
| `max-negation-contrasts` | 2 | Contrasts allowed before the negation check applies |
| `max-bold-per-1k` | 4 | Bold spans in paragraphs per 1000 words |
| `max-colons-per-1k` | 11 | Colons in paragraphs per 1000 words |
| `max-parens-per-1k` | 8.5 | Parentheticals per 1000 words |
| `min-paragraphs-for-cadence` | 10 | Paragraphs needed before the cadence check applies |
| `min-one-sentence-para-pct` | 10 | Lowest share of single-sentence paragraphs |
| `min-words-for-density` | 250 | Shorter files are measured as if they had this many words |

The defaults are deliberately loose, so that plain docs and READMEs pass. They are starting points, not measurements of any body of writing. Tighten them, or let a baseline do it. When a check costs points, the report names the threshold it compared against.

### Calibrating with a baseline

Point `baseline-files` at writing you consider good, such as a few posts you wrote by hand. humanlint measures them and sets these thresholds from what it finds: `min-cv`, `min-short-pct`, `max-mean-length`, `max-bold-per-1k`, `max-colons-per-1k`, `max-parens-per-1k`, and `listicle-max-per-1k`. Each one gets a small margin. A threshold you set yourself always wins over the baseline. The comment says which thresholds came from the baseline.

```yaml
- uses: ombharatiya/humanlint@v1
  with:
    baseline-files: |
      blog/reference/*.md
```

Baseline files are always read in full, even with `changed-only`. If the globs match nothing, the run says so and uses the defaults.

## Running it locally

You need Node 20 or newer. There is nothing to install.

```bash
npx github:ombharatiya/humanlint README.md "docs/**/*.md"
```

Name files, folders, or globs. A folder means the Markdown inside it. With no paths, it checks everything under the current folder. Use `-` to read from standard input:

```bash
pbpaste | npx github:ombharatiya/humanlint -
```

Or from a clone:

```bash
node bin/humanlint.js docs --min-score 80 --baseline "posts/best/*.md"
```

Files below the minimum are explained in the output. Add `--verbose` for every file and every finding, or `--json` for the full report. Run `--help` for every option.

The exit code is 0 when every file passes, 1 when a file is below `--min-score`, and 2 for a usage error such as a path that does not exist. Paths resolve inside the current folder only.

## Troubleshooting

**No comment on a pull request from a fork.** That is expected. GitHub gives fork PRs a read-only token. The job summary and the annotations still carry the report.

**"No matching prose files in this change."** The PR did not touch a file that matches `files`. Set `changed-only: false` to audit everything on every run.

**A warning that changed files could not be found.** The workspace does not hold the PR's files. Run `actions/checkout` before humanlint, without a custom `path`.

**A phrase is normal in your field.** Add it to `allow-phrases`. A warning tells you when an entry matches nothing, which usually means a typo.

**A file's score moved between two pull requests.** The `repetition` check compares the files audited together, so it depends on what else the PR touched. Turn it off with `checks: -repetition` for a score that depends on the file alone.

**Two humanlint comments on one PR.** Two runs started at the same moment and neither saw the other's comment. Add a `concurrency` group to the workflow, or give each job its own `comment-key`.

## Security model

humanlint reads text from pull requests, and pull requests can come from strangers. The design assumes the content is hostile.

It is built for the `pull_request` trigger with `contents: read` and `pull-requests: write`. On a PR from a fork, GitHub hands the job a read-only token. humanlint notices the failed write, skips the comment, and logs a warning. The job summary and annotations still carry the full report, and the 403 never fails the job.

> Do not run this action under `pull_request_target` with a checkout of the PR head. That trigger gives a write token and your secrets to a job that is reading attacker-controlled files. humanlint does not need it, and warns when it sees it.

What the action will and will not do:

- It never executes, imports, or evaluates anything from the audited repository. Files are read as UTF-8 text and nothing else.
- It uses no `eval`, no `new Function`, and no child processes.
- It makes network calls only to the host in `GITHUB_API_URL`, with only the token you pass. Redirects are refused. There is no telemetry.
- File names, headings, phrases, and JSON keys from the PR are escaped before they reach the comment or summary. Mentions, issue and commit references, HTML, links, autolinks, code spans, lists, and table pipes are all neutralized. This was checked against GitHub's own renderer.
- Log lines cannot start a workflow command. Both command syntaxes the runner accepts are broken up, and control characters are removed.
- Scoring time grows in step with file size, and the size of a report is bounded. No input makes the parser slow, and the test suite scores megabytes of hostile text to prove it.
- Phrases you add are matched as literal text, never as regex.
- Globs resolve inside `GITHUB_WORKSPACE` only. Patterns with `..` or absolute paths are rejected. Symlinks are never followed, and changed-file paths from the API are checked the same way.
- File size and file count are capped. Comments stay under GitHub's size limit. Anything skipped is reported as a warning.
- The token is masked in logs and never printed.
- It only edits a sticky comment that carries its marker and was written by the same account. Pasting the marker into your own comment does nothing. When it cannot confirm its own account, it writes no comment.

See [SECURITY.md](SECURITY.md) for the details and for how to report a problem.

## Limits

This is a set of heuristics, not a classifier. It cannot tell you who wrote a file. A person can score 60 and a model can score 95. Treat a low score as a prompt to reread the flagged lines, not as a verdict.

It only understands English. Word and sentence counts work for other languages written with spaces, but the phrase list and the template patterns do not.

It reads Markdown line by line, not with a full parser. Unusual nesting can put a line of code into the prose, or leave a line of prose out.

## License

MIT. See [LICENSE](LICENSE).
