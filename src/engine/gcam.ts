/**
 * GCam config (LMC 8.4 / R14 / R15 and similar mods) -> LookLab look.
 *
 * LMC "lib_*" keys are little-endian ARM64 instruction patches applied to
 * libgcam. The ones we can use load a constant:
 *   MOVZ Xd, #imm16, LSL #48  -> top 16 bits of a double
 *   MOVZ Wd, #imm16, LSL #16  -> top 16 bits of a float
 *   FMOV Dd/Sd, #imm8         -> small float immediate
 * Most tuning constants are multipliers where 1.0 = GCam default. Other keys
 * (red/green/blue gains, curve points, black level) are plain numbers.
 *
 * Patches that change the capture pipeline itself (frame merge, noise model,
 * per-lux tables) cannot be applied to an already-captured photo and are ignored.
 *
 * Pure TS (no DOM) so the same code runs in the browser and in Node scripts.
 */
import { clampParams, withDefaults, type LookParams } from './params.ts'

export type GcamValues = Map<string, string>

export function parseGcamXml(text: string): GcamValues {
  const m = new Map<string, string>()
  const re = /<(string|int|float|boolean|long)\s+name="([^"]+)"(?:\s+value="([^"]*)")?\s*(?:\/>|>([^<]*)<\/\1>)/g
  for (const r of text.matchAll(re)) m.set(decodeEntities(r[2]), decodeEntities((r[3] ?? r[4] ?? '').trim()))
  return m
}

const decodeEntities = (s: string) =>
  s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")

/* ------------------------------------------------------------------ */
/* ARM64 constant decoding                                              */
/* ------------------------------------------------------------------ */

function word(hex: string): number | null {
  if (!/^[0-9A-Fa-f]{8}$/.test(hex)) return null
  const b = hex.match(/../g)!.map((x) => parseInt(x, 16))
  return ((b[3] << 24) | (b[2] << 16) | (b[1] << 8) | b[0]) >>> 0
}

function topBitsToFloat(imm: number, bytes: 4 | 8) {
  const dv = new DataView(new ArrayBuffer(bytes))
  dv.setUint16(0, imm)
  return bytes === 8 ? dv.getFloat64(0) : dv.getFloat32(0)
}

/** VFPExpandImm: imm8 = a:b:cd:efgh -> ±(1.efgh) × 2^e, e ∈ [-3, 4] */
function fmovImm(imm8: number) {
  const sign = imm8 & 0x80 ? -1 : 1
  const b = (imm8 >> 6) & 1
  const cd = (imm8 >> 4) & 3
  const e = b ? cd - 3 : cd + 1
  return sign * ((16 + (imm8 & 15)) / 16) * 2 ** e
}

/** Decode a lib_* patch value to the constant it loads, or null if it's not a constant load. */
export function decodePatch(hex: string): number | null {
  const w = word(hex)
  if (w === null) return null
  if ((w & 0xff800000) >>> 0 === 0xd2800000) {
    // MOVZ 64-bit
    const hw = (w >>> 21) & 3
    const imm = (w >>> 5) & 0xffff
    return hw === 3 ? topBitsToFloat(imm, 8) : null
  }
  if ((w & 0xff800000) >>> 0 === 0x52800000) {
    // MOVZ 32-bit
    const hw = (w >>> 21) & 3
    const imm = (w >>> 5) & 0xffff
    return hw === 1 ? topBitsToFloat(imm, 4) : null
  }
  if ((w & 0xff201fe0) >>> 0 === 0x1e201000) return fmovImm((w >>> 13) & 0xff) // FMOV imm
  return null
}

/* ------------------------------------------------------------------ */
/* Mapping                                                              */
/* ------------------------------------------------------------------ */

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

/** Base look of GCam's HDR+ pipeline that every config builds on. */
const HDRPLUS_BASE: Partial<LookParams> = {
  shadows: 0.3,
  highlights: -0.35,
  contrast: 0.1,
  sharpen: 0.3,
  chromaDenoise: 0.35,
  vibrance: 0.08,
}

export interface GcamMapping {
  params: LookParams
  used: string[]
  notes: string[]
  /** config enables video stabilization */
  videoStabilization: boolean
}

export function mapGcam(v: GcamValues): GcamMapping {
  const used: string[] = []
  const num = (k: string): number | null => {
    const s = v.get(k)
    if (s === undefined || s === '') return null
    const n = Number(s)
    return Number.isFinite(n) ? n : null
  }
  /** decoded lib_* constant (main/back lens); null when unset/0/not a constant */
  const lib = (k: string): number | null => {
    const s = v.get(k)
    if (!s || s === '0') return null
    const d = decodePatch(s)
    if (d === null || !Number.isFinite(d)) return null
    used.push(k)
    return d
  }
  /** "pref_lib_*" mods encode values as XYYY (X = operation, YYY/10 = factor); 60000 = off */
  const prefLib = (k: string, op: number): number | null => {
    const n = num(k)
    if (n === null || n >= 60000 || Math.floor(n / 1000) !== op) return null
    used.push(k)
    return (n - op * 1000) / 10
  }

  const p: Partial<LookParams> = { ...HDRPLUS_BASE }
  const add = (k: keyof LookParams, d: number) => {
    p[k] = (p[k] ?? 0) + d
  }

  // --- colour ---
  const sat = lib('lib_saturation_key') ?? prefLib('pref_lib_saturation_key', 3)
  // GCam saturates flat sensor data; our input is an already-processed photo,
  // so the same multiplier means much less here.
  if (sat !== null) add('saturation', clamp((sat - 1) * 0.3, -0.3, 0.3))
  const sat2 = lib('lib_saturation2_key')
  if (sat2 !== null) add('saturation', clamp((sat2 - 1) * 0.2, -0.1, 0.12))
  if (sat !== null && sat > 1.2) add('vibrance', clamp((sat - 1.2) * 0.25, 0, 0.15))
  const tunSat = lib('lib_tuncolsatpar1_key')
  if (tunSat !== null && tunSat > 0 && tunSat < 4) add('vibrance', (tunSat - 1) * 0.3)

  // per-channel white-balance gains (1 = neutral)
  const r = num('red_key_main') ?? 1
  const g = num('green_key_main') ?? 1
  const b = num('blue_key_main') ?? 1
  if (r !== 1 || g !== 1 || b !== 1) {
    used.push('red/green/blue_key_main')
    // normalise so mixed gains don't read as exposure
    const avg = (r + g + b) / 3
    add('temperature', clamp(((r - b) / avg) * 0.9, -0.6, 0.6))
    add('tint', clamp(-((g - (r + b) / 2) / avg) * 1.4, -0.5, 0.5))
  }
  const cct = num('CCT_WB_Offset_key')
  if (cct !== null && cct !== 1 && Math.abs(cct) < 5) {
    used.push('CCT_WB_Offset_key')
    add('temperature', clamp((cct - 1) * 0.05, -0.15, 0.15))
  }

  // --- tone ---
  const clarity = lib('lib_clarity_key')
  if (clarity !== null) add('clarity', clamp((clarity - 1) * 0.35, -0.5, 0.6))
  const dehExpo = lib('lib_dehazedexpo_key')
  if (dehExpo !== null) add('shadows', clamp((dehExpo - 1) * 0.3, -0.3, 0.3))
  const dehaze = prefLib('pref_lib_dehaze_key', 3)
  if (dehaze !== null) add('dehaze', clamp((dehaze - 1) * 0.4, -0.5, 0.5))
  const darker = lib('lib_exposure_darker_key')
  if (darker !== null) add('highlights', -clamp((darker - 1) * 0.8, 0, 0.3))
  const lighting = lib('lib_lighting_key')
  if (lighting !== null) add('exposure', clamp((lighting - 1) * 0.6, -0.4, 0.4))
  const bright = lib('lib_brightnessintensity_key')
  if (bright !== null) add('exposure', clamp((bright - 1) * 1.5, -0.3, 0.3))
  const expComp = prefLib('pref_lib_exposure_compensation_key', 4)
  if (expComp !== null) add('exposure', clamp(expComp * 0.15, -0.4, 0.4))
  const hdrEffect = lib('lib_hdreffect_key')
  if (hdrEffect !== null) {
    add('shadows', clamp(hdrEffect * 0.2, -0.15, 0.15))
    add('highlights', -clamp(hdrEffect * 0.2, -0.15, 0.15))
  }
  const sabreContrast = lib('lib_sabrecontrast_key')
  if (sabreContrast !== null) add('contrast', clamp((sabreContrast - 1.5) * 0.15, -0.2, 0.2))

  // tone curve points (LMC: lib_curve_* integers, 0 = neutral)
  if (num('lib_curve_key') === 1) {
    const whites = num('lib_curve_whites_key')
    const darks = num('lib_curve_darks_key')
    if (whites !== null) {
      used.push('lib_curve_whites_key')
      add('whites', clamp(whites / 40, -0.5, 0.5))
    }
    if (darks !== null) {
      used.push('lib_curve_darks_key')
      add('blacks', clamp(darks / 45, -0.6, 0.4))
    }
  }
  const blackLevel = num('pref_black_level_key_main')
  if (blackLevel) {
    used.push('pref_black_level_key_main')
    add('blacks', -clamp(blackLevel / 40, 0, 0.25))
  }

  // --- detail ---
  const sharp = lib('lib_sharpnessb_key') ?? prefLib('pref_lib_sharpness_key', 3)
  if (sharp !== null) p.sharpen = clamp(sharp === 0 ? 0.1 : 0.3 + (sharp - 1) * 0.4, 0, 0.9)
  const microSharp = lib('lib_sharpshastamotion_key')
  if (microSharp !== null) add('sharpen', clamp((microSharp - 1.25) * 0.05, -0.05, 0.15))

  // --- noise ---
  const den = lib('lib_denoise_key')
  if (den !== null) add('denoise', clamp(den === 0 ? 0 : (den - 1) * 0.35 + 0.12, 0, 0.6))
  const luma = lib('lib_lumab_key') ?? prefLib('pref_lib_luma_key', 3)
  if (luma !== null) add('denoise', clamp((luma - 1) * 0.3, -0.15, 0.3))
  const chroma = lib('lib_chromab_key') ?? prefLib('pref_lib_chroma_key', 3)
  if (chroma !== null) add('chromaDenoise', clamp((chroma - 1) * 0.5, -0.3, 0.4))
  const smooth = prefLib('pref_lib_smoothness_key', 2)
  if (smooth !== null) add('denoise', clamp((smooth - 1) * 0.3, -0.1, 0.2))

  const vignette = lib('lib_vignettec_key')
  if (vignette !== null && vignette > 0 && vignette < 4) add('vignette', clamp((vignette - 1) * 0.3, -0.3, 0.3))

  const videoStabilization = [...v.entries()].some(([k, val]) => /stabili[sz]/i.test(k) && /^(1|true|on|2)$/i.test(val))

  const params = clampParams(withDefaults(p))
  const notes = [
    `GCam: read ${v.size} keys, used ${used.length} for colour, tone and detail.`,
    'Capture patches (frame merging, noise model, per-lux tables) do not apply to a finished photo and are ignored.',
  ]
  if (videoStabilization) notes.push('This config uses video stabilization: turn on the Stabilizer in the Adjust tab.')
  return { params, used, notes, videoStabilization }
}

/** Is this XML a GCam SharedPreferences config? */
export function looksLikeGcam(v: GcamValues) {
  let hits = 0
  for (const k of v.keys()) if (/^(lib_|pref_|cw_|red_key|green_key|blue_key)/.test(k)) hits++
  return hits >= 20
}

/** Pretty preset name from a GCam config filename. */
export function gcamName(fileName: string) {
  return (
    fileName
      .replace(/\.xml$/i, '')
      .normalize('NFKC') // fancy unicode letters -> plain
      .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{200D}]/gu, '')
      .replace(/[■-◿]/g, ' ') // ▪ ■ ◆ bullets
      .replace(/\s*\(\d+\)\s*$/, '') // "(1)" download duplicates
      .replace(/[_]+/g, ' ')
      .replace(/\s{2,}/g, ' ')
      .trim() || 'GCam config'
  )
}
