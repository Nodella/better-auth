# Better Auth, Nodella fork

An independent fork of [Better Auth](https://github.com/better-auth/better-auth),
maintained by [Nodella](https://github.com/Nodella/better-auth). It is not published
by the Better Auth team. If you don't need the additions below, use the official
[`better-auth`](https://www.npmjs.com/package/better-auth) package.

## What it adds

`auth.server` is a typed API for trusted server code. It works without a request,
headers, cookies, or a signed-in user:

```ts
import { betterAuth } from "@nodella/better-auth";
import { admin, organization } from "@nodella/better-auth/plugins";

const auth = betterAuth({
	// ...your database and options
	plugins: [admin(), organization()],
});

const { user } = await auth.server.admin.createUser({
	email: "ada@example.com",
	name: "Ada",
	password: "a-long-password",
});

await auth.server.organization.createOrganization({
	userId: user.id,
	name: "Example",
	slug: "example",
});
```

`auth.server` does not check permissions. Never expose it directly to clients.
The regular HTTP endpoints and `auth.api` keep working as they do upstream.

## Install

```sh
npm install @nodella/better-auth
npm install @nodella/better-auth-api-key # optional API key plugin
```

Import from `@nodella/better-auth` wherever the Better Auth documentation says
`better-auth`. `@nodella/better-auth-core` is installed for you.

## Versions

Version `1.7.3201` is the first Nodella release based on Better Auth `1.7.32`. See the
[Better Auth documentation](https://www.better-auth.com/docs) for everything not
covered here.

## License

MIT, the same as Better Auth. See `LICENSE.md`.
