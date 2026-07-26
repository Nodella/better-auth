# Nodella Better Auth Release

This fork publishes three version-locked packages:

- `@nodellaai/better-auth`
- `@nodellaai/better-auth-core` (installed internally as `@better-auth/core`)
- `@nodellaai/better-auth-api-key`

The core alias preserves compatibility with Better Auth's adapters while ensuring
the headless server types come from this fork.

## Local verification

```sh
bun run release:nodella:dry-run --version 1.6.23-nodella.1 \
  --registry https://npm.nodella.dev --access restricted
```

Generated package contents are written to `.nodella-release/` and do not modify
the workspace package manifests.

## Publishing

Set `NPM_CONFIG_TOKEN`, then publish all packages in dependency order:

```sh
NPM_CONFIG_TOKEN=... bun run release:nodella:publish \
  --version 1.6.23-nodella.1 \
  --registry https://npm.nodella.dev \
  --access restricted
```

GitHub Actions uses the `NPM_TOKEN` secret and optional `NPM_REGISTRY_URL`
repository variable. The release workflow is manual so pushing to `main` can
never publish by accident.

## Installing

```sh
bun add @nodellaai/better-auth
bun add @nodellaai/better-auth-api-key
```

Application imports use the Nodella package names:

```ts
import { betterAuth } from "@nodellaai/better-auth";
import { apiKey } from "@nodellaai/better-auth-api-key";
```
