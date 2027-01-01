import { LookEngine } from './engine/glEngine'
import { withDefaults } from './engine/params'
import type { Preset } from './engine/presets'

let engine: LookEngine | null = null
let canvas: HTMLCanvasElement | null = null

/** Render every preset over a small snapshot and return data URLs. */
export function renderThumbs(src: HTMLCanvasElement, presets: Preset[]): Record<string, string> {
  if (!canvas) canvas = document.createElement('canvas')
  if (!engine) engine = new LookEngine(canvas, true)
  canvas.width = src.width
  canvas.height = src.height
  engine.setSource(src, src.width, src.height)
  const out: Record<string, string> = {}
  for (const p of presets) {
    engine.setLut(p.lut ?? null)
    engine.render(withDefaults(p.params), { seed: 1 })
    out[p.id] = canvas.toDataURL('image/jpeg', 0.82)
  }
  engine.setLut(null)
  return out
}
