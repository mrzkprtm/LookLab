import type { LookParams } from './params.ts'

export interface Lut {
  name: string
  size: number
  /** RGB float triplets, R fastest, then G, then B (.cube order) */
  data: Float32Array
}

export interface Preset {
  id: string
  name: string
  group: string
  description?: string
  params: Partial<LookParams>
  lut?: Lut
  builtin?: boolean
  /** notes from importing (what was mapped / ignored) */
  importNotes?: string[]
}

/**
 * Built-in looks. The iPhone group is tuned from how iPhones render (Smart HDR
 * tone mapping, warm-neutral white balance, vibrance over saturation, clean
 * chroma) cross-checked against iPhone-style GCam configs. Approximations of
 * the look, not copies of any vendor pipeline.
 */
export const DEFAULT_PRESET_ID = 'iphone-standard'

export const BUILTIN_PRESETS: Preset[] = [
  {
    id: 'iphone-standard',
    name: 'iPhone Standard',
    group: 'iPhone',
    description: 'Smart HDR: lifted shadows, protected highlights, natural warm colour, clean detail.',
    params: { exposure: 0.05, contrast: 0.08, highlights: -0.42, shadows: 0.4, whites: 0.08, blacks: 0.02, temperature: 0.06, tint: 0.01, saturation: 0.1, vibrance: 0.18, clarity: 0.12, dehaze: 0.03, sharpen: 0.3, denoise: 0.3, chromaDenoise: 0.65, temporalDenoise: 0.5 },
  },
  {
    id: 'iphone-rich-contrast',
    name: 'iPhone Rich Contrast',
    group: 'iPhone',
    description: 'Like the "Rich Contrast" style: deeper shadows, denser colour.',
    params: { exposure: 0, contrast: 0.3, highlights: -0.35, shadows: 0.15, whites: 0.05, blacks: -0.18, temperature: 0.05, saturation: 0.15, vibrance: 0.15, clarity: 0.18, sharpen: 0.32, denoise: 0.3, chromaDenoise: 0.65, temporalDenoise: 0.5 },
  },
  {
    id: 'iphone-vibrant',
    name: 'iPhone Vibrant',
    group: 'iPhone',
    description: 'Like the "Vibrant" style: bright and colourful, natural skin.',
    params: { exposure: 0.08, contrast: 0.06, highlights: -0.4, shadows: 0.38, whites: 0.06, temperature: 0.05, saturation: 0.2, vibrance: 0.38, clarity: 0.1, sharpen: 0.3, denoise: 0.3, chromaDenoise: 0.65, temporalDenoise: 0.5 },
  },
  {
    id: 'iphone-warm',
    name: 'iPhone Warm',
    group: 'iPhone',
    description: 'Like the "Warm" style: golden tones.',
    params: { exposure: 0.05, contrast: 0.08, highlights: -0.42, shadows: 0.4, whites: 0.06, temperature: 0.25, tint: 0.04, saturation: 0.1, vibrance: 0.18, clarity: 0.12, sharpen: 0.3, denoise: 0.3, chromaDenoise: 0.65, temporalDenoise: 0.5 },
  },
  {
    id: 'iphone-cool',
    name: 'iPhone Cool',
    group: 'iPhone',
    description: 'Like the "Cool" style: clean blue tones.',
    params: { exposure: 0.05, contrast: 0.1, highlights: -0.42, shadows: 0.38, whites: 0.06, temperature: -0.2, tint: -0.02, saturation: 0.1, vibrance: 0.16, clarity: 0.12, sharpen: 0.3, denoise: 0.3, chromaDenoise: 0.65, temporalDenoise: 0.5 },
  },
  {
    id: 'iphone-night',
    name: 'iPhone Night',
    group: 'iPhone',
    description: 'Night mode: bright, strong noise cleaning, warm street lights.',
    params: { exposure: 0.4, contrast: 0.05, highlights: -0.45, shadows: 0.5, blacks: -0.05, temperature: 0.12, saturation: 0.05, vibrance: 0.12, clarity: 0.05, sharpen: 0.22, denoise: 0.6, chromaDenoise: 0.9, temporalDenoise: 0.7 },
  },
  {
    id: 'iphone-portrait',
    name: 'iPhone Portrait',
    group: 'iPhone',
    description: 'Portrait mode: soft warm skin, slight vignette.',
    params: { exposure: 0.05, contrast: 0.05, highlights: -0.3, shadows: 0.3, temperature: 0.1, tint: 0.02, saturation: 0.05, vibrance: 0.1, clarity: -0.2, sharpen: 0.15, denoise: 0.35, chromaDenoise: 0.7, vignette: 0.15, temporalDenoise: 0.5 },
  },
  {
    id: 'clean-sharp',
    name: 'Clean & Sharp',
    group: 'Fix & clarity',
    description: 'Removes noise and colour speckles, then sharpens detail.',
    params: { denoise: 0.45, chromaDenoise: 0.8, sharpen: 0.5, clarity: 0.15, dehaze: 0.08, shadows: 0.15, highlights: -0.15, temporalDenoise: 0.5 },
  },
  {
    id: 'crystal-clear',
    name: 'Crystal Clear',
    group: 'Fix & clarity',
    description: 'As clear as it gets: dehaze, clarity, smart sharpen.',
    params: { dehaze: 0.35, clarity: 0.3, sharpen: 0.6, denoise: 0.2, chromaDenoise: 0.6, vibrance: 0.15, shadows: 0.2, highlights: -0.25 },
  },
  {
    id: 'low-light-rescue',
    name: 'Low-light Rescue',
    group: 'Fix & clarity',
    description: 'For dark, noisy photos: strong denoise, lifted shadows.',
    params: { exposure: 0.35, shadows: 0.45, highlights: -0.3, denoise: 0.7, chromaDenoise: 1, sharpen: 0.3, blacks: -0.05, temporalDenoise: 0.7 },
  },
  {
    id: 'hdr-plus',
    name: 'HDR+ Punch',
    group: 'Pixel / GCam',
    description: 'Strong local tone mapping, cool-neutral, very sharp.',
    params: { shadows: 0.55, highlights: -0.55, contrast: 0.22, temperature: -0.06, vibrance: 0.2, sharpen: 0.5, clarity: 0.25, chromaDenoise: 0.35, dehaze: 0.15 },
  },
  {
    id: 'cine-teal-orange',
    name: 'Teal & Orange',
    group: 'Cinematic',
    description: 'Blockbuster split tone.',
    params: { contrast: 0.22, splitShadowHue: 190, splitHighlightHue: 30, splitAmount: 0.42, saturation: -0.08, fade: 0.08, vignette: 0.25, highlights: -0.2 },
  },
  {
    id: 'cine-moody',
    name: 'Moody',
    group: 'Cinematic',
    description: 'Muted, dark and green-teal shadows.',
    params: { exposure: -0.15, contrast: 0.18, saturation: -0.25, splitShadowHue: 170, splitHighlightHue: 45, splitAmount: 0.3, fade: 0.15, vignette: 0.3, highlights: -0.3 },
  },
  {
    id: 'cine-dramatic',
    name: 'Dramatic',
    group: 'Cinematic',
    description: 'Dark highlights, heavy clarity.',
    params: { contrast: 0.3, highlights: -0.6, shadows: -0.05, saturation: -0.12, clarity: 0.35, vignette: 0.2 },
  },
  {
    id: 'film-vintage',
    name: 'Vintage Film',
    group: 'Film',
    description: 'Faded blacks, warm cast, grain.',
    params: { fade: 0.3, grain: 0.25, temperature: 0.15, saturation: -0.15, splitShadowHue: 210, splitHighlightHue: 40, splitAmount: 0.2, contrast: 0.05 },
  },
  {
    id: 'film-portra',
    name: 'Soft Portra',
    group: 'Film',
    description: 'Pastel warm film feel.',
    params: { fade: 0.15, exposure: 0.12, contrast: -0.1, temperature: 0.12, tint: 0.04, saturation: -0.08, vibrance: 0.1, grain: 0.15, splitHighlightHue: 30, splitShadowHue: 200, splitAmount: 0.15 },
  },
  {
    id: 'mono',
    name: 'Mono',
    group: 'Black & white',
    description: 'Clean black and white.',
    params: { saturation: -1, contrast: 0.15, shadows: 0.15, highlights: -0.2 },
  },
  {
    id: 'mono-noir',
    name: 'Noir',
    group: 'Black & white',
    description: 'High-contrast B&W with grain.',
    params: { saturation: -1, contrast: 0.45, blacks: -0.2, grain: 0.18, vignette: 0.3, clarity: 0.2 },
  },
  {
    id: 'mono-silver',
    name: 'Silvertone',
    group: 'Black & white',
    description: 'Soft silvery B&W.',
    params: { saturation: -1, contrast: 0.05, fade: 0.18, temperature: 0.05, shadows: 0.2 },
  },
]
