import { LookEngine } from './engine/glEngine'
import { writeCube } from './engine/importers'
import type { LookParams } from './engine/params'
import type { Lut } from './engine/presets'

export type PhotoFormat = 'image/jpeg' | 'image/png' | 'image/webp'

export interface PhotoOptions {
  format: PhotoFormat
  quality: number
  /** long edge in px, 0 = original */
  longEdge: number
}

export async function exportPhoto(file: File, params: LookParams, lut: Lut | null, o: PhotoOptions): Promise<Blob> {
  let bmp = await createImageBitmap(file, { imageOrientation: 'from-image' })
  const canvas = document.createElement('canvas')
  const eng = new LookEngine(canvas, true)
  try {
    const maxTex = Math.min(eng.maxTextureSize, 16384)
    const want = o.longEdge > 0 ? Math.min(o.longEdge, Math.max(bmp.width, bmp.height)) : Math.max(bmp.width, bmp.height)
    const target = Math.min(want, maxTex)
    const s = target / Math.max(bmp.width, bmp.height)
    const w = Math.round(bmp.width * s)
    const h = Math.round(bmp.height * s)
    if (Math.max(bmp.width, bmp.height) > maxTex) {
      const r = await createImageBitmap(bmp, { resizeWidth: w, resizeHeight: h, resizeQuality: 'high' })
      bmp.close()
      bmp = r
    }
    canvas.width = w
    canvas.height = h
    eng.setSource(bmp, bmp.width, bmp.height)
    eng.setLut(lut)
    eng.render(params, { seed: 7 })
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, o.format, o.quality))
    if (!blob) throw new Error('Could not encode the image')
    return blob
  } finally {
    bmp.close()
    eng.dispose()
  }
}

export interface VideoOptions {
  codec: 'hevc' | 'h264'
  height: number // 0 = original
  fps: number // 0 = original
  crf: number
  /** client-side stabilization: ffmpeg sendcmd script + crop size */
  stab?: { cmd: string; cw: number; ch: number; w: number; h: number }
  /** non-local-means luma denoise: much cleaner, much slower */
  denoiseHQ: boolean
  /** > 0 renders only this many seconds from clipStart (quick test) */
  clipSeconds: number
  clipStart: number
}

export interface ServerHealth {
  ok: boolean
  ffmpeg: string | null
  hevc: boolean
}

export async function serverHealth(): Promise<ServerHealth> {
  try {
    const r = await fetch('/api/health')
    if (!r.ok) throw new Error()
    return await r.json()
  } catch {
    return { ok: false, ffmpeg: null, hevc: false }
  }
}

/** Bake color ops into a LUT on the GPU, send to server ffmpeg, poll progress. */
export async function exportVideo(
  file: File,
  params: LookParams,
  lut: Lut | null,
  o: VideoOptions,
  onProgress: (p: number, stage: string) => void,
  signal: AbortSignal,
): Promise<{ blob: Blob; name: string }> {
  const canvas = document.createElement('canvas')
  const eng = new LookEngine(canvas)
  let cube: string
  try {
    eng.setLut(lut)
    cube = writeCube(eng.bakeLut(params, 33))
  } finally {
    eng.dispose()
  }

  const fd = new FormData()
  fd.append(
    'options',
    JSON.stringify({
      ...o,
      stab: o.stab ? { cw: o.stab.cw, ch: o.stab.ch, w: o.stab.w, h: o.stab.h } : undefined,
      sharpen: params.sharpen,
      clarity: params.clarity,
      denoise: params.denoise,
      chromaDenoise: params.chromaDenoise,
      deblock: params.deblock,
      temporalDenoise: params.temporalDenoise,
      grain: params.grain,
      vignette: params.vignette,
    }),
  )
  fd.append('lut', new Blob([cube], { type: 'text/plain' }), 'look.cube')
  if (o.stab) fd.append('stab', new Blob([o.stab.cmd], { type: 'text/plain' }), 'stab.cmd')
  fd.append('video', file, file.name)

  onProgress(0, 'Upload…')
  const res = await fetch('/api/video', { method: 'POST', body: fd, signal })
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? `Server error ${res.status}`)
  const { id } = (await res.json()) as { id: string }

  for (;;) {
    if (signal.aborted) {
      fetch(`/api/jobs/${id}`, { method: 'DELETE' }).catch(() => {})
      throw new DOMException('Aborted', 'AbortError')
    }
    await new Promise((r) => setTimeout(r, 600))
    const s = (await (await fetch(`/api/jobs/${id}`)).json()) as { status: string; progress: number; stage?: string; error?: string; name?: string }
    if (s.status === 'error') throw new Error(s.error || 'Encoding failed')
    onProgress(s.progress, `${s.stage ?? 'Encoding'}…`)
    if (s.status === 'done') {
      onProgress(1, 'Download…')
      const f = await fetch(`/api/jobs/${id}/file`, { signal })
      return { blob: await f.blob(), name: s.name ?? 'export.mov' }
    }
  }
}

export function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 5000)
}
