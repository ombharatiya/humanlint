# humanlint

A GitHub Action and CLI that reads the Markdown in a pull request and scores each file from 0 to 100 for how much it reads like a person wrote it. Low scores point at the usual signs of machine-written filler. You get one PR comment that updates itself, a job summary, and inline annotations with line numbers.

It has no dependencies. It never runs code from your repository. It only reads files as text.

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

If you would rather pin the action itself to a commit, replace `@v1` with a full commit SHA from the releases page.

## What the comment looks like

The comment starts with a pass or fail line and a table with one row per file. Each row shows the score, a grade, and the word count. Under the table, each file with findings gets a collapsible section. It lists what cost points and the top findings with line numbers. Failing files are expanded by default.

The same report goes to the job summary. Findings also show up as annotations on the diff.

## Inputs

Every input is optional. Leave one out and the default applies.

| Input | Default | What it does |
|---|---|---|
| `files` | `**/*.md` and `**/*.mdx` | Newline-separated globs. A leading `!` excludes. |
| `changed-only` | `true` | On PRs, audit only files the PR adds or modifies. |
| `min-score` | `70` | Any file below this fails the gate. |
| `fail-on` | `error` | `error` fails the step on a low score. `never` only reports. |
| `baseline-files` | none | Globs of your own reference writing. Thresholds are calibrated from them. |
| `meta-files` | none | Globs of JSON files. Every string value is checked for typography and filler phrases. |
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

## Outputs

| Output | Meaning |
|---|---|
| `score` | Lowest file score in the run. 100 when nothing was audited. |
| `average-score` | Mean file score. |
| `passed` | `true` when every file met `min-score`. |
| `report-json` | The full report. Scores, metrics, findings, line numbers. |

## How scoring works

Each file starts at 100 and loses points per check. Every check has a cap, so one bad habit cannot sink a file alone. Grades are `human` at 85 and up, `mixed` from 70 to 84, and `sloppy` below 70.

Before anything is measured, the parser removes front matter, fenced code, tables, HTML blocks and comments, images, inline code, and URLs. Link text stays. What remains is the prose you wrote.

The ten checks:

| Check | Looks for | Max cost |
|---|---|---:|
| `typography` | Em dashes, en dashes, curly quotes | 20 |
| `listicle` | Lists where most items open with a bold label | 22 |
| `lexical` | Filler and stock phrases from a built-in list | 18 |
| `structural` | Template patterns such as "Part 1 of 3" teasers, "Here are the five..." openers, a "Conclusion" heading, a closing sentence that recaps four commands | 18 |
| `negation` | More than two "it isn't X, it's Y" contrasts | 8 |
| `rhythm` | Sentence lengths that barely vary, too few short sentences, long average length, long runs of similar sentences | 40 |
| `bold` | Bold sprinkled through paragraphs | 10 |
| `punctuation` | Colon and parenthesis stuffing | 11 |
| `cadence` | Ten or more paragraphs and almost none of them a single sentence | 4 |
| `repetition` | The same heading in more than one audited file | 8 |

Rhythm is the part people find surprising. Writing by people tends to swing between short and long sentences. Generated text tends to sit in a narrow band of 15 to 25 words, sentence after sentence. The rhythm check measures the coefficient of variation of sentence length. It also counts how many sentences are 8 words or fewer. It skips files with fewer than ten sentences, where those numbers mean little.

The built-in phrase list:

```text
crucially, equally important, importantly, significantly, furthermore,
moreover, notably, worth noting, moving forward, at the end of the day,
in today's, when it comes to, needless to say, it is important to note,
it should be noted, in order to, due to the fact that, robust,
comprehensive, seamlessly, holistic, pivotal, underscore, delve, tapestry,
ever-evolving, double-edged, game-changer, testament to, plays a key role,
serves as a, stands as, paid huge dividends, dead on arrival,
cleanly solved, vastly better, utilize, facilitate, leverage, streamline,
mission-critical, battle-tested, first-class, in practice, in reality,
the short version:, let's dive in, ensure that
```

None of these words are wrong. Each one is flagged because it is easy to reach for and usually adds nothing. Use `allow-phrases` for the ones that are fine in your field.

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

The defaults are deliberately loose. They come from long-form technical writing by people and leave room for docs and READMEs. Tighten them, or let a baseline do it.

### Calibrating with a baseline

Point `baseline-files` at writing you consider good, such as a few posts you wrote by hand. humanlint measures them and sets these thresholds from what it finds: `min-cv`, `min-short-pct`, `max-mean-length`, `max-bold-per-1k`, `max-colons-per-1k`, `max-parens-per-1k`, and `listicle-max-per-1k`. Each one gets a small margin. A threshold you set yourself always wins over the baseline. The comment says which thresholds came from the baseline.

```yaml
- uses: ombharatiya/humanlint@v1
  with:
    baseline-files: |
      blog/reference/*.md
```

Baseline files are always read in full, even with `changed-only`.

## Running it locally

You need Node 20 or newer. There is nothing to install.

```bash
npx github:ombharatiya/humanlint README.md "docs/**/*.md" --verbose
```

Or from a clone:

```bash
node bin/humanlint.js "**/*.md" --min-score 80 --baseline "posts/best/*.md"
```

Run `--help` for every option. `--json` prints the full report. The exit code is 1 when a file is below `--min-score` and 2 for a usage error. Paths resolve inside the current directory only.

## Security model

humanlint reads text from pull requests, and pull requests can come from strangers. The design assumes the content is hostile.

It is built for the `pull_request` trigger with `contents: read` and `pull-requests: write`. On a PR from a fork, GitHub hands the job a read-only token. humanlint notices the failed write, skips the comment, and logs a warning. The job summary and annotations still carry the full report, and the 403 never fails the job.

> Do not run this action under `pull_request_target` with a checkout of the PR head. That trigger gives a write token and your secrets to a job that is reading attacker-controlled files. humanlint does not need it.

What the action will and will not do:

- It never executes, imports, or evaluates anything from the audited repository. Files are read as UTF-8 text and nothing else.
- It uses no `eval`, no `new Function`, and no child processes.
- It makes network calls only to the host in `GITHUB_API_URL`, with only the token you pass. Redirects are refused. There is no telemetry.
- File names, headings, phrases, and snippets from the PR are escaped before they reach the comment or summary. Mentions, HTML, links, autolinks, code spans, and table pipes are all neutralized.
- Workflow command data and properties are escaped, so file content cannot forge `::error::` or `::set-output` lines.
- Phrases you add are matched as literal text, never as regex. The built-in regexes were checked for catastrophic backtracking, and long lines are cut before matching.
- Globs resolve inside `GITHUB_WORKSPACE` only. Patterns with `..` or absolute paths are rejected. Symlinks are never followed, and changed-file paths from the API are checked the same way.
- File size and file count are capped. Comments stay under GitHub's size limit.
- The token is masked in logs and never printed.
- It only edits a sticky comment that carries its marker and was written by the same account. Pasting the marker into your own comment does nothing.

See [SECURITY.md](SECURITY.md) to report a problem.

## Limits

This is a set of heuristics, not a classifier. It cannot tell you who wrote a file. A person can score 60 and a model can score 95. Treat a low score as a prompt to reread the flagged lines, not as a verdict.

It only understands English.

## License

MIT. See [LICENSE](LICENSE).
