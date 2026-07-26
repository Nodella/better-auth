import { createAuthEndpoint } from "@better-auth/core/api";
import { APIError } from "@better-auth/core/error";
import { getSessionFromCtx } from "better-auth/api";
import * as z from "zod";
import { API_KEY_ERROR_CODES as ERROR_CODES } from "..";
import { resolveConfiguration } from "../configuration";
import type { ApiKeyOperations } from "../operations";
import { checkOrgApiKeyPermission } from "../org-authorization";

const createApiKeyBodySchema = z.object({
	configId: z
		.string()
		.meta({
			description:
				"The configuration ID to use for the API key. If not provided, the default configuration will be used.",
		})
		.optional(),
	name: z.string().meta({ description: "Name of the Api Key" }).optional(),
	expiresIn: z
		.number()
		.meta({
			description: "Expiration time of the Api Key in seconds",
		})
		.min(1)
		.optional()
		.nullable()
		.default(null),
	prefix: z
		.string()
		.meta({ description: "Prefix of the Api Key" })
		.regex(/^[a-zA-Z0-9_-]+$/, {
			message:
				"Invalid prefix format, must be alphanumeric and contain only underscores and hyphens.",
		})
		.optional(),
	remaining: z
		.number()
		.meta({
			description: "Remaining number of requests. Server side only",
		})
		.min(0)
		.optional()
		.nullable()
		.default(null),
	metadata: z.any().optional(),
	refillAmount: z
		.number()
		.meta({
			description:
				"Amount to refill the remaining count of the Api Key. server-only. Eg: 100",
		})
		.min(1)
		.optional(),
	refillInterval: z
		.number()
		.meta({
			description:
				"Interval to refill the Api Key in milliseconds. server-only. Eg: 1000",
		})
		.optional(),
	rateLimitTimeWindow: z
		.number()
		.meta({
			description:
				"The duration in milliseconds where each request is counted. Once the `maxRequests` is reached, the request will be rejected until the `timeWindow` has passed, at which point the `timeWindow` will be reset. server-only. Eg: 1000",
		})
		.optional(),
	rateLimitMax: z
		.number()
		.meta({
			description:
				"Maximum amount of requests allowed within a window. Once the `maxRequests` is reached, the request will be rejected until the `timeWindow` has passed, at which point the `timeWindow` will be reset. server-only. Eg: 100",
		})
		.optional(),
	rateLimitEnabled: z
		.boolean()
		.meta({
			description:
				"Whether the key has rate limiting enabled. server-only. Eg: true",
		})
		.optional(),
	permissions: z
		.record(z.string(), z.array(z.string()))
		.meta({
			description: "Permissions of the Api Key.",
		})
		.optional(),
	userId: z.coerce
		.string()
		.meta({
			description:
				'User Id of the user that the Api Key belongs to. server-only. Eg: "user-id"',
		})
		.optional(),
	organizationId: z.coerce
		.string()
		.meta({
			description:
				"Organization Id of the organization that the Api Key belongs to. Eg: 'org-id'",
		})
		.optional(),
});

export function createApiKey({ operations }: { operations: ApiKeyOperations }) {
	return createAuthEndpoint(
		"/api-key/create",
		{
			method: "POST",
			body: createApiKeyBodySchema,
			metadata: {
				openapi: {
					description: "Create a new API key for a user",
					responses: {
						"200": {
							description: "API key created successfully",
							content: {
								"application/json": {
									schema: {
										type: "object",
										properties: {
											id: {
												type: "string",
												description: "Unique identifier of the API key",
											},
											createdAt: {
												type: "string",
												format: "date-time",
												description: "Creation timestamp",
											},
											updatedAt: {
												type: "string",
												format: "date-time",
												description: "Last update timestamp",
											},
											name: {
												type: "string",
												nullable: true,
												description: "Name of the API key",
											},
											prefix: {
												type: "string",
												nullable: true,
												description: "Prefix of the API key",
											},
											start: {
												type: "string",
												nullable: true,
												description:
													"Starting characters of the key (if configured)",
											},
											key: {
												type: "string",
												description:
													"The full API key (only returned on creation)",
											},
											enabled: {
												type: "boolean",
												description: "Whether the key is enabled",
											},
											expiresAt: {
												type: "string",
												format: "date-time",
												nullable: true,
												description: "Expiration timestamp",
											},
											referenceId: {
												type: "string",
												description: "ID of the reference owning the key",
											},
											lastRefillAt: {
												type: "string",
												format: "date-time",
												nullable: true,
												description: "Last refill timestamp",
											},
											lastRequest: {
												type: "string",
												format: "date-time",
												nullable: true,
												description: "Last request timestamp",
											},
											metadata: {
												type: "object",
												nullable: true,
												additionalProperties: true,
												description: "Metadata associated with the key",
											},
											rateLimitMax: {
												type: "number",
												nullable: true,
												description: "Maximum requests in time window",
											},
											rateLimitTimeWindow: {
												type: "number",
												nullable: true,
												description: "Rate limit time window in milliseconds",
											},
											remaining: {
												type: "number",
												nullable: true,
												description: "Remaining requests",
											},
											refillAmount: {
												type: "number",
												nullable: true,
												description: "Amount to refill",
											},
											refillInterval: {
												type: "number",
												nullable: true,
												description: "Refill interval in milliseconds",
											},
											rateLimitEnabled: {
												type: "boolean",
												description: "Whether rate limiting is enabled",
											},
											requestCount: {
												type: "number",
												description: "Current request count in window",
											},
											permissions: {
												type: "object",
												nullable: true,
												additionalProperties: {
													type: "array",
													items: { type: "string" },
												},
												description: "Permissions associated with the key",
											},
										},
										required: [
											"id",
											"createdAt",
											"updatedAt",
											"key",
											"enabled",
											"referenceId",
											"rateLimitEnabled",
											"requestCount",
										],
									},
								},
							},
						},
					},
				},
			},
		},
		async (ctx) => {
			const session = await getSessionFromCtx(ctx, {
				disableCookieCache: true,
			});
			const {
				configId,
				name,
				expiresIn,
				prefix,
				remaining,
				metadata,
				refillAmount,
				refillInterval,
				permissions,
				rateLimitMax,
				rateLimitTimeWindow,
				rateLimitEnabled,
			} = ctx.body;
			const configuration = resolveConfiguration(
				ctx.context,
				operations.configurations,
				configId,
			);
			const referencesType = configuration.references ?? "user";
			const isClientRequest = Boolean(ctx.request || ctx.headers);
			const usesServerOnlyProperties =
				refillAmount !== undefined ||
				refillInterval !== undefined ||
				rateLimitMax !== undefined ||
				rateLimitTimeWindow !== undefined ||
				rateLimitEnabled !== undefined ||
				permissions !== undefined ||
				remaining !== null;

			if (isClientRequest && usesServerOnlyProperties) {
				throw APIError.from("BAD_REQUEST", ERROR_CODES.SERVER_ONLY_PROPERTY);
			}
			if (ctx.request && ctx.body.userId !== undefined) {
				throw APIError.from("UNAUTHORIZED", ERROR_CODES.UNAUTHORIZED_SESSION);
			}

			let referenceId: string;
			if (referencesType === "organization") {
				const organizationId = ctx.body.organizationId;
				if (!organizationId) {
					throw APIError.from(
						"BAD_REQUEST",
						ERROR_CODES.ORGANIZATION_ID_REQUIRED,
					);
				}
				const userId = session?.user.id || ctx.body.userId;
				if (!userId) {
					throw APIError.from("UNAUTHORIZED", ERROR_CODES.UNAUTHORIZED_SESSION);
				}
				await checkOrgApiKeyPermission(ctx, userId, organizationId, "create");
				referenceId = organizationId;
			} else if (isClientRequest) {
				if (!session?.user.id) {
					throw APIError.from("UNAUTHORIZED", ERROR_CODES.UNAUTHORIZED_SESSION);
				}
				referenceId = session.user.id;
			} else {
				const userId = ctx.body.userId;
				if (!session?.user.id && !userId) {
					throw APIError.from("UNAUTHORIZED", ERROR_CODES.UNAUTHORIZED_SESSION);
				}
				if (session && userId && session.user.id !== userId) {
					throw APIError.from("UNAUTHORIZED", ERROR_CODES.UNAUTHORIZED_SESSION);
				}
				referenceId = session?.user.id ?? userId!;
			}

			const result = await operations.create(
				ctx,
				{
					referenceId,
					configId,
					name,
					expiresIn,
					prefix,
					remaining,
					metadata,
					refillAmount,
					refillInterval,
					permissions,
					rateLimitMax,
					rateLimitTimeWindow,
					rateLimitEnabled,
				},
				async (resolvedReferenceId, resolvedConfiguration) => {
					const resolver =
						resolvedConfiguration.permissions?.defaultPermissions;
					if (typeof resolver !== "function") return undefined;
					return await resolver(resolvedReferenceId, ctx);
				},
			);
			return ctx.json(result);
		},
	);
}
