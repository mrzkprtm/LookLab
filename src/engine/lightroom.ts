/**
 * Lightroom / Camera Raw presets -> LookLab.
 *
 * Sources: .xmp (Lightroom Classic / ACR), .dng (Lightroom Mobile "DNG
 * presets": the settings live in the file's embedded XMP packet) and
 * .lrtemplate (older Lightroom Classic, Lua table syntax).
 *
 * Basic sliders map to LookLab params. Tone curves (point + parametric,
 * master + RGB), the 8-colour HSL mixer and midtone colour grading are baked
 * into a 3D LUT, which the shader applies at the end of the pipeline.
 *
 * DOM-free so it also runs in Node.
 */
import { clampParams, NEUTRAL, withDefaults, type LookParams } from './params.ts'
import type { Lut } from './presets.ts'

export type LrSettings = Map<string, string | number[]>

/* ------------------------------------------------------------------ */
/* Parsing                                                              */
/* ------------------------------------------------------------------ */

export function parseXmpSettings(xml: string): LrSettings {
  const s: LrSettings = new Map()
  // attribute form: crs:Exposure2012="+0.50"
  for (const m of xml.matchAll(/crs:([A-Za-z0-9]+)="([^"]*)"/g)) s.set(m[1], m[2])
  // element form: <crs:Exposure2012>+0.50</crs:Exposure2012>
  for (const m of xml.matchAll(/<crs:([A-Za-z0-9]+)>([^<]*)<\/crs:\1>/g)) s.set(m[1], m[2].trim())
  // curves: <crs:ToneCurvePV2012><rdf:Seq><rdf:li>0, 0</rdf:li>...</rdf:Seq></crs:ToneCurvePV2012>
  for (const m of xml.matchAll(/<crs:([A-Za-z0-9]+)>\s*<rdf:Seq>([\s\S]*?)<\/rdf:Seq>\s*<\/crs:\1>/g)) {
    const pts = [...m[2].matchAll(/<rdf:li>\s*([-\d.]+)\s*,\s*([-\d.]+)\s*<\/rdf:li>/g)].flatMap((p) => [Number(p[1]), Number(p[2])])
    if (pts.length >= 4) s.set(m[1], pts)
  }
  // preset title
  const title = xml.match(/<crs:Name>\s*<rdf:Alt>\s*<rdf:li[^>]*>([^<]+)<\/rdf:li>/)?.[1]
  if (title) s.set('__name', title.trim())
  return s
}

/** Lightroom Mobile DNG preset: find the XMP packet inside the binary. */
export function xmpFromDng(bytes: Uint8Array): string | null {
  // latin1 keeps byte offsets; XMP itself is UTF-8 but the markup is ASCII
  let text = ''
  const CH = 0x8000
  for (let i = 0; i < bytes.length; i += CH) text += String.fromCharCode(...bytes.subarray(i, i + CH))
  const start = text.indexOf('<x:xmpmeta')
  const end = text.indexOf('</x:xmpmeta>', start)
  if (start < 0 || end < 0) return null
  return new TextDecoder().decode(bytes.subarray(start, end + '</x:xmpmeta>'.length))
}

/** Lightroom Classic .lrtemplate: s = { title = "...", value = { settings = { Key = value, ... } } } */
export function parseLrTemplate(text: string): LrSettings {
  const s: LrSettings = new Map()
  const body = text.slice(text.indexOf('settings'))
  for (const m of body.matchAll(/([A-Za-z][A-Za-z0-9]*)\s*=\s*(\{[^{}]*\}|"[^"]*"|[-+\d.]+|true|false)/g)) {
    const [, k, raw] = m
    if (raw.startsWith('{')) {
      const nums = raw.match(/-?\d+(\.\d+)?/g)?.map(Number) ?? []
      if (nums.length >= 4) s.set(k, nums)
    } else s.set(k, raw.replace(/^"|"$/g, ''))
  }
  const title = text.match(/title\s*=\s*(?:ZSTR\s*)?"([^"]+)"/)?.[1]
  if (title) s.set('__name', title)
  return s
}

/* ------------------------------------------------------------------ */
/* Mapping                                                              */
/* ------------------------------------------------------------------ */

const HSL_COLORS = ['Red', 'Orange', 'Yellow', 'Green', 'Aqua', 'Blue', 'Purple', 'Magenta'] as const
const HSL_CENTERS = [0, 30, 60, 120, 180, 240, 270, 300]

interface Curves {
  master: number[] | null
  r: number[] | null
  g: number[] | null
  b: number[] | null
  parametric: { shadows: number; darks: number; lights: number; highlights: number; s1: number; s2: number; s3: number } | null
}

interface Hsl {
  hue: number[]
  sat: number[]
  lum: number[]
}

export interface LrMapping {
  name: string | null
  params: LookParams
  lut: Lut | null
  notes: string[]
}

const isIdentityCurve = (pts: number[] | null) => !pts || (pts.length === 4 && pts[0] === 0 && pts[1] === 0 && pts[2] === 255 && pts[3] === 255)

export function mapLightroom(s: LrSettings): LrMapping {
  const used: string[] = []
  const n = (k: string): number | undefined => {
    const v = s.get(k)
    if (typeof v !== 'string' || v === '') return undefined
    const x = parseFloat(v.replace('+', ''))
    if (!Number.isFinite(x)) return undefined
    used.push(k)
    return x
  }
  const p: Partial<LookParams> = {}
  const set = (key: keyof LookParams, v: number | undefined, f: (v: number) => number) => {
    if (v !== undefined) p[key] = (p[key] ?? 0) + f(v)
  }

  set('exposure', n('Exposure2012') ?? n('Exposure'), (v) => v * 0.8)
  set('contrast', n('Contrast2012') ?? n('Contrast'), (v) => (v / 100) * 0.6)
  set('highlights', n('Highlights2012') ?? n('HighlightRecovery'), (v) => v / 100)
  set('shadows', n('Shadows2012') ?? n('FillLight'), (v) => v / 100)
  set('whites', n('Whites2012'), (v) => v / 100)
  set('blacks', n('Blacks2012'), (v) => v / 100)
  const incT = n('IncrementalTemperature')
  if (incT !== undefined) p.temperature = incT / 100
  else set('temperature', n('Temperature'), (k) => Math.max(-1, Math.min(1, (k - 5500) / 4000)))
  const incTint = n('IncrementalTint')
  if (incTint !== undefined) p.tint = incTint / 150
  else set('tint', n('Tint'), (v) => v / 150)
  set('saturation', n('Saturation'), (v) => v / 100)
  set('vibrance', n('Vibrance'), (v) => v / 100)
  set('clarity', n('Clarity2012') ?? n('Clarity'), (v) => v / 100)
  set('dehaze', n('Dehaze'), (v) => v / 100)
  const tex = n('Texture')
  if (tex !== undefined) {
    p.sharpen = (p.sharpen ?? 0) + Math.max(0, tex / 100) * 0.3
    p.clarity = (p.clarity ?? 0) + (tex / 100) * 0.2
  }
  set('sharpen', n('Sharpness'), (v) => v / 150)
  set('denoise', n('LuminanceSmoothing'), (v) => v / 100)
  set('chromaDenoise', n('ColorNoiseReduction'), (v) => v / 100)
  set('vignette', n('PostCropVignetteAmount'), (v) => -v / 100)
  set('grain', n('GrainAmount'), (v) => v / 100)

  // split toning / colour grading shadows+highlights -> shader split toning
  const sh = n('ColorGradeShadowHue') ?? n('SplitToningShadowHue')
  const ss = n('ColorGradeShadowSat') ?? n('SplitToningShadowSaturation')
  const hh = n('ColorGradeHighlightHue') ?? n('SplitToningHighlightHue')
  const hs = n('ColorGradeHighlightSat') ?? n('SplitToningHighlightSaturation')
  if (sh !== undefined) p.splitShadowHue = sh
  if (hh !== undefined) p.splitHighlightHue = hh
  if (ss !== undefined || hs !== undefined) p.splitAmount = Math.max(ss ?? 0, hs ?? 0) / 100
  set('splitBalance', n('SplitToningBalance') ?? n('ColorGradeBlending'), (v) => v / 100)

  // B&W conversion
  if (s.get('ConvertToGrayscale') === 'True' || s.get('ConvertToGrayscale') === 'true') {
    p.saturation = -1
    used.push('ConvertToGrayscale')
  }

  // ---- curves / HSL / midtone grading -> LUT ----
  const curveOf = (k: string) => {
    const v = s.get(k)
    return Array.isArray(v) && !isIdentityCurve(v) ? v : null
  }
  const curves: Curves = {
    master: curveOf('ToneCurvePV2012') ?? curveOf('ToneCurve'),
    r: curveOf('ToneCurvePV2012Red'),
    g: curveOf('ToneCurvePV2012Green'),
    b: curveOf('ToneCurvePV2012Blue'),
    parametric: null,
  }
  const ps = n('ParametricShadows') ?? 0
  const pd = n('ParametricDarks') ?? 0
  const pl = n('ParametricLights') ?? 0
  const ph = n('ParametricHighlights') ?? 0
  if (ps || pd || pl || ph) {
    curves.parametric = {
      shadows: ps, darks: pd, lights: pl, highlights: ph,
      s1: (n('ParametricShadowSplit') ?? 25) / 100,
      s2: (n('ParametricMidtoneSplit') ?? 50) / 100,
      s3: (n('ParametricHighlightSplit') ?? 75) / 100,
    }
  }
  const hsl: Hsl = {
    hue: HSL_COLORS.map((c) => n(`HueAdjustment${c}`) ?? 0),
    sat: HSL_COLORS.map((c) => n(`SaturationAdjustment${c}`) ?? 0),
    lum: HSL_COLORS.map((c) => n(`LuminanceAdjustment${c}`) ?? 0),
  }
  const hasHsl = [...hsl.hue, ...hsl.sat, ...hsl.lum].some((v) => v !== 0)
  const mid = { hue: n('ColorGradeMidtoneHue') ?? 0, sat: n('ColorGradeMidtoneSat') ?? 0, lum: n('ColorGradeMidtoneLum') ?? 0 }
  const hasMid = mid.sat !== 0 || mid.lum !== 0
  const hasCurves = !!(curves.master || curves.r || curves.g || curves.b || curves.parametric)

  let lut: Lut | null = null
  if (hasCurves || hasHsl || hasMid) lut = bakeLrLut(curves, hasHsl ? hsl : null, hasMid ? mid : null)

  const name = typeof s.get('__name') === 'string' ? (s.get('__name') as string) : null
  const notes = [`Lightroom: ${used.length} sliders mapped${lut ? ', tone curve, HSL and color grading baked into a LUT' : ''}.`]
  const unsupported = [...s.keys()].filter((k) => /^(LensProfile|PerspectiveVertical|CropAngle|RedEyeInfo|RetouchInfo|MaskGroupBasedCorrections|GradientBasedCorrections|PaintBasedCorrections|CircularGradientBasedCorrections)/.test(k))
  if (unsupported.length) notes.push(`Masking/lens/crop diabaikan (${unsupported.length} setting).`)
  return { name, params: clampParams(withDefaults({ ...NEUTRAL, ...p, lutStrength: lut ? 1 : NEUTRAL.lutStrength })), lut, notes }
}

/* ------------------------------------------------------------------ */
/* LUT baking                                                           */
/* ------------------------------------------------------------------ */

/** Monotone cubic (Fritsch–Carlson) through Lightroom points (0..255) -> f(x) on 0..1. */
function curveFn(pts: number[]): (x: number) => number {
  const xs: number[] = []
  const ys: number[] = []
  for (let i = 0; i + 1 < pts.length; i += 2) {
    if (xs.length && pts[i] <= xs[xs.length - 1]) continue
    xs.push(pts[i] / 255)
    ys.push(pts[i + 1] / 255)
  }
  const n = xs.length
  if (n < 2) return (x) => x
  const d: number[] = []
  const m: number[] = []
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]))
  m.push(d[0])
  for (let i = 1; i < n - 1; i++) m.push(d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2)
  m.push(d[n - 2])
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) {
      m[i] = m[i + 1] = 0
      continue
    }
    const a = m[i] / d[i]
    const b = m[i + 1] / d[i]
    const h = a * a + b * b
    if (h > 9) {
      const t = 3 / Math.sqrt(h)
      m[i] = t * a * d[i]
      m[i + 1] = t * b * d[i]
    }
  }
  return (x) => {
    if (x <= xs[0]) return ys[0]
    if (x >= xs[n - 1]) return ys[n - 1]
    let i = 0
    while (x > xs[i + 1]) i++
    const h = xs[i + 1] - xs[i]
    const t = (x - xs[i]) / h
    const t2 = t * t
    const t3 = t2 * t
    return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1]
  }
}

/** Lightroom-style parametric curve: four regions split at s1/s2/s3, amounts -100..100. */
function parametricFn(pc: NonNullable<Curves['parametric']>) {
  const bell = (x: number, lo: number, hi: number) => {
    if (x <= lo || x >= hi) return 0
    const t = (x - lo) / (hi - lo)
    return Math.sin(Math.PI * t)
  }
  return (x: number) =>
    x +
    0.12 *
      ((pc.shadows / 100) * bell(x, 0, pc.s2) +
        (pc.darks / 100) * bell(x, pc.s1 * 0.5, pc.s3) +
        (pc.lights / 100) * bell(x, pc.s1, (1 + pc.s3) / 2 + 0.25) +
        (pc.highlights / 100) * bell(x, pc.s2, 1.0001))
}

function rgb2hsl(r: number, g: number, b: number): [number, number, number] {
  const mx = Math.max(r, g, b)
  const mn = Math.min(r, g, b)
  const l = (mx + mn) / 2
  if (mx === mn) return [0, 0, l]
  const d = mx - mn
  const s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn)
  let h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4
  h *= 60
  return [h, s, l]
}

function hsl2rgb(h: number, s: number, l: number): [number, number, number] {
  if (s <= 0) return [l, l, l]
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  const f = (t: number) => {
    t = ((t % 1) + 1) % 1
    if (t < 1 / 6) return p + (q - p) * 6 * t
    if (t < 1 / 2) return q
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6
    return p
  }
  const hh = h / 360
  return [f(hh + 1 / 3), f(hh), f(hh - 1 / 3)]
}

/** Weights of the 8 Lightroom colour bands for hue h (degrees), with linear falloff to neighbours. */
function bandWeights(h: number) {
  const w = new Array(8).fill(0)
  for (let i = 0; i < 8; i++) {
    const c = HSL_CENTERS[i]
    const prev = HSL_CENTERS[(i + 7) % 8]
    const next = HSL_CENTERS[(i + 1) % 8]
    const dPrev = ((c - prev + 360) % 360) || 360
    const dNext = ((next - c + 360) % 360) || 360
    const d = ((h - c + 540) % 360) - 180 // signed distance
    const span = d < 0 ? dPrev : dNext
    w[i] = Math.max(0, 1 - Math.abs(d) / span)
  }
  return w
}

export function bakeLrLut(
  curves: Curves,
  hsl: Hsl | null,
  mid: { hue: number; sat: number; lum: number } | null,
  size = 33,
): Lut {
  const id = (x: number) => x
  const master = curves.master ? curveFn(curves.master) : id
  const para = curves.parametric ? parametricFn(curves.parametric) : id
  const cr = curves.r ? curveFn(curves.r) : id
  const cg = curves.g ? curveFn(curves.g) : id
  const cb = curves.b ? curveFn(curves.b) : id
  const c01 = (v: number) => Math.min(1, Math.max(0, v))
  const midTint = mid ? hsl2rgb(mid.hue, 1, 0.5) : null

  const data = new Float32Array(size * size * size * 3)
  let o = 0
  for (let bi = 0; bi < size; bi++)
    for (let gi = 0; gi < size; gi++)
      for (let ri = 0; ri < size; ri++) {
        let r = ri / (size - 1)
        let g = gi / (size - 1)
        let b = bi / (size - 1)

        // HSL mixer (before curves, like Lightroom's order of perception)
        if (hsl) {
          const [h, s, l] = rgb2hsl(r, g, b)
          if (s > 0.001) {
            const w = bandWeights(h)
            let dh = 0, ds = 0, dl = 0
            for (let i = 0; i < 8; i++) {
              dh += w[i] * hsl.hue[i]
              ds += w[i] * hsl.sat[i]
              dl += w[i] * hsl.lum[i]
            }
            const nh = h + (dh / 100) * 30
            const ns = c01(s * (1 + ds / 100))
            // luminance moves coloured pixels only, scaled by how coloured they are
            const nl = c01(l + (dl / 100) * 0.25 * Math.min(1, s * 1.5) * (1 - Math.abs(2 * l - 1) * 0.5))
            ;[r, g, b] = hsl2rgb((nh + 360) % 360, ns, nl)
          }
        }

        // midtone colour grading
        if (mid && midTint) {
          const L = 0.2126 * r + 0.7152 * g + 0.0722 * b
          const wm = 1 - Math.abs(2 * L - 1)
          const amt = (mid.sat / 100) * 0.25 * wm
          r += (midTint[0] - 0.5) * amt + (mid.lum / 100) * 0.1 * wm
          g += (midTint[1] - 0.5) * amt + (mid.lum / 100) * 0.1 * wm
          b += (midTint[2] - 0.5) * amt + (mid.lum / 100) * 0.1 * wm
        }

        // curves: parametric, then point master, then per channel
        r = cr(master(para(c01(r))))
        g = cg(master(para(c01(g))))
        b = cb(master(para(c01(b))))

        data[o++] = c01(r)
        data[o++] = c01(g)
        data[o++] = c01(b)
      }
  return { name: 'Lightroom curve/HSL', size, data }
}
