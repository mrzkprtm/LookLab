// Converts your own preset files into built-in presets for the web app and the
// camera app. Neither the files nor the result are committed to git:
//   presets/gcam/*.xml       -> group "GCam configs"
//   presets/lightroom/*.xmp|.dng|.lrtemplate -> group "Lightroom"
// Output: src/engine/bundled-presets.json (params only store non-neutral
// values; Lightroom curves/HSL are kept as a base64 float LUT).
//   node scripts/build-bundled-presets.mjs
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const mod = (rel) => import(new URL('file:///' + path.join(root, rel).replace(/\\/g, '/')).href)
const G = await mod('src/engine/gcam.ts')
const LR = await mod('src/engine/lightroom.ts')
const { NEUTRAL } = await mod('src/engine/params.ts')

const sparse = (p) => Object.fromEntries(Object.entries(p).filter(([k, v]) => Math.abs(v - NEUTRAL[k]) > 1e-4).map(([k, v]) => [k, +v.toFixed(4)]))
const slug = (s) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48)
const out = []

/* ---- GCam ---- */
const gdir = path.join(root, 'presets', 'gcam')
if (existsSync(gdir)) {
  const bySig = new Map()
  for (const f of readdirSync(gdir).filter((f) => f.toLowerCase().endsWith('.xml')).sort()) {
    const v = G.parseGcamXml(readFileSync(path.join(gdir, f), 'utf8'))
    if (!G.looksLikeGcam(v)) continue
    const m = G.mapGcam(v)
    const params = sparse(m.params)
    const sig = JSON.stringify(params)
    const name = G.gcamName(f)
    const e = bySig.get(sig)
    if (e) e.variants.push(name)
    else bySig.set(sig, { name, params, variants: [], notes: m.notes, stab: m.videoStabilization })
  }
  for (const e of bySig.values()) {
    // shortest name of an identical family reads best ("… (AUTO)" vs "… (JPG)")
    const name = [e.name, ...e.variants].sort((a, b) => a.length - b.length)[0]
    const others = [e.name, ...e.variants].filter((n) => n !== name)
    out.push({
      id: 'gcam-' + slug(name),
      name,
      group: 'GCam configs',
      description: 'GCam config' + (others.length ? ` (same as: ${others.join(', ')})` : '') + (e.stab ? ' · video stabilizer' : ''),
      params: e.params,
    })
  }
}

/* ---- Lightroom ---- */
const ldir = path.join(root, 'presets', 'lightroom')
if (existsSync(ldir)) {
  for (const f of readdirSync(ldir).sort()) {
    const ext = path.extname(f).toLowerCase()
    let s = null
    if (ext === '.xmp') s = LR.parseXmpSettings(readFileSync(path.join(ldir, f), 'utf8'))
    else if (ext === '.lrtemplate') s = LR.parseLrTemplate(readFileSync(path.join(ldir, f), 'utf8'))
    else if (ext === '.dng') {
      const x = LR.xmpFromDng(new Uint8Array(readFileSync(path.join(ldir, f))))
      if (x) s = LR.parseXmpSettings(x)
    }
    if (!s || s.size < 2) continue
    const m = LR.mapLightroom(s)
    const name = m.name || f.replace(/\.[^.]+$/, '')
    out.push({
      id: 'lr-' + slug(name),
      name,
      group: 'Lightroom',
      description: 'Lightroom preset',
      params: sparse(m.params),
      lut: m.lut ? { name, size: m.lut.size, b64: Buffer.from(m.lut.data.buffer).toString('base64') } : undefined,
    })
  }
}

// unique ids
const seen = new Map()
for (const p of out) {
  const n = seen.get(p.id) ?? 0
  seen.set(p.id, n + 1)
  if (n) p.id += '-' + (n + 1)
}

const target = path.join(root, 'src', 'engine', 'bundled-presets.json')
if (out.length) writeFileSync(target, JSON.stringify(out, null, 1))
else rmSync(target, { force: true })
console.log(`bundled ${out.length} presets (${out.filter((p) => p.group === 'GCam configs').length} GCam, ${out.filter((p) => p.group === 'Lightroom').length} Lightroom)`)
