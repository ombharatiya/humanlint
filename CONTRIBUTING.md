# Contributing

Thanks for taking a look. Bug reports, false positives, and new checks are all welcome.

## Ground rules

The action has no runtime dependencies and no build step. `action.yml` points straight at `src/main.js`. Please keep it that way. A pull request that adds a package to `dependencies` will be asked to drop it.

Development dependencies are also avoided. Tests use `node:test` and `node:assert`.

## Running the tests

```bash
npm test
```

You need Node 20 or newer. CI runs the suite on Node 20, 22, and 24.

To try the CLI on a file:

```bash
node bin/humanlint.js path/to/file.md --verbose
```

## Changing a check

Each check lives in `src/engine.js`, and the phrase and template patterns live in `src/patterns.js`. When you change one, add a test in `test/engine.test.js` that shows the new behavior on a small input.

A new regex needs a short note on why it cannot backtrack badly, plus a case in the "adversarial lines" test. Anything that takes text from users must be matched literally.

If you add an input, add it to `action.yml` with an empty default, to `DEFAULTS` in `src/config.js`, and to the inputs table in the README.

## False positives

Open an issue with the smallest Markdown that scores wrong, the score you got, and the score you expected. A failing test is even better.

## Writing in this repo

The docs here are linted by humanlint itself in CI. Keep them plain, skip em dashes, and run `npm run lint:prose` before you push.

## Releases

Maintainers tag `vX.Y.Z` and move the `v1` tag to the same commit.
