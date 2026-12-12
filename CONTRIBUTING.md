# Contributing

## Setup

You need [mise](https://mise.jdx.dev). It installs the versions of Node.js and Bun from `mise.toml`, the only place where they are pinned. Bun is the package manager. Do not use `npm` or `npx`. For the git hooks you also need [qlty](https://docs.qlty.sh/cli/quickstart) and [jq](https://jqlang.org/download/).

```sh
mise install
mise run install        # bun install
mise run hooks          # install the git hooks
mise run build          # compile src/ to dist/
mise run dev -- --help  # run src/cli.ts with tsx, without a build
mise run typecheck      # type-check without emitting files
mise run lint           # ESLint
mise run format         # Prettier
mise run format:check   # Prettier, check only
mise run test           # all tests
mise run test:watch     # tests in watch mode
mise run test:coverage  # all tests with coverage
```

`mise run hooks` links the scripts of `.githooks/` into the hooks directory shared by all worktrees. Run it again in the main checkout after a hook was added. It installs one git hook:

- pre-commit: the fast checks of CI, which are `typecheck`, `lint` and `format:check` (Prettier also checks Markdown files), `qlty check --all` with the plugins of `.qlty/qlty.toml`, and the qlty smells that are new against `origin/main`. When the commit changes `.github/` or `mise.toml`, also actionlint (with shellcheck) and zizmor in the versions of `mise.toml`, like CI. Tests and coverage are not part of it; run `mise run test`.

Git runs the hooks of `<git-common-dir>/hooks` only when no `core.hooksPath` is set. If you have a global `core.hooksPath`, its hooks must call the ones in that directory, otherwise the links stay unused. Do not set a repository-local `core.hooksPath`: it switches off the global hooks. If you used the former setup (`mise run install-hooks`), run `git config --unset core.hooksPath` once.

The qlty checks can also be run by hand:

```sh
qlty check --all
qlty smells --upstream origin/main
```

## Tests

Run one test file:

```sh
mise exec -- bunx vitest run test/config.test.ts
```

The tests run on Linux and Windows in CI. Tests that need POSIX file modes, symlinks or sudo skip themselves on Windows.

Most tests run offline with mocks. `test/integration.test.ts` runs the CLI against public files on GitHub, GitLab and `raw.githubusercontent.com`, and clones a public repository with git. Its Bitbucket tests run only with `BITBUCKET_TOKEN`. The GitHub, GitLab and Bitbucket APIs have rate limits, so do not run the tests in loops.

Two kinds of tests need extra setup and skip themselves without it:

- `test/vault-integration.test.ts` needs a Vault server in `VAULT_ADDR` and a token in `VAULT_TOKEN`. It expects the secrets that the `integration-tests-vault` job of `.github/workflows/test.yml` writes into a Vault dev server in Docker.
- `test/privileged-worker.sudo-integration.test.ts` calls the real `sudo`. It needs a root-owned directory in `AVANTI_SUDO_TEST_DIR` and a log file in `AVANTI_SUDO_CALL_LOG`, which a `sudo` wrapper writes. The step "Set up sudo integration test environment" of the Test workflow shows the setup.

### Coverage

Codecov requires 100 % for the lines a pull request changes and 99 % for the whole project (`codecov.yml`). Every new or changed line needs a test. The CLI and the privileged worker run in child processes, whose coverage c8 collects separately. `mise run test:coverage` builds, runs the tests with coverage, merges both reports and fails below the project target, like the Linux test job of CI.

## CI

The Test workflow runs one run at a time: the `Queue` job (boarding-gate) makes every other run wait, because all runs share the rate limits of the GitHub, GitLab and Bitbucket APIs. Pull requests from forks skip the wait.

On pull requests, the `changes` job decides whether `test` and `integration-tests-vault` run at all. When the code or the build starts to depend on another file, add it to that filter in `.github/workflows/test.yml`, or the tests are skipped.

CodeQL (`.github/workflows/codeql.yml`) runs from the Test workflow, one analysis per language, each only when its `codeql-<language>` filter matches. The `required` job covers it: a skipped analysis passes, and an analysis fails on an open alert of severity `error` or of security severity high or above. Fix such an alert, or dismiss a false positive on GitHub with its reason (for example "used in tests"): a dismissed alert no longer blocks.

## Documentation

`README.md` describes every command, config field, source type and variable. Keep it in step with the code. Fields that the parser derives, like `target` from the map key of `files:`, are not part of the YAML schema and must not appear in the README or its examples.

## Commits

Use [conventional commits](https://www.conventionalcommits.org):

- `feat:` and `fix:` only for changes to shipped code (`src/`) that add a feature or fix broken behavior.
- `build(deps):` for updates of runtime dependencies (`dependencies` in `package.json`).
- `chore:` for everything that is not shipped: tooling, CI, config, tests and dev dependencies (`chore(deps):`).
- `docs:` for documentation.

In `package.json`, use exact versions, without `^` or `~`.

Pull requests are squash merged with their title as the commit message, so the title must be a conventional commit too. The Conventional PR Title workflow checks it.

## Releases

[release-please](https://github.com/googleapis/release-please) opens a release pull request from the commits on `main`. A workflow enables auto-merge on it every Monday. A release publishes the npm package `@udondan/avanti` with provenance.
