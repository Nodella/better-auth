import {
	configIdMatches,
	isDefaultConfigId,
	resolveConfiguration,
} from "../configuration";
import type { ApiKeyOperations } from "../operations";
import { createApiKey } from "./create-api-key";
import { deleteAllExpiredApiKeysEndpoint } from "./delete-all-expired-api-keys";
import { deleteApiKey } from "./delete-api-key";
import { getApiKey } from "./get-api-key";
import { listApiKeys } from "./list-api-keys";
import { updateApiKey } from "./update-api-key";
import { verifyApiKey } from "./verify-api-key";

export type { PredefinedApiKeyOptions } from "../configuration";
export { configIdMatches, isDefaultConfigId, resolveConfiguration };

export function createApiKeyRoutes({
	operations,
}: {
	operations: ApiKeyOperations;
}) {
	return {
		createApiKey: createApiKey({ operations }),
		verifyApiKey: verifyApiKey({ operations }),
		getApiKey: getApiKey({ operations }),
		updateApiKey: updateApiKey({ operations }),
		deleteApiKey: deleteApiKey({ operations }),
		listApiKeys: listApiKeys({ operations }),
		deleteAllExpiredApiKeys: deleteAllExpiredApiKeysEndpoint({
			deleteAllExpiredApiKeys: operations.deleteExpired,
		}),
	};
}
