import { createAuthEndpoint } from "@better-auth/core/api";
import { APIError } from "@better-auth/core/error";
import { sessionMiddleware } from "better-auth/api";
import * as z from "zod";
import { API_KEY_ERROR_CODES as ERROR_CODES } from "..";
import type { ApiKeyOperations } from "../operations";
import { checkOrgApiKeyPermission } from "../org-authorization";

const deleteApiKeyBodySchema = z.object({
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
});

export function deleteApiKey({ operations }: { operations: ApiKeyOperations }) {
	return createAuthEndpoint(
		"/api-key/delete",
		{
			method: "POST",
			body: deleteApiKeyBodySchema,
			use: [sessionMiddleware],
			metadata: {
				openapi: {
					description: "Delete an existing API key",
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									properties: {
										keyId: {
											type: "string",
											description: "The id of the API key to delete",
										},
									},
									required: ["keyId"],
								},
							},
						},
					},
					responses: {
						"200": {
							description: "API key deleted successfully",
							content: {
								"application/json": {
									schema: {
										type: "object",
										properties: {
											success: {
												type: "boolean",
												description:
													"Indicates if the API key was successfully deleted",
											},
										},
										required: ["success"],
									},
								},
							},
						},
					},
				},
			},
		},
		async (ctx) => {
			const session = ctx.context.session;
			if (session.user.banned === true) {
				throw APIError.from("UNAUTHORIZED", ERROR_CODES.USER_BANNED);
			}
			const result = await operations.delete(
				ctx,
				{ id: ctx.body.keyId, configId: ctx.body.configId },
				async (apiKey, configuration) => {
					if ((configuration.references ?? "user") === "organization") {
						await checkOrgApiKeyPermission(
							ctx,
							session.user.id,
							apiKey.referenceId,
							"delete",
						);
					} else if (apiKey.referenceId !== session.user.id) {
						throw APIError.from("NOT_FOUND", ERROR_CODES.KEY_NOT_FOUND);
					}
				},
			);
			return ctx.json(result);
		},
	);
}
