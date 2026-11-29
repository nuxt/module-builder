import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { basename, dirname, join, relative } from 'pathe'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { TestContext } from 'vitest'

import { escapeRegExp } from '../src/utils.ts'
import type { PackageJson } from '../src/utils.ts'
import { builderImport, exists, fixture, read, repoRoot, run, succeed, tsdown, tsdownBin, waitFor, watch } from './utils.ts'

const PLUGIN = `export default {\n  plugins: [builder()],\n}\n`
const BUILD_STARTED = 'Watched build started'
const WATCHED_PLUGIN = `export default {\n  plugins: [\n    builder(),\n    { name: 'watched-builds', buildStart() { console.log('${BUILD_STARTED}') }, watchChange(id) { console.log('Watched change: ' + id) } },\n  ],\n}\n`
const tsdownApi = JSON.stringify(pathToFileURL(join(repoRoot, 'node_modules/tsdown/dist/index.mjs')).href)
const withoutConfig = { config: false, pkg: ({ build: _, ...pkg }: PackageJson) => pkg } as const
const sizeRows = (output: string) => [...output.matchAll(/(dist\/(?:module\.mjs|runtime\/))\s[^\n]*types/g)].map(match => match[1]).sort()

async function outputs(dir: string) {
  const files = (await readdir(dir, { recursive: true, withFileTypes: true })).filter(file => file.isFile())
  return new Map(await Promise.all(files.map(async (file) => {
    const path = join(file.parentPath, file.name)
    return [relative(dir, path), { mtime: (await stat(path, { bigint: true })).mtimeNs, hash: createHash('sha256').update(await readFile(path)).digest('hex') }] as const
  })))
}

async function addDirectory(dir: string, target: string, files: Record<string, string>) {
  const staging = join(dir, '.staging', basename(target))
  await rm(staging, { recursive: true, force: true })
  for (const [file, contents] of Object.entries(files)) {
    await mkdir(dirname(join(staging, file)), { recursive: true })
    await writeFile(join(staging, file), contents)
  }
  await rename(staging, join(dir, target))
}

describe.concurrent('tsdown --watch', () => {
  describe('with a module whose entry imports runtime code', () => {
    let dir: string
    let watcher: ReturnType<typeof watch>
    const dist = (file: string) => join(dir, 'dist', file)
    const starts = (from = 0) => watcher.output().slice(from).split(BUILD_STARTED).slice(1)
    const changed = (from: number) => [...new Set([...watcher.output().slice(from).matchAll(/Watched change: ([^\n]+)/g)].map(match => relative(dir, match[1]!.trim())))]
    const settled = async () => {
      let started = -1
      await waitFor(() => {
        const count = starts().length
        const idle = count === started && count === (watcher.output().match(/Rebuilt in|Build failed with/g)?.length ?? 0)
        started = count
        return idle
      }, watcher.timeout())
    }
    let previous = Promise.resolve()
    const finished: Array<() => void> = []
    const inOrder = (test: () => Promise<void>) => {
      const prior = previous
      let done!: () => void
      previous = new Promise<void>((resolve) => {
        done = resolve
      })
      finished.push(done)
      return ({ task }: TestContext) => {
        task.suite!.tasks.forEach((sibling, index) => {
          if (sibling.mode === 'skip' || sibling.mode === 'todo') {
            finished[index]!()
          }
        })
        return prior.then(settled).then(test).finally(done)
      }
    }

    beforeAll(async () => {
      dir = await fixture('.temp-watch/module', {
        config: WATCHED_PLUGIN,
        module: source => `import { moduleName } from './runtime/name.ts'\n${source.replace(`name: 'my-module'`, 'name: moduleName')}`,
        files: {
          'src/runtime/name.ts': `export const moduleName: string = 'from-runtime'\n`,
          'src/runtime/removed.ts': `export const removed: string = 'removed'\n`,
          'src/shared.ts': `export const shared: string = 'first'\n`,
          'src/runtime/use.ts': `import { shared } from '../shared'\n\nexport const useShared = (): string => shared\n`,
        },
      })
      watcher = watch(dir, [tsdownBin, '--watch'], () => {})
      await waitFor(() => exists(dist('module.json')) && exists(dist('types.d.mts')))
    })

    afterAll(() => watcher?.stop())

    afterEach(({ task }) => {
      if (task.result?.state === 'fail') {
        console.error(`Output of \`tsdown --watch\`:\n${watcher.output().slice(-8000)}`)
      }
    })

    it('should report the size of each entry and runtime directory once', inOrder(async () => {
      expect(starts().map(build => sizeRows(build))).toEqual([['dist/module.mjs', 'dist/runtime/']])
      expect(JSON.parse(await read(dist('module.json'))).name).toBe('from-runtime')
    }))

    it('should rewrite `module.json` when a file the module entry imports changes', inOrder(async () => {
      await watcher.rebuild(() => writeFile(join(dir, 'src/runtime/name.ts'), `export const moduleName: string = 'changed-runtime'\n`), join(dir, 'src/runtime/name.ts'))
      expect(JSON.parse(await read(dist('module.json'))).name).toBe('changed-runtime')
    }))

    it('should rebuild when a file is added to the runtime directory', inOrder(async () => {
      await watcher.rebuild(() => addDirectory(dir, 'src/runtime/utils', { 'nested/added.ts': `export const added: string = 'added'\n` }), join(dir, 'src/runtime/utils/nested/added.ts'))
      expect(exists(dist('runtime/utils/nested/added.js'))).toBe(true)
      expect(exists(dist('runtime/utils/nested/added.d.ts'))).toBe(true)
    }))

    it('should compile JSX in a server runtime file added', inOrder(async () => {
      await watcher.rebuild(() => addDirectory(dir, 'src/runtime/server', { 'render.tsx': `export const render = (): unknown => <p>hi</p>\n` }), join(dir, 'src/runtime/server/render.tsx'))
      expect(exists(dist('runtime/server/render.js'))).toBe(true)
      expect(exists(dist('runtime/server/render.jsx'))).toBe(false)
      expect(await read(dist('runtime/server/render.js'))).toContain('vue/jsx-runtime')
    }))

    it('should rebuild when a file outside the runtime directory that a runtime file imports changes', inOrder(async () => {
      expect(await read(dist('shared.js'))).toContain('first')
      await watcher.rebuild(() => writeFile(join(dir, 'src/shared.ts'), `export const shared: string = 'second'\n`), join(dir, 'src/shared.ts'))
      expect(await read(dist('shared.js'))).toContain('second')
    }))

    it('should remove the output of a deleted runtime file', inOrder(async () => {
      expect(exists(dist('runtime/removed.js'))).toBe(true)
      await watcher.rebuild(() => rm(join(dir, 'src/runtime/removed.ts')), join(dir, 'src/runtime/removed.ts'))
      expect(exists(dist('runtime/removed.js'))).toBe(false)
      expect(exists(dist('runtime/removed.d.ts'))).toBe(false)
      expect(exists(dist('runtime/plugins/plugin.js'))).toBe(true)
    }))

    it('should rewrite `#app` in an added declaration file', inOrder(async () => {
      const added = join(dir, 'src/runtime/composables/added.d.ts')
      await watcher.rebuild(() => writeFile(added, `import type { NuxtApp } from '#app'\nexport type Added = NuxtApp\n`), added)
      expect(await read(dist('runtime/composables/added.d.ts'))).toContain(`from 'nuxt/app'`)
    }))

    it('should rewrite `types.d.mts` when the module entry changes, and report sizes once per rebuild', inOrder(async () => {
      const seen = watcher.output().length
      const source = await read(dir, 'src/module.ts')
      await watcher.rebuild(() => writeFile(join(dir, 'src/module.ts'), `${source}\nexport const rebuiltMarker: string = 'rebuilt'\n`), join(dir, 'src/module.ts'))
      await settled()
      expect(await read(dist('types.d.mts'))).toContain('rebuiltMarker')
      expect(changed(seen)).toEqual(['src/module.ts'])
      const rebuilt = starts(seen).filter(build => /Rebuilt in/.test(build))
      expect(rebuilt.map(build => sizeRows(build))).toEqual(rebuilt.map(() => ['dist/module.mjs', 'dist/runtime/']))
      expect(JSON.parse(await read(dist('module.json'))).name).toBe('changed-runtime')
    }))

    for (const [target, file, recovered] of [
      ['the module entry', 'src/module.ts', 'types.d.mts'],
      ['a runtime file', 'src/runtime/plugins/plugin.ts', 'runtime/plugins/plugin.js'],
    ] as const) {
      it(`should keep the previous output when a rebuild of ${target} fails, and recover on the next good save`, inOrder(async () => {
        const files = ['module.mjs', 'module.d.mts', 'module.json', 'types.d.mts', 'runtime/plugins/plugin.js'].map(dist)
        const source = await read(dir, file)
        const before = await Promise.all(files.map(output => read(output)))
        const seen = watcher.output().length
        writeFileSync(join(dir, file), `${source}\nexport const broken = (\n`)
        await waitFor(() => /error/i.test(watcher.output().slice(seen)))
        await delay(1000)
        expect(await Promise.all(files.map(output => read(output)))).toEqual(before)
        await watcher.rebuild(() => writeFile(join(dir, file), `${source}\nexport const recoveredMarker: string = 'recovered'\n`), join(dir, file))
        expect(await read(dist(recovered))).toContain('recoveredMarker')
      }))
    }

    it('should keep the previous declarations when a rebuild of a component fails, and recover on the next good save', inOrder(async () => {
      const file = join(dir, 'src/runtime/components/TestMeSetup.vue')
      const source = await read(file)
      const before = await read(dist('runtime/components/TestMeSetup.d.vue.ts'))
      const seen = watcher.output().length
      writeFileSync(file, source.replace('defineProps<{ count: number }>()', 'defineProps<{ count: number }>(\n'))
      await waitFor(() => /error/i.test(watcher.output().slice(seen)))
      await delay(1000)
      expect(await read(dist('runtime/components/TestMeSetup.d.vue.ts'))).toBe(before)
      await watcher.rebuild(() => writeFile(file, source.replace('count: number', 'count: number, recovered?: boolean')), file)
      expect(await read(dist('runtime/components/TestMeSetup.d.vue.ts'))).toContain('recovered')
    }))

    it('should emit the same files as a one-off build of the same sources', inOrder(async () => {
      await watcher.stop()
      const copy = await fixture('.temp-watch/module-one-off', { from: dir, config: PLUGIN, remove: ['node_modules/.cache'] })
      await succeed(tsdown(copy))
      const hashes = async (root: string) => [...(await outputs(join(root, 'dist'))).entries()].map(([file, { hash }]) => [file, hash]).sort()
      expect(await hashes(dir)).toEqual(await hashes(copy))
    }))
  })

  it('should rebuild when a file is added to a missing runtime directory', async ({ onTestFailed }) => {
    const dir = await fixture('.temp-watch/without-runtime', {
      config: WATCHED_PLUGIN,
      remove: ['src/runtime'],
      module: `import { defineNuxtModule } from '@nuxt/kit'\n\nexport default defineNuxtModule({ meta: { name: 'my-module' } })\n`,
    })
    const watcher = watch(dir, [tsdownBin, '--watch'], onTestFailed)
    try {
      await waitFor(() => watcher.builds() > 0)
      await watcher.rebuild(() => addDirectory(dir, 'src/runtime', { 'utils/added.ts': `export const added: string = 'added'\n` }), join(dir, 'src/runtime/utils/added.ts'))
      expect(exists(dir, 'dist/runtime/utils/added.js')).toBe(true)
      expect(exists(dir, 'dist/runtime/utils/added.d.ts')).toBe(true)
    }
    finally {
      await watcher.stop()
    }
  })

  it('should keep `dist` while a watched build starts, and empty it before a one-off build', async ({ onTestFailed }) => {
    const dir = await fixture('.temp-watch/kept', { config: PLUGIN })
    const distDir = join(dir, 'dist')
    const stale = ['stale.txt', 'runtime/components/Removed.vue']
    const addStale = () => Promise.all(stale.map(file => writeFile(join(distDir, file), 'stale\n')))

    await succeed(tsdown(dir))
    await addStale()
    await succeed(tsdown(dir))
    expect(stale.filter(file => exists(distDir, file))).toEqual([])

    await addStale()
    const before = await outputs(distDir)
    const watcher = watch(dir, [tsdownBin, '--watch'], onTestFailed)
    let missing = false
    try {
      await waitFor(async () => {
        missing ||= !exists(distDir, 'module.mjs') || !exists(distDir, 'runtime/plugins/plugin.js')
        return watcher.builds() > 0
      })
      const after = await outputs(distDir)
      expect(missing).toBe(false)
      expect([...before.keys()].filter(file => !after.has(file)).sort()).toEqual([...stale].sort())
      expect([...after.keys()].filter(file => before.get(file)!.mtime !== after.get(file)!.mtime && !file.endsWith('.d.ts'))).toEqual([])
    }
    finally {
      await watcher.stop()
    }
  })

  it('should only write the outputs whose content changes', async ({ onTestFailed }) => {
    const dir = await fixture('.temp-watch/unchanged', {
      config: `export default {\n  plugins: [\n    builder({ entries: ['./src/utils'] }),\n    { name: 'user-asset', generateBundle() { this.emitFile({ type: 'asset', fileName: 'user.txt', source: 'user asset\\n' }) } },\n  ],\n}\n`,
    })
    const distDir = join(dir, 'dist')
    const changes = (before: Awaited<ReturnType<typeof outputs>>, after: Awaited<ReturnType<typeof outputs>>) => ({
      changed: [...after.keys()].filter(file => before.has(file) && before.get(file)!.mtime !== after.get(file)!.mtime).sort(),
      added: [...after.keys()].filter(file => !before.has(file)).sort(),
      removed: [...before.keys()].filter(file => !after.has(file)).sort(),
    })
    const watcher = watch(dir, [tsdownBin, '--watch'], onTestFailed)
    const rebuilds = () => watcher.builds()
    const rebuild = async (change: () => Promise<void>, file?: string) => {
      const before = await outputs(distDir)
      const count = rebuilds()
      const seen = watcher.output().length
      const rebuilt = file && new RegExp(`Found [^\\n]*${escapeRegExp(file)}[^\\n]* changed[\\s\\S]*Rebuilt in`)
      await change()
      await waitFor(() => rebuilt ? rebuilt.test(watcher.output().slice(seen).replaceAll('\\', '/')) : rebuilds() > count, watcher.timeout(), 50)
      return changes(before, await outputs(distDir))
    }
    const edit = (file: string, from: string, to: string) => rebuild(async () => writeFileSync(join(dir, file), (await read(dir, file)).replace(from, to)), file)
    try {
      await waitFor(() => rebuilds() > 0 && exists(distDir, 'module.json') && exists(distDir, 'types.d.mts'))
      expect(await read(distDir, 'user.txt')).toBe('user asset\n')

      await rm(join(distDir, 'runtime/plugins/plugin.js'))
      expect(await edit('src/runtime/components/TestMe.vue', '', '')).toEqual({ changed: [], added: ['runtime/plugins/plugin.js'], removed: [] })

      expect(await edit('src/runtime/components/TestMe.vue', '{{ count }}', 'count: {{ count }}')).toEqual({ changed: ['runtime/components/TestMe.vue'], added: [], removed: [] })
      expect(await edit('src/runtime/components/TestMe.vue', '', '')).toEqual({ changed: [], added: [], removed: [] })
      expect(await edit('src/module.ts', `name: 'my-module'`, `name: 'my-renamed-module'`)).toEqual({ changed: ['module.json', 'module.mjs'], added: [], removed: [] })
      expect(await rebuild(() => rm(join(dir, 'src/runtime/composables/useAppNuxt.ts')))).toEqual({ changed: [], added: [], removed: ['runtime/composables/useAppNuxt.d.ts', 'runtime/composables/useAppNuxt.js'] })

      const before = await outputs(distDir)
      const plugin = await read(dir, 'src/runtime/plugins/plugin.ts')
      const failures = () => watcher.output().match(/Failed to transpile/g)?.length ?? 0
      const failed = failures()
      writeFileSync(join(dir, 'src/runtime/plugins/plugin.ts'), `${plugin}\nexport const broken: = 1\n`)
      await waitFor(() => failures() > failed)
      expect(changes(before, await outputs(distDir))).toEqual({ changed: [], added: [], removed: [] })
      expect(await rebuild(async () => writeFileSync(join(dir, 'src/runtime/plugins/plugin.ts'), plugin), 'src/runtime/plugins/plugin.ts')).toEqual({ changed: [], added: [], removed: [] })
      expect([...(await outputs(distDir)).entries()].map(([file, { hash }]) => [file, hash])).toEqual([...before.entries()].map(([file, { hash }]) => [file, hash]))
    }
    finally {
      await watcher.stop()
    }
  })

  it('should not keep more memory with each rebuild, and release it when the watcher closes', async () => {
    const dir = await fixture('.temp-watch/memory', withoutConfig)
    const file = join(dir, 'src/runtime/composables/useWrappedFetch.ts')
    await mkdir(join(dir, 'src/shared'), { recursive: true })
    await writeFile(join(dir, 'src/shared/format.ts'), `export const format = (value: string): string => value.trim()\n`)
    await writeFile(join(dir, 'watch.mjs'), [
      `import { readFileSync, writeFileSync } from 'node:fs'`,
      `import { build } from ${tsdownApi}`,
      builderImport,
      `const source = readFileSync(${JSON.stringify(file)}, 'utf8')`,
      `let built, idle, started`,
      `const settled = { name: 'settled', buildStart() { started = true; clearTimeout(idle) }, writeBundle: { order: 'post', handler() { idle = setTimeout(() => started && built(), 250) } } }`,
      `const handle = await build({ cwd: ${JSON.stringify(dir)}, config: false, watch: true, logLevel: 'silent', plugins: [builder({ entries: [{ input: 'src/shared/', outDir: 'dist/shared' }] }), settled] })`,
      `const heap = []`,
      `for (let round = 0; round < 6; round++) {`,
      `  await new Promise(resolve => { built = resolve; started = false; writeFileSync(${JSON.stringify(file)}, source + 'export const round = ' + round + '\\n') })`,
      `  globalThis.gc()`,
      `  heap.push(process.memoryUsage().heapUsed)`,
      `}`,
      `await handle.watch.close()`,
      `globalThis.gc()`,
      `heap.push(process.memoryUsage().heapUsed)`,
      `console.log(JSON.stringify(heap))`,
      `process.exit(0)`,
      '',
    ].join('\n'))
    const { stdout, exitCode, output } = await run('node', ['--expose-gc', 'watch.mjs'], { cwd: dir })
    expect(exitCode, output).toBe(0)
    const heap = JSON.parse(stdout.trim().split('\n').at(-1)!) as number[]
    const closed = heap.pop()!
    expect(heap.at(-1)! - heap[2]!).toBeLessThan(16 * 1024 * 1024)
    expect(heap.at(-1)! - closed).toBeGreaterThan(64 * 1024 * 1024)
  })

  it('should write current metadata from each build session in the same process', async () => {
    const dir = await fixture('.temp-watch/sessions', withoutConfig)
    await writeFile(join(dir, 'sessions.mjs'), [
      `import { readFile, writeFile } from 'node:fs/promises'`,
      `import { build } from ${tsdownApi}`,
      builderImport,
      `const cwd = ${JSON.stringify(dir)}`,
      `const source = await readFile(cwd + '/src/module.ts', 'utf8')`,
      `const names = []`,
      `for (const name of ['first-session', 'second-session']) {`,
      `  await writeFile(cwd + '/src/module.ts', source.replace("name: 'my-module'", 'name: ' + JSON.stringify(name)))`,
      `  await build({ cwd, config: false, logLevel: 'silent', plugins: [builder()] })`,
      `  names.push(JSON.parse(await readFile(cwd + '/dist/module.json', 'utf8')).name)`,
      `}`,
      `console.log(JSON.stringify(names))`,
      '',
    ].join('\n'))
    const { stdout, exitCode, output } = await run('node', ['sessions.mjs'], { cwd: dir })
    expect(exitCode, output).toBe(0)
    expect(JSON.parse(stdout.trim().split('\n').at(-1)!)).toEqual(['first-session', 'second-session'])
  })
})
