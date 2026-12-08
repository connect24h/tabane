# Contributing

Thanks for helping. This page describes how the code is written so that every file reads the
same way. Read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) first.

## Setup

```sh
pnpm install
pnpm check      # typecheck + lint + format check + schema check + tests
```

Node.js 22.13+ (22.x) or 23.4+ and pnpm 10 are required.

## Toolchain

| Purpose             | Tool                                                                                                    |
| ------------------- | ------------------------------------------------------------------------------------------------------- |
| Language            | TypeScript, strict, ESM only                                                                            |
| Schemas and parsing | Zod 4 (types are inferred from schemas; JSON Schema for config and source files is generated from them) |
| Lint                | ESLint flat config with typescript-eslint `strictTypeChecked` and `stylisticTypeChecked`                |
| Format              | Prettier                                                                                                |
| Tests               | Vitest; Playwright for the dashboard                                                                    |
| Bundle              | esbuild, one file `dist/tabane.mjs`                                                                     |
| CLI parsing         | `node:util` `parseArgs` (no framework)                                                                  |

### Compiler options that matter

`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `verbatimModuleSyntax`,
`erasableSyntaxOnly` (no `enum`, no `namespace`, no parameter properties), `isolatedModules`.

## Code style

- **Types come from schemas at boundaries.** Data that enters from outside (files, logs, API
  responses, config, plugin output) gets a Zod schema, and its type is `z.infer` of that schema; do
  not hand-write a second copy. Internal types that never cross a boundary (for example
  `UsageEvent`, built by our own readers) are plain `interface`s.
- **No `any`.** External data is `unknown` until a schema parses it. Avoid `as` casts; when one is
  unavoidable, comment why.
- **Readonly by default.** Use `readonly` properties and `ReadonlyArray`/`ReadonlyMap` in domain
  types. Build new objects instead of mutating arguments.
- **Discriminated unions over flags.** For example `{ type: 'git', ... } | { type: 'folder', ... }`,
  checked exhaustively with `satisfies never`.
- **Small modules with named exports.** One responsibility per file, kebab-case file names, no
  default exports (except the plugin contract, which is a public API), no barrel re-exports
  inside the package.
- **Async.** `async`/`await` only. Every network call takes an `AbortSignal` and has a timeout.
  Large logs are streamed line by line. No floating promises (enforced by lint).
- **Errors.** Failures a user can act on (a missing config, an unreadable ledger file, a missing
  key) throw a `TabaneError` with a stable `code`. Programming errors throw ordinary `Error`s. A
  source may throw from `read()`; the collector turns that into a `SourceOutcome` value so one broken
  source never stops the others. Only `cli/` prints errors and chooses exit codes. Error messages
  never include secrets or file contents.
- **No `console` outside `cli/`.** Other layers return data or take a `Logger` parameter.
- **Comments explain why, not what.** Exported functions and types get a TSDoc summary. Facts that
  come from outside (an undocumented log format, an API field's meaning) cite their source and the
  date they were checked.
- **English** for code, comments, commit messages and error messages.

## Tests

- Unit tests sit next to the code: `merge.ts` → `merge.test.ts`. Integration tests that touch
  git, the file system or a child process live in `test/`.
- **Fixtures are synthetic.** Never paste real logs, even shortened. A test fails if a fixture
  contains something that looks like an e-mail address, a home path or an API key.
- `core/` keeps at least 90% line coverage; the whole package at least 80%.
- Each built-in source has fixtures for its documented format and for malformed input.
- A test enforces the layer import rules from ARCHITECTURE.md.

## Commits and pull requests

- [Conventional Commits](https://www.conventionalcommits.org/): `feat(sources): add gemini reader`.
- One logical change per commit. `pnpm check` passes on every commit.
- A pull request that adds a source includes its fixtures, tests and a README entry.
- Decisions that change the architecture get an ADR in `docs/adr/`.

## Security

See [SECURITY.md](SECURITY.md) for reporting vulnerabilities. Changes that touch encryption, key
handling, plugin loading or anything that leaves the machine need a second reviewer.
