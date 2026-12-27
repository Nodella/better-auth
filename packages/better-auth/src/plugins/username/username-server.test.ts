import { describe, expect, it } from "vitest";
import { getTestInstance } from "../../test-utils/test-instance";
import { username } from ".";
import { USERNAME_ERROR_CODES } from "./error-codes";

describe("username server API", () => {
	it("checks, resolves, and updates usernames without request headers", async () => {
		const { auth } = await getTestInstance(
			{ plugins: [username()] },
			{ disableTestUser: true },
		);
		const first = await auth.api.signUpEmail({
			body: {
				email: "username-server-first@test.com",
				name: "Username Server First",
				password: "password123",
				username: "First_User",
			},
		});
		await auth.api.signUpEmail({
			body: {
				email: "username-server-second@test.com",
				name: "Username Server Second",
				password: "password123",
				username: "second_user",
			},
		});

		expect(
			await auth.server.username.isAvailable({ username: "FIRST_USER" }),
		).toEqual({ available: false });
		expect(
			await auth.server.username.isAvailable({ username: "available_user" }),
		).toEqual({ available: true });
		expect(
			await auth.server.username.getUser({ username: "First_User" }),
		).toMatchObject({ id: first.user.id, username: "first_user" });

		const updated = await auth.server.username.set({
			userId: first.user.id,
			username: "Renamed_User",
			displayUsername: "Renamed User",
		});
		expect(updated).toMatchObject({
			id: first.user.id,
			username: "renamed_user",
			displayUsername: "Renamed User",
		});

		await expect(
			auth.server.username.set({
				userId: first.user.id,
				username: "second_user",
			}),
		).rejects.toMatchObject({
			body: { code: USERNAME_ERROR_CODES.USERNAME_IS_ALREADY_TAKEN.code },
		});
	});

	it("does not write displayUsername when the field is disabled", async () => {
		const { auth } = await getTestInstance(
			{ plugins: [username({ displayUsername: false })] },
			{ disableTestUser: true },
		);
		const { user } = await auth.api.signUpEmail({
			body: {
				email: "no-display@test.com",
				name: "No Display",
				password: "password123",
			},
		});
		const updated = await auth.server.username.set({
			userId: user.id,
			username: "Plain_User",
			displayUsername: "Ignored",
		});
		expect(updated.username).toBe("plain_user");
		expect(updated).not.toHaveProperty("displayUsername");
	});
});
