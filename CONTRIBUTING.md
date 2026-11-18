# Contributing

Thanks for helping improve the Paddle Billing plugin for Better Auth. This guide covers working on the code. For what the plugin does and how to use it, see the [README](README.md).

## Prerequisites

- Node.js 22.18 or later. The published package supports Node.js 18, but the build and test tools need a newer version.
- [pnpm](https://pnpm.io/installation)
- A [Paddle sandbox](https://sandbox-login.paddle.com/) account, if you want to try a change in a real app. The tests don't need one.

## Commands

| Command           | What it does                                                      |
| ----------------- | ----------------------------------------------------------------- |
| `pnpm install`    | Install dependencies                                              |
| `pnpm build`      | Bundle `src/` into `dist/` with tsup, including type declarations |
| `pnpm typecheck`  | Type-check the source and tests without emitting files            |
| `pnpm test`       | Run the tests once                                                |
| `pnpm test:watch` | Run the tests and rerun them on save                              |

## Layout

The package has three entry points, each built from its own file in `src/`:

| Import path                  | Source               | Contains                                              |
| ---------------------------- | -------------------- | ----------------------------------------------------- |
| `@paddle/better-auth`        | `src/index.ts`       | The server plugin: routes, webhook handling, schema   |
| `@paddle/better-auth/client` | `src/client.ts`      | The Better Auth client plugin                         |
| `@paddle/better-auth/react`  | `src/react/index.ts` | The `PaddleCheckout` component and `usePaddleCheckout` |

If you add an entry point, add it to both `tsup.config.ts` and `exports` in `package.json`, or it won't be published.

## Tests

Tests live in `tests/` and run against a real Better Auth instance with an in-memory database. `tests/helpers/test-auth.ts` sets one up with the plugin installed, and `tests/helpers/mock-paddle.ts` stands in for the Paddle SDK, so no test calls Paddle. Use these helpers rather than mocking Better Auth itself, because most bugs in the plugin sit where it meets Better Auth's hooks and database.

Tests run in Node by default. A test that renders React declares `// @vitest-environment happy-dom` at the top of the file.

Webhooks are delivered at least once and can arrive out of order. For changes to webhook handling, add a test for a repeated event and for an event arriving before the one that precedes it.

## Pull requests

- Run `pnpm typecheck` and `pnpm test` before opening a pull request.
- Write commit messages and pull request titles as [Conventional Commits](https://www.conventionalcommits.org/), for example `fix: revoke access when a paused subscription is canceled`.
- Add a line to [CHANGELOG.md](CHANGELOG.md) for changes users will notice.
- Update the README in the same pull request when you change an option, route or callback.
- Don't change the published version or create tags in a pull request. Releases are made by the maintainers.

## Releasing

Maintainers release by pushing a version tag, which runs [the publish workflow](.github/workflows/publish.yml). It type-checks, tests and builds the package, then publishes it to npm.

1. Open a pull request that sets `version` in `package.json` and replaces `(unreleased)` in [CHANGELOG.md](CHANGELOG.md) with the release date. A prerelease version such as `0.2.0-rc.1` is published under npm's `next` tag, so it's only installed when asked for by version.
2. Once it's merged, tag the merge commit with the version, without a `v`, and push the tag:

   ```sh
   git switch main && git pull
   git tag 0.2.0
   git push origin 0.2.0
   ```

3. Approve the run when it waits on the `release` environment.

The workflow stops before publishing if the tag doesn't match the version in `package.json`, or points to a commit that isn't on `main`.

### One-time setup

- In the repository's **Settings > Environments**, create a `release` environment and add required reviewers. Without reviewers, a pushed tag publishes straight away.
- npm only lets you add a trusted publisher to a package that already exists, so the first release needs a token. Create a granular npm access token that can publish to the `@paddle` scope, and save it as an `NPM_TOKEN` secret on the `release` environment. Then release as above.
- After the first release, open the package's settings on npmjs.com and add a trusted publisher: GitHub Actions, organization `PaddleHQ`, repository `better-auth`, workflow `publish.yml`, environment `release`. Then delete the `NPM_TOKEN` secret and revoke the token. Later releases sign in with a short-lived GitHub token instead.

npm only attaches a [provenance statement](https://docs.npmjs.com/generating-provenance-statements) to a package published from a public repository. While this repository is private, the workflow publishes without one.

## Reporting security issues

Don't open an issue for a security vulnerability. Follow the [security policy](SECURITY.md) instead.
