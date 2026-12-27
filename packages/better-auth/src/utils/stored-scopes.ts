/**
 * Reads the stored OAuth scope string into a list. Shared by the account routes
 * and the request-independent `auth.server` API.
 */
export function parseStoredScopes(scope: string | null | undefined): string[] {
	if (!scope) return [];
	return scope
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean);
}
