---
title: Upgrading to v2
description: Move a Nuxt module from v1 to v2 of `@nuxt/module-builder`, which builds with tsdown.
---

This guide moves a Nuxt module from v1 to v2 of `@nuxt/module-builder`. Follow the steps in order. Each step that doesn't apply to every module starts with its condition, so you can skip it. If you followed a link from a build message, see [Build messages](#build-messages).

## What changes in v2

v2 builds your module with [tsdown](https://tsdown.dev) instead of unbuild. The layout of `src` and `dist` stays the same. Most other changes follow from one fact: Nuxt 5 loads a module's sources with Node as written.

- A `tsdown.config.ts` with the `builder()` plugin replaces `build.config.ts`, and `tsdown` replaces `nuxt-module-build build`.
- `src/module.ts` and the files that it imports have to load with Node, so relative imports carry their extension.
- Stub builds are removed. With pnpm or Yarn 4, `package.json` points at your sources while you develop. With other package managers, `tsdown --watch` rebuilds `dist`.
- The output is ES modules only, with `.d.mts` declarations for the module entry and no `module.cjs`.
- `nuxt-module-build prepare` generates a tsconfig for each part of the module, and `vue-tsc -b` checks each part with the types it has in an app.

## Before you start

- Use Node `^22.18.0 || ^24.11.0 || >=26.0.0`, locally and in CI.
- Find out which package manager packs your module when you publish it: the one whose `pack` or `publish` command your release script or workflow runs. A release tool, such as release-it, uses npm unless its config or docs name another. Step 6 depends on it.
- The steps use `pnpm`. Use your module's own package manager instead. Run commands with its `exec`, such as `pnpm exec tsdown`, and scripts with its `run`, such as `pnpm run dev:prepare`. With Yarn 1, write `yarn add -D`, `yarn remove`, `yarn tsdown`, and `npx publint` for `pnpm add -D`, `pnpm remove`, `pnpm exec tsdown`, and `pnpm dlx publint`, and `yarn pack --filename my-module-1.0.0.tgz` for `pnpm pack`.
- The steps write the builder's command as `nuxt-module-build`, and apply to its other names, such as `nuxt-build-module` and `nuxi module-build`.

## Steps

### Step 1: Install v2 and `tsdown`

Install v2 together with `tsdown`, which is a peer dependency:

```bash
pnpm add -D --ignore-workspace-root-check @nuxt/module-builder@^2.0.0-alpha.0 tsdown@^0.23.7
```

- `--ignore-workspace-root-check` lets `pnpm add` install at the root of a pnpm workspace, and has no effect elsewhere. Yarn 1 takes `-W` there instead.
- If your module is a package of a monorepo, such as `packages/my-module`, run the command in the module's directory. Or add both packages to the catalog that the module's `package.json` uses.
- If pnpm's `minimumReleaseAge` fails the install with `ERR_PNPM_NO_MATURE_MATCHING_VERSION`, add the `<package>@<version>` that the error names to `minimumReleaseAgeExclude` in `pnpm-workspace.yaml`. Then install again. Without an error, the same setting can install an older v2 release than the latest one.
- If Yarn's `npmMinimalAgeGate` fails the install with `YN0016`, add the package that the error names to `npmPreapprovedPackages` in `.yarnrc.yml`. Then install again.
- If pnpm fails with `ERR_PNPM_CATALOG_VERSION_MISMATCH`, set the version of the package that it names in the catalog of `pnpm-workspace.yaml` to the one in the command. Then run `pnpm install`.

Then change the other dependencies:

- If `unbuild` is in `devDependencies`, run `pnpm remove unbuild`. Remove `mkdist` and `jiti` too, if only the builder used them.
- If a file other than `build.config.ts` imports `unbuild`, `mkdist`, `jiti`, `defu`, or `magic-regexp`, add that package to its dependencies. v2 doesn't install them any more.
- If `src/runtime` contains `.scss` or `.sass` files, run `pnpm add -D --ignore-workspace-root-check sass`. v2 compiles them with your module's own `sass` or `sass-embedded`.

### Step 2: Move the build options into `tsdown.config.ts`

Create a `tsdown.config.ts` in the module root. A module without build options needs only the `builder()` plugin:

```ts [tsdown.config.ts]
import { builder } from '@nuxt/module-builder/tsdown'
import { defineConfig } from 'tsdown'

export default defineConfig({
  plugins: [builder()],
})
```

If your module has a `build.config.ts`, or a `build` or `unbuild` field in `package.json`, move their options into this config:

| v1 option | In `tsdown.config.ts` |
| --- | --- |
| `entries` | `builder({ entries })`, in the same shapes |
| `externals` | `builder({ externals })` |
| `replace` and `rollup.replace` | `builder({ replace })` |
| `sourcemap` | `sourcemap` |
| `hooks['build:before']` | tsdown's `hooks['build:prepare']`, where `ctx.options.cwd` is the module root |
| `hooks['build:done']` | tsdown's `hooks['build:done']` |
| `hooks['rollup:done']` that renames files | `package.json` paths that point at the files the build emits |
| `hooks['rollup:done']` that adds files | a plugin that [emits the extra files](./4.configuration.md#extra-files-in-the-output), unless only a `require` condition, which step 3 removes, used them |
| `hooks['rollup:options']` | the tsdown option that it sets, such as `treeshake: false` |
| `rollup.inlineDependencies` | a list: tsdown's `deps.onlyBundle`. `true`: `deps.onlyBundle: false`. `false`: nothing, drop it |
| `failOnWarn` | tsdown's `failOnWarn` |
| `declaration` | nothing: the build always writes declarations |
| `rollup.emitCJS: false`, `rollup.cjsBridge`, `rollup.output.exports` | nothing: they only change CommonJS output |
| an entry's `esbuild` JSX options | nothing: [JSX](./6.output.md#jsx) stays for the app to compile |
| `hooks['mkdist:*']`, `name`, `parallel` | nothing: drop them |
| any other option | see [Unsupported build options](#unsupported-build-options) |

For example, this `build.config.ts`:

```ts [build.config.ts]
import { defineBuildConfig } from 'unbuild'

export default defineBuildConfig({
  entries: ['./src/utils'],
  externals: ['shiki'],
  hooks: {
    'build:before': ctx => generateTypes(ctx.options.rootDir),
  },
})
```

becomes this `tsdown.config.ts`:

```ts [tsdown.config.ts]
import { builder } from '@nuxt/module-builder/tsdown'
import { defineConfig } from 'tsdown'

export default defineConfig({
  hooks: {
    'build:prepare': ctx => generateTypes(ctx.options.cwd),
  },
  plugins: [
    builder({
      entries: ['./src/utils'],
      externals: ['shiki'],
    }),
  ],
})
```

- If both `build.config.ts` and a field of `package.json` hold options, move the options of both. List each external once.
- The build never bundles the packages in `dependencies`, `peerDependencies`, and `optionalDependencies`, their subpaths, Node builtins, `@nuxt/kit`, `@nuxt/schema`, `nuxt`, `vue`, `#app`, `#build/*`, and `#imports`. Drop the externals that are among these, and those that no bundled entry imports by value. The build never bundles a type-only import. Keep the rest in `builder({ externals })`.
- The build fails when it bundles any other package from `node_modules`, `devDependencies` included. See [Bundled packages](#bundled-packages).
- `src/module` is always built: leave it out of `entries`. Drop `addRelativeDeclarationExtensions` from directory entries. With no externals left, leave out `externals`.
- Relative imports in `tsdown.config.ts` carry their extension, because `prepare` loads the file with Node.

Then delete `build.config.ts`, and remove the `build` or `unbuild` field. With a `tsdown.config.ts`, the build fails while either of them is still there.

### Step 3: Update the paths in `package.json`

v2 emits ES modules only, and writes the module entry's declarations as `.d.mts` files. In `exports`, `main`, `types`, and `typesVersions`:

- Replace `.d.ts` with `.d.mts` in the paths of `types.d.ts`, `module.d.ts`, and the declarations of each other bundled entry, such as `utils.d.ts`. Other `.d.ts` paths stay as they are.
- Replace `module.cjs`, or a name that a removed `rollup:done` hook gave it such as `module.js`, with `module.mjs`. Remove the other `.cjs` paths and `require` conditions. Keep the other conditions, such as `default`.
- Point the root export's `types` condition at `./dist/types.d.mts`, in place of any other path such as `./dist/module.d.mts`, as below. A root export that is a string becomes an object.

```json [package.json]
{
  "exports": {
    ".": {
      "types": "./dist/types.d.mts",
      "import": "./dist/module.mjs"
    }
  },
  "main": "./dist/module.mjs"
}
```

Remove the top-level `types` field and `typesVersions`. Only projects that type check with `"moduleResolution": "node"` (`node10`) read them in place of `exports`, and a Nuxt app isn't one. attw then reports `NoResolution` under `node10` for each subpath, and an `InternalResolutionError` under `node10` for each import of the package's own subpaths in its declarations. Step 10 leaves both out.

If your module's maintainers know of a `node10` consumer, keep them instead. Set `types` to `./dist/types.d.mts`. In `typesVersions`, write each key without `./`, such as `"runtime"` rather than `"./runtime"`, and each path with its full file name, such as `./dist/utils.d.mts` rather than `dist/utils`.

After each build, a warning lists any other path in these fields that the build didn't produce. Add the entry that produces it in step 2, or remove the path.

### Step 4: Make module code load with Node

`nuxt-module-build prepare` and the build load module code with Node, as Nuxt 5 does. Module code is `src/module.ts`, every file that it imports by value (runtime files included), and `tsdown.config.ts`. With the source exports of step 6, it also includes each bundled entry that `exports` or `imports` points at, and the files that it imports by value. `prepare` lists each import and each piece of syntax in these files that Node can't load. Change only what it lists:

- Add the file's extension to a relative import: `./utils` becomes `./utils.ts`, and `./dir` becomes `./dir/index.ts`.
- Replace imports through tsconfig `paths` aliases with relative imports, or with entries in the `imports` field of `package.json`.
- Rewrite `enum`, `namespace` with values, parameter properties, `<Type>value` assertions, `import x = require()`, `export =`, and decorators.
- Import JSON with an import attribute, and read properties from its default export.
- Move values that module code imports from `.vue`, `.tsx`, or `.jsx` files into `.ts` files.
- Move code that needs values from `#app`, `#imports`, or `#build/*` into a runtime file that the module adds, such as a plugin. Type imports from them can stay.

```ts [src/module.ts]
// before
import { version } from '../package.json'
import { resolveOptions } from './options'
import { addComponents } from './components'

// after
import pkg from '../package.json' with { type: 'json' }
import { resolveOptions } from './options.ts'
import { addComponents } from './components/index.ts'
```

[Module code](./5.typescript.md#module-code) shows how to rewrite each of these. Leave type-only relative imports as they are, unless step 6 says otherwise.

Before you run `prepare`:

- If module code imports files that a build hook generates, commit them, or generate them in `dev:prepare` before `nuxt-module-build prepare`. tsdown's hooks don't run for `prepare`.
- If your module is in a monorepo and has no `tsconfig.json` of its own, create the `tsconfig.json` of step 5 now. Otherwise, `prepare` reads the repository root's tsconfig, which can extend a `.nuxt` that doesn't exist yet.

Then run `pnpm exec nuxt-module-build prepare`. Until module code loads with Node, it lists every problem with its file, line, and fix, and doesn't generate `.nuxt`. Fix them all, and run it again to generate `.nuxt`.

### Step 5: Switch to the module's own tsconfigs

`prepare` generates a tsconfig in `.nuxt` for each part of the module. Change `tsconfig.json` to reference them, as follows. Remove its `extends` and `include`. Keep its `compilerOptions` and `exclude` as they are, even where they differ from this example, and add no `exclude` if it has none:

```json [tsconfig.json]
{
  "references": [
    { "path": "./.nuxt/tsconfig.node.json" },
    { "path": "./.nuxt/tsconfig.app.json" },
    { "path": "./.nuxt/tsconfig.server.json" },
    { "path": "./.nuxt/tsconfig.shared.json" }
  ],
  "files": [],
  "exclude": ["dist", "node_modules", "playground"]
}
```

Then adjust the setup to your module:

- `prepare` copies the `compilerOptions` of `tsconfig.json` into every part. Move `types` that only tests use, such as `"vitest/globals"`, out of them. For options of module code only, see [Options of one part](./5.typescript.md#options-of-one-part).
- `prepare` doesn't copy `paths` or `baseUrl`. Move each alias from `paths` into the `imports` field of `package.json`.
- The generated tsconfigs cover `src` and the module's `.d.ts` files. Move a `.d.ts` that is in an excluded directory, such as `test/`, into `src`.
- If your module is in a monorepo, put `tsconfig.json` in the module's directory. Copy into its `compilerOptions` the repository root's `types`, apart from those of a test runner, such as `"vitest/globals"`.

The old type check is the command in a script of the module's own `package.json` that type checked the module root: `vue-tsc --noEmit`, `tsc --noEmit`, or `nuxt typecheck` (`nuxi typecheck`) without a directory. Commands that run in another directory, such as after `cd playground`, or on one, such as `nuxt typecheck playground`, aren't it.

Then run `pnpm exec nuxt-module-build prepare`. Its `NUXT_MB_C0303` note lists the tests and config files that no part includes. The old type check covered a path if the old `tsconfig.json` included it: its `include`, or that of the tsconfig it extends, such as `.nuxt/tsconfig.json`, which includes the whole root, contains the path, and its `exclude` doesn't. With `"files": []` and no `include`, it included nothing.

- If the old check covered none of the listed paths, or there was no old check, add them all to the `exclude` of `tsconfig.json`.
- Otherwise, add a [`tsconfig.test.json`](./5.typescript.md#tests-and-config-files) to `references`. Its `include` lists `./.nuxt/nuxt.d.ts`, `./.nuxt/nuxt.node.d.ts`, and each covered path. Its `exclude` lists `./test/nuxt` and `./test/fixtures` if a covered path contains them, and the old `exclude` entries inside the covered paths. Its `files` lists each setup file that registers matchers or globals for the tests and that this `exclude` leaves out, such as `./test/nuxt/setup.ts`. Add the paths that the old check didn't cover to the `exclude` of `tsconfig.json`.

Run `prepare` again. Then change the type check:

- If `vue-tsc` isn't in `devDependencies`, run `pnpm add -D --ignore-workspace-root-check vue-tsc`.
- Replace the old type check with `vue-tsc -b --noEmit`, and keep the rest of its script: `vitest run && vue-tsc --noEmit && cd playground && vue-tsc --noEmit` becomes `vitest run && vue-tsc -b --noEmit && cd playground && vue-tsc --noEmit`.
- If there is no old type check, add `"test:types": "vue-tsc -b --noEmit"`.

Don't run the type check yet: step 9 runs it after the build, which writes the declarations of subpaths that point at `dist`.

To keep a single `tsconfig.json` that extends `./.nuxt/tsconfig.json` instead, see [Extending .nuxt/tsconfig.json](./5.typescript.md#extending-nuxttsconfigjson).

### Step 6: Choose how the playground loads the module

The playground installs the module by its package name, so it loads whatever `package.json` points at. The package manager that publishes the module decides what that is.

If you publish with pnpm or Yarn 4, point `exports`, `imports`, `main`, and `module` at your sources, and the same fields in `publishConfig` at `dist`. Both publish the fields of `publishConfig` in place of the top-level ones:

```json [package.json]
{
  "exports": {
    ".": { "types": "./.nuxt/module-builder/types.d.mts", "import": "./src/module.ts" },
    "./utils": { "types": "./src/utils.ts", "import": "./src/utils.ts" }
  },
  "main": "./src/module.ts",
  "publishConfig": {
    "exports": {
      ".": { "types": "./dist/types.d.mts", "import": "./dist/module.mjs" },
      "./utils": { "types": "./dist/utils.d.mts", "import": "./dist/utils.mjs" }
    },
    "main": "./dist/module.mjs"
  }
}
```

- `publishConfig.exports` and `publishConfig.imports` replace the top-level fields as a whole, so repeat every subpath, entry, and condition, changed or not. A subpath written as a string stays a string.
- The root export's `types` condition points at `.nuxt/module-builder/types.d.mts`, which `prepare` writes. So does an `imports` entry for `./dist/types.d.mts`.
- Point each other subpath at its source, unless Node or a tool that can't read TypeScript loads it, such as a plain Vite app's `vite.config.ts`, an ESLint config, or a CLI. Keep such a subpath at `dist`. When nothing in the repository shows what loads a subpath, point it at its source, and check that [Node can load it](./7.exports.md#subpaths-that-node-loads-from-source).
- [Which paths point at sources](./7.exports.md#which-paths-point-at-sources) shows how to write wildcard subpaths, subpaths with only `types`, and fields such as `style`.
- If you kept `types` and `typesVersions` in step 3, move `types` into `publishConfig`, and leave `typesVersions` at the top level, pointing at `dist`.
- Change each import in tests and the playground that reaches into `dist`, such as `../dist/runtime/providers/ipx`, to the same path under `src`, without an extension: `../src/runtime/providers/ipx`. Code that reads a built file's contents keeps reading `dist`, as [Code that reaches into `dist`](./3.develop-and-publish.md#code-that-reaches-into-dist) shows.
- If the playground uses Nuxt 5 or sets `future.compatibilityVersion: 5`, its type check also needs extensions on the type-only relative imports that module code reaches. After step 8, run `vue-tsc -b --noEmit` in the playground, add the extension to each import that it reports with TS2835 or TS2834, and repeat until it reports none.

If you publish with npm, Yarn 3 or earlier, or bun, keep `package.json` pointing at `dist`. Step 7 builds `dist` in `dev:prepare`, and `tsdown --watch` rebuilds it while you develop. [Develop and Publish](./3.develop-and-publish.md#preparing-a-checkout) describes both setups.

If the playground's `nuxt.config` lists the module by its package name, and `playground/node_modules` doesn't link the module directory yet, install the module in `playground/package.json` as [Installing the module in the playground](./3.develop-and-publish.md#installing-the-module-in-the-playground) shows.

### Step 7: Update the scripts

In each script and CI workflow that runs the builder, change only the builder's commands, and keep every other command where it is:

- `nuxt-module-build build`, `nuxt-module-build build .`, and `nuxt-module-build` without a subcommand become `tsdown`, which takes no module directory.
- For a module in another directory, run `cd packages/my-module && tsdown`, or keep `nuxt-module-build build packages/my-module`.
- `nuxt-module-build build --stub`: if `package.json` points at your sources, remove it. If it points at `dist`, replace it with `tsdown`, after `nuxt-module-build prepare`.
- `nuxt-module-build prepare --stub` becomes `nuxt-module-build prepare`.
- A script that only ran the stub build, such as `"stub": "nuxt-module-build build --stub ."`, has nothing left to run. Delete it, and remove it from the scripts that run it, such as `pnpm stub &&`. A script that runs other commands too keeps them.
- In `dev:prepare`, run `nuxt-module-build prepare` first, before the build and every `nuxt prepare`. Add it if it isn't there. It's the one command that moves.
- In each script of the module's `package.json` that runs `nuxt dev` or `nuxi dev` on an app, such as a playground, `docs`, or an example, run `nuxt-module-build prepare` before it, unless the script runs `dev:prepare` first. Without `.nuxt`, the app responds to every request with a 500 error. A script that runs another package's script, such as `pnpm -C playground-v5 dev`, and the scripts in other `package.json` files, stay as they are.
- If `package.json` points at your sources and a script runs `attw --pack`, which packs with npm and fails with `NUXT_MB_C0104`, pack with your package manager and run attw on the tarball, as [Checking the package](./3.develop-and-publish.md#checking-the-package) shows.
- If `package.json` points at `dist`, or a subpath stays at `dist` and a command in `dev:prepare` or the tests load it, run `tsdown` in `dev:prepare` right after `nuxt-module-build prepare`.
- The build empties `dist` first, so a command that writes into `dist` has to run after `tsdown`.
- If `package.json` points at your sources, run `tsdown` as a command of `prepack` itself, so that the [pack checks](#publishing-source-exports) run. Add a `prepack` if the module's `package.json` has none, as in a monorepo package that the root builds. A `prepack` that runs another script, such as `pnpm run build`, isn't checked: move that script's commands into `prepack`, and make the other script run `prepack`, as `"build": "pnpm run prepack"`.

For example, these v1 scripts also minify a file into `dist` and prepare a docs app:

```json [package.json]
{
  "scripts": {
    "prepack": "nuxt-module-build build && esbuild --minify src/script.js --outfile=dist/script.min.js",
    "dev:prepare": "nuxt-module-build build --stub && nuxt-module-build prepare && nuxt prepare playground && nuxt prepare docs"
  }
}
```

If `package.json` points at your sources, and nothing in `dev:prepare` loads `dist`, they become:

```json [package.json]
{
  "scripts": {
    "prepack": "tsdown && esbuild --minify src/script.js --outfile=dist/script.min.js",
    "dev:prepare": "nuxt-module-build prepare && nuxt prepare playground && nuxt prepare docs"
  }
}
```

Otherwise, `dev:prepare` builds `dist` after `prepare`: `nuxt-module-build prepare && tsdown && nuxt prepare playground && nuxt prepare docs`.

### Step 8: Build

1. Run `pnpm run dev:prepare`.
2. Run `pnpm exec tsdown`.
3. Fix what the build reports. Each message starts with a code and links to its section in [Build messages](#build-messages). Build again until the build passes.
4. Run `pnpm run prepack` once, so that its other commands run too.

### Step 9: Type check

Run your module's type-check script, and fix what it reports. [Errors from checking each part](./5.typescript.md#errors-from-checking-each-part) lists the errors that it can report.

- The build doesn't type check, so run the script as a step of its own in CI, after `dev:prepare`.
- The build types aliases such as `#build/*` as `any`. Annotate each export whose type is inferred through one, as [Other type errors](./5.typescript.md#other-type-errors) shows. Otherwise, `dist` declares it as `any`.

### Step 10: Check the package

1. Run `pnpm pack`. It writes a tarball, such as `my-module-1.0.0.tgz`.
2. Run `pnpm dlx publint my-module-1.0.0.tgz`.
3. List the imports in its declarations that don't resolve from the package alone, with the number of files that each appears in. Write the report to a file first, as attw can exit before a pipe reads all of it. The first command exits with 1 whenever the report lists a problem:

   ```bash
   pnpm dlx @arethetypeswrong/cli my-module-1.0.0.tgz --profile esm-only --format json > attw.json
   jq -r '.analysis.problems[] | select(.kind == "InternalResolutionError" and .resolutionOption != "node10") | "\(.moduleSpecifier) \(.fileName)"' attw.json | sort -u | cut -d' ' -f1 | uniq -c
   ```

   Check that each one is an alias that only a Nuxt app provides, such as `#app`, `#imports`, or `#build/my-module`. Aliases that your module, or a module it installs, adds to the app count too. Fix any other. The command leaves out `node10`, as the `esm-only` profile does.

4. Run attw with those imports ignored:

   ```bash
   pnpm dlx @arethetypeswrong/cli my-module-1.0.0.tgz --profile esm-only --ignore-rules internal-resolution-error
   ```

5. If you kept `types` and `typesVersions` in step 3, check `node10` resolution as well, with `--ignore-rules cjs-resolves-to-esm internal-resolution-error` and no `--profile`.
6. Fix any path that publint or attw reports.
7. In a fresh Nuxt app, install the tarball:

   ```bash
   pnpm install /path/to/my-module-1.0.0.tgz
   ```

   Add the module to `modules` in `nuxt.config.ts`, then start and build the app. If consumers import from your package directly, use those imports in the app and run its type check.

   If you vendor types, check the affected imports again in a separate TypeScript config with `skipLibCheck: false`. Extend the relevant generated Nuxt config, such as `.nuxt/tsconfig.app.json`, to keep aliases like `#app`. Look for errors in your package's declarations.

[Checking the package](./3.develop-and-publish.md#checking-the-package) explains what attw reports, and tsdown's `attw` option. Finally, run your module's tests and its playground.

## Build messages

Each message that requires a change starts with a code, such as `NUXT_MB_D0001`, and links to the section that explains it. Some link to the step that fixes them.

### tsdown config

`tsdown.config.ts` builds the module with the `builder()` plugin:

- Add `plugins: [builder()]` to the config, as in [step 2](#step-2-move-the-build-options-into-tsdownconfigts). `tsdown` and `nuxt-module-build build` fail with a tsdown config that doesn't use it.
- Call `builder()` in the config that builds the module. One `builder()` plugin that two configs share fails the build, and so does an array with `builder()` in more than one config.
- `builder()` takes `entries`, `externals`, `replace`, and `declarations`. Set every other option on the tsdown config itself.
- `prepare` reads the module in the directory of the tsdown config, so the config can't set `cwd` to another directory.

See [Configuration](./4.configuration.md).

### Options `builder()` sets

`builder()` sets some tsdown options itself, such as `entry`, `format`, `dts`, and `clean`. Remove them from the tsdown config. The message names the replacement of each, such as `builder({ entries })` for `entry`.

The build also fails when another plugin changes one of these options, or the file names of the bundled entries through `outputOptions.entryFileNames`. Configure that plugin to leave them unchanged, or remove it. [Options that `builder()` sets](./4.configuration.md#options-that-builder-sets) lists them all.

### Hooks in a tsdown config

`builder()` takes no `hooks`. Use tsdown's own `hooks` in the config: `build:prepare` in place of `build:before`, and `build:done`. To add a file to `dist`, emit it from a plugin. See [Hooks](./4.configuration.md#hooks).

tsdown's hooks and plugins don't run for `nuxt-module-build prepare`, or for a playground that loads your sources. If module code imports generated files, commit them, or generate them in `dev:prepare` before `nuxt-module-build prepare`.

### Bundled packages

The build fails when the bundled entries bundle a package from `node_modules` that `package.json` doesn't list in `dependencies` or `peerDependencies`. For each package that the message names:

- If apps that install the module need it, move it to `dependencies` or `peerDependencies`.
- If bundling it is intended, list it in tsdown's `deps.onlyBundle`. Without a `tsdown.config.ts`, list it in `rollup.inlineDependencies` instead.
- If the app provides it, add it to `builder({ externals })`.

Module Builder keeps imports of installed packages in generated declarations, even when it bundles their JavaScript. If you vendor a dependency, point your public declarations at the types you ship. Check those imports as in [step 10](#step-10-check-the-package).

See [Externals](./4.configuration.md#externals).

### Output directory

The build empties the output directory, and `tsdown --watch` removes the files that it no longer emits. So `outDir` and `--outDir` have to name a directory inside the module, such as `dist`, other than the module root.

### Stub builds

`nuxt-module-build build --stub` and `nuxt-module-build prepare --stub` are removed. [Step 6](#step-6-choose-how-the-playground-loads-the-module) says how the playground loads your module instead, and [step 7](#step-7-update-the-scripts) what replaces the stub build in your scripts. With `package.json` pointing at `dist`, run `tsdown --watch` next to `nuxt dev playground`.

### Preparing `.nuxt`

The build generates declarations with the tsconfigs in `.nuxt`, so it runs `nuxt-module-build prepare` first when `.nuxt` is missing. It does the same when the tsconfigs in `.nuxt` map a package into a directory that no longer exists, as after a dependency update. Run `nuxt-module-build prepare` first in your `dev:prepare` script instead, as in [step 7](#step-7-update-the-scripts), and again after you update dependencies.

The `.nuxt` that the build prepares can leave out the declarations that the module's own type check reads. Run `nuxt-module-build prepare` yourself before `vue-tsc -b --noEmit`.

### Declaration errors

The build generates declarations with TypeScript, using the tsconfig project that includes each file. It fails when a declaration would be missing or wrong:

- An export whose inferred type can't be named (TS2742, TS2883, or TS4023) needs a type annotation. See [Portability errors](#portability-errors).
- If `.nuxt` is out of date, run `nuxt-module-build prepare` and build again.
- A component without a `generic` script setup is declared with the types of `vue`, so the build fails when `vue` doesn't resolve from it. Add `vue` to `devDependencies`, or make the tsconfig that includes the component extend or reference the tsconfigs in `.nuxt`, which map `vue` in `paths`.
- Syntax errors, and files for which no declaration can be emitted, fail the build too.

The build doesn't type check otherwise, so your own type check reports every other type error. See [Declarations](./5.typescript.md#declarations).

### Portability errors

An export whose inferred type refers to a package that your module can't import by name can't be declared. Give each export that the message lists an explicit type annotation, such as the return type of the function that produces its value:

```ts
export const handler: ReturnType<typeof defineCachedHandler> = defineCachedHandler(...)
```

For an export that is a function, annotate the function's return type instead. When `prepare` reports this, as a warning, run it again after the fix. [Errors that fail the build](./5.typescript.md#errors-that-fail-the-build) has more examples.

### Isolated declarations

With `declarations.isolated: true`, or `isolatedDeclarations: true` in the tsconfig that includes `src/module.ts`, the build generates the module entry's declarations with oxc, which requires an explicit type on every export of module code. Give each export that the message lists a type, as [`isolatedDeclarations`](./5.typescript.md#isolateddeclarations) shows, or remove the option. Without it, the build generates these declarations with TypeScript.

### Publishing source exports

Every build reads the path fields of `package.json`, with `publishConfig` applied. It fails when one of them points at a TypeScript source, or at a file that `files` leaves out. Point the field at `dist`, in `publishConfig` if `package.json` points at your sources. To publish another file as it is, list it in `files`.

When `tsdown` runs as the `prepack` or `prepublishOnly` script, the package manager that packs has to apply `publishConfig` to each field that points at your sources. Publish with `pnpm publish` or `yarn npm publish`, not `npm publish`, and set each of those fields in `publishConfig`.

See [Checks on published paths](./3.develop-and-publish.md#checks-on-published-paths) and [Checks when you pack](./3.develop-and-publish.md#checks-when-you-pack).

### Other tsconfig layouts

These messages appear when the module doesn't have the tsconfigs of step 5. Either its tsconfig extends another app's `.nuxt/tsconfig.json`, such as a monorepo root's, or the build reads the nearest tsconfig above the module. Give the module a `tsconfig.json` in its own directory, as in [step 5](#step-5-switch-to-the-modules-own-tsconfigs). If one of the module's own tsconfigs can't be read, fix it, or generate the file it names before you run `prepare`. See [Monorepos](./5.typescript.md#monorepos).

### tsconfig `paths`

The `paths` of a tsconfig replace those of the tsconfig that it extends. A tsconfig of your own that extends one in `.nuxt` and sets `paths` leaves out the entries that Nuxt generates, such as `#app`, `#imports`, and `vue` when it isn't in `devDependencies`. Your type check then doesn't resolve them, and types components as `any` without `vue`. The build generates declarations with the generated entries, and warns.

Remove `paths` from that tsconfig, whether it is `tsconfig.json` extending `./.nuxt/tsconfig.json` or a tsconfig that `tsconfig.json` references in place of a generated one. Replace each of your aliases with a relative import, or with an entry in the `imports` field of `package.json`, as in [No tsconfig `paths` aliases](./5.typescript.md#no-tsconfig-paths-aliases). With source exports, add its `dist` path to `publishConfig.imports`.

### Tests and config files

Outside CI, `nuxt-module-build prepare` lists the TypeScript files that no tsconfig in `references` includes, with the number of files in each directory. `vue-tsc -b` doesn't type check them. These are usually tests outside `test/nuxt`, fixtures, and config files in the module root.

To type check them, reference a `tsconfig.test.json` that includes them, as in [Tests and config files](./5.typescript.md#tests-and-config-files). Otherwise, add them to the `exclude` of `tsconfig.json`. [Step 5](#step-5-switch-to-the-modules-own-tsconfigs) says which to choose when you upgrade.

### `build.config.ts` and the `build` field

`build.config.ts` and the `unbuild` field of `package.json` are deprecated. Without a `tsdown.config.ts`, the build still applies their options. Move them into `tsdown.config.ts`, as in [step 2](#step-2-move-the-build-options-into-tsdownconfigts).

Until then:

- Import `defineBuildConfig` from `@nuxt/module-builder` instead of `unbuild`. v2 doesn't install `unbuild`, so the old import fails the type check with TS2307.
- Rename the `unbuild` field of `package.json` to `build`.

### Unsupported build options

Without a `tsdown.config.ts`, the build reads `build.config.ts` and the `build` field of `package.json`, and fails with a list of every option it can't apply. [Step 2](#step-2-move-the-build-options-into-tsdownconfigts) moves the options that v2 supports into `tsdown.config.ts`. To keep `build.config.ts` for now, remove each listed option instead.

#### Hooks

Only the `build:before`, `rollup:done`, and `build:done` hooks run. `mkdist:*` hooks are ignored with a warning, and every other hook, such as `rollup:options`, fails the build. Remove them.

#### Rollup options

The module entry is bundled with tsdown's defaults for a Node library, so `rollup.*` options fail the build. Remove them. The build applies `rollup.replace` and `rollup.inlineDependencies`, and accepts `rollup.emitCJS: false`, `rollup.cjsBridge: false`, and `rollup.output.exports`.

#### CommonJS output

The build emits ES modules only, so `rollup.emitCJS: true` fails the build. Remove it, and update `package.json` as in [step 3](#step-3-update-the-paths-in-packagejson).

#### mkdist options

Runtime files are transpiled with oxc, one file at a time. The `esbuild`, `pattern`, and `format` options of an entry fail the build, so remove them. The build applies `ext` (`mjs` or `js`), and ignores `declaration` and `addRelativeDeclarationExtensions`. Postcss plugins from `mkdist:entry:options` aren't applied. See [Runtime files](./6.output.md#runtime-files) for how stylesheets are processed.

#### Other options

These options fail the build too:

- `stub` and `stubOptions`. See [Stub builds](#stub-builds).
- `clean: false`. The build empties the output directory before a one-off build.
- `rootDir` or `outDir` set to anything other than the module root and `dist`.
- An array of more than one config. Keep a single config object.
- A config that exports a function. Export the object that it returns.
- Any key that unbuild doesn't define.

## Other changes

Check these changes if a runtime file behaves differently after the upgrade:

- Runtime files are transpiled one at a time with oxc. Type-only imports and TypeScript directive comments are removed. See [Runtime files](./6.output.md#runtime-files).
- `.tsx` and `.jsx` runtime files keep their JSX for the app to compile, unless they run in Nitro or Node. See [JSX](./6.output.md#jsx).
- Runtime stylesheets are processed with lightningcss instead of postcss, without your postcss configuration.
- A relative import of a file outside `src/runtime` emits that file where the import points, or under `dist/_external/`.
