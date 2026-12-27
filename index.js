#!/usr/bin/env bun

import { mkdirSync, rmSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { builtinModules } from 'node:module';
import path from 'node:path';
import yargs from 'yargs';
import { hideBin } from 'yargs/helpers';
import { rollup } from 'rollup';
import resolve from '@rollup/plugin-node-resolve';
import commonjs from '@rollup/plugin-commonjs';
import terser from '@rollup/plugin-terser';
import { dts } from 'rollup-plugin-dts';

const nodeBuiltins = new Set([
  ...builtinModules,
  ...builtinModules.map((m) => (m.startsWith('node:') ? m : `node:${m}`)),
]);
const isNodeBuiltin = (id) => id.startsWith('node:') || nodeBuiltins.has(id);

function resolveExportTarget(target, conditions) {
  if (!target) return null;
  if (typeof target === 'string') return target;
  if (typeof target === 'object') {
    for (const cond of conditions) {
      if (target[cond]) {
        const resolved = resolveExportTarget(target[cond], conditions);
        if (resolved) return resolved;
      }
    }
    if (target.default) {
      return resolveExportTarget(target.default, conditions);
    }
  }
  return null;
}

function resolveEntryPoint(pkgDir, pkgJson, mode) {
  const exp =
    pkgJson.exports?.['.'] ??
    (typeof pkgJson.exports === 'string' ||
    (pkgJson.exports && !Object.keys(pkgJson.exports).some((k) => k.startsWith('.')))
      ? pkgJson.exports
      : null);

  let relPath = null;

  if (mode === 'web') {
    relPath =
      resolveExportTarget(exp, ['browser', 'import', 'module', 'default']) ||
      (typeof pkgJson.browser === 'string' ? pkgJson.browser : null) ||
      pkgJson.module ||
      pkgJson.main ||
      'index.js';
  } else if (mode === 'node-esm') {
    relPath =
      resolveExportTarget(exp, ['node', 'import', 'module', 'default']) ||
      pkgJson.module ||
      pkgJson.main ||
      'index.js';
  } else {
    relPath =
      resolveExportTarget(exp, ['node', 'require', 'default']) ||
      pkgJson.main ||
      'index.js';
  }

  return path.join(pkgDir, relPath);
}

function resolveTypesEntry(pkgDir, pkgJson, fallbackEntry) {
  const exp = pkgJson.exports?.['.'];

  if (exp && typeof exp === 'object') {
    if (typeof exp.types === 'string') {
      return path.join(pkgDir, exp.types);
    }
    const nested =
      exp.node?.types ||
      exp.import?.types ||
      exp.default?.types ||
      exp.require?.types;
    if (typeof nested === 'string') {
      return path.join(pkgDir, nested);
    }
  }

  if (pkgJson.types || pkgJson.typings) {
    return path.join(pkgDir, pkgJson.types || pkgJson.typings);
  }

  return fallbackEntry.replace(/\.(m?js|cjs)$/, '.d.ts');
}

async function withInstalledPackage(pkgName, fn) {
  const tempDir = mkdtempSync(path.join(tmpdir(), 'lean-libs-'));
  try {
    console.log(`📦 Preparing temp directory at ${tempDir}...`);
    Bun.spawnSync(['bun', 'init', '-y'], { cwd: tempDir });

    console.log(`⬇️  Installing ${pkgName}...`);
    const installRes = Bun.spawnSync(['bun', 'add', pkgName], { cwd: tempDir });
    if (installRes.exitCode !== 0) {
      throw new Error(`Failed to install package: ${installRes.stderr.toString()}`);
    }

    const pkgDir = path.join(tempDir, 'node_modules', pkgName);
    const pkgJson = await Bun.file(path.join(pkgDir, 'package.json')).json();

    await fn({ pkgDir, pkgJson, safeName: pkgName.replace('/', '-') });
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

async function bundleDts(pkgName, pkgDir, pkgJson, fallbackEntry) {
  const typesEntry = resolveTypesEntry(pkgDir, pkgJson, fallbackEntry);
  if (!(await Bun.file(typesEntry).exists())) {
    console.warn(`⚠️  No type definitions found for ${pkgName}. Skipping .d.ts generation.`);
    return null;
  }

  console.log(`📝 Bundling type definitions from ${path.relative(pkgDir, typesEntry)}...`);
  const dtsBundle = await rollup({
    input: typesEntry,
    plugins: [
      resolve({
        extensions: ['.d.ts', '.ts', '.js'],
        preferBuiltins: false,
      }),
      dts({ respectExternal: true }),
    ],
    external: (id) =>
      isNodeBuiltin(id) ||
      (!id.startsWith('.') && !id.startsWith('/') && !id.includes(pkgName)),
  });

  const { output } = await dtsBundle.generate({ format: 'es' });
  await dtsBundle.close();
  return output[0].code;
}

async function runWeb(argv) {
  const pkgName = argv.package;
  const globalName =
    argv['global-name'] || pkgName.replace(/[@\/\-]/g, '_').replace(/^_+/, '');
  const jsOutDir = path.resolve(process.cwd(), argv['js-out']);
  const dtsOutDir = path.resolve(process.cwd(), argv['dts-out']);

  await withInstalledPackage(pkgName, async ({ pkgDir, pkgJson, safeName }) => {
    const entryPoint = resolveEntryPoint(pkgDir, pkgJson, 'web');
    const jsOutputFile = path.join(jsOutDir, `${safeName}.umd${argv.minify ? '.min' : ''}.js`);
    const dtsOutputFile = path.join(dtsOutDir, `${safeName}.d.ts`);
    const outputs = [];

    mkdirSync(jsOutDir, { recursive: true });
    mkdirSync(dtsOutDir, { recursive: true });

    console.log(`⚡ Bundling Web UMD → ${jsOutputFile}...`);
    const jsBundle = await rollup({
      input: entryPoint,
      plugins: [
        resolve({
          browser: true,
          preferBuiltins: false,
          exportConditions: ['browser', 'import', 'module', 'default'],
        }),
        commonjs(),
        ...(argv.minify ? [terser()] : []),
      ],
    });

    await jsBundle.write({
      file: jsOutputFile,
      format: 'umd',
      name: globalName,
      exports: 'auto',
      sourcemap: false,
    });
    await jsBundle.close();

    // Append global-export helper after minification
    const extra = `
// Ensure the main export is also available directly on the global
if (typeof ${globalName} === 'object' && ${globalName} !== null) {
  if ('${globalName}' in ${globalName}) {
    window.${globalName} = ${globalName}['${globalName}'];
  }
}
`;
    await Bun.write(jsOutputFile, (await Bun.file(jsOutputFile).text()) + extra);
    outputs.push(jsOutputFile);

    const bundledDts = await bundleDts(pkgName, pkgDir, pkgJson, entryPoint);
    if (bundledDts) {
      const typeAlias =
        globalName.charAt(0).toUpperCase() +
        globalName.slice(1).replace(/[^a-zA-Z0-9]/g, '');

      const globalDeclaration = `

type ${typeAlias}Type = typeof ${globalName};

declare global {
  interface Window {
    ${globalName}: ${typeAlias}Type;
  }
  var ${globalName}: ${typeAlias}Type;
}
`;
      await Bun.write(dtsOutputFile, bundledDts + globalDeclaration);
      outputs.push(dtsOutputFile);
    }

    console.log(`✅ Success! Outputs written to:\n${outputs.map((f) => ` - ${f}`).join('\n')}`);
  });
}

async function runNode(argv) {
  const pkgName = argv.package;
  const format = argv.format;
  const outDir = path.resolve(process.cwd(), argv.out);
  const dtsOutDir = argv['dts-out'] ? path.resolve(process.cwd(), argv['dts-out']) : outDir;

  await withInstalledPackage(pkgName, async ({ pkgDir, pkgJson, safeName }) => {
    const entryPoint = resolveEntryPoint(
      pkgDir,
      pkgJson,
      format === 'cjs' ? 'node-cjs' : 'node-esm'
    );
    const ext = format === 'cjs' ? 'cjs' : 'mjs';
    const dtsExt = format === 'cjs' ? 'd.cts' : 'd.mts';
    const nodeOutputFile = path.join(outDir, `${safeName}.${ext}`);
    const nodeDtsFile = path.join(dtsOutDir, `${safeName}.${dtsExt}`);
    const outputs = [];

    mkdirSync(outDir, { recursive: true });
    mkdirSync(dtsOutDir, { recursive: true });

    console.log(`🟢 Bundling Node (${format.toUpperCase()}) → ${nodeOutputFile}...`);
    const nodeBundle = await rollup({
      input: entryPoint,
      external: (id) => isNodeBuiltin(id),
      plugins: [
        resolve({
          browser: false,
          preferBuiltins: true,
          exportConditions:
            format === 'cjs'
              ? ['node', 'require', 'default']
              : ['node', 'import', 'module', 'default'],
        }),
        commonjs(),
        ...(argv.minify ? [terser()] : []),
      ],
    });

    await nodeBundle.write({
      file: nodeOutputFile,
      format: format === 'cjs' ? 'cjs' : 'es',
      exports: 'auto',
      sourcemap: false,
    });
    await nodeBundle.close();
    outputs.push(nodeOutputFile);

    const bundledDts = await bundleDts(pkgName, pkgDir, pkgJson, entryPoint);
    if (bundledDts) {
      await Bun.write(nodeDtsFile, bundledDts);
      outputs.push(nodeDtsFile);
    }

    console.log(`✅ Success! Outputs written to:\n${outputs.map((f) => ` - ${f}`).join('\n')}`);
  });
}

try {
  await yargs(hideBin(process.argv))
    .scriptName('lean-libs')
    .command(
      'web <package>',
      'Bundle an npm package as a browser UMD file with global Window types',
      (y) =>
        y
          .positional('package', {
            describe: 'The npm package name to bundle (e.g., colord)',
            type: 'string',
          })
          .option('js-out', {
            alias: 'j',
            describe: 'Output directory for the UMD JS bundle',
            type: 'string',
            default: 'public/libs',
          })
          .option('dts-out', {
            alias: 'd',
            describe: 'Output directory for the global .d.ts types',
            type: 'string',
            default: 'src/types',
          })
          .option('global-name', {
            alias: 'g',
            describe: 'Global window variable name for UMD (defaults to package name)',
            type: 'string',
          })
          .option('minify', {
            alias: 'm',
            describe: 'Minify the UMD bundle (use --no-minify to disable)',
            type: 'boolean',
            default: true,
          }),
      runWeb
    )
    .command(
      'node <package>',
      'Bundle an npm package as a vendored Node module (ESM or CJS)',
      (y) =>
        y
          .positional('package', {
            describe: 'The npm package name to bundle (e.g., colord)',
            type: 'string',
          })
          .option('format', {
            alias: 'f',
            describe: 'Output module format',
            choices: ['esm', 'cjs'],
            default: 'esm',
          })
          .option('out', {
            alias: 'o',
            describe: 'Output directory for the Node bundle',
            type: 'string',
            default: 'vendor/libs',
          })
          .option('dts-out', {
            alias: 'd',
            describe: 'Output directory for .d.mts/.d.cts types (defaults to --out)',
            type: 'string',
          })
          .option('minify', {
            alias: 'm',
            describe: 'Minify the Node bundle',
            type: 'boolean',
            default: false,
          }),
      runNode
    )
    .demandCommand(1, 'Specify a command: "web" or "node"')
    .strict()
    .help()
    .parseAsync();
} catch (err) {
  console.error(`❌ Error: ${err.message}`);
  process.exit(1);
}