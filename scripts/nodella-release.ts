import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

type DependencyMap = Record<string, string>;

type PackageManifest = {
	name: string;
	version: string;
	private?: boolean;
	files?: string[];
	scripts?: Record<string, string>;
	dependencies?: DependencyMap;
	devDependencies?: DependencyMap;
	peerDependencies?: DependencyMap;
	optionalDependencies?: DependencyMap;
	publishConfig?: {
		access?: "public" | "restricted";
		registry?: string;
	};
	[key: string]: unknown;
};

type WorkspaceCatalogs = {
	catalog?: DependencyMap;
	catalogs?: Record<string, DependencyMap>;
};

type RootManifest = PackageManifest & {
	workspaces?: WorkspaceCatalogs;
};

type ReleasePackage = {
	sourceDirectory: string;
	stagingDirectory: string;
	publishedName: string;
	includeSource?: boolean;
};

const rootDirectory = join(import.meta.dir, "..");
const releaseRoot = join(rootDirectory, ".nodella-release");

const releasePackages: ReleasePackage[] = [
	{
		sourceDirectory: "packages/core",
		stagingDirectory: "core",
		publishedName: "@nodellaai/better-auth-core",
		includeSource: true,
	},
	{
		sourceDirectory: "packages/better-auth",
		stagingDirectory: "better-auth",
		publishedName: "@nodellaai/better-auth",
	},
	{
		sourceDirectory: "packages/api-key",
		stagingDirectory: "api-key",
		publishedName: "@nodellaai/better-auth-api-key",
	},
];

const { values } = parseArgs({
	args: Bun.argv.slice(2),
	options: {
		access: { type: "string", default: "restricted" },
		"dry-run": { type: "boolean", default: false },
		publish: { type: "boolean", default: false },
		registry: { type: "string" },
		"skip-build": { type: "boolean", default: false },
		tag: { type: "string", default: "latest" },
		version: { type: "string" },
	},
	strict: true,
});

if (values.publish && values["dry-run"]) {
	throw new Error("Use either --publish or --dry-run, not both.");
}

if (values.access !== "public" && values.access !== "restricted") {
	throw new Error("--access must be public or restricted.");
}

const sourceMainManifest = await readManifest(
	join(rootDirectory, "packages/better-auth/package.json"),
);
const version = values.version ?? `${sourceMainManifest.version}-nodella.1`;

if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(version)) {
	throw new Error(`Invalid release version: ${version}`);
}

const registry =
	values.registry ??
	process.env.NPM_CONFIG_REGISTRY ??
	"https://npm.nodella.dev";

const rootManifest = JSON.parse(
	await readFile(join(rootDirectory, "package.json"), "utf8"),
) as RootManifest;
const workspaceCatalogs = rootManifest.workspaces ?? {};
const workspaceVersions = await loadWorkspaceVersions();

if (!values["skip-build"]) {
	for (const releasePackage of releasePackages) {
		await run(
			["bun", "run", "build"],
			join(rootDirectory, releasePackage.sourceDirectory),
		);
	}
}

await rm(releaseRoot, { force: true, recursive: true });
await mkdir(releaseRoot, { recursive: true });

for (const releasePackage of releasePackages) {
	await stagePackage(releasePackage);
}

console.log(`Prepared Nodella packages at ${releaseRoot}`);
console.log(`Version: ${version}`);

if (values.publish || values["dry-run"]) {
	for (const releasePackage of releasePackages) {
		const command = [
			"bun",
			"publish",
			"--access",
			values.access,
			"--tag",
			values.tag,
			"--registry",
			registry,
			"--ignore-scripts",
			"--no-save",
		];

		if (values["dry-run"]) {
			command.push("--dry-run");
		} else {
			command.push("--tolerate-republish");
		}

		await run(command, join(releaseRoot, releasePackage.stagingDirectory));
	}
}

async function stagePackage(releasePackage: ReleasePackage) {
	const sourceDirectory = join(rootDirectory, releasePackage.sourceDirectory);
	const stagingDirectory = join(releaseRoot, releasePackage.stagingDirectory);
	const sourceManifest = await readManifest(
		join(sourceDirectory, "package.json"),
	);
	const manifest = createPublishedManifest(sourceManifest, releasePackage);

	await mkdir(stagingDirectory, { recursive: true });
	await cp(join(sourceDirectory, "dist"), join(stagingDirectory, "dist"), {
		recursive: true,
	});

	if (releasePackage.includeSource) {
		await cp(join(sourceDirectory, "src"), join(stagingDirectory, "src"), {
			filter: (path) => !path.endsWith(".test.ts"),
			recursive: true,
		});
	}

	await Promise.all([
		cp(join(rootDirectory, "LICENSE.md"), join(stagingDirectory, "LICENSE.md")),
		cp(join(rootDirectory, "README.md"), join(stagingDirectory, "README.md")),
		writeFile(
			join(stagingDirectory, "package.json"),
			`${JSON.stringify(manifest, null, 2)}\n`,
		),
	]);

	await rewriteSelfImports(join(stagingDirectory, "dist"));
}

function createPublishedManifest(
	sourceManifest: PackageManifest,
	releasePackage: ReleasePackage,
): PackageManifest {
	const manifest: PackageManifest = {
		...sourceManifest,
		name: releasePackage.publishedName,
		version,
		private: false,
		publishConfig: {
			access: values.access as "public" | "restricted",
			registry,
		},
	};

	manifest.devDependencies = undefined;
	manifest.scripts = undefined;

	manifest.dependencies = resolveDependencyMap(
		sourceManifest.dependencies,
		releasePackage.publishedName,
	);
	manifest.peerDependencies = resolveDependencyMap(
		sourceManifest.peerDependencies,
		releasePackage.publishedName,
	);
	manifest.optionalDependencies = resolveDependencyMap(
		sourceManifest.optionalDependencies,
		releasePackage.publishedName,
	);

	if (releasePackage.publishedName === "@nodellaai/better-auth") {
		manifest.dependencies = {
			...manifest.dependencies,
			"@better-auth/core": `npm:@nodellaai/better-auth-core@${version}`,
		};
	}

	if (releasePackage.publishedName === "@nodellaai/better-auth-api-key") {
		const peerDependencies = Object.fromEntries(
			Object.entries(manifest.peerDependencies ?? {}).filter(
				([name]) => name !== "@better-auth/core" && name !== "better-auth",
			),
		);

		manifest.dependencies = {
			...manifest.dependencies,
			"@better-auth/core": `npm:@nodellaai/better-auth-core@${version}`,
		};
		manifest.peerDependencies = {
			...peerDependencies,
			"@nodellaai/better-auth": version,
		};
	}

	removeEmptyDependencyMaps(manifest);
	return manifest;
}

function resolveDependencyMap(
	dependencies: DependencyMap | undefined,
	publishedName: string,
): DependencyMap | undefined {
	if (!dependencies) return undefined;

	return Object.fromEntries(
		Object.entries(dependencies).map(([name, dependencyVersion]) => {
			if (
				publishedName === "@nodellaai/better-auth-api-key" &&
				name === "better-auth"
			) {
				return ["@nodellaai/better-auth", version];
			}

			return [name, resolveDependencyVersion(name, dependencyVersion)];
		}),
	);
}

function resolveDependencyVersion(name: string, dependencyVersion: string) {
	if (dependencyVersion.startsWith("workspace:")) {
		const workspaceVersion = workspaceVersions.get(name);
		if (!workspaceVersion) {
			throw new Error(`Cannot resolve workspace dependency ${name}.`);
		}

		const range = dependencyVersion.slice("workspace:".length);
		if (range === "*") return workspaceVersion;
		if (range === "^") return `^${workspaceVersion}`;
		if (range === "~") return `~${workspaceVersion}`;
		return range;
	}

	if (dependencyVersion.startsWith("catalog:")) {
		const catalogName = dependencyVersion.slice("catalog:".length);
		const catalog = catalogName
			? workspaceCatalogs.catalogs?.[catalogName]
			: workspaceCatalogs.catalog;
		const catalogVersion = catalog?.[name];

		if (!catalogVersion) {
			throw new Error(
				`Cannot resolve ${dependencyVersion || "catalog"} dependency ${name}.`,
			);
		}

		return catalogVersion;
	}

	return dependencyVersion;
}

function removeEmptyDependencyMaps(manifest: PackageManifest) {
	for (const key of [
		"dependencies",
		"peerDependencies",
		"optionalDependencies",
	] as const) {
		if (manifest[key] && Object.keys(manifest[key]).length === 0) {
			manifest[key] = undefined;
		}
	}
}

async function rewriteSelfImports(directory: string) {
	for (const entry of await readdir(directory, { withFileTypes: true })) {
		const path = join(directory, entry.name);
		if (entry.isDirectory()) {
			await rewriteSelfImports(path);
			continue;
		}

		if (!/\.(?:mjs|mts|map)$/.test(entry.name)) continue;

		const source = await readFile(path, "utf8");
		const rewritten = source.replace(
			/(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(["'])better-auth((?:\/[^"']*)?)\2/g,
			(_match, prefix: string, quote: string, subpath: string) =>
				`${prefix}${quote}@nodellaai/better-auth${subpath}${quote}`,
		);

		if (rewritten !== source) {
			await writeFile(path, rewritten);
		}
	}
}

async function loadWorkspaceVersions() {
	const versions = new Map<string, string>();
	const packagesDirectory = join(rootDirectory, "packages");

	for (const entry of await readdir(packagesDirectory, {
		withFileTypes: true,
	})) {
		if (!entry.isDirectory()) continue;

		try {
			const manifest = await readManifest(
				join(packagesDirectory, entry.name, "package.json"),
			);
			versions.set(manifest.name, manifest.version);
		} catch (error) {
			if (
				error instanceof Error &&
				"code" in error &&
				error.code === "ENOENT"
			) {
				continue;
			}
			throw error;
		}
	}

	return versions;
}

async function readManifest(path: string) {
	return JSON.parse(await readFile(path, "utf8")) as PackageManifest;
}

async function run(command: string[], cwd: string) {
	console.log(`\n$ ${command.join(" ")} (${cwd})`);
	const process = Bun.spawn(command, {
		cwd,
		env: Bun.env,
		stderr: "inherit",
		stdout: "inherit",
	});
	const exitCode = await process.exited;

	if (exitCode !== 0) {
		throw new Error(
			`Command failed with exit code ${exitCode}: ${command.join(" ")}`,
		);
	}
}
