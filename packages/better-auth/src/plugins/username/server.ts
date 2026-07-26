import type { AuthContext } from "@better-auth/core";
import { parseUserOutput } from "../../db";
import type { UsernameOptions } from ".";
import type { UserWithUsername } from "./operations";
import { createUsernameOperations } from "./operations";

type ServerRun = <Result>(
	operation: (ctx: AuthContext) => Result | Promise<Result>,
) => Promise<Result>;

export type UsernameServerAPI = {
	isAvailable: (input: { username: string }) => Promise<{ available: boolean }>;
	getUser: (input: { username: string }) => Promise<UserWithUsername | null>;
	set: (input: {
		userId: string;
		username: string;
		displayUsername?: string | null | undefined;
	}) => Promise<UserWithUsername>;
};

export function createUsernameServerAPI(
	options: UsernameOptions | undefined,
	run: ServerRun,
): UsernameServerAPI {
	const operations = createUsernameOperations(options);
	return {
		isAvailable: async ({ username }) => {
			return await run((ctx) => operations.isAvailable(ctx, username));
		},
		getUser: async ({ username }) => {
			return await run(async (ctx) => {
				const user = await operations.getUser(ctx, username);
				return user
					? (parseUserOutput(ctx.options, user) as UserWithUsername)
					: null;
			});
		},
		set: async (input) => {
			return await run(async (ctx) => {
				const user = await operations.set(ctx, input);
				return parseUserOutput(ctx.options, user) as UserWithUsername;
			});
		},
	};
}
