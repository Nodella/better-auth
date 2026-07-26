import type { AuthContext, Awaitable } from "@better-auth/core";
import { APIError } from "@better-auth/core/error";
import { generateId } from "@better-auth/core/utils/id";
import { safeJSONParse } from "@better-auth/core/utils/json";
import { BetterAuthError } from "better-auth";
import type { Statements } from "better-auth/plugins/access";
import type { ApiKeyOperationContext } from "./adapter";
import {
	batchMigrateLegacyMetadata,
	deleteApiKey as deleteApiKeyFromStorage,
	getApiKeyById,
	listApiKeys as listApiKeysFromStorage,
	migrateDoubleStringifiedMetadata,
	parseDoubleStringifiedMetadata,
	setApiKey,
} from "./adapter";
import type { PredefinedApiKeyOptions } from "./configuration";
import {
	configIdMatches,
	isDefaultConfigId,
	resolveConfiguration,
} from "./configuration";
import { API_KEY_ERROR_CODES as ERROR_CODES } from "./error-codes";
import { validateApiKey } from "./routes/verify-api-key";
import type { ApiKey } from "./types";
import { getDate, isAPIError } from "./utils";

const API_KEY_TABLE_NAME = "apikey";
const CLEANUP_INTERVAL_MS = 10_000;

type Permissions = Record<string, string[]>;

export type ApiKeyCreateInput = {
	referenceId: string;
	configId?: string | undefined;
	name?: string | undefined;
	expiresIn?: number | null | undefined;
	prefix?: string | undefined;
	remaining?: number | null | undefined;
	metadata?: unknown;
	refillAmount?: number | undefined;
	refillInterval?: number | undefined;
	rateLimitTimeWindow?: number | undefined;
	rateLimitMax?: number | undefined;
	rateLimitEnabled?: boolean | undefined;
	permissions?: Permissions | undefined;
};

export type ApiKeyUpdateInput = {
	id: string;
	configId?: string | undefined;
	name?: string | undefined;
	enabled?: boolean | undefined;
	remaining?: number | undefined;
	refillAmount?: number | undefined;
	refillInterval?: number | undefined;
	metadata?: unknown;
	expiresIn?: number | null | undefined;
	rateLimitEnabled?: boolean | undefined;
	rateLimitTimeWindow?: number | undefined;
	rateLimitMax?: number | undefined;
	permissions?: Permissions | null | undefined;
};

export type ApiKeyListInput = {
	referenceId: string;
	referenceType?: "user" | "organization" | undefined;
	configId?: string | undefined;
	limit?: number | undefined;
	offset?: number | undefined;
	sortBy?: string | undefined;
	sortDirection?: "asc" | "desc" | undefined;
};

export type ApiKeyAuthorization = (
	apiKey: ApiKey,
	configuration: PredefinedApiKeyOptions,
) => Awaitable<void>;

export type ApiKeyDefaultPermissionsResolver = (
	referenceId: string,
	configuration: PredefinedApiKeyOptions,
) => Awaitable<Statements | undefined>;

export type ApiKeyValidator = (options: {
	key: string;
	configuration: PredefinedApiKeyOptions;
}) => Awaitable<boolean>;

export type ApiKeyOperations = ReturnType<typeof createApiKeyOperations>;

function getErrorMessage(error: unknown): string | undefined {
	return error instanceof Error ? error.message : undefined;
}

function assertFiniteNumbers(values: (number | null | undefined)[]): void {
	if (
		values.some(
			(value) =>
				value !== null && value !== undefined && !Number.isFinite(value),
		)
	) {
		throw APIError.from("BAD_REQUEST", ERROR_CODES.INVALID_NUMERIC_VALUE);
	}
}

function getStorageIdentifier(config: PredefinedApiKeyOptions): string {
	if (config.storage === "database") return "database";
	if (config.customStorage) return `custom:${config.configId ?? "default"}`;
	return config.fallbackToDatabase
		? "secondary-storage-with-fallback"
		: "secondary-storage";
}

function parsePermissions(
	permissions: ApiKey["permissions"],
): Permissions | null {
	return permissions ? safeJSONParse<Permissions>(permissions) : null;
}

function withoutSecret(apiKey: ApiKey, metadata: ApiKey["metadata"]) {
	const { key: _key, ...value } = apiKey;
	return {
		...value,
		metadata,
		permissions: parsePermissions(value.permissions),
	};
}

export function createApiKeyOperations({
	configurations,
	defaultKeyGenerator,
	keyHasher,
}: {
	configurations: PredefinedApiKeyOptions[];
	defaultKeyGenerator: (options: {
		length: number;
		prefix: string | undefined;
	}) => Awaitable<string>;
	keyHasher: (key: string) => Awaitable<string>;
}) {
	let lastCleanupAt: number | undefined;

	const deleteExpired = async (
		ctx: AuthContext,
		force = false,
	): Promise<void> => {
		const now = Date.now();
		if (
			!force &&
			lastCleanupAt !== undefined &&
			now - lastCleanupAt < CLEANUP_INTERVAL_MS
		) {
			return;
		}
		lastCleanupAt = now;
		await ctx.adapter
			.deleteMany({
				model: API_KEY_TABLE_NAME,
				where: [
					{
						field: "expiresAt" satisfies keyof ApiKey,
						operator: "lt",
						value: new Date(),
					},
					{
						field: "expiresAt",
						operator: "ne",
						value: null,
					},
				],
			})
			.catch((error) => {
				ctx.logger.error("Failed to delete expired API keys:", error);
			});
	};

	const findById = async (
		ctx: ApiKeyOperationContext,
		input: { id: string; configId?: string | undefined },
	) => {
		const lookupConfiguration = resolveConfiguration(
			ctx.context,
			configurations,
			input.configId,
		);
		const apiKey = await getApiKeyById(ctx, input.id, lookupConfiguration);
		if (
			!apiKey ||
			!configIdMatches(apiKey.configId, lookupConfiguration.configId)
		) {
			throw APIError.from("NOT_FOUND", ERROR_CODES.KEY_NOT_FOUND);
		}
		const configuration = resolveConfiguration(
			ctx.context,
			configurations,
			apiKey.configId,
		);
		return { apiKey, configuration };
	};

	return {
		configurations,
		deleteExpired,
		async create(
			ctx: ApiKeyOperationContext,
			input: ApiKeyCreateInput,
			resolveDefaultPermissions?: ApiKeyDefaultPermissionsResolver,
		) {
			const configuration = resolveConfiguration(
				ctx.context,
				configurations,
				input.configId,
			);
			const {
				name,
				expiresIn = null,
				prefix,
				remaining = null,
				metadata,
				refillAmount,
				refillInterval,
				permissions,
				rateLimitMax,
				rateLimitTimeWindow,
				rateLimitEnabled,
			} = input;
			assertFiniteNumbers([
				expiresIn,
				remaining,
				refillAmount,
				refillInterval,
				rateLimitMax,
				rateLimitTimeWindow,
			]);
			if (expiresIn !== null && expiresIn < 1) {
				throw APIError.from("BAD_REQUEST", ERROR_CODES.EXPIRES_IN_IS_TOO_SMALL);
			}
			if (remaining !== null && remaining < 0) {
				throw APIError.from("BAD_REQUEST", ERROR_CODES.INVALID_REMAINING);
			}
			if (refillAmount !== undefined && refillAmount < 1) {
				throw APIError.from("BAD_REQUEST", ERROR_CODES.INVALID_NUMERIC_VALUE);
			}

			if (metadata) {
				if (!configuration.enableMetadata) {
					throw APIError.from("BAD_REQUEST", ERROR_CODES.METADATA_DISABLED);
				}
				if (typeof metadata !== "object") {
					throw APIError.from("BAD_REQUEST", ERROR_CODES.INVALID_METADATA_TYPE);
				}
			}
			if (refillAmount && !refillInterval) {
				throw APIError.from(
					"BAD_REQUEST",
					ERROR_CODES.REFILL_AMOUNT_AND_INTERVAL_REQUIRED,
				);
			}
			if (refillInterval && !refillAmount) {
				throw APIError.from(
					"BAD_REQUEST",
					ERROR_CODES.REFILL_INTERVAL_AND_AMOUNT_REQUIRED,
				);
			}
			if (expiresIn) {
				if (configuration.keyExpiration.disableCustomExpiresTime) {
					throw APIError.from(
						"BAD_REQUEST",
						ERROR_CODES.KEY_DISABLED_EXPIRATION,
					);
				}
				const days = expiresIn / (60 * 60 * 24);
				if (days < configuration.keyExpiration.minExpiresIn) {
					throw APIError.from(
						"BAD_REQUEST",
						ERROR_CODES.EXPIRES_IN_IS_TOO_SMALL,
					);
				}
				if (days > configuration.keyExpiration.maxExpiresIn) {
					throw APIError.from(
						"BAD_REQUEST",
						ERROR_CODES.EXPIRES_IN_IS_TOO_LARGE,
					);
				}
			}
			if (prefix) {
				if (!/^[a-zA-Z0-9_-]+$/.test(prefix)) {
					throw APIError.from("BAD_REQUEST", ERROR_CODES.INVALID_PREFIX_FORMAT);
				}
				if (
					prefix.length < configuration.minimumPrefixLength ||
					prefix.length > configuration.maximumPrefixLength
				) {
					throw APIError.from("BAD_REQUEST", ERROR_CODES.INVALID_PREFIX_LENGTH);
				}
			}
			if (name) {
				if (
					name.length < configuration.minimumNameLength ||
					name.length > configuration.maximumNameLength
				) {
					throw APIError.from("BAD_REQUEST", ERROR_CODES.INVALID_NAME_LENGTH);
				}
			} else if (configuration.requireName) {
				throw APIError.from("BAD_REQUEST", ERROR_CODES.NAME_REQUIRED);
			}

			void deleteExpired(ctx.context);

			const rawKey = await (
				configuration.customKeyGenerator ?? defaultKeyGenerator
			)({
				length: configuration.defaultKeyLength,
				prefix: prefix || configuration.defaultPrefix,
			});
			const storedKey = configuration.disableKeyHashing
				? rawKey
				: await keyHasher(rawKey);
			const defaultPermissions = configuration.permissions?.defaultPermissions;
			let resolvedDefaultPermissions = permissions
				? undefined
				: await resolveDefaultPermissions?.(input.referenceId, configuration);
			if (!permissions && resolvedDefaultPermissions === undefined) {
				if (typeof defaultPermissions === "function") {
					throw new BetterAuthError(
						"This API key configuration uses request-scoped default permissions. Configure `server.defaultPermissions` before creating keys through `auth.server.apiKey`.",
					);
				}
				resolvedDefaultPermissions = defaultPermissions;
			}
			const serializedPermissions = permissions
				? JSON.stringify(permissions)
				: resolvedDefaultPermissions
					? JSON.stringify(resolvedDefaultPermissions)
					: undefined;
			const now = new Date();
			const data: Omit<ApiKey, "id"> = {
				configId: configuration.configId ?? "default",
				createdAt: now,
				updatedAt: now,
				name: name ?? null,
				prefix: prefix ?? configuration.defaultPrefix ?? null,
				start: configuration.startingCharactersConfig.shouldStore
					? rawKey.substring(
							0,
							configuration.startingCharactersConfig.charactersLength,
						)
					: null,
				key: storedKey,
				enabled: true,
				expiresAt: expiresIn
					? getDate(expiresIn, "sec")
					: configuration.keyExpiration.defaultExpiresIn
						? getDate(configuration.keyExpiration.defaultExpiresIn, "sec")
						: null,
				referenceId: input.referenceId,
				lastRefillAt: null,
				lastRequest: null,
				metadata: metadata ? (metadata as ApiKey["metadata"]) : null,
				rateLimitMax:
					rateLimitMax ?? configuration.rateLimit.maxRequests ?? null,
				rateLimitTimeWindow:
					rateLimitTimeWindow ?? configuration.rateLimit.timeWindow ?? null,
				remaining:
					remaining === null ? null : (remaining ?? refillAmount ?? null),
				refillAmount: refillAmount ?? null,
				refillInterval: refillInterval ?? null,
				rateLimitEnabled:
					rateLimitEnabled ?? configuration.rateLimit.enabled ?? true,
				requestCount: 0,
				// @ts-expect-error Permissions are serialized by the API-key schema.
				permissions: serializedPermissions,
			};

			let apiKey: ApiKey;
			if (
				configuration.storage === "secondary-storage" &&
				configuration.fallbackToDatabase
			) {
				apiKey = await ctx.context.adapter.create<Omit<ApiKey, "id">, ApiKey>({
					model: API_KEY_TABLE_NAME,
					data,
				});
				await setApiKey(ctx, apiKey, configuration);
			} else if (configuration.storage === "secondary-storage") {
				apiKey = {
					...data,
					id:
						ctx.context.generateId({ model: API_KEY_TABLE_NAME }) ||
						generateId(),
				};
				await setApiKey(ctx, apiKey, configuration);
			} else {
				apiKey = await ctx.context.adapter.create<Omit<ApiKey, "id">, ApiKey>({
					model: API_KEY_TABLE_NAME,
					data,
				});
			}

			return {
				...withoutSecret(apiKey, (metadata as ApiKey["metadata"]) ?? null),
				key: rawKey,
			};
		},

		async get(
			ctx: ApiKeyOperationContext,
			input: { id: string; configId?: string | undefined },
			authorize?: ApiKeyAuthorization,
		) {
			const { apiKey, configuration } = await findById(ctx, input);
			await authorize?.(apiKey, configuration);
			void deleteExpired(ctx.context);
			const metadata = await migrateDoubleStringifiedMetadata(
				ctx,
				apiKey,
				configuration,
			);
			return withoutSecret(apiKey, metadata);
		},

		async list(ctx: ApiKeyOperationContext, input: ApiKeyListInput) {
			const limit = input.limit;
			const offset = input.offset;
			if (
				(limit !== undefined && (!Number.isInteger(limit) || limit < 0)) ||
				(offset !== undefined && (!Number.isInteger(offset) || offset < 0))
			) {
				throw APIError.from("BAD_REQUEST", ERROR_CODES.INVALID_PAGINATION);
			}
			let allApiKeys: ApiKey[] = [];
			if (input.configId) {
				const configuration = resolveConfiguration(
					ctx.context,
					configurations,
					input.configId,
				);
				const result = await listApiKeysFromStorage(
					ctx,
					input.referenceId,
					configuration,
					{
						sortBy: input.sortBy,
						sortDirection: input.sortDirection,
					},
				);
				allApiKeys = result.apiKeys;
			} else {
				const storageGroups = new Map<string, PredefinedApiKeyOptions>();
				for (const configuration of configurations) {
					const storageKey = getStorageIdentifier(configuration);
					if (!storageGroups.has(storageKey)) {
						storageGroups.set(storageKey, configuration);
					}
				}
				const results = await Promise.all(
					[...storageGroups.values()].map((configuration) =>
						listApiKeysFromStorage(ctx, input.referenceId, configuration, {
							sortBy: input.sortBy,
							sortDirection: input.sortDirection,
						}),
					),
				);
				const seenIds = new Set<string>();
				for (const result of results) {
					for (const apiKey of result.apiKeys) {
						if (!seenIds.has(apiKey.id)) {
							seenIds.add(apiKey.id);
							allApiKeys.push(apiKey);
						}
					}
				}
			}

			const selectedConfiguration = input.configId
				? resolveConfiguration(ctx.context, configurations, input.configId)
				: undefined;
			const referenceType =
				input.referenceType ?? selectedConfiguration?.references ?? "user";
			let filtered = allApiKeys.filter((apiKey) => {
				const configuration = configurations.find((candidate) =>
					isDefaultConfigId(apiKey.configId)
						? isDefaultConfigId(candidate.configId)
						: candidate.configId === apiKey.configId,
				);
				return (
					(configuration?.references ?? "user") === referenceType &&
					apiKey.referenceId === input.referenceId
				);
			});
			if (input.configId) {
				filtered = filtered.filter((apiKey) =>
					configIdMatches(apiKey.configId, input.configId),
				);
			}
			const total = filtered.length;
			if (offset !== undefined) filtered = filtered.slice(offset);
			if (limit !== undefined) filtered = filtered.slice(0, limit);

			void deleteExpired(ctx.context);
			const apiKeys = filtered.map((apiKey) =>
				withoutSecret(apiKey, parseDoubleStringifiedMetadata(apiKey.metadata)),
			);
			const databaseConfiguration = configurations.find(
				(configuration) =>
					configuration.storage === "database" ||
					configuration.fallbackToDatabase,
			);
			if (databaseConfiguration) {
				await ctx.context.runInBackgroundOrAwait(
					batchMigrateLegacyMetadata(ctx, filtered, databaseConfiguration),
				);
			}
			return { apiKeys, total, limit, offset };
		},

		async update(
			ctx: ApiKeyOperationContext,
			input: ApiKeyUpdateInput,
			authorize?: ApiKeyAuthorization,
		) {
			const { apiKey, configuration } = await findById(ctx, input);
			await authorize?.(apiKey, configuration);
			const values: Partial<ApiKey> = {};
			assertFiniteNumbers([
				input.remaining,
				input.refillAmount,
				input.refillInterval,
				input.expiresIn,
				input.rateLimitTimeWindow,
				input.rateLimitMax,
			]);
			if (input.remaining !== undefined && input.remaining < 1) {
				throw APIError.from("BAD_REQUEST", ERROR_CODES.INVALID_REMAINING);
			}
			if (
				input.expiresIn !== null &&
				input.expiresIn !== undefined &&
				input.expiresIn < 1
			) {
				throw APIError.from("BAD_REQUEST", ERROR_CODES.EXPIRES_IN_IS_TOO_SMALL);
			}

			if (input.name !== undefined) {
				if (
					input.name.length < configuration.minimumNameLength ||
					input.name.length > configuration.maximumNameLength
				) {
					throw APIError.from("BAD_REQUEST", ERROR_CODES.INVALID_NAME_LENGTH);
				}
				values.name = input.name;
			}
			if (input.enabled !== undefined) values.enabled = input.enabled;
			if (input.expiresIn !== undefined) {
				if (configuration.keyExpiration.disableCustomExpiresTime) {
					throw APIError.from(
						"BAD_REQUEST",
						ERROR_CODES.KEY_DISABLED_EXPIRATION,
					);
				}
				if (input.expiresIn !== null) {
					const days = input.expiresIn / (60 * 60 * 24);
					if (days < configuration.keyExpiration.minExpiresIn) {
						throw APIError.from(
							"BAD_REQUEST",
							ERROR_CODES.EXPIRES_IN_IS_TOO_SMALL,
						);
					}
					if (days > configuration.keyExpiration.maxExpiresIn) {
						throw APIError.from(
							"BAD_REQUEST",
							ERROR_CODES.EXPIRES_IN_IS_TOO_LARGE,
						);
					}
				}
				values.expiresAt = input.expiresIn
					? getDate(input.expiresIn, "sec")
					: null;
			}
			if (input.metadata !== undefined && configuration.enableMetadata) {
				if (typeof input.metadata !== "object") {
					throw APIError.from("BAD_REQUEST", ERROR_CODES.INVALID_METADATA_TYPE);
				}
				values.metadata = input.metadata as ApiKey["metadata"];
			}
			if (input.remaining !== undefined) values.remaining = input.remaining;
			if (
				input.refillAmount !== undefined ||
				input.refillInterval !== undefined
			) {
				if (
					input.refillAmount !== undefined &&
					input.refillInterval === undefined
				) {
					throw APIError.from(
						"BAD_REQUEST",
						ERROR_CODES.REFILL_AMOUNT_AND_INTERVAL_REQUIRED,
					);
				}
				if (
					input.refillInterval !== undefined &&
					input.refillAmount === undefined
				) {
					throw APIError.from(
						"BAD_REQUEST",
						ERROR_CODES.REFILL_INTERVAL_AND_AMOUNT_REQUIRED,
					);
				}
				values.refillAmount = input.refillAmount;
				values.refillInterval = input.refillInterval;
			}
			if (input.rateLimitEnabled !== undefined) {
				values.rateLimitEnabled = input.rateLimitEnabled;
			}
			if (input.rateLimitTimeWindow !== undefined) {
				values.rateLimitTimeWindow = input.rateLimitTimeWindow;
			}
			if (input.rateLimitMax !== undefined) {
				values.rateLimitMax = input.rateLimitMax;
			}
			if (input.permissions !== undefined) {
				// @ts-expect-error Permissions are serialized by the API-key schema.
				values.permissions = JSON.stringify(input.permissions);
			}
			if (Object.keys(values).length === 0) {
				throw APIError.from("BAD_REQUEST", ERROR_CODES.NO_VALUES_TO_UPDATE);
			}

			let updated = apiKey;
			try {
				if (
					configuration.storage === "secondary-storage" &&
					configuration.fallbackToDatabase
				) {
					const databaseValue = await ctx.context.adapter.update<ApiKey>({
						model: API_KEY_TABLE_NAME,
						where: [{ field: "id", value: apiKey.id }],
						update: values,
					});
					if (databaseValue) {
						await setApiKey(ctx, databaseValue, configuration);
						updated = databaseValue;
					}
				} else if (configuration.storage === "database") {
					updated =
						(await ctx.context.adapter.update<ApiKey>({
							model: API_KEY_TABLE_NAME,
							where: [{ field: "id", value: apiKey.id }],
							update: values,
						})) ?? updated;
				} else {
					updated = { ...apiKey, ...values, updatedAt: new Date() };
					await setApiKey(ctx, updated, configuration);
				}
			} catch (error) {
				throw APIError.fromStatus("INTERNAL_SERVER_ERROR", {
					message: getErrorMessage(error),
				});
			}

			void deleteExpired(ctx.context);
			const metadata = await migrateDoubleStringifiedMetadata(
				ctx,
				updated,
				configuration,
			);
			return withoutSecret(updated, metadata);
		},

		async verify(
			ctx: ApiKeyOperationContext,
			input: {
				key: string;
				configId?: string | undefined;
				permissions?: Permissions | undefined;
			},
			validateCustomKey?: ApiKeyValidator,
		) {
			const lookupConfiguration = resolveConfiguration(
				ctx.context,
				configurations,
				input.configId,
			);
			const validator: ApiKeyValidator =
				validateCustomKey ??
				(async ({ key, configuration }) => {
					if (configuration.server?.customAPIKeyValidator) {
						return await configuration.server.customAPIKeyValidator({
							context: ctx.context,
							key,
						});
					}
					if (configuration.customAPIKeyValidator) {
						throw new BetterAuthError(
							"This API key configuration uses a request-scoped validator. Configure `server.customAPIKeyValidator` before verifying keys through `auth.server.apiKey`.",
						);
					}
					return true;
				});

			let apiKey: ApiKey;
			let configuration: PredefinedApiKeyOptions;
			try {
				const result = await validateApiKey({
					key: input.key,
					permissions: input.permissions,
					ctx,
					lookupOpts: lookupConfiguration,
					configurations,
					expectedConfigId: input.configId,
					validateCustomKey: validator,
				});
				apiKey = result.apiKey;
				configuration = result.opts;
				if (configuration.deferUpdates) {
					ctx.context.runInBackground(
						deleteExpired(ctx.context).catch((error) => {
							ctx.context.logger.error(
								"Failed to delete expired API keys:",
								error,
							);
						}),
					);
				}
			} catch (error) {
				if (error instanceof BetterAuthError) throw error;
				ctx.context.logger.error("Failed to validate API key:", error);
				if (isAPIError(error)) {
					return {
						valid: false as const,
						error: {
							...error.body,
							message: error.body?.message,
							code: error.body?.code as string,
						},
						key: null,
					};
				}
				return {
					valid: false as const,
					error: {
						message: ERROR_CODES.INVALID_API_KEY,
						code: "INVALID_API_KEY" as const,
					},
					key: null,
				};
			}

			const metadata = await migrateDoubleStringifiedMetadata(
				ctx,
				apiKey,
				configuration,
			);
			return {
				valid: true as const,
				error: null,
				key: withoutSecret(apiKey, metadata),
			};
		},

		async delete(
			ctx: ApiKeyOperationContext,
			input: { id: string; configId?: string | undefined },
			authorize?: ApiKeyAuthorization,
		) {
			const { apiKey, configuration } = await findById(ctx, input);
			await authorize?.(apiKey, configuration);
			try {
				if (
					configuration.storage === "secondary-storage" &&
					configuration.fallbackToDatabase
				) {
					await deleteApiKeyFromStorage(ctx, apiKey, configuration);
					await ctx.context.adapter.delete<ApiKey>({
						model: API_KEY_TABLE_NAME,
						where: [{ field: "id", value: apiKey.id }],
					});
				} else if (configuration.storage === "database") {
					await ctx.context.adapter.delete<ApiKey>({
						model: API_KEY_TABLE_NAME,
						where: [{ field: "id", value: apiKey.id }],
					});
				} else {
					await deleteApiKeyFromStorage(ctx, apiKey, configuration);
				}
			} catch (error) {
				throw APIError.fromStatus("INTERNAL_SERVER_ERROR", {
					message: getErrorMessage(error),
				});
			}
			void deleteExpired(ctx.context);
			return { success: true as const };
		},
	};
}
