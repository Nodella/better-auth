# Nodella Better Auth Release

This fork publishes three version-locked packages to the public `nodella`
organization on [npmjs.com](https://www.npmjs.com/org/nodella):

- `@nodella/better-auth`
- `@nodella/better-auth-core` (installed internally as `@better-auth/core`)
- `@nodella/better-auth-api-key`

The core alias preserves compatibility with Better Auth's adapters while ensuring
the headless server types come from this fork.

Earlier releases used the `@nodellaai` scope on a private registry. Moving to the
new packages means changing the package name in `package.json` and in imports.

## Versions

A release uses the upstream version with a two-digit Nodella release number
appended to the patch:

| Upstream | First release | Second release |
| -------- | ------------- | -------------- |
| 1.7.32   | 1.7.3201      | 1.7.3202       |
| 1.7.33   | 1.7.3301      | 1.7.3302       |

Do not use a suffix such as `1.7.32-nodella.1`. Better Auth's adapters require
`@better-auth/core@^1.7.32`, and a prerelease version does not satisfy that range:
Bun installs a second copy of core, and npm warns or fails. The release script
rejects such versions.

## Local verification

```sh
bun run release:nodella:dry-run
```

Generated package contents are written to `.nodella-release/` and do not modify
the workspace package manifests.

## Publishing

Run the **Publish Nodella Packages** workflow. It uses the `NPM_TOKEN` secret,
which must be an npmjs.com token allowed to publish to the `nodella`
organization. The workflow is manual and defaults to a dry run, so pushing to
`main` can never publish by accident.

To publish from a local machine instead, set `NPM_CONFIG_TOKEN` and pass the exact
version:

```sh
bun run release:nodella:publish --version 1.7.3201
```

A published version is permanent: npm restricts unpublishing and never allows a
version number to be reused.

## Installing

See [NODELLA_README.md](./NODELLA_README.md), which is also the README of the
published packages.
