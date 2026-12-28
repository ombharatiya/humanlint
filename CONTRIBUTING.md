# Contributing

Thanks for taking a look. Bug reports, false positives, and new checks are all welcome.

## Ground rules

The action has no runtime dependencies and no build step. `action.yml` points straight at `src/main.js`. Please keep it that way. A pull request that adds a package to `dependencies` will be asked to drop it.

Development dependencies are also avoided. Tests use `node:test` and `node:assert`.

Test fixtures and sample texts are written for this repository. Please do not add real posts, yours or anyone else's, as test data.

## Running the tests

```bash
npm test
```

You need Node 20 or newer. CI runs the suite on Node 20, 22, and 24.

To try the CLI on a file:

```bash
node bin/humanlint.js path/to/file.md --verbose
```

## Where things live

| Path | What it holds |
|---|---|
| `src/markdown.js` | Markdown to prose: blocks, inline markup, sentences, positions |
| `src/patterns.js` | The phrase list and the template patterns |
| `src/engine.js` | Thresholds, metrics, scoring, JSON files, baseline |
| `src/format.js` | Small text helpers shared by every output |
| `src/report.js` | PR comment, job summary, annotations, terminal report |
| `src/escape.js` | Escaping for Markdown, workflow commands, and log lines |
| `src/main.js` | The action entry point |
| `bin/humanlint.js` | The CLI |

The first four use nothing from Node, so they run in any JavaScript runtime, a browser included. Keep them that way. A test fails if one of them imports a Node module.

## Changing a check

When you change a check, add a test in `test/engine.test.js` that shows the new behavior on a small input.

Anything that runs on a whole paragraph must be linear in its length. A new regex needs a short note on why it cannot backtrack badly, plus a case in the "hostile input" test. Anything that takes text from users must be matched literally.

If you add an input, add it to `action.yml` with an empty default, to `DEFAULTS` in `src/config.js`, and to the inputs table in the README. If you add a threshold, add it to `THRESHOLD_SPECS` in `src/engine.js`, and to the thresholds table in the README. `test/docs.test.js` fails when these drift apart.

## False positives

Open an issue with the smallest Markdown that scores wrong, the score you got, and the score you expected. `humanlint file.md --verbose` prints the first two. A failing test is even better.

## Writing in this repo

The docs here are linted by humanlint itself in CI. Keep them plain, skip em dashes, and run `npm run lint:prose` before you push.

The sample comment in the README is the real output for `test/fixtures/sloppy.markdown`. If you change what the comment looks like, `test/docs.test.js` prints the new text to paste in.

The Quick start workflow appears twice: in `.github/workflows/example.yml` and in the README. When Dependabot moves a pinned SHA in `example.yml`, copy the new line into the README. The tests fail until the two match.

## Releases

Maintainers update `CHANGELOG.md` and the version in `package.json`, tag `vX.Y.Z`, and move the `v1` tag to the same commit.
