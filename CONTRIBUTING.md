# Contributing

Thanks for helping! Bug reports, ideas and pull requests are all welcome.

## Set up

You need Node.js 24 (see `.nvmrc`) and pnpm, which Corepack provides:

```bash
corepack enable
pnpm install
pnpm test
```

To try your change with real radiators, build and link the plugin into a local Homebridge:

```bash
pnpm build
homebridge -D -P .
```

## Before you open a pull request

```bash
pnpm format && pnpm lint && pnpm typecheck && pnpm test && pnpm smoke
```

- Add a test for every behaviour you change. A fix comes with a test that fails without it.
- Keep `src/domain/` free of Homebridge imports.
- Never log credentials or tokens.
- Do not change `accessoryUuidSeed` or the frost switch subtype: users would lose their rooms and scenes.

## Commits

Commits follow [Conventional Commits](https://www.conventionalcommits.org) (`feat:`, `fix:`, `docs:`, `refactor:`, `test:`, `chore:`, `ci:`). Releases and the changelog are generated from them, so the type matters: `feat` makes a minor release, `fix` a patch.

## Testing against the real cloud

The tests never touch the real Heatzy cloud. If you find a module that behaves differently from `test/fake-heatzy-cloud.ts`, please open an issue with the module type (from the Heatzy app) and what you observed.

## Releasing

Maintainers only. From an up-to-date `main` with a green CI:

```bash
npm version minor -m "chore: release %s"   # or patch / major
git push --follow-tags
```

The tag starts `.github/workflows/release.yml`: it runs every check again, publishes to npm through [trusted publishing](https://docs.npmjs.com/trusted-publishers) (no stored token, with provenance), and creates the GitHub release with notes generated from the merged pull requests.
