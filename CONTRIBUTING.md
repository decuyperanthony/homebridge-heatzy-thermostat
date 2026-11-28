# Contributing

Thanks for helping! Bug reports, ideas and pull requests are all welcome.

## Set up

You need Node.js 24 (see `.nvmrc`) and pnpm, which Corepack provides:

```bash
corepack enable
pnpm install
pnpm test
```

To try your change with real radiators, run it in a separate Homebridge, so your usual one (its port, pairing and accessory cache) stays untouched:

```bash
pnpm build
mkdir -p .homebridge-dev   # put a config.json with your Heatzy platform and another bridge port in it
pnpm exec homebridge -D -U ./.homebridge-dev -P . --strict-plugin-resolution
```

`.homebridge-dev/` is git-ignored: it holds your Heatzy password.

## Before you open a pull request

```bash
pnpm format && pnpm lint && pnpm typecheck && pnpm test && pnpm smoke
```

- Add a test for every behaviour you change. A fix comes with a test that fails without it.
- Keep `src/domain/` free of Homebridge imports.
- Never log credentials or tokens.
- Do not change `accessoryUuidSeed` or the frost switch subtype: users would lose their rooms and scenes.

## Commits

Commits follow [Conventional Commits](https://www.conventionalcommits.org) (`feat:`, `fix:`, `docs:`, `refactor:`, `test:`, `chore:`, `ci:`). Pull requests get a label (`enhancement`, `bug`…): the release notes are grouped by label.

## Testing against the real cloud

The tests never touch the real Heatzy cloud. If you find a module that behaves differently from `test/fake-heatzy-cloud.ts`, please open an issue with the module type (from the Heatzy app) and what you observed.

## Releasing

Maintainers only. From an up-to-date `main` with a green CI:

```bash
npm version minor -m "chore: release %s"   # or patch / major
git push --follow-tags
```

The tag starts `.github/workflows/release.yml`: it checks that the tag matches `package.json` and sits on `main`, runs every check again, publishes to npm through [trusted publishing](https://docs.npmjs.com/trusted-publishers) (no stored token, with provenance), and creates the GitHub release with notes generated from the merged pull requests (see `.github/release.yml`). There is no CHANGELOG file: the GitHub releases are the changelog.
