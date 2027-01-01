import { NEUTRAL, clampParams, withDefaults, type LookParams } from './params.ts'
import type { Lut, Preset } from './presets.ts'
import { gcamName, looksLikeGcam, mapGcam, parseGcamXml } from './gcam.ts'
import { mapLightroom, parseLrTemplate, parseXmpSettings, xmpFromDng, type LrSettings } from './lightroom.ts'
import { lutFromImage, parse3dl } from './luts.ts'
const uid = () => 'p_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36)
const baseName = (f: string) => f.replace(/\.[^.]+$/, '')

/* ------------------------------------------------------------------ */
/* .cube (Adobe/Resolve 3D LUT)                                         */
/* ------------------------------------------------------------------ */

export function parseCube(text: string, name = 'LUT'): Lut {
  let size = 0
  let dmin = [0, 0, 0]
  let dmax = [1, 1, 1]
  const values: number[] = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const up = line.toUpperCase()
    if (up.startsWith('TITLE')) continue
    if (up.startsWith('LUT_1D_SIZE')) throw new Error('1D LUTs are not supported, use a 3D LUT (.cube)')
    if (up.startsWith('LUT_3D_SIZE')) {
      size = parseInt(line.split(/\s+/)[1], 10)
      continue
    }
    if (up.startsWith('DOMAIN_MIN')) {
      dmin = line.split(/\s+/).slice(1).map(Number)
      continue
    }
    if (up.startsWith('DOMAIN_MAX')) {
      dmax = line.split(/\s+/).slice(1).map(Number)
      continue
    }
    if (/^[A-Z_]/.test(up)) continue
    const parts = line.split(/\s+/).map(Number)
    if (parts.length >= 3 && parts.every(Number.isFinite)) values.push(parts[0], parts[1], parts[2])
  }
  if (!size || size < 2 || size > 128) throw new Error('Invalid LUT_3D_SIZE')
  if (values.length !== size * size * size * 3) throw new Error(`Wrong number of LUT entries (${values.length / 3} vs ${size ** 3})`)
  const data = new Float32Array(values)
  for (let i = 0; i < data.length; i++) {
    const c = i % 3
    data[i] = (data[i] - dmin[c]) / (dmax[c] - dmin[c] || 1)
  }
  return { name, size, data }
}

export function writeCube(lut: Lut, title = 'LookLab'): string {
  const lines = [`TITLE "${title}"`, `LUT_3D_SIZE ${lut.size}`, 'DOMAIN_MIN 0 0 0', 'DOMAIN_MAX 1 1 1']
  const d = lut.data
  for (let i = 0; i < d.length; i += 3) {
    lines.push(`${clamp01(d[i]).toFixed(6)} ${clamp01(d[i + 1]).toFixed(6)} ${clamp01(d[i + 2]).toFixed(6)}`)
  }
  return lines.join('\n') + '\n'
}
const clamp01 = (v: number) => Math.min(1, Math.max(0, v))

/* ------------------------------------------------------------------ */
/* Lightroom (.xmp / .dng / .lrtemplate)                                */
/* ------------------------------------------------------------------ */

function lightroomPreset(s: LrSettings, fileName: string, source: string): Preset {
  if (s.size < 2) throw new Error('No Lightroom settings in this file')
  const m = mapLightroom(s)
  return {
    id: uid(),
    name: m.name || baseName(fileName),
    group: 'Imported',
    description: `Imported from ${source}`,
    params: m.params,
    lut: m.lut ? { ...m.lut, name: m.name || baseName(fileName) } : undefined,
    importNotes: m.notes,
  }
}

export function parseXmp(text: string, fileName: string): Preset {
  return lightroomPreset(parseXmpSettings(text), fileName, 'Lightroom XMP')
}

/* ------------------------------------------------------------------ */
/* GCam config .xml (LMC 8.4 / R14 / R15 ...)                           */
/* ------------------------------------------------------------------ */

export function parseGcam(text: string, fileName: string): Preset {
  const v = parseGcamXml(text)
  if (!looksLikeGcam(v)) throw new Error('Not a GCam config (no lib_/pref_ keys)')
  const m = mapGcam(v)
  return {
    id: uid(),
    name: gcamName(fileName),
    group: 'Imported',
    description: 'GCam config',
    params: m.params,
    importNotes: m.notes,
  }
}

/* ------------------------------------------------------------------ */
/* LookLab JSON                                                         */
/* ------------------------------------------------------------------ */

interface PresetJson {
  looklab: 1
  name: string
  group?: string
  description?: string
  params: Partial<LookParams>
  lut?: { name: string; size: number; data: number[] }
}

export function presetToJson(p: Preset): string {
  const out: PresetJson = { looklab: 1, name: p.name, group: p.group, description: p.description, params: p.params }
  if (p.lut) out.lut = { name: p.lut.name, size: p.lut.size, data: Array.from(p.lut.data, (v) => Math.round(v * 1e5) / 1e5) }
  return JSON.stringify(out)
}

export function parseJson(text: string): Preset {
  const j = JSON.parse(text) as PresetJson
  if (!j || j.looklab !== 1 || typeof j.params !== 'object') throw new Error('Not a LookLab preset file')
  return {
    id: uid(),
    name: j.name || 'Preset',
    group: 'Imported',
    description: j.description,
    params: clampParams(withDefaults(j.params)),
    lut: j.lut ? { name: j.lut.name, size: j.lut.size, data: new Float32Array(j.lut.data) } : undefined,
  }
}

/* ------------------------------------------------------------------ */

export async function importPresetFile(file: File): Promise<Preset> {
  const ext = file.name.split('.').pop()?.toLowerCase()
  const lutPreset = (lut: Lut, what: string): Preset => ({
    id: uid(),
    name: baseName(file.name),
    group: 'Imported',
    description: `${what} ${lut.size}³`,
    params: { ...NEUTRAL, lutStrength: 1 },
    lut: { ...lut, name: baseName(file.name) },
    importNotes: [`${what} ${lut.size}×${lut.size}×${lut.size} loaded.`],
  })
  switch (ext) {
    case 'cube':
      return lutPreset(parseCube(await file.text(), baseName(file.name)), 'LUT')
    case '3dl':
      return lutPreset(parse3dl(await file.text(), baseName(file.name)), 'LUT .3dl')
    case 'png':
    case 'tif':
    case 'tiff':
    case 'jpg':
    case 'jpeg': {
      const bmp = await createImageBitmap(file, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' })
      const c = new OffscreenCanvas(bmp.width, bmp.height)
      const ctx = c.getContext('2d')!
      ctx.drawImage(bmp, 0, 0)
      bmp.close()
      return lutPreset(lutFromImage(ctx.getImageData(0, 0, c.width, c.height), baseName(file.name)), 'Image LUT')
    }
    case 'xmp':
      return parseXmp(await file.text(), file.name)
    case 'dng': {
      const xmp = xmpFromDng(new Uint8Array(await file.arrayBuffer()))
      if (!xmp) throw new Error('This DNG has no Lightroom preset (XMP)')
      return lightroomPreset(parseXmpSettings(xmp), file.name, 'Lightroom Mobile DNG')
    }
    case 'lrtemplate':
      return lightroomPreset(parseLrTemplate(await file.text()), file.name, 'Lightroom .lrtemplate')
    case 'json':
      return parseJson(await file.text())
    case 'xml': {
      const text = await file.text()
      if (/crs:/.test(text)) return parseXmp(text, file.name)
      return parseGcam(text, file.name)
    }
    default:
      throw new Error(`.${ext} files are not supported`)
  }
}

/** File extensions accepted as presets/LUTs. */
export const PRESET_EXTENSIONS = ['.cube', '.3dl', '.xmp', '.dng', '.lrtemplate', '.xml', '.json', '.png']


export function newId() {
  return uid()
}

