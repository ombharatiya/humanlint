# Changelog

## 1.1.0

Scores can move with this release. Short files mostly score higher. Hard-wrapped files can score lower, because phrases that wrap across lines are now found.

### Security

- Scoring time is now linear in file size. Before, one paragraph of `![`, `[`, or `(` took minutes per megabyte, which let a pull request stall the job.
- The size of a report is bounded. A file keeps at most 1000 findings and counts the rest, and paths into a JSON file are cut to a fixed length.
- Issue, pull request, and commit references in file names no longer turn into links in the PR comment. Entity escaping alone did not stop them. A file name can no longer start a list in a note either.
- When the account behind the token cannot be confirmed, no comment is written. Before, the run assumed it was the Actions bot.
- Log lines can no longer carry the older `##[name]` workflow command syntax, and control characters are removed from them.
- A JSON file that fails to parse is reported with a fixed message. The parser's message could quote the file.
- Files are opened with a flag that refuses symlinks and are never read past `max-file-bytes`.

### Fixed

- A config value of `comment: off` works. `off`, `no`, `on`, and `yes` are no longer read as booleans in `config`.
- `monotone-min-run: 0` no longer crashes the run. Every threshold is checked against a range.
- Phrases and contrasts that wrap across lines are found. A list item that wraps is one item, not an item and a stray paragraph.
- A run of similar sentences is measured in document order. Before, a list in the middle was skipped over.
- `allow-phrases` accepts entries as the README lists them, such as `importantly` and `in practice`.
- Dashes and curly quotes inside inline code, tables, and URLs are not flagged.
- Sentences ending in "no.", in a version like "v2.", or in a closing quote are split correctly.
- A fence with an info string no longer closes an open code block. Indented code, TOML front matter, link definitions, and tables without outer pipes are left out of the prose.
- A thematic break on the first line is no longer taken for front matter. Old Mac line endings are read as line endings. Stars inside inline code do not count as bold. A link whose URL has parentheses is read whole.
- An exclude such as `!docs/**` also covers hidden folders under `docs`, and it selects the same files in a full scan as in a pull request.
- A JSON file that does not parse is skipped with a warning. Before, it was listed with a score of 100.
- Changed files that are missing from the workspace are reported. Before, the run passed with nothing audited.
- A GitHub App token finds and updates its own sticky comment.
- CLI: a path that does not exist is an error. A file or folder whose name contains `[`, `{`, or `!` is read as named. An option with an empty value is an error.

### Changed

- One bold word, colon, or filler phrase in a short note no longer costs the maximum. Files under 250 words are measured as if they had 250. The new threshold `min-words-for-density` sets that number.
- The PR comment lists the worst file first, folds repeats into one row, links files and lines, and names the threshold behind each deduction.
- Annotations fit the ten GitHub shows per level, and are spread across files and checks.
- Headings are checked for filler phrases and typography.
- The `structural` check no longer flags "Part 1 of 3" lines. A "Summary" heading only counts near the end of a file.
- The `repetition` check ignores standard section names such as "Installation" and "License".
- Phrase patterns cover other forms of the same word, and skip terms of art such as "first-class functions".
- Skipped files and settings that had no effect are warnings.

### Added

- CLI: `-` reads standard input, a folder argument means the Markdown inside it, `--` ends the options, `--version`, and `--name=value` options.
- Findings carry exact positions: column, end line, and character offsets.
