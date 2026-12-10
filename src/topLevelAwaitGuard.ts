import {relative} from "node:path";
import type {Plugin, Rollup} from "vite";

interface AstNode {
	type: string;
	[key: string]: unknown;
}

function isAstNode(value: unknown): value is AstNode {
	return typeof value == "object" && value !== null && typeof (value as { type?: unknown }).type == "string";
}

const FUNCTION_NODES = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]);

/**
 * Whether the program has an `await` outside every function: `await x`, `for await` or `await using`. Class bodies
 * need no special case: their methods are functions, and their field initializers and static blocks can't `await`.
 */
function hasTopLevelAwait(program: AstNode): boolean {
	const stack: unknown[] = [program];
	while (stack.length > 0) {
		const value = stack.pop();
		if (Array.isArray(value)) {
			stack.push(...value);
			continue;
		}
		if (!isAstNode(value) || FUNCTION_NODES.has(value.type)) {
			continue;
		}
		if (
			value.type == "AwaitExpression"
			|| (value.type == "ForOfStatement" && value.await === true)
			|| (value.type == "VariableDeclaration" && value.kind == "await using")
		) {
			return true;
		}
		for (const child of Object.values(value)) {
			if (typeof child == "object" && child !== null) {
				stack.push(child);
			}
		}
	}
	return false;
}

/** The chunks reachable from `start` through the given import lists, `start` included. */
function closure(bundle: Rollup.OutputBundle, start: Rollup.OutputChunk, dynamic: boolean): Set<Rollup.OutputChunk> {
	const chunks = new Set<Rollup.OutputChunk>();
	const pending = [start];
	for (let chunk = pending.pop(); chunk; chunk = pending.pop()) {
		if (chunks.has(chunk)) {
			continue;
		}
		chunks.add(chunk);
		for (const fileName of dynamic ? [...chunk.imports, ...chunk.dynamicImports] : chunk.imports) {
			const imported = bundle[fileName];
			if (imported?.type == "chunk") {
				pending.push(imported);
			}
		}
	}
	return chunks;
}

/**
 * Fails the build when a chunk with a module that has a top-level `await` is not statically imported by an entry chunk
 * (directly or through other chunks), but only loaded through dynamic imports.
 *
 * Safari before 27 and WPE WebKit before the fix (WebKit bug 242740) fail with "Cannot access uninitialized variable"
 * when two modules import such a module at the same time while it is still evaluating, e.g. two lazy chunks loaded in
 * parallel. A module the entry imports statically is evaluated before the entry runs, so no later dynamic import waits
 * for it. `@variocube/app-ui` 2.x's Temporal module is such a module. Playwright's WebKit doesn't have the bug, so tests
 * can't catch it; this guard does, at build time.
 */
export function topLevelAwaitGuard(): Plugin {
	let root = "";
	const modulesWithTopLevelAwait = new Set<string>();
	return {
		name: "@variocube/vite-plugins:top-level-await-guard",
		apply: "build",
		configResolved(config) {
			root = config.root;
		},
		buildStart() {
			modulesWithTopLevelAwait.clear();
		},
		// Every module this hook gets is JavaScript (Vite turns CSS, JSON and assets into JS modules before), so its code
		// can be parsed. On Rolldown (Vite 8) the code is parsed here: its `ast` getter throws ("UNSUPPORTED:
		// ModuleInfo#ast") instead of returning null, so `ast` must not even be read, nor destructured. Rollup (Vite 7)
		// gives its AST. Without code there is nothing to check, and the guard says so instead of passing silently.
		moduleParsed(info) {
			const {id, code} = info;
			if (code == null) {
				this.error(`The bundler gives no code for ${id}, so top-level awaits can't be checked.`);
			}
			if (!code.includes("await")) {
				return;
			}
			const ast = "rolldownVersion" in this.meta ? this.parse(code) : (info.ast ?? this.parse(code));
			if (hasTopLevelAwait(ast as unknown as AstNode)) {
				modulesWithTopLevelAwait.add(id);
			}
		},
		// Checked once the bundle is written rather than in `generateBundle`: an error there leaves nothing written, so a
		// plugin whose `closeBundle` expects the output (e.g. vite-plugin-favicons-inject) fails too, and its error replaces
		// this one.
		writeBundle(_options, bundle) {
			const problems: string[] = [];
			for (const entry of Object.values(bundle)) {
				if (entry.type != "chunk" || !entry.isEntry) {
					continue;
				}
				const staticChunks = closure(bundle, entry, false);
				for (const chunk of closure(bundle, entry, true)) {
					if (staticChunks.has(chunk)) {
						continue;
					}
					const modules = chunk.moduleIds.filter(id =>
						modulesWithTopLevelAwait.has(id) && chunk.modules[id]?.renderedLength
					);
					if (modules.length > 0) {
						const names = modules.map(id => relative(root, id)).join(", ");
						problems.push(`${chunk.fileName} (${names}), loaded only dynamically by ${entry.fileName}`);
					}
				}
			}
			if (problems.length > 0) {
				this.error(
					"Modules with a top-level await are not statically imported by the entry:\n  "
						+ problems.join("\n  ")
						+ "\nSafari before 27 and WPE WebKit before the fix fail with \"Cannot access uninitialized "
						+ "variable\" when two chunks import such a module at the same time (WebKit bug 242740). Use an "
						+ "export of the module at the top level of the entry (e.g. `Now` from @variocube/app-ui for its "
						+ "Temporal module; a bare import is dropped from a package without side effects), so the entry "
						+ "loads it before any lazy chunk.",
				);
			}
		},
	};
}
