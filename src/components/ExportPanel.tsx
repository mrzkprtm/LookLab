import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, CheckCircle2, Download, Loader2, X } from 'lucide-react'
import type { LookParams } from '../engine/params'
import type { Lut } from '../engine/presets'
import { download, exportPhoto, exportVideo, serverHealth, type PhotoFormat, type ServerHealth, type VideoOptions } from '../exporter'
import type { Media } from '../media'
import { toSendCmd, type StabPlan } from '../stabilizer'
import { Slider } from './Slider'

interface Props {
  media: Media
  params: LookParams
  lut: Lut | null
  stabPlan: StabPlan | null
  /** the stabilizer is still analysing, so an export now would not be stabilized */
  analysing: boolean
  presetName: string | null
  onToast: (msg: string, kind?: 'ok' | 'err') => void
}

function Seg<T extends string | number>({ value, options, onChange }: { value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div className="flex rounded-lg bg-ink-850 p-0.5">
      {options.map(([v, label]) => (
        <button
          key={String(v)}
          onClick={() => onChange(v)}
          className={`flex-1 rounded-md px-2 py-1.5 text-xs font-medium transition ${v === value ? 'bg-ink-600 text-white shadow' : 'text-ink-400 hover:text-white'}`}
        >
          {label}
        </button>
      ))}
    </div>
  )
}

function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-xs font-semibold uppercase tracking-wider text-ink-400">{label}</span>
      {children}
      {hint && <span className="text-[11px] leading-snug text-ink-400">{hint}</span>}
    </div>
  )
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
const stem = (n: string) => n.replace(/\.[^.]+$/, '')

export function ExportPanel({ media, params, lut, stabPlan, analysing, presetName, onToast }: Props) {
  return media.kind === 'image' ? (
    <PhotoExport media={media} params={params} lut={lut} presetName={presetName} onToast={onToast} />
  ) : (
    <VideoExport media={media} params={params} lut={lut} stabPlan={stabPlan} analysing={analysing} presetName={presetName} onToast={onToast} />
  )
}

function PhotoExport({ media, params, lut, presetName, onToast }: Omit<Props, 'stabPlan' | 'analysing'>) {
  const [format, setFormat] = useState<PhotoFormat>('image/jpeg')
  const [quality, setQuality] = useState(0.95)
  const [edge, setEdge] = useState(0)
  const [busy, setBusy] = useState(false)
  const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }[format]

  const run = async () => {
    setBusy(true)
    try {
      const blob = await exportPhoto(media.file, params, lut, { format, quality, longEdge: edge })
      download(blob, `${stem(media.name)}_${slug(presetName ?? 'edit')}.${ext}`)
      onToast(`Saved (${(blob.size / 1e6).toFixed(1)} MB)`, 'ok')
    } catch (e) {
      onToast((e as Error).message, 'err')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <Field label="Format" hint="Browsers cannot write HEIC yet. Full-size JPEG at 95% comes very close.">
        <Seg value={format} onChange={setFormat} options={[['image/jpeg', 'JPEG'], ['image/webp', 'WebP'], ['image/png', 'PNG']]} />
      </Field>
      {format !== 'image/png' && (
        <Slider label="Quality" value={quality} min={0.6} max={1} step={0.01} def={0.95} format={(v) => `${Math.round(v * 100)}%`} onChange={setQuality} />
      )}
      <Field label="Resolution" hint={`Original: ${media.w}×${media.h}. Only scales down, never up.`}>
        <Seg
          value={edge}
          onChange={setEdge}
          options={[
            [0, 'Original'],
            [5712, '24MP'],
            [4032, '12MP'],
            [2048, 'Social'],
          ]}
        />
      </Field>
      <BigButton busy={busy} onClick={run} label="Export photo" />
    </div>
  )
}

function VideoExport({ media, params, lut, stabPlan, analysing, presetName, onToast }: Props) {
  const [health, setHealth] = useState<ServerHealth | null>(null)
  const [opt, setOpt] = useState<VideoOptions>({
    codec: 'hevc',
    height: 0,
    fps: 0,
    crf: 20,
    denoiseHQ: false,
    clipSeconds: 0,
    clipStart: 0,
  })
  const [prog, setProg] = useState<{ p: number; stage: string } | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  useEffect(() => {
    serverHealth().then(setHealth)
  }, [])

  const run = async (preview: boolean) => {
    const ac = new AbortController()
    abortRef.current = ac
    setProg({ p: 0, stage: 'Preparing…' })
    const v = media.kind === 'video' ? media.video : null
    const clipStart = preview && v ? Math.max(0, Math.min(v.currentTime, (v.duration || 5) - 5)) : 0
    const clipSeconds = preview ? 5 : 0
    const o: VideoOptions = { ...opt, clipSeconds, clipStart }
    if (stabPlan && media.kind === 'video') {
      const len = clipSeconds || media.video.duration
      o.stab = { ...toSendCmd(stabPlan, media.w, media.h, clipStart, len), w: media.w, h: media.h }
    }
    try {
      const { blob } = await exportVideo(media.file, params, lut, o, (p, stage) => setProg({ p, stage }), ac.signal)
      const ext = opt.codec === 'hevc' ? 'mov' : 'mp4'
      download(blob, `${stem(media.name)}_${slug(presetName ?? 'edit')}${preview ? '_preview5s' : ''}.${ext}`)
      onToast(`Video saved (${(blob.size / 1e6).toFixed(1)} MB)`, 'ok')
    } catch (e) {
      if ((e as Error).name !== 'AbortError') onToast((e as Error).message, 'err')
    } finally {
      setProg(null)
      abortRef.current = null
    }
  }

  const set = <K extends keyof VideoOptions>(k: K, v: VideoOptions[K]) => setOpt((o) => ({ ...o, [k]: v }))

  return (
    <div className="flex flex-col gap-5">
      <ServerBadge health={health} />
      <Field label="Codec" hint={opt.codec === 'hevc' ? 'HEVC (H.265) in a .MOV with the hvc1 tag, like iPhone videos.' : 'H.264 .MP4, plays almost everywhere.'}>
        <Seg value={opt.codec} onChange={(v) => set('codec', v)} options={[['hevc', 'HEVC .MOV'], ['h264', 'H.264 .MP4']]} />
      </Field>
      <Field label="Resolution" hint={`Original: ${media.w}×${media.h}`}>
        <Seg value={opt.height} onChange={(v) => set('height', v)} options={[[0, 'Original'], [2160, '4K'], [1080, '1080p'], [720, '720p']]} />
      </Field>
      <Field label="Frame rate">
        <Seg value={opt.fps} onChange={(v) => set('fps', v)} options={[[0, 'Original'], [60, '60'], [30, '30'], [24, '24']]} />
      </Field>
      <Slider label="Quality (CRF, lower is better)" value={opt.crf} min={14} max={30} step={1} def={20} format={(v) => String(v)} onChange={(v) => set('crf', v)} />

      <div className="rounded-xl bg-ink-850 p-3 text-xs text-ink-300">
        {analysing
          ? 'The stabilizer is still analysing the video. Export is available when it is done.'
          : stabPlan
          ? `Stabilizer on (crop ${Math.round((1 - 1 / stabPlan.zoom) * 100)}%). The export uses the same motion as the preview.`
          : 'Stabilizer, noise reduction and compression artifacts are in the Adjust tab and show in the preview.'}
      </div>


      <div className="flex flex-col gap-2.5">
        <span className="text-xs font-semibold uppercase tracking-wider text-ink-400">Export extras</span>
        <Toggle
          checked={opt.denoiseHQ}
          onChange={(v) => set('denoiseHQ', v)}
          label="High-quality denoise"
          hint="Uses Non-Local Means instead: cleaner than the preview, but 5–10× slower."
        />
      </div>

      <p className="text-[11px] leading-snug text-ink-400">
        Colour and tone are baked into a 3D LUT with the same shader as the preview. Detail, noise reduction, vignette and grain use
        similar ffmpeg filters, so the result comes close to the preview.
      </p>

      {prog ? (
        <div className="rounded-xl bg-ink-850 p-3.5">
          <div className="mb-2 flex items-center justify-between text-xs">
            <span className="flex items-center gap-2 text-ink-300">
              <Loader2 size={14} className="animate-spin" /> {prog.stage}
            </span>
            <span className="flex items-center gap-2 tabular-nums">
              {Math.round(prog.p * 100)}%
              <button onClick={() => abortRef.current?.abort()} className="text-ink-400 hover:text-white" title="Cancel">
                <X size={14} />
              </button>
            </span>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-ink-700">
            <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${prog.p * 100}%` }} />
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <BigButton busy={false} disabled={!health?.ok || analysing} onClick={() => run(false)} label="Export video" />
          <button
            disabled={!health?.ok || analysing}
            onClick={() => run(true)}
            className="rounded-xl border border-ink-600 px-4 py-2.5 text-sm font-medium text-ink-300 transition hover:border-ink-400 hover:text-white disabled:opacity-40"
          >
            Test 5 seconds from here
          </button>
        </div>
      )}
    </div>
  )
}

function Toggle({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint: string }) {
  return (
    <button
      type="button"
      onClick={() => onChange(!checked)}
      className="flex items-start gap-3 rounded-xl bg-ink-850 p-3 text-left transition hover:bg-ink-800"
    >
      <span className={`mt-0.5 flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition ${checked ? 'bg-accent' : 'bg-ink-600'}`}>
        <span className={`h-4 w-4 rounded-full bg-white shadow transition ${checked ? 'translate-x-4' : ''}`} />
      </span>
      <span>
        <span className="block text-[13px] font-medium text-white">{label}</span>
        <span className="block text-[11px] leading-snug text-ink-400">{hint}</span>
      </span>
    </button>
  )
}

function ServerBadge({ health }: { health: ServerHealth | null }) {
  if (!health) return <div className="text-xs text-ink-400">Checking the export server…</div>
  if (!health.ok)
    return (
      <div className="flex gap-2 rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-200">
        <AlertTriangle size={15} className="shrink-0" />
        <span>
          The export server is not running. Start it with <code className="rounded bg-black/40 px-1">npm run dev</code> (web and server together).
        </span>
      </div>
    )
  return (
    <div className="flex items-center gap-2 rounded-xl bg-emerald-500/10 p-3 text-xs text-emerald-200">
      <CheckCircle2 size={15} /> ffmpeg {health.ffmpeg} {health.hevc ? '· HEVC ready' : '· HEVC not available'}
    </div>
  )
}

function BigButton({ busy, disabled, onClick, label }: { busy: boolean; disabled?: boolean; onClick: () => void; label: string }) {
  return (
    <button
      disabled={busy || disabled}
      onClick={onClick}
      className="flex items-center justify-center gap-2 rounded-xl bg-accent px-4 py-3 text-sm font-semibold text-black transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40"
    >
      {busy ? <Loader2 size={16} className="animate-spin" /> : <Download size={16} />}
      {label}
    </button>
  )
}
