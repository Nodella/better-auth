import { createAuthEndpoint } from "@better-auth/core/api";
import { APIError } from "@better-auth/core/error";
import { getSessionFromCtx } from "better-auth/api";
import * as z from "zod";
import { API_KEY_ERROR_CODES as ERROR_CODES } from "..";
import type { ApiKeyOperations } from "../operations";
import { checkOrgApiKeyPermission } from "../org-authorization";

const updateApiKeyBodySchema = z.object({
	configId: z
		.string()
		.meta({
			description:
				"The configuration ID to use for the API key lookup. If not provided, the default configuration will be used.",
		})
		.optional(),
	keyId: z.string().meta({
		description: "The id of the Api Key",
	}),
	userId: z.coerce
		.string()
		.meta({
			description:
				'The id of the user which the api key belongs to. server-only. Eg: "some-user-id"',
		})
		.optional(),
	name: z
		.string()
		.meta({
			description: "The name of the key",
		})
		.optional(),
	enabled: z
		.boolean()
		.meta({
			description: "Whether the Api Key is enabled or not",
		})
		.optional(),
	remaining: z
		.number()
		.meta({
			description: "The number of remaining requests",
		})
		.min(1)
		.optional(),
	refillAmount: z
		.number()
		.meta({
			description: "The refill amount",
		})
		.optional(),
	refillInterval: z
		.number()
		.meta({
			description: "The refill interval",
		})
		.optional(),
	metadata: z.any().optional(),
	expiresIn: z
		.number()
		.meta({
			description: "Expiration time of the Api Key in seconds",
		})
		.min(1)
		.optional()
		.nullable(),
	rateLimitEnabled: z
		.boolean()
		.meta({
			description: "Whether the key has rate limiting enabled.",
		})
		.optional(),
	rateLimitTimeWindow: z
		.number()
		.meta({
			description:
				"The duration in milliseconds where each request is counted. server-only. Eg: 1000",
		})
		.optional(),
	rateLimitMax: z
		.number()
		.meta({
			description:
				"Maximum amount of requests allowed within a window. Once the `maxRequests` is reached, the request will be rejected until the `timeWindow` has passed, at which point the `timeWindow` will be reset. server-only. Eg: 100",
		})
		.optional(),
	permissions: z
		.record(z.string(), z.array(z.string()))
		.meta({
			description: "Update the permissions on the API Key. server-only.",
		})
		.optional()
		.nullable(),
});

export function updateApiKey({ operations }: { operations: ApiKeyOperations }) {
	return createAuthEndpoint(
		"/api-key/update",
		{
			method: "POST",
			body: updateApiKeyBodySchema,
			metadata: {
				openapi: {
					description: "Update an existing API key by ID",
					responses: {
						"200": {
							description: "API key updated successfully",
							content: {
								"application/json": {
									schema: {
										type: "object",
										properties: {
											id: {
												type: "string",
												description: "ID",
											},
											name: {
												type: "string",
												nullable: true,
												description: "The name of the key",
											},
											start: {
												type: "string",
												nullable: true,
												description:
													"Shows the first few characters of the API key, including the prefix. This allows you to show those few characters in the UI to make it easier for users to identify the API key.",
											},
											prefix: {
												type: "string",
												nullable: true,
												description:
													"The API Key prefix. Stored as plain text.",
											},
											userId: {
												type: "string",
												description: "The owner of the user id",
											},
											refillInterval: {
												type: "number",
												nullable: true,
												description:
													"The interval in milliseconds between refills of the `remaining` count. Example: 3600000 // refill every hour (3600000ms = 1h)",
											},
											refillAmount: {
												type: "number",
												nullable: true,
												description: "The amount to refill",
											},
											lastRefillAt: {
												type: "string",
												format: "date-time",
												nullable: true,
												description: "The last refill date",
											},
											enabled: {
												type: "boolean",
												description: "Sets if key is enabled or disabled",
												default: true,
											},
											rateLimitEnabled: {
												type: "boolean",
												description:
													"Whether the key has rate limiting enabled",
											},
											rateLimitTimeWindow: {
												type: "number",
												nullable: true,
												description: "The duration in milliseconds",
											},
											rateLimitMax: {
												type: "number",
												nullable: true,
												description:
													"Maximum amount of requests allowed within a window",
											},
											requestCount: {
												type: "number",
												description:
													"The number of requests made within the rate limit time window",
											},
											remaining: {
												type: "number",
												nullable: true,
												description:
													"Remaining requests (every time api key is used this should updated and should be updated on refill as well)",
											},
											lastRequest: {
												type: "string",
												format: "date-time",
												nullable: true,
												description: "When last request occurred",
											},
											expiresAt: {
												type: "string",
												format: "date-time",
												nullable: true,
												description: "Expiry date of a key",
											},
											createdAt: {
												type: "string",
												format: "date-time",
												description: "created at",
											},
											updatedAt: {
												type: "string",
												format: "date-time",
												description: "updated at",
											},
											metadata: {
												type: "object",
												nullable: true,
												additionalProperties: true,
												description: "Extra metadata about the apiKey",
											},
											permissions: {
												type: "string",
												nullable: true,
												description:
													"Permissions for the api key (stored as JSON string)",
											},
										},
										required: [
											"id",
											"userId",
											"enabled",
											"rateLimitEnabled",
											"requestCount",
											"createdAt",
											"updatedAt",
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
			const authRequired = Boolean(ctx.request || ctx.headers);
			const userId =
				authRequired && !session
					? undefined
					: (session?.user.id ?? ctx.body.userId);
			if (!userId) {
				throw APIError.from("UNAUTHORIZED", ERROR_CODES.UNAUTHORIZED_SESSION);
			}
			if (session && ctx.body.userId && session.user.id !== ctx.body.userId) {
				throw APIError.from("UNAUTHORIZED", ERROR_CODES.UNAUTHORIZED_SESSION);
			}
			if (
				authRequired &&
				(ctx.body.refillAmount !== undefined ||
					ctx.body.refillInterval !== undefined ||
					ctx.body.rateLimitMax !== undefined ||
					ctx.body.rateLimitTimeWindow !== undefined ||
					ctx.body.rateLimitEnabled !== undefined ||
					ctx.body.remaining !== undefined ||
					ctx.body.permissions !== undefined)
			) {
				throw APIError.from("BAD_REQUEST", ERROR_CODES.SERVER_ONLY_PROPERTY);
			}

			const result = await operations.update(
				ctx,
				{
					id: ctx.body.keyId,
					configId: ctx.body.configId,
					name: ctx.body.name,
					enabled: ctx.body.enabled,
					remaining: ctx.body.remaining,
					refillAmount: ctx.body.refillAmount,
					refillInterval: ctx.body.refillInterval,
					metadata: ctx.body.metadata,
					expiresIn: ctx.body.expiresIn,
					rateLimitEnabled: ctx.body.rateLimitEnabled,
					rateLimitTimeWindow: ctx.body.rateLimitTimeWindow,
					rateLimitMax: ctx.body.rateLimitMax,
					permissions: ctx.body.permissions,
				},
				async (apiKey, configuration) => {
					if ((configuration.references ?? "user") === "organization") {
						await checkOrgApiKeyPermission(
							ctx,
							userId,
							apiKey.referenceId,
							"update",
						);
					} else if (apiKey.referenceId !== userId) {
						throw APIError.from("NOT_FOUND", ERROR_CODES.KEY_NOT_FOUND);
					}
				},
			);
			return ctx.json(result);
		},
	);
}
