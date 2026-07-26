import type { AuthContext } from "@better-auth/core";
import type {
	ApiKeyCreateInput,
	ApiKeyListInput,
	ApiKeyOperations,
	ApiKeyUpdateInput,
} from "./operations";

type ServerRun = <Result>(
	operation: (ctx: AuthContext) => Result | Promise<Result>,
) => Promise<Result>;

export function createApiKeyServerAPI(
	operations: ApiKeyOperations,
	run: ServerRun,
) {
	return {
		create: async (input: ApiKeyCreateInput) => {
			return await run(async (context) => {
				return await operations.create(
					{ context },
					input,
					async (referenceId, configuration) => {
						const defaults = configuration.server?.defaultPermissions;
						if (typeof defaults === "function") {
							return await defaults(referenceId, context);
						}
						return defaults;
					},
				);
			});
		},
		get: async (input: { id: string; configId?: string | undefined }) => {
			return await run((context) => operations.get({ context }, input));
		},
		list: async (input: ApiKeyListInput) => {
			return await run((context) => operations.list({ context }, input));
		},
		update: async (input: ApiKeyUpdateInput) => {
			return await run((context) => operations.update({ context }, input));
		},
		delete: async (input: { id: string; configId?: string | undefined }) => {
			return await run((context) => operations.delete({ context }, input));
		},
		verify: async (input: {
			key: string;
			configId?: string | undefined;
			permissions?: Record<string, string[]> | undefined;
		}) => {
			return await run((context) => operations.verify({ context }, input));
		},
		deleteExpired: async () => {
			return await run((context) => operations.deleteExpired(context, true));
		},
	};
}

export type ApiKeyServerAPI = ReturnType<typeof createApiKeyServerAPI>;
