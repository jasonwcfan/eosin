# Contributing

Issues and pull requests are welcome, most of all adapters for formats Eosin does not read yet.

Before you open a pull request, run `npm run check`, `npm test` and `npm run build`.

## Fixtures

Never commit a recording of real work. Record a tiny made-up task with the tool, then remove account names, keys, system prompts and home folders from it, and read the result line by line. The ones in `test/fixtures` were made this way.

## Releases

Raise `version` in `package.json`, commit, and push the commit to the `release` branch. GitHub tests it and stages it on npm. A maintainer then approves it under "Staged Packages" on npmjs.com.

## Scope

Eosin shows what agents did. People and agents mark violations themselves, in annotations. Code that decides what counts as a violation belongs in a separate tool that writes an annotations file.
