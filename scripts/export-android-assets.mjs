// Exports the web engine (shaders + presets + slider specs) into the Android
// app's assets, so web and camera app share one source of truth. Your own presets
// go to local-presets.json, which is git-ignored.
//   node scripts/export-android-assets.mjs
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const out = path.join(root, 'android', 'app', 'src', 'main', 'assets', 'looklab')
mkdirSync(out, { recursive: true })

const shaders = await import(pathToUrl('src/engine/shaders.ts'))
const params = await import(pathToUrl('src/engine/params.ts'))
const presets = await import(pathToUrl('src/engine/presets.ts'))
const bundledFile = path.join(root, 'src', 'engine', 'bundled-presets.json')
const bundled = existsSync(bundledFile) ? JSON.parse(readFileSync(bundledFile, 'utf8')) : []
const pick = ({ id, name, group, description, params }) => ({ id, name, group, description, params })

writeFileSync(path.join(out, 'look.vert'), shaders.VERT)
writeFileSync(path.join(out, 'look.frag'), shaders.FRAG)
writeFileSync(path.join(out, 'temporal.frag'), shaders.TEMPORAL_FRAG)
writeFileSync(
  path.join(out, 'looklab.json'),
  JSON.stringify(
    {
      neutral: params.NEUTRAL,
      groups: params.PARAM_GROUPS,
      presets: presets.BUILTIN_PRESETS.map(pick),
    },
    null,
    1,
  ),
)
const local = bundled.filter((p) => !p.lut).map(pick)
const localFile = path.join(out, 'local-presets.json')
if (local.length) writeFileSync(localFile, JSON.stringify(local, null, 1))
else rmSync(localFile, { force: true })
console.log('exported to', path.relative(root, out))

function pathToUrl(rel) {
  return new URL('file:///' + path.join(root, rel).replace(/\\/g, '/')).href
}
