import { APIError, BASE_ERROR_CODES } from "@better-auth/core/error";
import { describe, expect, it } from "vitest";
import { getTestInstance } from "../../test-utils/test-instance";
import { defaultRoles } from "./access";
import { admin } from "./admin";
import { ADMIN_ERROR_CODES } from "./error-codes";

describe("admin server API", async () => {
	it("creates, reads, lists, updates, and changes roles without request headers", async () => {
		const { auth } = await getTestInstance(
			{
				plugins: [admin({ roles: defaultRoles })],
			},
			{ disableTestUser: true },
		);

		const created = await auth.server.admin.createUser({
			email: "admin-server-user@test.com",
			name: "Admin Server User",
			password: "password123",
			role: "user",
		});
		expect(created.user).toMatchObject({
			email: "admin-server-user@test.com",
			name: "Admin Server User",
			role: "user",
		});

		const fetched = await auth.server.admin.getUser({
			userId: created.user.id,
		});
		expect(fetched.id).toBe(created.user.id);

		const listed = await auth.server.admin.listUsers({
			searchValue: "admin-server-user",
			searchField: "email",
		});
		expect(listed.users.map((user) => user.id)).toContain(created.user.id);
		expect(listed.total).toBeGreaterThanOrEqual(1);

		const updated = await auth.server.admin.updateUser({
			userId: created.user.id,
			data: {
				name: "Updated Server User",
				email: "updated-admin-server-user@test.com",
			},
		});
		expect(updated).toMatchObject({
			id: created.user.id,
			name: "Updated Server User",
			email: "updated-admin-server-user@test.com",
		});

		const role = await auth.server.admin.setRole({
			userId: created.user.id,
			role: "admin",
		});
		expect(role.user.role).toBe("admin");

		await expect(
			auth.server.admin.setRole({
				userId: created.user.id,
				role: "missing-role" as never,
			}),
		).rejects.toThrow(
			APIError.from(
				"BAD_REQUEST",
				ADMIN_ERROR_CODES.YOU_ARE_NOT_ALLOWED_TO_SET_NON_EXISTENT_VALUE,
			),
		);
	});

	it("bans, unbans, revokes sessions, sets passwords, and removes users", async () => {
		const { auth } = await getTestInstance(
			{
				plugins: [admin()],
			},
			{ disableTestUser: true },
		);

		const created = await auth.server.admin.createUser({
			email: "admin-server-lifecycle@test.com",
			name: "Admin Server Lifecycle",
		});
		await auth.server.admin.setUserPassword({
			userId: created.user.id,
			newPassword: "password123",
		});

		const signIn = await auth.api.signInEmail({
			body: {
				email: created.user.email,
				password: "password123",
			},
		});
		expect(signIn.user.id).toBe(created.user.id);

		const extraSession = await auth.server
			.getUser(created.user.id)
			.createSession();
		let sessions = await auth.server.admin.listUserSessions({
			userId: created.user.id,
		});
		expect(sessions.sessions.map((session) => session.token)).toContain(
			extraSession.token,
		);

		await auth.server.admin.revokeUserSession({
			sessionToken: extraSession.token,
		});
		sessions = await auth.server.admin.listUserSessions({
			userId: created.user.id,
		});
		expect(sessions.sessions.map((session) => session.token)).not.toContain(
			extraSession.token,
		);

		await auth.server.getUser(created.user.id).createSession();
		const banned = await auth.server.admin.banUser({
			userId: created.user.id,
			banReason: "server test",
			banExpiresIn: 60,
		});
		expect(banned.user).toMatchObject({
			id: created.user.id,
			banned: true,
			banReason: "server test",
		});
		expect(
			(await auth.server.admin.listUserSessions({ userId: created.user.id }))
				.sessions,
		).toHaveLength(0);

		const unbanned = await auth.server.admin.unbanUser({
			userId: created.user.id,
		});
		expect(unbanned.user).toMatchObject({
			id: created.user.id,
			banned: false,
			banReason: null,
			banExpires: null,
		});

		const session = await auth.server.getUser(created.user.id).createSession();
		await auth.server.admin.revokeUserSessions({ userId: created.user.id });
		expect(await auth.server.session(session.token).get()).toBeNull();

		await auth.server.admin.removeUser({ userId: created.user.id });
		await expect(
			auth.server.admin.getUser({ userId: created.user.id }),
		).rejects.toThrow(
			APIError.from("NOT_FOUND", BASE_ERROR_CODES.USER_NOT_FOUND),
		);
	});

	it("clears an earlier expiration when a permanent ban follows a temporary one", async () => {
		const { auth } = await getTestInstance(
			{ plugins: [admin()] },
			{ disableTestUser: true },
		);
		const { user } = await auth.server.admin.createUser({
			email: "banned@test.com",
			name: "Banned",
		});
		const temporary = await auth.server.admin.banUser({
			userId: user.id,
			banExpiresIn: 60,
		});
		expect(temporary.user.banExpires).toBeInstanceOf(Date);
		const permanent = await auth.server.admin.banUser({ userId: user.id });
		expect(permanent.user.banExpires ?? null).toBeNull();
	});

	it("rejects changing a user's id and overlong passwords", async () => {
		const { auth } = await getTestInstance(
			{ plugins: [admin()] },
			{ disableTestUser: true },
		);
		const { user } = await auth.server.admin.createUser({
			email: "stable-id@test.com",
			name: "Stable",
		});
		await expect(
			auth.server.admin.updateUser({ userId: user.id, data: { id: "other" } }),
		).rejects.toMatchObject({ body: { code: "USER_ID_CANNOT_BE_UPDATED" } });
		await expect(
			auth.server.admin.createUser({
				email: "long-password@test.com",
				name: "Long",
				password: "x".repeat(200),
			}),
		).rejects.toMatchObject({ body: { code: "PASSWORD_TOO_LONG" } });
	});

	it("leaves no user behind when hashing the password fails", async () => {
		const { auth } = await getTestInstance(
			{
				plugins: [admin()],
				emailAndPassword: {
					enabled: true,
					password: {
						hash: async () => {
							throw new Error("hasher unavailable");
						},
						verify: async () => false,
					},
				},
			},
			{ disableTestUser: true },
		);
		await expect(
			auth.server.admin.createUser({
				email: "orphan@test.com",
				name: "Orphan",
				password: "password123",
			}),
		).rejects.toThrow("hasher unavailable");
		const { total } = await auth.server.admin.listUsers();
		expect(total).toBe(0);
	});

	it("reports an error when a hook vetoes removing the user", async () => {
		const { auth } = await getTestInstance(
			{
				plugins: [admin()],
				databaseHooks: { user: { delete: { before: async () => false } } },
			},
			{ disableTestUser: true },
		);
		const { user } = await auth.server.admin.createUser({
			email: "kept@test.com",
			name: "Kept",
		});
		await auth.server.user(user.id).createSession();
		await expect(
			auth.server.admin.removeUser({ userId: user.id }),
		).rejects.toMatchObject({ body: { code: "FAILED_TO_DELETE_USER" } });
		await expect(auth.server.user(user.id).delete()).rejects.toMatchObject({
			body: { code: "FAILED_TO_DELETE_USER" },
		});
		const { sessions } = await auth.server.admin.listUserSessions({
			userId: user.id,
		});
		expect(sessions).toHaveLength(1);
	});
});
