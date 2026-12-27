import { execFileSync } from "node:child_process";
import { parseArgs } from "node:util";

/**
 * Upstream drift checker.
 *
 * This fork keeps a request-independent `auth.server` API. Business logic was
 * moved out of the HTTP route handlers into fork-only "operations" modules
 * (`plugins/*\/server.ts`, `api-key/src/operations.ts`, ...), leaving the routes
 * as thin delegations.
 *
 * That architecture is stable against upstream churn, but it has exactly one
 * silent failure mode:
 *
 *   Upstream edits logic inside a route body we gutted. Because our version
 *   deleted that code, git auto-merges with NO conflict — and upstream's change
 *   is dropped. Taking "ours" loses upstream's fix; taking "theirs" loses the
 *   server API. The correct resolution is always to port upstream's behavior
 *   INTO the operations layer.
 *
 * Type checking cannot catch this class of drift: the changes are often
 * behavioral (a new argument on an optional callback parameter, a reordered
 * guard, an added hook invocation), so `tsc` stays green while the contract
 * silently regresses.
 *
 * A second, related failure mode: upstream modifies a file this fork DELETED
 * (for example `pnpm-workspace.yaml`, whose dependency catalogs this fork moved
 * into the root `package.json`). Git reports a modify/delete conflict, and the
 * natural resolution — keep the deletion — silently discards whatever upstream
 * changed inside it.
 *
 * This script surfaces both, so every upstream sync starts from a reviewed list
 * instead of a hand audit.
 *
 * @example
 * ```sh
 * bun scripts/check-upstream-drift.ts --upstream upstream/main
 * bun scripts/check-upstream-drift.ts --upstream refs/pr/1 --diff
 * bun scripts/check-upstream-drift.ts --upstream upstream/main --json
 * ```
 */

type ChangeStatus = "added" | "modified" | "deleted" | "renamed" | "other";

type FileChange = {
	path: string;
	status: ChangeStatus;
};

type DriftRisk = "high" | "medium" | "low";

type DriftCategory =
	| "deleted-by-fork"
	| "delegating-route"
	| "shared-source"
	| "test"
	| "config"
	| "docs";

type DriftFinding = {
	path: string;
	category: DriftCategory;
	risk: DriftRisk;
	reason: string;
	action: string;
};

type DriftReport = {
	base: string;
	upstreamRef: string;
	upstreamSha: string;
	forkCommits: number;
	upstreamCommits: number;
	forkOnlyFiles: string[];
	findings: DriftFinding[];
};

const riskOrder: Record<DriftRisk, number> = { high: 0, medium: 1, low: 2 };

/** Run a git command and return trimmed stdout. */
function git(args: string[]): string {
	return execFileSync("git", args, {
		encoding: "utf8",
		maxBuffer: 64 * 1024 * 1024,
		// Probe calls (`cat-file -e`, `show`) are expected to fail for paths that
		// only exist on one side; capture stderr so those failures stay silent.
		stdio: ["ignore", "pipe", "pipe"],
	}).trim();
}

/** Run a git command, returning `null` instead of throwing when it fails. */
function tryGit(args: string[]): string | null {
	try {
		return git(args);
	} catch {
		return null;
	}
}

function toChangeStatus(raw: string): ChangeStatus {
	const code = raw.charAt(0);
	if (code === "A") return "added";
	if (code === "M") return "modified";
	if (code === "D") return "deleted";
	if (code === "R") return "renamed";
	return "other";
}

/**
 * Parse `git diff --name-status` output.
 *
 * Rename entries carry two paths; the destination path is used, since that is
 * what exists in the resulting tree.
 */
function parseNameStatus(raw: string): FileChange[] {
	if (!raw) return [];
	const changes: FileChange[] = [];
	for (const line of raw.split("\n")) {
		if (!line) continue;
		const parts = line.split("\t");
		const rawStatus = parts[0];
		const path = parts[parts.length - 1];
		if (!rawStatus || !path) continue;
		changes.push({ path, status: toChangeStatus(rawStatus) });
	}
	return changes;
}

const sourceExtensions = [".ts", ".tsx", ".js", ".jsx", ".mts", ".cts"];

function isTestFile(path: string): boolean {
	return path.includes(".test.") || path.includes(".spec.");
}

function isSourceFile(path: string): boolean {
	if (path.endsWith(".d.ts")) return false;
	if (isTestFile(path)) return false;
	return sourceExtensions.some((extension) => path.endsWith(extension));
}

const manifestExtensions = [".json", ".jsonc", ".yml", ".yaml", ".toml"];

function isManifestFile(path: string): boolean {
	return manifestExtensions.some((extension) => path.endsWith(extension));
}

function isDocsFile(path: string): boolean {
	if (isManifestFile(path)) return false;
	return (
		path.startsWith("docs/") || path.endsWith(".md") || path.endsWith(".mdx")
	);
}

/**
 * Detect whether our version of a file delegates into the fork's operations
 * layer — the signature of a gutted route handler.
 *
 * Matches imports of a sibling `server` / `operations` module, plus the binder
 * helpers those modules expose.
 */
function isDelegatingRoute(path: string): boolean {
	const contents = tryGit(["show", `HEAD:${path}`]);
	if (!contents) return false;
	const delegationPatterns = [
		/from\s+["'][^"']*\/(server|operations)["']/,
		/from\s+["']\.\.?\/(server|operations)["']/,
		/\bbind[A-Z][A-Za-z]*Operations\b/,
		/\bcreate[A-Z][A-Za-z]*ServerAPI\b/,
	];
	return delegationPatterns.some((pattern) => pattern.test(contents));
}

function classify(path: string, forkStatus: ChangeStatus): DriftFinding {
	if (forkStatus === "deleted") {
		return {
			path,
			category: "deleted-by-fork",
			risk: "high",
			reason:
				"This fork deleted the file; upstream changed it. Keeping the deletion silently discards upstream's edits.",
			action:
				"Read upstream's diff and port anything still relevant into wherever this fork relocated it (e.g. pnpm-workspace.yaml catalogs -> root package.json).",
		};
	}

	if (isSourceFile(path) && isDelegatingRoute(path)) {
		return {
			path,
			category: "delegating-route",
			risk: "high",
			reason:
				"Both sides changed a route that delegates into the operations layer. Upstream's change may auto-merge away without a conflict.",
			action:
				"Port upstream's behavior change INTO the operations module (server.ts / operations.ts) — do not simply pick a side.",
		};
	}

	if (isSourceFile(path)) {
		return {
			path,
			category: "shared-source",
			risk: "medium",
			reason: "Both this fork and upstream changed this source file.",
			action: "Review the merge result; confirm both intents survive.",
		};
	}

	if (isTestFile(path)) {
		return {
			path,
			category: "test",
			risk: "medium",
			reason:
				"Both sides changed this test file. Upstream tests encode the contract this fork must still satisfy.",
			action:
				"Run it after merging — upstream regression tests are what catch behavior this fork dropped while type checking stays green.",
		};
	}

	if (isDocsFile(path)) {
		return {
			path,
			category: "docs",
			risk: "low",
			reason: "Both sides changed documentation.",
			action: "Merge prose manually where it overlaps.",
		};
	}

	return {
		path,
		category: "config",
		risk: "low",
		reason: "Both sides changed this config/manifest file.",
		action:
			"Confirm this fork's customizations (bun, nodella release) survive.",
	};
}

function buildReport(upstreamRef: string): DriftReport {
	const upstreamSha = git(["rev-parse", upstreamRef]);
	const base = git(["merge-base", "HEAD", upstreamRef]);

	const counts = git([
		"rev-list",
		"--left-right",
		"--count",
		`HEAD...${upstreamRef}`,
	]).split(/\s+/);
	const forkCommits = Number.parseInt(counts[0] ?? "0", 10);
	const upstreamCommits = Number.parseInt(counts[1] ?? "0", 10);

	const forkChanges = parseNameStatus(
		git(["diff", "--name-status", base, "HEAD"]),
	);
	const upstreamChanges = parseNameStatus(
		git(["diff", "--name-status", base, upstreamRef]),
	);

	const upstreamTouched = new Set(
		upstreamChanges
			.filter((change) => change.status !== "added")
			.map((change) => change.path),
	);

	const findings: DriftFinding[] = [];
	const forkOnlyFiles: string[] = [];

	for (const change of forkChanges) {
		if (change.status === "added") {
			// Files this fork introduced. Upstream has no version, so they can
			// never conflict — the architecture's main safety property.
			if (
				tryGit(["cat-file", "-e", `${upstreamRef}:${change.path}`]) === null
			) {
				forkOnlyFiles.push(change.path);
				continue;
			}
		}
		if (!upstreamTouched.has(change.path)) continue;
		findings.push(classify(change.path, change.status));
	}

	findings.sort((left, right) => {
		const byRisk = riskOrder[left.risk] - riskOrder[right.risk];
		return byRisk !== 0 ? byRisk : left.path.localeCompare(right.path);
	});

	return {
		base,
		upstreamRef,
		upstreamSha,
		forkCommits,
		upstreamCommits,
		forkOnlyFiles,
		findings,
	};
}

const riskLabel: Record<DriftRisk, string> = {
	high: "HIGH",
	medium: "MEDIUM",
	low: "LOW",
};

function printReport(report: DriftReport, showDiff: boolean): void {
	console.log("Upstream drift report");
	console.log(`  base            ${report.base.slice(0, 12)} (merge-base)`);
	console.log(
		`  upstream        ${report.upstreamRef} @ ${report.upstreamSha.slice(0, 12)}`,
	);
	console.log(
		`  commits         ${report.forkCommits} ours / ${report.upstreamCommits} upstream`,
	);
	console.log(
		`  fork-only files ${report.forkOnlyFiles.length} (cannot conflict)`,
	);
	console.log("");

	if (report.findings.length === 0) {
		console.log("No drift: upstream changed nothing this fork also touched.");
		return;
	}

	let lastRisk: DriftRisk | null = null;
	for (const finding of report.findings) {
		if (finding.risk !== lastRisk) {
			const count = report.findings.filter(
				(item) => item.risk === finding.risk,
			).length;
			console.log(`${riskLabel[finding.risk]} (${count})`);
			lastRisk = finding.risk;
		}
		console.log(`  ${finding.path}`);
		console.log(`    ${finding.category}: ${finding.reason}`);
		console.log(`    -> ${finding.action}`);
		if (showDiff && finding.risk === "high") {
			const diff = tryGit([
				"diff",
				report.base,
				report.upstreamRef,
				"--",
				finding.path,
			]);
			if (diff) {
				console.log("");
				for (const line of diff.split("\n")) console.log(`    | ${line}`);
			}
		}
		console.log("");
	}

	const highCount = report.findings.filter(
		(finding) => finding.risk === "high",
	).length;
	if (highCount > 0) {
		console.log(
			`${highCount} high-risk file(s) need a human decision before merging.`,
		);
	}
}

const { values } = parseArgs({
	options: {
		upstream: { type: "string", default: "upstream/main" },
		json: { type: "boolean", default: false },
		diff: { type: "boolean", default: false },
	},
});

const upstreamRef = values.upstream ?? "upstream/main";

if (tryGit(["rev-parse", "--verify", `${upstreamRef}^{commit}`]) === null) {
	console.error(`Unknown upstream ref: ${upstreamRef}`);
	console.error(
		"Add the upstream remote and fetch it, or pass --upstream <ref>:",
	);
	console.error(
		"  git remote add upstream https://github.com/better-auth/better-auth.git",
	);
	console.error("  git fetch upstream");
	process.exit(2);
}

const report = buildReport(upstreamRef);

if (values.json) {
	console.log(JSON.stringify(report, null, 2));
} else {
	printReport(report, values.diff === true);
}

const hasHighRisk = report.findings.some((finding) => finding.risk === "high");
process.exit(hasHighRisk ? 1 : 0);
