/**
 * Client-side video stabilization.
 *
 * 1. analyzeMotion(): samples frames, estimates frame-to-frame rigid motion
 *    (translation + rotation) with pyramidal block matching, and accumulates
 *    it into a camera trajectory.
 * 2. planStabilization(): smooths that trajectory, derives per-frame
 *    corrections and the auto-zoom needed to hide moving borders.
 * 3. The same plan drives the live preview (stabMatrix) and the ffmpeg export
 *    (toSendCmd), so what you see is what you export.
 *
 * Conventions: pixels of the displayed video frame, y pointing down. A
 * correction (dx, dy, da) moves frame content by R(da)·p + d about the centre.
 */
import { chain, rotate, scale, translate, type Mat3 } from './engine/mat3.ts'

export type StabMode = 'off' | 'light' | 'medium' | 'strong' | 'tripod'

export interface MotionTrack {
  w: number
  h: number
  duration: number
  /** cumulative content trajectory, px of the full-size frame */
  t: Float64Array
  x: Float64Array
  y: Float64Array
  a: Float64Array
}

export interface StabPlan {
  zoom: number
  t: Float64Array
  dx: Float32Array
  dy: Float32Array
  da: Float32Array
}

const AW = 320 // analysis width

/* ------------------------------------------------------------------ */
/* Frame sampling                                                       */
/* ------------------------------------------------------------------ */

type Gray = { w: number; h: number; d: Float32Array }

function toGray(img: ImageData): Gray {
  const { width: w, height: h, data } = img
  const d = new Float32Array(w * h)
  for (let i = 0, j = 0; i < d.length; i++, j += 4) d[i] = 0.299 * data[j] + 0.587 * data[j + 1] + 0.114 * data[j + 2]
  return { w, h, d }
}

function half(g: Gray): Gray {
  const w = g.w >> 1
  const h = g.h >> 1
  const d = new Float32Array(w * h)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = 2 * y * g.w + 2 * x
      d[y * w + x] = (g.d[i] + g.d[i + 1] + g.d[i + g.w] + g.d[i + g.w + 1]) * 0.25
    }
  return { w, h, d }
}

const pyramid = (g: Gray) => {
  const l1 = half(g)
  return [g, l1, half(l1)]
}

/* ------------------------------------------------------------------ */
/* Motion estimation                                                    */
/* ------------------------------------------------------------------ */

function sad(a: Gray, b: Gray, x0: number, y0: number, bs: number, dx: number, dy: number, limit: number) {
  let s = 0
  for (let y = 0; y < bs; y++) {
    const ra = (y0 + y) * a.w + x0
    const rb = (y0 + y + dy) * b.w + x0 + dx
    for (let x = 0; x < bs; x++) s += Math.abs(a.d[ra + x] - b.d[rb + x])
    if (s > limit) return s
  }
  return s
}

function blockStd(g: Gray, x0: number, y0: number, bs: number) {
  let s = 0
  let s2 = 0
  for (let y = 0; y < bs; y++)
    for (let x = 0; x < bs; x++) {
      const v = g.d[(y0 + y) * g.w + x0 + x]
      s += v
      s2 += v * v
    }
  const n = bs * bs
  return Math.sqrt(Math.max(0, s2 / n - (s / n) ** 2))
}

interface Vec {
  px: number
  py: number
  vx: number
  vy: number
}

/** Block matching on one pyramid level around a predicted shift. */
function matchLevel(a: Gray, b: Gray, bs: number, step: number, R: number, pdx: number, pdy: number, subpixel: boolean): Vec[] {
  const out: Vec[] = []
  const m = R + Math.ceil(Math.max(Math.abs(pdx), Math.abs(pdy))) + 2
  for (let y0 = m; y0 + bs + m <= a.h; y0 += step)
    for (let x0 = m; x0 + bs + m <= a.w; x0 += step) {
      if (blockStd(a, x0, y0, bs) < 4) continue
      const cx = Math.round(pdx)
      const cy = Math.round(pdy)
      const D = 2 * R + 1
      const surf = new Float32Array(D * D)
      let best = Infinity
      let bi = 0
      for (let dy = -R; dy <= R; dy++)
        for (let dx = -R; dx <= R; dx++) {
          const i = (dy + R) * D + dx + R
          surf[i] = sad(a, b, x0, y0, bs, cx + dx, cy + dy, Infinity)
          if (surf[i] < best) {
            best = surf[i]
            bi = i
          }
        }
      const bdx = (bi % D) - R
      const bdy = Math.floor(bi / D) - R
      // Uniqueness: the best match must clearly beat every candidate that is
      // not its direct neighbour. Flat/noisy blocks and 1-D edges fail this.
      let second = Infinity
      for (let i = 0; i < surf.length; i++) {
        const ddx = (i % D) - R - bdx
        const ddy = Math.floor(i / D) - R - bdy
        if (Math.abs(ddx) <= 1 && Math.abs(ddy) <= 1) continue
        if (surf[i] < second) second = surf[i]
      }
      if (second < Infinity && best > second * 0.8) continue
      // reject matches sitting on the search border (true motion may be outside)
      if (Math.abs(bdx) === R || Math.abs(bdy) === R) continue
      const bx = cx + bdx
      const by = cy + bdy
      let fx = bx
      let fy = by
      if (subpixel) {
        const para = (l: number, c: number, r: number) => {
          const den = l - 2 * c + r
          return den > 1e-6 ? Math.max(-0.5, Math.min(0.5, (0.5 * (l - r)) / den)) : 0
        }
        const inb = (dx: number, dy: number) =>
          x0 + dx >= 0 && y0 + dy >= 0 && x0 + dx + bs <= b.w && y0 + dy + bs <= b.h
        if (inb(bx - 1, by) && inb(bx + 1, by))
          fx += para(sad(a, b, x0, y0, bs, bx - 1, by, Infinity), best, sad(a, b, x0, y0, bs, bx + 1, by, Infinity))
        if (inb(bx, by - 1) && inb(bx, by + 1))
          fy += para(sad(a, b, x0, y0, bs, bx, by - 1, Infinity), best, sad(a, b, x0, y0, bs, bx, by + 1, Infinity))
      }
      out.push({ px: x0 + bs / 2, py: y0 + bs / 2, vx: fx, vy: fy })
    }
  return out
}

const median = (v: number[]) => {
  if (!v.length) return 0
  const s = [...v].sort((a, b) => a - b)
  return s[s.length >> 1]
}

/** Least-squares rigid fit q = R(a)·p + t about the frame centre, with outlier rejection. */
function fitRigid(vs: Vec[], cx: number, cy: number) {
  let pts = vs
  let res = { tx: 0, ty: 0, a: 0 }
  for (let iter = 0; iter < 3 && pts.length >= 3; iter++) {
    let pcx = 0, pcy = 0, qcx = 0, qcy = 0
    for (const v of pts) {
      pcx += v.px - cx
      pcy += v.py - cy
      qcx += v.px - cx + v.vx
      qcy += v.py - cy + v.vy
    }
    const n = pts.length
    pcx /= n; pcy /= n; qcx /= n; qcy /= n
    let sxx = 0, sxy = 0
    for (const v of pts) {
      const px = v.px - cx - pcx
      const py = v.py - cy - pcy
      const qx = v.px - cx + v.vx - qcx
      const qy = v.py - cy + v.vy - qcy
      sxx += px * qx + py * qy
      sxy += px * qy - py * qx
    }
    const a = Math.atan2(sxy, sxx)
    const c = Math.cos(a)
    const s = Math.sin(a)
    res = { a, tx: qcx - (c * pcx - s * pcy), ty: qcy - (s * pcx + c * pcy) }
    const err = pts.map((v) => {
      const px = v.px - cx
      const py = v.py - cy
      return Math.hypot(c * px - s * py + res.tx - (px + v.vx), s * px + c * py + res.ty - (py + v.vy))
    })
    const thr = Math.max(0.6, median(err) * 2.5)
    const keep = pts.filter((_, i) => err[i] <= thr)
    if (keep.length === pts.length) break
    pts = keep
  }
  if (pts.length < 3) return null
  return res
}

function estimate(prev: Gray[], cur: Gray[]) {
  // coarse: 80px wide, wide search
  const v2 = matchLevel(prev[2], cur[2], 8, 6, 8, 0, 0, false)
  if (v2.length < 3) return null
  let gx = median(v2.map((v) => v.vx))
  let gy = median(v2.map((v) => v.vy))
  const v1 = matchLevel(prev[1], cur[1], 10, 10, 4, gx * 2, gy * 2, false)
  if (v1.length >= 3) {
    gx = median(v1.map((v) => v.vx))
    gy = median(v1.map((v) => v.vy))
  } else {
    gx *= 2
    gy *= 2
  }
  const v0 = matchLevel(prev[0], cur[0], 16, 18, 4, gx * 2, gy * 2, true)
  const fallback = { tx: gx * 2, ty: gy * 2, a: 0 }
  if (v0.length < 6) return fallback
  const r = fitRigid(v0, prev[0].w / 2, prev[0].h / 2)
  if (!r) return fallback
  // a phone shake rarely rotates more than ~2° between samples
  r.a = Math.max(-0.035, Math.min(0.035, r.a))
  return r
}

/* ------------------------------------------------------------------ */
/* Analysis driver                                                      */
/* ------------------------------------------------------------------ */

export async function analyzeMotion(
  video: HTMLVideoElement,
  onProgress: (p: number) => void,
  signal: AbortSignal,
): Promise<MotionTrack> {
  const W = video.videoWidth
  const H = video.videoHeight
  const ah = Math.max(16, Math.round((AW * H) / W / 4) * 4)
  const k = W / AW // analysis px -> frame px
  const canvas = document.createElement('canvas')
  canvas.width = AW
  canvas.height = ah
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high' // area-average when downscaling: less noise to match against

  const saved = { t: video.currentTime, muted: video.muted, loop: video.loop, rate: video.playbackRate, paused: video.paused }
  const duration = video.duration
  const ts: number[] = []
  const xs: number[] = []
  const ys: number[] = []
  const as: number[] = []
  let prev: Gray[] | null = null
  let X = 0, Y = 0, A = 0

  const grab = (t: number) => {
    ctx.drawImage(video, 0, 0, AW, ah)
    const cur = pyramid(toGray(ctx.getImageData(0, 0, AW, ah)))
    if (prev) {
      const m = estimate(prev, cur)
      if (m) {
        X += m.tx * k
        Y += m.ty * k
        A += m.a
      }
    }
    if (!ts.length || t > ts[ts.length - 1] + 1e-4) {
      ts.push(t)
      xs.push(X)
      ys.push(Y)
      as.push(A)
    }
    prev = cur
    onProgress(Math.min(1, t / duration))
  }

  const seekTo = (t: number) =>
    new Promise<void>((res) => {
      const done = () => {
        video.removeEventListener('seeked', done)
        res()
      }
      video.addEventListener('seeked', done)
      video.currentTime = t
    })

  try {
    video.pause()
    video.muted = true
    video.loop = false
    await seekTo(0)
    const canPlayFast = 'requestVideoFrameCallback' in video && document.visibilityState === 'visible'

    if (canPlayFast) {
      // Play fast and sample every presented frame.
      video.playbackRate = 2 // ~60 video fps = display rate, so every frame gets presented
      await new Promise<void>((resolve, reject) => {
        let finished = false
        let lastT = -1
        let lastChange = performance.now()
        const finish = () => {
          if (finished) return
          finished = true
          clearInterval(watchdog)
          video.removeEventListener('ended', finish)
          resolve()
        }
        // background tabs pause playback: bail out to seek mode if it stalls
        const watchdog = setInterval(() => {
          if (video.currentTime !== lastT) {
            lastT = video.currentTime
            lastChange = performance.now()
          } else if (performance.now() - lastChange > 1500) finish()
        }, 250)
        const onFrame = (_: number, meta: VideoFrameCallbackMetadata) => {
          if (finished) return
          if (signal.aborted) {
            finish()
            return reject(new DOMException('Aborted', 'AbortError'))
          }
          grab(meta.mediaTime)
          if (!video.ended) video.requestVideoFrameCallback(onFrame)
        }
        video.addEventListener('ended', finish)
        video.requestVideoFrameCallback(onFrame)
        video.play().catch(() => finish())
      })
      video.pause()
      video.playbackRate = saved.rate
    }
    // Too few frames were presented (hidden tab, slow device): step by seeking instead.
    if (ts.length < Math.max(3, duration * 4)) {
      ts.length = xs.length = ys.length = as.length = 0
      prev = null
      X = Y = A = 0
      // Seek to the middle of each frame (unambiguous), record the frame's start time.
      const fps = 30
      for (let k = 0; (k + 0.5) / fps < duration; k++) {
        if (signal.aborted) throw new DOMException('Aborted', 'AbortError')
        await seekTo((k + 0.5) / fps)
        grab(k / fps)
      }
    }
  } finally {
    video.pause()
    video.playbackRate = saved.rate
    video.muted = saved.muted
    video.loop = saved.loop
    video.currentTime = saved.t
  }

  return {
    w: W,
    h: H,
    duration,
    t: Float64Array.from(ts),
    x: Float64Array.from(xs),
    y: Float64Array.from(ys),
    a: Float64Array.from(as),
  }
}

/* ------------------------------------------------------------------ */
/* Planning                                                             */
/* ------------------------------------------------------------------ */

const SIGMA: Record<Exclude<StabMode, 'off' | 'tripod'>, number> = { light: 0.25, medium: 0.6, strong: 1.4 }
const MAX_ZOOM: Record<Exclude<StabMode, 'off'>, number> = { light: 1.08, medium: 1.12, strong: 1.18, tripod: 1.25 }

function smooth(t: Float64Array, v: Float64Array, sigma: number) {
  const out = new Float64Array(v.length)
  let lo = 0
  for (let i = 0; i < v.length; i++) {
    while (t[i] - t[lo] > 3 * sigma) lo++
    let s = 0
    let ws = 0
    for (let j = lo; j < v.length && t[j] - t[i] <= 3 * sigma; j++) {
      const w = Math.exp(-((t[j] - t[i]) ** 2) / (2 * sigma * sigma))
      s += w * v[j]
      ws += w
    }
    out[i] = s / ws
  }
  return out
}

/** Does an output frame (zoom Z, correction d/da) stay inside the source? */
function fits(W: number, H: number, Z: number, dx: number, dy: number, da: number) {
  const c = Math.cos(-da)
  const s = Math.sin(-da)
  for (const [qx, qy] of [[-W / 2, -H / 2], [W / 2, -H / 2], [-W / 2, H / 2], [W / 2, H / 2]]) {
    const ux = qx / Z - dx
    const uy = qy / Z - dy
    const sx = c * ux - s * uy
    const sy = s * ux + c * uy
    if (Math.abs(sx) > W / 2 + 0.01 || Math.abs(sy) > H / 2 + 0.01) return false
  }
  return true
}

export function planStabilization(track: MotionTrack, mode: Exclude<StabMode, 'off'>): StabPlan {
  const { t, x, y, a, w: W, h: H } = track
  const n = t.length
  let sx: Float64Array, sy: Float64Array, sa: Float64Array
  if (mode === 'tripod') {
    const mean = (v: Float64Array) => v.reduce((p, c) => p + c, 0) / Math.max(1, v.length)
    sx = new Float64Array(n).fill(mean(x))
    sy = new Float64Array(n).fill(mean(y))
    sa = new Float64Array(n).fill(mean(a))
  } else {
    sx = smooth(t, x, SIGMA[mode])
    sy = smooth(t, y, SIGMA[mode])
    sa = smooth(t, a, SIGMA[mode])
  }
  const dx = new Float32Array(n)
  const dy = new Float32Array(n)
  const da = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    dx[i] = sx[i] - x[i]
    dy[i] = sy[i] - y[i]
    da[i] = sa[i] - a[i]
  }

  // zoom needed per frame; use the 95th percentile so one bad jolt doesn't crop everything
  const need: number[] = []
  for (let i = 0; i < n; i++) {
    let lo = 1, hi = 3
    if (fits(W, H, 1, dx[i], dy[i], da[i])) hi = 1
    for (let k = 0; k < 20 && hi - lo > 1e-4; k++) {
      const m = (lo + hi) / 2
      if (fits(W, H, m, dx[i], dy[i], da[i])) hi = m
      else lo = m
    }
    need.push(hi)
  }
  need.sort((p, q) => p - q)
  const zoom = Math.min(MAX_ZOOM[mode], need.length ? need[Math.floor((need.length - 1) * 0.95)] * 1.01 : 1)

  // frames that still don't fit get a scaled-down correction
  for (let i = 0; i < n; i++) {
    if (fits(W, H, zoom, dx[i], dy[i], da[i])) continue
    let lo = 0, hi = 1
    for (let k = 0; k < 16; k++) {
      const m = (lo + hi) / 2
      if (fits(W, H, zoom, dx[i] * m, dy[i] * m, da[i] * m)) lo = m
      else hi = m
    }
    dx[i] *= lo
    dy[i] *= lo
    da[i] *= lo
  }
  return { zoom, t: track.t, dx, dy, da }
}

/**
 * Correction for the frame shown at `time`. Samples are stamped with their
 * frame's start time, so we pick the last sample at or before `time` (a step,
 * not an interpolation: being one frame off would add shake, not remove it).
 * Between sparse samples (dropped frames) we interpolate.
 */
export function correctionAt(plan: StabPlan, time: number) {
  const { t } = plan
  const n = t.length
  if (!n) return { dx: 0, dy: 0, da: 0 }
  const at = (i: number) => ({ dx: plan.dx[i], dy: plan.dy[i], da: plan.da[i] })
  const q = time + 1e-3
  if (q <= t[0]) return at(0)
  if (q >= t[n - 1]) return at(n - 1)
  let lo = 0, hi = n - 1
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1
    if (t[m] <= q) lo = m
    else hi = m
  }
  const gap = t[hi] - t[lo]
  if (gap < 0.05) return at(lo) // consecutive frames
  const f = (q - t[lo]) / gap
  const L = (v: Float32Array) => v[lo] + (v[hi] - v[lo]) * f
  return { dx: L(plan.dx), dy: L(plan.dy), da: L(plan.da) }
}

/** frame px -> source px for the shader: s = c + R(-da)·((p - c)/Z - d) */
export function stabMatrix(plan: StabPlan, time: number, W: number, H: number): Mat3 {
  const { dx, dy, da } = correctionAt(plan, time)
  return chain(translate(W / 2, H / 2), rotate(-da), translate(-dx, -dy), scale(1 / plan.zoom), translate(-W / 2, -H / 2))
}

/**
 * ffmpeg sendcmd script driving `rotate@st` + `crop@st` (then scaled back to
 * W×H). Rotation is clockwise in y-down = our R(da); crop offset = -d.
 */
export function toSendCmd(plan: StabPlan, W: number, H: number, start: number, length: number) {
  const cw = Math.round(W / plan.zoom / 2) * 2
  const ch = Math.round(H / plan.zoom / 2) * 2
  const lines: string[] = []
  const end = start + length
  // one command per analysed frame, placed just before that frame's timestamp
  const times: number[] = []
  for (let i = 0; i < plan.t.length; i++) if (plan.t[i] >= start - 1e-3 && plan.t[i] <= end) times.push(plan.t[i])
  if (!times.length) times.push(start)
  for (const t of times) {
    const c = correctionAt(plan, t)
    const x = Math.min(W - cw, Math.max(0, (W - cw) / 2 - c.dx))
    const y = Math.min(H - ch, Math.max(0, (H - ch) / 2 - c.dy))
    const rel = Math.max(0, t - start - 0.002)
    lines.push(`${rel.toFixed(4)} rotate@st angle ${c.da.toFixed(6)}, crop@st x ${x.toFixed(2)}, crop@st y ${y.toFixed(2)};`)
  }
  return { cmd: lines.join('\n') + '\n', cw, ch }
}
