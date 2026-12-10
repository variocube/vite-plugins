# Vite Plugins

Vite plugins for Variocube applications

## splash

Adds the Variocube splash screen to the `index.html`. Make sure to remove the splash screen with `removeSplash` or `render` from `@variocube/app-ui`.

The splash follows the system preference (`prefers-color-scheme`). To override it, set `data-color-scheme="light"` or
`data-color-scheme="dark"` on the `<html>` element; any other value, or no attribute, leaves the system preference in
effect. The plugin only honours the attribute, the app sets it. Do so in an inline script in the `<head>` of
`index.html`, so it is in place before the splash paints:

```html
<script>
	try {
		const scheme = JSON.parse(localStorage.getItem("variocube-palette-mode"));
		if (scheme === "light" || scheme === "dark") {
			document.documentElement.setAttribute("data-color-scheme", scheme);
		}
	} catch (e) {
		// storage unavailable or value malformed: the system preference applies
	}
</script>
```

`@variocube/app-ui` keeps the user's chosen mode in `localStorage` under `variocube-palette-mode`, JSON-encoded
(`"dark"` with the quotes), hence the `JSON.parse`; an app that stores a plain string drops it. `null` or a missing key
means no choice, so the splash follows the system preference. That matches the app only when its automatic mode is the
system preference. An app with `ignoreSystemMode` or a single-mode branding should also set the attribute to its default
or only mode when nothing usable is stored, and override a stored mode its branding does not offer.

## rewrite

Rewrites URLs for paths that are not found, even in nested pages (multipage apps).

Vite provides a fallback to `index.html` only for the root page. With this plug-in we
can enable the same behavior for nested pages.

## topLevelAwaitGuard

Fails the build when a module with a top-level `await` is loaded only through dynamic imports, i.e. it is not in the
static imports of the entry chunk.

Safari before 27 and WPE WebKit before the fix break when two modules import such a module at the same time while it is
still evaluating ([WebKit bug 242740](https://bugs.webkit.org/show_bug.cgi?id=242740)): the page fails with "Cannot
access uninitialized variable". `@variocube/app-ui` 2.x's Temporal module has a top-level `await` (it loads the Temporal
polyfill where needed), so an app that imports it only from lazy chunks crashes on those browsers as soon as two of the
chunks load at once, e.g. two pages preloaded in parallel. Playwright's current WebKit doesn't have the bug, so tests
can't catch it; the guard checks the build output instead.

It works on Vite 7 (Rollup) and Vite 8 (Rolldown).

Enable it in every app on `@variocube/app-ui` 2.x that code-splits (lazy routes, `import()`):

```ts
import {topLevelAwaitGuard} from "@variocube/vite-plugins";

export default defineConfig({
	plugins: [/* ... */, topLevelAwaitGuard()],
});
```

When it fires, the error names the module, its chunk and the entry. Use one of the module's exports at the top level of
the entry, so the entry imports it statically and evaluates it before any lazy chunk loads. For app-ui's Temporal
module, for example:

```ts
import {Now} from "@variocube/app-ui";

// Loads app-ui's Temporal module (top-level await) before any lazy chunk: WebKit bug 242740.
if (typeof Now.instant != "function") {
	throw new Error("Temporal is not available");
}
```

A bare `import "@variocube/app-ui"` or an unused import isn't enough: app-ui is `"sideEffects": false`, so the bundler
drops it.
