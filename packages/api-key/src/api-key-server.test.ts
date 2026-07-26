import type { MemoryDB } from "better-auth/adapters/memory";
import { memoryAdapter } from "better-auth/adapters/memory";
import { betterAuth } from "better-auth/minimal";
import { getTestInstance } from "better-auth/test";
import { describe, expect, expectTypeOf, it, vi } from "vitest";
import { apiKey } from ".";

describe("api-key server API", () => {
	it("infers the namespace only when the plugin is configured", () => {
		const withPlugin = betterAuth({ plugins: [apiKey()] });
		expectTypeOf(withPlugin.server.apiKey.create).toBeFunction();

		const withoutPlugin = betterAuth({});
		// @ts-expect-error The API-key namespace is plugin-owned.
		withoutPlugin.server.apiKey;
	});

	it("shares CRUD and verification across auth instances", async () => {
		const database: MemoryDB = {
			user: [],
			account: [],
			session: [],
			verification: [],
			apikey: [],
		};
		const adapter = memoryAdapter(database);
		const first = await getTestInstance(
			{
				database: adapter,
				plugins: [apiKey({ enableMetadata: true })],
			},
			{ disableTestUser: true },
		);
		const second = await getTestInstance(
			{
				database: adapter,
				plugins: [apiKey({ enableMetadata: true })],
			},
			{ disableTestUser: true },
		);

		const created = await first.auth.server.apiKey.create({
			referenceId: "worker-user",
			name: "first key",
			metadata: { environment: "test" },
			rateLimitEnabled: false,
			permissions: { files: ["read"] },
		});
		expect(created.key).toBeTypeOf("string");
		expect(created.permissions).toEqual({ files: ["read"] });

		const fromSecondInstance = await second.auth.server.apiKey.get({
			id: created.id,
		});
		expect(fromSecondInstance).toMatchObject({
			id: created.id,
			referenceId: "worker-user",
			name: "first key",
			metadata: { environment: "test" },
		});
		expect(fromSecondInstance).not.toHaveProperty("key");

		const listed = await second.auth.server.apiKey.list({
			referenceId: "worker-user",
		});
		expect(listed.total).toBe(1);
		expect(listed.apiKeys[0]?.id).toBe(created.id);

		const updated = await second.auth.server.apiKey.update({
			id: created.id,
			name: "renamed key",
		});
		expect(updated.name).toBe("renamed key");

		const verified = await first.auth.server.apiKey.verify({
			key: created.key,
			permissions: { files: ["read"] },
		});
		expect(verified.valid).toBe(true);
		expect(verified.key?.id).toBe(created.id);

		await second.auth.server.apiKey.delete({ id: created.id });
		await expect(
			first.auth.server.apiKey.get({ id: created.id }),
		).rejects.toMatchObject({ status: "NOT_FOUND" });
	});

	it("uses only request-independent server callbacks", async () => {
		const requestPermissions = vi.fn(() => ({ files: ["request"] }));
		const requestValidator = vi.fn(() => false);
		const serverPermissions = vi.fn(() => ({ files: ["server"] }));
		const serverValidator = vi.fn(() => true);
		const { auth } = await getTestInstance(
			{
				plugins: [
					apiKey({
						permissions: { defaultPermissions: requestPermissions },
						customAPIKeyValidator: requestValidator,
						server: {
							defaultPermissions: serverPermissions,
							customAPIKeyValidator: serverValidator,
						},
					}),
				],
			},
			{ disableTestUser: true },
		);

		const created = await auth.server.apiKey.create({
			referenceId: "headless-user",
			rateLimitEnabled: false,
		});
		expect(created.permissions).toEqual({ files: ["server"] });
		expect(serverPermissions).toHaveBeenCalledOnce();
		expect(requestPermissions).not.toHaveBeenCalled();

		const verified = await auth.server.apiKey.verify({ key: created.key });
		expect(verified.valid).toBe(true);
		expect(serverValidator).toHaveBeenCalledOnce();
		expect(requestValidator).not.toHaveBeenCalled();
	});

	it("fails closed when only request-scoped callbacks are configured", async () => {
		const { auth } = await getTestInstance(
			{
				plugins: [
					apiKey({
						permissions: {
							defaultPermissions: () => ({ files: ["request"] }),
						},
						customAPIKeyValidator: () => true,
					}),
				],
			},
			{ disableTestUser: true },
		);

		await expect(
			auth.server.apiKey.create({ referenceId: "headless-user" }),
		).rejects.toThrow("server.defaultPermissions");

		const created = await auth.server.apiKey.create({
			referenceId: "headless-user",
			permissions: { files: ["read"] },
		});
		await expect(
			auth.server.apiKey.verify({ key: created.key }),
		).rejects.toThrow("server.customAPIKeyValidator");
	});
});
