export interface LookParams {
  exposure: number
  contrast: number
  highlights: number
  shadows: number
  whites: number
  blacks: number
  temperature: number
  tint: number
  saturation: number
  vibrance: number
  fade: number
  clarity: number
  sharpen: number
  denoise: number
  chromaDenoise: number
  dehaze: number
  deblock: number
  temporalDenoise: number
  grain: number
  vignette: number
  splitShadowHue: number
  splitHighlightHue: number
  splitAmount: number
  splitBalance: number
  lutStrength: number
}

export type ParamKey = keyof LookParams

export const NEUTRAL: LookParams = {
  exposure: 0,
  contrast: 0,
  highlights: 0,
  shadows: 0,
  whites: 0,
  blacks: 0,
  temperature: 0,
  tint: 0,
  saturation: 0,
  vibrance: 0,
  fade: 0,
  clarity: 0,
  sharpen: 0,
  denoise: 0,
  chromaDenoise: 0,
  dehaze: 0,
  deblock: 0,
  temporalDenoise: 0,
  grain: 0,
  vignette: 0,
  splitShadowHue: 200,
  splitHighlightHue: 35,
  splitAmount: 0,
  splitBalance: 0,
  lutStrength: 1,
}

export interface ParamSpec {
  key: ParamKey
  label: string
  min: number
  max: number
  step: number
  /** hue sliders are not scaled by preset strength */
  hue?: boolean
  /** only meaningful for video */
  videoOnly?: boolean
}

export const PARAM_GROUPS: { title: string; params: ParamSpec[] }[] = [
  {
    title: 'Light',
    params: [
      { key: 'exposure', label: 'Exposure', min: -2, max: 2, step: 0.01 },
      { key: 'contrast', label: 'Contrast', min: -1, max: 1, step: 0.01 },
      { key: 'highlights', label: 'Highlights', min: -1, max: 1, step: 0.01 },
      { key: 'shadows', label: 'Shadows', min: -1, max: 1, step: 0.01 },
      { key: 'whites', label: 'Whites', min: -1, max: 1, step: 0.01 },
      { key: 'blacks', label: 'Blacks', min: -1, max: 1, step: 0.01 },
      { key: 'fade', label: 'Fade', min: 0, max: 1, step: 0.01 },
    ],
  },
  {
    title: 'Color',
    params: [
      { key: 'temperature', label: 'Warmth', min: -1, max: 1, step: 0.01 },
      { key: 'tint', label: 'Tint', min: -1, max: 1, step: 0.01 },
      { key: 'saturation', label: 'Saturation', min: -1, max: 1, step: 0.01 },
      { key: 'vibrance', label: 'Vibrance', min: -1, max: 1, step: 0.01 },
    ],
  },
  {
    title: 'Color grading',
    params: [
      { key: 'splitShadowHue', label: 'Shadow hue', min: 0, max: 360, step: 1, hue: true },
      { key: 'splitHighlightHue', label: 'Highlight hue', min: 0, max: 360, step: 1, hue: true },
      { key: 'splitAmount', label: 'Amount', min: 0, max: 1, step: 0.01 },
      { key: 'splitBalance', label: 'Balance', min: -1, max: 1, step: 0.01 },
    ],
  },
  {
    title: 'Detail',
    params: [
      { key: 'sharpen', label: 'Sharpen (smart)', min: 0, max: 1, step: 0.01 },
      { key: 'clarity', label: 'Clarity', min: -1, max: 1, step: 0.01 },
      { key: 'dehaze', label: 'Dehaze', min: -1, max: 1, step: 0.01 },
      { key: 'denoise', label: 'Noise reduction (luma)', min: 0, max: 1, step: 0.01 },
      { key: 'chromaDenoise', label: 'Color noise (speckles)', min: 0, max: 1, step: 0.01 },
      { key: 'deblock', label: 'Compression artifacts', min: 0, max: 1, step: 0.01 },
      { key: 'temporalDenoise', label: 'Temporal NR (between frames)', min: 0, max: 1, step: 0.01, videoOnly: true },
    ],
  },
  {
    title: 'Effects',
    params: [
      { key: 'vignette', label: 'Vignette', min: -1, max: 1, step: 0.01 },
      { key: 'grain', label: 'Grain', min: 0, max: 1, step: 0.01 },
      { key: 'lutStrength', label: 'LUT strength', min: 0, max: 1, step: 0.01 },
    ],
  },
]

const HUE_KEYS = new Set<ParamKey>(['splitShadowHue', 'splitHighlightHue'])

/** Blend between neutral and the given params by `strength` (0..1+). */
export function applyStrength(p: LookParams, strength: number): LookParams {
  const out = { ...p }
  for (const k of Object.keys(p) as ParamKey[]) {
    if (HUE_KEYS.has(k) || k === 'lutStrength') continue
    out[k] = NEUTRAL[k] + (p[k] - NEUTRAL[k]) * strength
  }
  out.lutStrength = p.lutStrength * Math.min(1, strength)
  return out
}

export function withDefaults(p: Partial<LookParams>): LookParams {
  return { ...NEUTRAL, ...p }
}

export function clampParams(p: LookParams): LookParams {
  const out = { ...p }
  for (const g of PARAM_GROUPS)
    for (const s of g.params) {
      const v = Number(out[s.key])
      out[s.key] = Number.isFinite(v) ? Math.min(s.max, Math.max(s.min, v)) : NEUTRAL[s.key]
    }
  return out
}
