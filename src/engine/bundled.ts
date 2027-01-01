/**
 * Your own presets, converted from files in presets/ (see scripts/build-bundled-presets.mjs).
 * Both are git-ignored, because preset files usually belong to whoever made them. The JSON
 * does not exist in a fresh clone, so it is loaded through a glob that may match nothing.
 */
import type { LookParams } from './params.ts'
import type { Preset } from './presets.ts'

interface BundledJson {
  id: string
  name: string
  group: string
  description?: string
  params: Partial<LookParams>
  lut?: { name: string; size: number; b64: string }
}

function decodeLut(b64: string) {
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return new Float32Array(bytes.buffer)
}

const files = import.meta.glob<BundledJson[]>('./bundled-presets.json', { eager: true, import: 'default' })

export const BUNDLED_PRESETS: Preset[] = Object.values(files).flat().map((p) => ({
  id: p.id,
  name: p.name,
  group: p.group,
  description: p.description,
  params: p.params,
  lut: p.lut ? { name: p.lut.name, size: p.lut.size, data: decodeLut(p.lut.b64) } : undefined,
  builtin: true,
}))
