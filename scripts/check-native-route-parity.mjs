import { readFileSync, readdirSync } from 'node:fs'

const router = readFileSync(new URL('../src/router.ts', import.meta.url), 'utf8')
const nativeRoute = readFileSync(new URL('../native/src/route.rs', import.meta.url), 'utf8')
const nativeManifest = readFileSync(new URL('../native/Cargo.toml', import.meta.url), 'utf8')
for (const dependency of ['gpui-base', 'gpui-component']) {
  if (!new RegExp(`^${dependency}\\s*=`, 'm').test(nativeManifest)) {
    throw new Error(`Native manifest must depend directly on ${dependency}`)
  }
}

const routeTable = router.match(/export const routes = \[([\s\S]*?)\] as const/)?.[1]
if (!routeTable) throw new Error('Vue route table not found')
const vueNames = [...routeTable.matchAll(/\bname:\s*'([^']+)'/g)].map((match) => match[1])
const enumBody = nativeRoute.match(/pub enum Route \{([\s\S]*?)\n\}/)?.[1]
if (!enumBody) throw new Error('Native Route enum not found')

const kebab = (value) => value.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase()
const nativeNames = [...enumBody.matchAll(/^\s*([A-Z][A-Za-z0-9]*),?\s*$/gm)].map((match) =>
  kebab(match[1]),
)

const missing = vueNames.filter((name) => !nativeNames.includes(name)).sort()
const extra = nativeNames.filter((name) => !vueNames.includes(name)).sort()
const duplicates = vueNames.filter((name, index) => vueNames.indexOf(name) !== index)

if (missing.length || extra.length || duplicates.length) {
  console.error(`Native route parity failed: Vue=${vueNames.length}, Native=${nativeNames.length}`)
  if (missing.length) console.error(`Missing native routes: ${missing.join(', ')}`)
  if (extra.length) console.error(`Extra native routes: ${extra.join(', ')}`)
  if (duplicates.length) console.error(`Duplicate Vue routes: ${duplicates.join(', ')}`)
  process.exit(1)
}

const pagesDir = new URL('../native/src/pages/', import.meta.url)
const pageFiles = readdirSync(pagesDir).filter((name) => name.endsWith('.rs'))
const pendingFiles = pageFiles.filter((name) =>
  readFileSync(new URL(name, pagesDir), 'utf8').includes('页面模块正在接入'),
)
const nativeSourceFiles = []
const collectRustFiles = (directory) => {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const url = new URL(entry.isDirectory() ? `${entry.name}/` : entry.name, directory)
    if (entry.isDirectory()) collectRustFiles(url)
    else if (entry.name.endsWith('.rs')) nativeSourceFiles.push(url)
  }
}
collectRustFiles(new URL('../native/src/', import.meta.url))
const placeholderFiles = nativeSourceFiles.filter((file) =>
  /\b(?:unimplemented!|todo!\()|该页面尚未迁移|页面模块正在接入/.test(readFileSync(file, 'utf8')),
)
const pageModule = readFileSync(new URL('mod.rs', pagesDir), 'utf8')
const routedNames = new Set(
  [...pageModule.matchAll(/Route::([A-Z][A-Za-z0-9]*)/g)].map((match) => kebab(match[1])),
)
const unrouted = vueNames.filter((name) => !routedNames.has(name)).sort()
if (pendingFiles.length || placeholderFiles.length || unrouted.length || pageModule.includes('fn render_pending')) {
  console.error(`Native page parity failed: ${pendingFiles.join(', ')}`)
  if (placeholderFiles.length) {
    console.error(`Placeholder native sources: ${placeholderFiles.map((file) => file.pathname).join(', ')}`)
  }
  if (unrouted.length) console.error(`Unwired native routes: ${unrouted.join(', ')}`)
  if (pageModule.includes('fn render_pending')) console.error('pages/mod.rs still has render_pending')
  process.exit(1)
}

console.log(`Native route parity ✓ ${vueNames.length} routes`)
