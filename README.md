# lean-libs

`lean-libs` makes npm libraries easy to use in static, vendored, and zero-dependency projects.

It takes an npm package, *or a local entry file for tree-shaking*, and bundles it with TypeScript definitions directly into your project, targeting either the **browser (UMD)** or **Node.js (ESM/CJS)**.

Useful for **Astro, static sites, Web Components, Node scripts, and projects that don't want runtime package dependencies.**

## Installation

```bash
bun install -g git+https://github.com/avrint/lean-libs.git
```

## Usage

Run `lean-libs` from your project using either the `web` or `node` command:

```bash
# Browser UMD bundle + global Window types
lean-libs web colord

# Vendored Node ESM bundle (.mjs) + paired types (.d.mts)
lean-libs node colord
```

`<target>` can be either:

- An **npm package name** (e.g., `colord`, `chart.js`)  *installed in a temporary directory so nothing is added to your project's dependencies.*
- A **local entry file** (e.g., `./index.js`, `./lodash-subset.ts`) *bundled from your local `node_modules` for better tree-shaking.*

## Commands & Options

### `web <target> [options]`

Bundles a browser-ready UMD file (`<name>.umd.min.js`) and TypeScript definitions (`<name>.d.ts`) with global `Window` declarations.

| Option | Alias | Default | Description |
| --- | --- | --- | --- |
| `--name` | `-n` | Package / file name | Override the output filename (without extension) |
| `--js-out` | `-j` | `public/libs` | Output directory for the UMD JS bundle |
| `--dts-out` | `-d` | `src/types` | Output directory for the global `.d.ts` types |
| `--global-name` | `-g` | Name / package | Global `window` variable name for UMD |
| `--minify` | `-m` | `true` | Minify the UMD bundle (use `--no-minify` to disable) |

### `node <target> [options]`

Bundles a vendored Node.js module (`<name>.mjs` or `<name>.cjs`) with Node built-ins kept external, plus matching `.d.mts` / `.d.cts` types placed right beside it for automatic TypeScript resolution.

| Option | Alias | Default | Description |
| --- | --- | --- | --- |
| `--name` | `-n` | Package / file name | Override the output filename (without extension) |
| `--format` | `-f` | `esm` | Output module format (`esm` or `cjs`) |
| `--out` | `-o` | `vendor/libs` | Output directory for the Node bundle |
| `--dts-out` | `-d` | Same as `--out` | Output directory for `.d.mts` / `.d.cts` types |
| `--minify` | `-m` | `false` | Minify the Node bundle |

## Examples

Custom web output locations and global variable:

```bash
lean-libs web colord -j static/vendor -d src/typings -g Colord
```

Unminified web bundle for debugging:

```bash
lean-libs web colord --no-minify
```

Vendored Node CommonJS bundle, minified:

```bash
lean-libs node colord -f cjs -o lib/vendor -m
```

### Tree-shaking with a local entry file

Create an entry file that re-exports only the submodules you need:

```js
// ./index.js
export { debounce, throttle } from 'lodash-es';
```

Then pass the file path instead of a package name (use `--name` to give the output a clearer filename):

```bash
lean-libs web ./index.js --name lodash-subset --global-name _
lean-libs node ./index.js --name lodash-subset
```

> **Types for local entries:** Pass a `.ts` entry file or place a sibling `.d.ts` / `.d.mts` / `.d.cts` file next to your `.js` entry so `lean-libs` can bundle and inline the exported types.

## Why lean-libs?

Use npm libraries **without turning your project into an npm application**.

Keep the source project lean while still benefiting from the ecosystem of existing libraries.

## License

MIT