import type { AuthContext } from "@better-auth/core";
import { getCurrentAdapter } from "@better-auth/core/context";
import type { User } from "@better-auth/core/db";
import { APIError, BASE_ERROR_CODES } from "@better-auth/core/error";
import type { UsernameOptions } from ".";
import { USERNAME_ERROR_CODES as ERROR_CODES } from "./error-codes";

export type UserWithUsername = User & {
	username?: string | null | undefined;
	displayUsername?: string | null | undefined;
};

export function createUsernameOperations(
	options?: UsernameOptions | undefined,
) {
	const normalizeUsername = (username: string) => {
		if (options?.usernameNormalization === false) return username;
		return options?.usernameNormalization
			? options.usernameNormalization(username)
			: username.toLowerCase();
	};

	const normalizeDisplayUsername = (displayUsername: string) => {
		return options?.displayUsernameNormalization
			? options.displayUsernameNormalization(displayUsername)
			: displayUsername;
	};

	const includeDisplayUsername = options?.displayUsername !== false;
	const minUsernameLength = options?.minUsernameLength || 3;
	const maxUsernameLength = options?.maxUsernameLength || 30;
	const usernameValidator =
		options?.usernameValidator ||
		((username: string) => /^[a-zA-Z0-9_.]+$/.test(username));

	const getUsernameToValidate = (username: string) =>
		options?.validationOrder?.username === "post-normalization"
			? normalizeUsername(username)
			: username;

	const validateUsernameValue = async (username: string) => {
		const usernameToValidate = getUsernameToValidate(username);
		if (usernameToValidate.length < minUsernameLength) {
			return ERROR_CODES.USERNAME_TOO_SHORT;
		}
		if (usernameToValidate.length > maxUsernameLength) {
			return ERROR_CODES.USERNAME_TOO_LONG;
		}
		return (await usernameValidator(usernameToValidate))
			? null
			: ERROR_CODES.INVALID_USERNAME;
	};

	const validateDisplayUsername = async (
		displayUsername: string | null | undefined,
	) => {
		if (!displayUsername || !options?.displayUsernameValidator) return;
		const displayUsernameToValidate =
			options.validationOrder?.displayUsername === "post-normalization"
				? normalizeDisplayUsername(displayUsername)
				: displayUsername;
		if (!(await options.displayUsernameValidator(displayUsernameToValidate))) {
			throw APIError.from("BAD_REQUEST", ERROR_CODES.INVALID_DISPLAY_USERNAME);
		}
	};

	const validateUsername = async (
		ctx: AuthContext,
		username: string,
		displayUsername?: string | null | undefined,
		currentUserId?: string | null | undefined,
	) => {
		const validationError = await validateUsernameValue(username);
		if (validationError) {
			throw APIError.from("BAD_REQUEST", validationError);
		}
		const normalizedUsername = normalizeUsername(username);
		// Reuse an open transaction: a second connection would deadlock on it.
		const adapter = await getCurrentAdapter(ctx.adapter);
		const existingUser = await adapter.findOne<User>({
			model: "user",
			where: [{ field: "username", value: normalizedUsername }],
		});
		if (existingUser && existingUser.id !== currentUserId) {
			throw APIError.from("BAD_REQUEST", ERROR_CODES.USERNAME_IS_ALREADY_TAKEN);
		}
		await validateDisplayUsername(displayUsername);
		return { normalizedUsername, existingUser };
	};

	return {
		normalizeUsername,
		normalizeDisplayUsername,
		validateUsernameValue,
		validateDisplayUsername,
		validateUsername,
		isAvailable: async (ctx: AuthContext, username: string) => {
			const validationError = await validateUsernameValue(username);
			if (validationError) {
				throw APIError.from("UNPROCESSABLE_ENTITY", validationError);
			}
			const user = await ctx.adapter.findOne<User>({
				model: "user",
				where: [{ field: "username", value: normalizeUsername(username) }],
			});
			return { available: !user };
		},
		getUser: async (ctx: AuthContext, username: string) => {
			const validationError = await validateUsernameValue(username);
			if (validationError) {
				throw APIError.from("BAD_REQUEST", validationError);
			}
			return await ctx.adapter.findOne<UserWithUsername>({
				model: "user",
				where: [{ field: "username", value: normalizeUsername(username) }],
			});
		},
		set: async (
			ctx: AuthContext,
			input: {
				userId: string;
				username: string;
				displayUsername?: string | null | undefined;
			},
		) => {
			const user = (await ctx.internalAdapter.findUserById(
				input.userId,
			)) as UserWithUsername | null;
			if (!user) {
				throw APIError.from("NOT_FOUND", BASE_ERROR_CODES.USER_NOT_FOUND);
			}
			const { normalizedUsername } = await validateUsername(
				ctx,
				input.username,
				input.displayUsername,
				input.userId,
			);
			const usernameChanged = user.username !== normalizedUsername;
			const update = {
				...(usernameChanged ? { username: normalizedUsername } : {}),
				...(!includeDisplayUsername
					? {}
					: input.displayUsername !== undefined
						? {
								displayUsername:
									input.displayUsername === null
										? null
										: normalizeDisplayUsername(input.displayUsername),
							}
						: usernameChanged && !user.displayUsername
							? { displayUsername: input.username }
							: {}),
			};
			if (Object.keys(update).length === 0) return user;
			return (await ctx.internalAdapter.updateUser(
				input.userId,
				update,
			)) as UserWithUsername;
		},
	};
}
