import assert from 'node:assert/strict'
import { test } from 'node:test'
import { looksLikeGcam, mapGcam, parseGcamXml } from '../src/engine/gcam.ts'
import { parseCube, parseJson, parseXmp, presetToJson, writeCube } from '../src/engine/importers.ts'
import { NEUTRAL, PARAM_GROUPS, applyStrength, withDefaults } from '../src/engine/params.ts'
import { BUILTIN_PRESETS, DEFAULT_PRESET_ID } from '../src/engine/presets.ts'

const cube = (f) => {
  const size = 3
  const data = new Float32Array(size ** 3 * 3)
  let o = 0
  for (let b = 0; b < size; b++) for (let g = 0; g < size; g++) for (let r = 0; r < size; r++) for (const v of f(r / 2, g / 2, b / 2)) data[o++] = v
  return { name: 'test', size, data }
}

test('built-in presets have unique ids and values inside the slider ranges', () => {
  const specs = new Map(PARAM_GROUPS.flatMap((g) => g.params).map((s) => [s.key, s]))
  assert.equal(new Set(BUILTIN_PRESETS.map((p) => p.id)).size, BUILTIN_PRESETS.length)
  assert.ok(BUILTIN_PRESETS.some((p) => p.id === DEFAULT_PRESET_ID))
  for (const p of BUILTIN_PRESETS)
    for (const [k, v] of Object.entries(p.params)) {
      const s = specs.get(k)
      assert.ok(s && v >= s.min && v <= s.max, `${p.id}.${k} = ${v}`)
    }
})

test('strength 0 is neutral and strength 1 is the preset itself', () => {
  const p = withDefaults(BUILTIN_PRESETS[0].params)
  const off = applyStrength(p, 0)
  for (const k of Object.keys(NEUTRAL)) if (!/Hue$|^lutStrength$/.test(k)) assert.ok(Math.abs(off[k] - NEUTRAL[k]) < 1e-9, k)
  assert.deepEqual(applyStrength(p, 1), p)
})

test('.cube files survive writing and reading', () => {
  const lut = cube((r, g, b) => [b, r * 0.5, g])
  const back = parseCube(writeCube(lut))
  assert.equal(back.size, 3)
  back.data.forEach((v, i) => assert.ok(Math.abs(v - lut.data[i]) < 1e-5))
})

test('broken .cube files are refused', () => {
  assert.throws(() => parseCube('LUT_1D_SIZE 4'), /1D/)
  assert.throws(() => parseCube('LUT_3D_SIZE 2\n0 0 0\n'), /entries/)
  assert.throws(() => parseCube('hello'), /LUT_3D_SIZE/)
})

test('LookLab presets survive export and import, and values are clamped', () => {
  const p = parseJson(presetToJson({ id: 'x', name: 'Mine', group: 'My presets', params: { exposure: 0.5, contrast: 99 }, lut: cube((r, g, b) => [r, g, b]) }))
  assert.equal(p.name, 'Mine')
  assert.equal(p.params.exposure, 0.5)
  assert.equal(p.params.contrast, 1)
  assert.equal(p.lut.data.length, 81)
  assert.throws(() => parseJson('{"a":1}'), /Not a LookLab/)
})

test('Lightroom XMP sliders are mapped', () => {
  const xmp = '<x:xmpmeta><rdf:Description crs:Exposure2012="+1.00" crs:Contrast2012="+50" crs:Saturation="-20" crs:Shadows2012="+40"/></x:xmpmeta>'
  const { params } = parseXmp(xmp, 'My look.xmp')
  assert.ok(params.exposure > 0 && params.contrast > 0 && params.saturation < 0 && params.shadows > 0)
})

test('GCam configs are recognised and mapped', () => {
  const filler = Array.from({ length: 25 }, (_, i) => `<string name="lib_test${i}_key">0</string>`).join('')
  const v = parseGcamXml(`<map>${filler}<string name="red_key_main">1.1</string><string name="blue_key_main">0.9</string></map>`)
  assert.ok(looksLikeGcam(v))
  assert.ok(mapGcam(v).params.temperature > 0)
  assert.equal(looksLikeGcam(parseGcamXml('<map><string name="other">1</string></map>')), false)
})
