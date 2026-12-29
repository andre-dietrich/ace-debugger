// Builds for <script> tags, and the style sheet as a file
import { copyFile, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { build, transform } from 'esbuild'

const root = fileURLToPath(new URL('..', import.meta.url))

const inlineCss = {
  name: 'inline-css',
  setup(build) {
    build.onResolve({ filter: /\.css\?inline$/ }, ({ path, resolveDir }) =>
      build.resolve(path.replace('?inline', ''), { resolveDir, kind: 'import-statement' })
    )
    build.onLoad({ filter: /\.css$/ }, async ({ path }) => {
      const { code } = await transform(await readFile(path, 'utf8'), { loader: 'css', minify: true })
      return { contents: code.trim(), loader: 'text' }
    })
  },
}

const bundles = {
  index: 'AceDebugger',
  'adapters/js-interpreter': 'AceDebuggerJsInterpreter',
  'adapters/dap': 'AceDebuggerDap',
}

for (const [name, globalName] of Object.entries(bundles))
  await build({
    absWorkingDir: root,
    entryPoints: [`src/${name}.ts`],
    outfile: `dist/${name}.iife.js`,
    bundle: true,
    format: 'iife',
    globalName,
    minify: true,
    target: 'es2020',
    alias: { 'js-interpreter': './scripts/shims/js-interpreter-global.ts' },
    plugins: [inlineCss],
  })

await copyFile(`${root}/src/style.css`, `${root}/dist/style.css`)
