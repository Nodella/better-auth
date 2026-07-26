import type { AuthContext } from "@better-auth/core";
import { APIError } from "better-auth/api";
import { API_KEY_ERROR_CODES } from "./error-codes";
import type { ApiKeyConfigurationOptions } from "./types";

export type PredefinedApiKeyOptions = ApiKeyConfigurationOptions &
	Required<
		Pick<
			ApiKeyConfigurationOptions,
			| "apiKeyHeaders"
			| "defaultKeyLength"
			| "keyExpiration"
			| "rateLimit"
			| "maximumPrefixLength"
			| "minimumPrefixLength"
			| "maximumNameLength"
			| "disableKeyHashing"
			| "minimumNameLength"
			| "requireName"
			| "enableMetadata"
			| "enableSessionForAPIKeys"
			| "startingCharactersConfig"
			| "storage"
			| "fallbackToDatabase"
			| "deferUpdates"
		>
	> & {
		keyExpiration: Required<
			NonNullable<ApiKeyConfigurationOptions["keyExpiration"]>
		>;
		startingCharactersConfig: Required<
			NonNullable<ApiKeyConfigurationOptions["startingCharactersConfig"]>
		>;
		rateLimit: Required<NonNullable<ApiKeyConfigurationOptions["rateLimit"]>>;
	};

export function resolveConfiguration(
	authContext: AuthContext,
	configurations: PredefinedApiKeyOptions[],
	configId?: string | null,
): PredefinedApiKeyOptions {
	const getDefaultConfig = () => {
		const defaultConfig = configurations.find(
			(configuration) =>
				!configuration.configId || configuration.configId === "default",
		);
		if (!defaultConfig) {
			const message =
				"No default api-key configuration found. Either provide an api-key configuration with configId 'default' or provide a configuration with no `configId` set.";
			authContext.logger.error(message);
			throw APIError.from(
				"BAD_REQUEST",
				API_KEY_ERROR_CODES.NO_DEFAULT_API_KEY_CONFIGURATION_FOUND,
			);
		}
		return { ...defaultConfig, configId: "default" };
	};
	if (!configId) return getDefaultConfig();
	return (
		configurations.find(
			(configuration) => configuration.configId === configId,
		) ?? getDefaultConfig()
	);
}

/** Treats null, undefined, and `"default"` as the default configuration. */
export function isDefaultConfigId(
	configId: string | null | undefined,
): boolean {
	return !configId || configId === "default";
}

/** Compare configuration IDs while preserving legacy default-key behavior. */
export function configIdMatches(
	keyConfigId: string | null | undefined,
	expectedConfigId: string | null | undefined,
): boolean {
	if (isDefaultConfigId(keyConfigId) && isDefaultConfigId(expectedConfigId)) {
		return true;
	}
	return keyConfigId === expectedConfigId;
}
