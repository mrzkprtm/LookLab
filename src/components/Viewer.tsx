import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Eye, Minus, Pause, Play, Plus, Volume2, VolumeX } from 'lucide-react'
import { LookEngine } from '../engine/glEngine'
import { chain, scale, translate, type Mat3 } from '../engine/mat3'
import type { LookParams } from '../engine/params'
import type { Lut } from '../engine/presets'
import type { Media } from '../media'
import { stabMatrix, type StabPlan } from '../stabilizer'

interface Props {
  media: Media
  params: LookParams
  lut: Lut | null
  compare: boolean
  stabPlan: StabPlan | null
  onError: (msg: string) => void
}

/** z = 1 means "fit"; cx/cy = frame px at the centre of the view */
interface View {
  z: number
  cx: number
  cy: number
}

const MAX_Z = 16

export function Viewer({ media, params, lut, compare, stabPlan, onError }: Props) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const engineRef = useRef<LookEngine | null>(null)
  const [split, setSplit] = useState(0.5)
  const [holding, setHolding] = useState(false)
  const [box, setBox] = useState({ w: 0, h: 0 })
  const srcW = media.kind === 'image' ? media.preview.width : media.w
  const srcH = media.kind === 'image' ? media.preview.height : media.h
  const [view, setView] = useState<View>({ z: 1, cx: srcW / 2, cy: srcH / 2 })

  const live = useRef({ params, split: -1, view, stabPlan })
  live.current = { params, split: holding ? 2 : compare ? split : -1, view, stabPlan }
  const seedRef = useRef(0)
  const lastFrameTime = useRef(-1)
  const frameTime = useRef(0)

  const fitScale = useCallback(() => {
    const c = canvasRef.current!
    return Math.max(srcW / c.width, srcH / c.height)
  }, [srcW, srcH])

  const clampView = useCallback(
    (v: View): View => {
      const c = canvasRef.current
      if (!c) return v
      const z = Math.min(MAX_Z, Math.max(1, v.z))
      const s = fitScale() / z
      const hw = (c.width * s) / 2
      const hh = (c.height * s) / 2
      const cx = hw >= srcW / 2 ? srcW / 2 : Math.min(srcW - hw, Math.max(hw, v.cx))
      const cy = hh >= srcH / 2 ? srcH / 2 : Math.min(srcH - hh, Math.max(hh, v.cy))
      return { z, cx, cy }
    },
    [fitScale, srcW, srcH],
  )

  const viewMatrix = useCallback(
    (v: View): Mat3 => {
      const c = canvasRef.current!
      const s = fitScale() / v.z
      return chain(translate(v.cx, v.cy), scale(s), translate(-c.width / 2, -c.height / 2))
    },
    [fitScale],
  )

  const draw = useCallback(
    (newFrame = false, mediaTime?: number) => {
      const eng = engineRef.current
      if (!eng) return
      const { params, split, view, stabPlan } = live.current
      let stab: Mat3 | undefined
      if (media.kind === 'video') {
        const v = media.video
        if (v.readyState < 2) return
        if (newFrame || lastFrameTime.current !== v.currentTime) {
          eng.setVideoFrame(v, media.w, media.h, params.temporalDenoise)
          lastFrameTime.current = v.currentTime
          // exact timestamp of the presented frame (from requestVideoFrameCallback) when playing
          frameTime.current = mediaTime ?? v.currentTime
          seedRef.current = (seedRef.current + 1) % 1000
        }
        if (stabPlan) stab = stabMatrix(stabPlan, frameTime.current, media.w, media.h)
      }
      eng.render(params, {
        split,
        globalTone: media.kind === 'video',
        seed: seedRef.current,
        view: viewMatrix(view),
        stab,
      })
    },
    [media, viewMatrix],
  )

  // engine lifetime
  useEffect(() => {
    try {
      engineRef.current = new LookEngine(canvasRef.current!)
    } catch (e) {
      onError((e as Error).message)
    }
    return () => {
      engineRef.current?.dispose()
      engineRef.current = null
    }
  }, [onError])

  // fit box to container
  useLayoutEffect(() => {
    const el = wrapRef.current!
    const ro = new ResizeObserver(() => {
      const pad = 32
      const s = Math.min((el.clientWidth - pad) / media.w, (el.clientHeight - pad) / media.h)
      setBox({ w: Math.max(1, Math.floor(media.w * s)), h: Math.max(1, Math.floor(media.h * s)) })
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [media])

  // canvas backing size = display size in device pixels
  useEffect(() => {
    const c = canvasRef.current!
    const dpr = window.devicePixelRatio || 1
    c.width = Math.max(1, Math.round(box.w * dpr))
    c.height = Math.max(1, Math.round(box.h * dpr))
    setView((v) => clampView(v))
    draw()
  }, [box, draw, clampView])

  // source upload
  useEffect(() => {
    const eng = engineRef.current
    if (!eng) return
    if (media.kind === 'image') eng.setSource(media.preview, media.preview.width, media.preview.height)
    draw(true)
  }, [media, draw])

  useEffect(() => {
    engineRef.current?.setLut(lut)
    draw()
  }, [lut, draw])

  useEffect(() => {
    if (media.kind === 'image' || media.video.paused) draw()
  }, [params, compare, split, holding, view, stabPlan, media, draw])

  const onFrame = useCallback((mediaTime?: number) => draw(true, mediaTime), [draw])
  const onSeeked = useCallback(() => {
    engineRef.current?.resetTemporal()
    draw(true)
  }, [draw])

  /* ---------------- zoom & pan ---------------- */
  const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1
  // 100% = one source pixel per CSS pixel
  const z100 = () => fitScale() * dpr
  const pct = canvasRef.current && box.w ? Math.round((view.z / z100()) * 100) : 0

  const zoomAt = (nz: number, clientX?: number, clientY?: number) => {
    const c = canvasRef.current!
    setView((v) => {
      if (clientX === undefined || clientY === undefined) return clampView({ ...v, z: nz })
      const r = c.getBoundingClientRect()
      const ox = ((clientX - r.left) / r.width) * c.width - c.width / 2
      const oy = ((clientY - r.top) / r.height) * c.height - c.height / 2
      const s0 = fitScale() / v.z
      const s1 = fitScale() / Math.min(MAX_Z, Math.max(1, nz))
      // keep the frame point under the cursor fixed
      return clampView({ z: nz, cx: v.cx + ox * (s0 - s1), cy: v.cy + oy * (s0 - s1) })
    })
  }

  const drag = useRef<{ x: number; y: number; cx: number; cy: number } | null>(null)

  return (
    <div className="relative flex h-full min-h-0 flex-col">
      <div ref={wrapRef} className="checker relative flex min-h-0 flex-1 items-center justify-center overflow-hidden">
        <div className="relative" style={{ width: box.w, height: box.h }}>
          <canvas
            ref={canvasRef}
            className={`block h-full w-full rounded-lg shadow-2xl shadow-black/60 ${view.z > 1 ? 'cursor-grab active:cursor-grabbing' : 'cursor-zoom-in'}`}
            onWheel={(e) => zoomAt(view.z * Math.exp(-e.deltaY * 0.0015), e.clientX, e.clientY)}
            onDoubleClick={(e) => zoomAt(view.z > 1.01 ? 1 : z100(), e.clientX, e.clientY)}
            onPointerDown={(e) => {
              if (view.z <= 1) return
              e.currentTarget.setPointerCapture(e.pointerId)
              drag.current = { x: e.clientX, y: e.clientY, cx: view.cx, cy: view.cy }
            }}
            onPointerMove={(e) => {
              const d = drag.current
              if (!d) return
              const c = canvasRef.current!
              const r = c.getBoundingClientRect()
              const s = (fitScale() / view.z) * (c.width / r.width)
              setView(clampView({ z: view.z, cx: d.cx - (e.clientX - d.x) * s, cy: d.cy - (e.clientY - d.y) * s }))
            }}
            onPointerUp={() => (drag.current = null)}
          />
          {compare && !holding && <SplitHandle split={split} onChange={setSplit} />}
          {compare && !holding && (
            <>
              <Tag className="left-3">Original</Tag>
              <Tag className="right-3">Edited</Tag>
            </>
          )}
        </div>

        <button
          className="absolute right-4 top-4 flex items-center gap-1.5 rounded-full bg-black/55 px-3 py-1.5 text-xs font-medium text-white/90 backdrop-blur transition hover:bg-black/75 select-none"
          onPointerDown={() => setHolding(true)}
          onPointerUp={() => setHolding(false)}
          onPointerLeave={() => setHolding(false)}
          title="Hold to see the original"
        >
          <Eye size={14} /> Hold: original
        </button>

        <div className="absolute bottom-4 left-4 flex items-center gap-0.5 rounded-full bg-black/60 p-1 text-xs text-white/90 backdrop-blur select-none">
          <ZBtn onClick={() => zoomAt(view.z / 1.5)} title="Zoom out">
            <Minus size={14} />
          </ZBtn>
          <ZBtn onClick={() => setView(clampView({ z: 1, cx: srcW / 2, cy: srcH / 2 }))} active={view.z <= 1.001}>
            Fit
          </ZBtn>
          <ZBtn onClick={() => zoomAt(z100())} active={Math.abs(pct - 100) < 2}>
            100%
          </ZBtn>
          <ZBtn onClick={() => zoomAt(view.z * 1.5)} title="Zoom in">
            <Plus size={14} />
          </ZBtn>
          <span className="w-12 text-center tabular-nums text-white/60">{pct}%</span>
        </div>

        {stabPlan && media.kind === 'video' && (
          <span className="absolute left-4 top-4 rounded-full bg-emerald-500/20 px-3 py-1 text-[11px] font-medium text-emerald-200 backdrop-blur">
            Stabilized · crop {Math.round((1 - 1 / stabPlan.zoom) * 100)}%
          </span>
        )}
      </div>
      {media.kind === 'video' && (
        <VideoBar video={media.video} onFrame={onFrame} onSeeked={onSeeked} />
      )}
    </div>
  )
}

function ZBtn({ children, onClick, title, active }: { children: React.ReactNode; onClick: () => void; title?: string; active?: boolean }) {
  return (
    <button
      onClick={onClick}
      title={title}
      className={`flex h-7 min-w-7 items-center justify-center rounded-full px-2 transition ${active ? 'bg-white text-black' : 'hover:bg-white/15'}`}
    >
      {children}
    </button>
  )
}

function Tag({ children, className }: { children: string; className: string }) {
  return (
    <span className={`pointer-events-none absolute top-3 rounded-md bg-black/55 px-2 py-0.5 text-[11px] font-medium uppercase tracking-wide text-white/85 backdrop-blur ${className}`}>
      {children}
    </span>
  )
}

function SplitHandle({ split, onChange }: { split: number; onChange: (v: number) => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const move = (e: React.PointerEvent) => {
    const r = ref.current!.parentElement!.getBoundingClientRect()
    onChange(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)))
  }
  return (
    <div
      ref={ref}
      className="absolute inset-y-0 z-10 -ml-4 w-8 cursor-ew-resize touch-none"
      style={{ left: `${split * 100}%` }}
      onPointerDown={(e) => {
        e.stopPropagation()
        e.currentTarget.setPointerCapture(e.pointerId)
        move(e)
      }}
      onPointerMove={(e) => e.buttons && move(e)}
    >
      <div className="absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 bg-white/90 shadow" />
      <div className="absolute left-1/2 top-1/2 flex h-8 w-8 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-white text-[10px] font-bold text-black shadow-lg">
        ⇆
      </div>
    </div>
  )
}

function VideoBar({ video, onFrame, onSeeked }: { video: HTMLVideoElement; onFrame: (mediaTime?: number) => void; onSeeked: () => void }) {
  const [playing, setPlaying] = useState(false)
  const [t, setT] = useState(0)
  const [muted, setMuted] = useState(video.muted)

  useEffect(() => {
    let handle = 0
    let raf = 0
    const hasRvfc = 'requestVideoFrameCallback' in video
    const loop = (_now?: number, meta?: VideoFrameCallbackMetadata) => {
      onFrame(meta?.mediaTime)
      setT(video.currentTime)
      if (!video.paused) {
        if (hasRvfc) handle = video.requestVideoFrameCallback(loop)
        else raf = requestAnimationFrame(() => loop())
      }
    }
    const onPlay = () => {
      setPlaying(true)
      if (hasRvfc) handle = video.requestVideoFrameCallback(loop)
      else loop()
    }
    const onPause = () => setPlaying(false)
    const onSeek = () => {
      onSeeked()
      setT(video.currentTime)
    }
    video.addEventListener('play', onPlay)
    video.addEventListener('pause', onPause)
    video.addEventListener('seeked', onSeek)
    return () => {
      video.removeEventListener('play', onPlay)
      video.removeEventListener('pause', onPause)
      video.removeEventListener('seeked', onSeek)
      if (hasRvfc && handle) video.cancelVideoFrameCallback(handle)
      cancelAnimationFrame(raf)
    }
  }, [video, onFrame, onSeeked])

  const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`
  return (
    <div className="flex items-center gap-3 border-t border-white/5 bg-ink-900 px-4 py-2.5">
      <button
        className="flex h-8 w-8 items-center justify-center rounded-full bg-white text-black transition hover:scale-105"
        onClick={() => (video.paused ? video.play() : video.pause())}
      >
        {playing ? <Pause size={15} /> : <Play size={15} className="ml-0.5" />}
      </button>
      <span className="w-10 text-xs tabular-nums text-ink-300">{fmt(t)}</span>
      <input
        type="range"
        className="slider flex-1"
        min={0}
        max={video.duration || 0}
        step={0.01}
        value={t}
        style={{ '--fill-start': '0%', '--fill-end': `${(t / (video.duration || 1)) * 100}%` } as React.CSSProperties}
        onChange={(e) => {
          video.currentTime = Number(e.target.value)
          setT(video.currentTime)
        }}
      />
      <span className="w-10 text-xs tabular-nums text-ink-400">{fmt(video.duration || 0)}</span>
      <button
        className="text-ink-300 hover:text-white"
        onClick={() => {
          video.muted = !video.muted
          setMuted(video.muted)
        }}
      >
        {muted ? <VolumeX size={17} /> : <Volume2 size={17} />}
      </button>
    </div>
  )
}
