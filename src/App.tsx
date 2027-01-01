import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Aperture, Columns2, ImagePlus, SlidersHorizontal, Sparkles, Upload, Download } from 'lucide-react'
import { Viewer } from './components/Viewer'
import { PresetPanel } from './components/PresetPanel'
import { AdjustPanel } from './components/AdjustPanel'
import { ExportPanel } from './components/ExportPanel'
import { NEUTRAL, applyStrength, withDefaults, type LookParams } from './engine/params'
import { BUILTIN_PRESETS, DEFAULT_PRESET_ID, type Lut, type Preset } from './engine/presets'
import { PRESET_EXTENSIONS, importPresetFile, newId, parseCube, presetToJson } from './engine/importers'
import { BUNDLED_PRESETS } from './engine/bundled'
import { loadCustomPresets, saveCustomPresets } from './engine/storage'
import { disposeMedia, loadMedia, snapshot, type Media } from './media'
import { renderThumbs } from './thumbs'
import { download } from './exporter'
import { analyzeMotion, planStabilization, type MotionTrack, type StabMode } from './stabilizer'

type Tab = 'presets' | 'adjust' | 'export'
type Toast = { id: number; msg: string; kind: 'ok' | 'err' | 'info' }

const builtins = [...BUILTIN_PRESETS.map((p) => ({ ...p, builtin: true })), ...BUNDLED_PRESETS]

export default function App() {
  const [media, setMedia] = useState<Media | null>(null)
  const [custom, setCustom] = useState<Preset[]>([])
  const [activeId, setActiveId] = useState<string | null>(DEFAULT_PRESET_ID)
  const [params, setParams] = useState<LookParams>(() => withDefaults(BUILTIN_PRESETS.find((p) => p.id === DEFAULT_PRESET_ID)!.params))
  const [lut, setLut] = useState<Lut | null>(null)
  const [strength, setStrength] = useState(1)
  const [compare, setCompare] = useState(false)
  const [tab, setTab] = useState<Tab>('presets')
  const [thumbs, setThumbs] = useState<Record<string, string>>({})
  const [toasts, setToasts] = useState<Toast[]>([])
  const [dragging, setDragging] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const [stabMode, setStabMode] = useState<StabMode>('off')
  const [track, setTrack] = useState<MotionTrack | null>(null)
  const [stabProgress, setStabProgress] = useState<number | null>(null)
  const stabAbort = useRef<AbortController | null>(null)
  const stabPlan = useMemo(() => (track && stabMode !== 'off' ? planStabilization(track, stabMode) : null), [track, stabMode])

  const chooseStab = async (m: StabMode) => {
    setStabMode(m)
    if (m === 'off' || track || !media || media.kind !== 'video') return
    const ac = new AbortController()
    stabAbort.current = ac
    setStabProgress(0)
    try {
      const t = await analyzeMotion(media.video, setStabProgress, ac.signal)
      if (t.t.length < 3) throw new Error('Could not analyse the motion (video too short or too dark)')
      setTrack(t)
    } catch (e) {
      setStabMode('off')
      if ((e as Error).name !== 'AbortError') toast((e as Error).message, 'err')
    } finally {
      setStabProgress(null)
      stabAbort.current = null
    }
  }

  // new media: forget motion analysis
  useEffect(() => {
    stabAbort.current?.abort()
    setTrack(null)
    setStabMode('off')
  }, [media])

  const presets = useMemo(() => [...custom, ...builtins], [custom])
  const active = presets.find((p) => p.id === activeId) ?? null
  const effective = useMemo(() => applyStrength(params, strength), [params, strength])

  const toast = useCallback((msg: string, kind: Toast['kind'] = 'info') => {
    const id = Date.now() + Math.random()
    setToasts((t) => [...t, { id, msg, kind }])
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'err' ? 7000 : 4000)
  }, [])
  const onError = useCallback((m: string) => toast(m, 'err'), [toast])

  useEffect(() => {
    loadCustomPresets().then(setCustom)
  }, [])

  const persist = (list: Preset[]) => {
    setCustom(list)
    saveCustomPresets(list)
  }

  // thumbnails whenever media or preset list changes
  useEffect(() => {
    if (!media) return
    const t = setTimeout(() => {
      try {
        setThumbs(renderThumbs(snapshot(media), presets))
      } catch (e) {
        console.warn(e)
      }
    }, 30)
    return () => clearTimeout(t)
  }, [media, presets])

  const openFile = async (f: File) => {
    try {
      const m = await loadMedia(f)
      setMedia((old) => {
        disposeMedia(old)
        return m
      })
    } catch (e) {
      toast((e as Error).message, 'err')
    }
  }

  /** forPresets: files picked via "Import preset" (a .png there is an image LUT, not a photo) */
  const importFiles = async (files: File[], forPresets = false) => {
    const isPreset = (f: File) =>
      PRESET_EXTENSIONS.some((e) => f.name.toLowerCase().endsWith(e)) && (forPresets || !/\.png$/i.test(f.name))
    const media = files.filter((f) => !isPreset(f) && (/^(image|video)\//.test(f.type) || /\.(heic|heif|mov|mp4)$/i.test(f.name)))
    const presetFiles = files.filter((f) => !media.includes(f))
    if (media[0]) openFile(media[0])
    const added: Preset[] = []
    for (const f of presetFiles) {
      try {
        const p = await importPresetFile(f)
        added.push(p)
        toast(`Preset "${p.name}" added. ${p.importNotes?.join(' ') ?? ''}`, 'ok')
      } catch (e) {
        toast(`${f.name}: ${(e as Error).message}`, 'err')
      }
    }
    if (added.length) {
      persist([...added, ...custom])
      pick(added[0])
    }
  }

  const pick = (p: Preset) => {
    setActiveId(p.id)
    setParams((cur) => ({ ...withDefaults(p.params), temporalDenoise: p.params.temporalDenoise ?? cur.temporalDenoise }))
    setLut(p.lut ?? null)
    setStrength(1)
  }

  const saveCurrent = (name: string) => {
    const p: Preset = { id: newId(), name, group: 'My presets', params: { ...params }, lut: lut ?? undefined, description: 'Saved from LookLab' }
    persist([p, ...custom])
    setActiveId(p.id)
    toast(`Preset "${name}" saved`, 'ok')
  }

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault()
    setDragging(false)
    if (e.dataTransfer.files.length) importFiles(Array.from(e.dataTransfer.files))
  }

  return (
    <div
      className="flex h-dvh flex-col bg-ink-950"
      onDragOver={(e) => {
        e.preventDefault()
        setDragging(true)
      }}
      onDragLeave={(e) => e.currentTarget === e.target && setDragging(false)}
      onDrop={onDrop}
    >
      <header className="flex h-14 shrink-0 items-center gap-3 border-b border-white/5 px-4">
        <div className="flex items-center gap-2">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-amber-300 to-orange-500 text-black">
            <Aperture size={18} strokeWidth={2.4} />
          </div>
          <span className="text-[15px] font-semibold tracking-tight">LookLab</span>
        </div>
        {media && <span className="hidden truncate text-sm text-ink-400 sm:block">{media.name}</span>}
        <div className="ml-auto flex items-center gap-2">
          {media && (
            <button
              onClick={() => setCompare((c) => !c)}
              className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm transition ${compare ? 'bg-white text-black' : 'bg-ink-800 text-ink-300 hover:text-white'}`}
            >
              <Columns2 size={15} /> <span className="hidden sm:inline">Before / After</span>
            </button>
          )}
          <button
            onClick={() => fileRef.current?.click()}
            className="flex items-center gap-1.5 rounded-lg bg-ink-800 px-3 py-1.5 text-sm text-ink-300 transition hover:text-white"
          >
            <ImagePlus size={15} /> <span className="hidden sm:inline">Open file</span>
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="image/*,video/*,.heic,.heif,.mov"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) openFile(f)
              e.target.value = ''
            }}
          />
        </div>
      </header>

      <main className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <section className="h-[52vh] min-h-0 lg:h-auto lg:flex-1">
          {media ? (
            <Viewer key={media.name + media.w} media={media} params={effective} lut={lut} compare={compare} stabPlan={stabPlan} onError={onError} />
          ) : (
            <EmptyState onPick={() => fileRef.current?.click()} />
          )}
        </section>

        <aside className="flex min-h-0 flex-1 flex-col border-t border-white/5 bg-ink-900 lg:w-[380px] lg:flex-none lg:border-l lg:border-t-0">
          <nav className="flex shrink-0 gap-1 p-2">
            {(
              [
                ['presets', 'Presets', Sparkles],
                ['adjust', 'Adjust', SlidersHorizontal],
                ['export', 'Export', Download],
              ] as const
            ).map(([id, label, Icon]) => (
              <button
                key={id}
                onClick={() => setTab(id)}
                className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg py-2 text-sm font-medium transition ${
                  tab === id ? 'bg-ink-700 text-white' : 'text-ink-400 hover:bg-ink-800 hover:text-white'
                }`}
              >
                <Icon size={15} /> {label}
              </button>
            ))}
          </nav>
          <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-4 pb-4 pt-2">
            {tab === 'presets' && (
              <PresetPanel
                presets={presets}
                thumbs={thumbs}
                activeId={activeId}
                onPick={pick}
                onImport={(files) => importFiles(files, true)}
                onDelete={(p) => persist(custom.filter((x) => x.id !== p.id))}
                onExport={(p) => download(new Blob([presetToJson(p)], { type: 'application/json' }), `${p.name}.looklab.json`)}
              />
            )}
            {tab === 'adjust' && (
              <AdjustPanel
                params={params}
                strength={strength}
                lut={lut}
                presetName={active?.name ?? null}
                onParam={(k, v) => setParams((p) => ({ ...p, [k]: v }))}
                onStrength={setStrength}
                onReset={() => {
                  setParams({ ...NEUTRAL })
                  setLut(null)
                  setStrength(1)
                  setActiveId(null)
                }}
                onSave={saveCurrent}
                onLoadLut={async (f) => {
                  try {
                    setLut(parseCube(await f.text(), f.name.replace(/\.cube$/i, '')))
                  } catch (e) {
                    toast((e as Error).message, 'err')
                  }
                }}
                onRemoveLut={() => setLut(null)}
                mediaKind={media?.kind ?? null}
                stabMode={stabMode}
                onStabMode={chooseStab}
                stabProgress={stabProgress}
                stabZoom={stabPlan?.zoom ?? null}
                onCancelStab={() => stabAbort.current?.abort()}
              />
            )}
            {tab === 'export' &&
              (media ? (
                <ExportPanel media={media} params={effective} lut={lut} stabPlan={stabPlan} analysing={stabProgress !== null} presetName={active?.name ?? null} onToast={toast} />
              ) : (
                <p className="py-10 text-center text-sm text-ink-400">Open a photo or video first.</p>
              ))}
          </div>
        </aside>
      </main>

      {dragging && (
        <div className="pointer-events-none fixed inset-0 z-40 flex items-center justify-center bg-black/60 backdrop-blur-sm">
          <div className="rounded-2xl border-2 border-dashed border-accent px-10 py-8 text-center">
            <Upload className="mx-auto mb-2 text-accent" />
            <div className="font-medium">Drop a photo, video or preset file</div>
          </div>
        </div>
      )}

      <div className="fixed bottom-4 left-1/2 z-50 flex w-[min(92vw,460px)] -translate-x-1/2 flex-col gap-2">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`rounded-xl px-4 py-2.5 text-sm shadow-xl backdrop-blur ${
              t.kind === 'err' ? 'bg-red-950/90 text-red-100' : t.kind === 'ok' ? 'bg-ink-800/95 text-white' : 'bg-ink-800/95 text-ink-300'
            }`}
          >
            {t.msg}
          </div>
        ))}
      </div>
    </div>
  )
}

function EmptyState({ onPick }: { onPick: () => void }) {
  return (
    <div className="checker flex h-full items-center justify-center p-6">
      <button
        onClick={onPick}
        className="group flex max-w-md flex-col items-center gap-4 rounded-3xl border border-dashed border-ink-600 px-10 py-12 text-center transition hover:border-accent hover:bg-accent-soft"
      >
        <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-ink-800 text-accent transition group-hover:scale-105">
          <ImagePlus size={26} />
        </div>
        <div>
          <div className="text-lg font-semibold">Drop a photo or video here</div>
          <div className="mt-1 text-sm text-ink-400">JPG, PNG, WebP, MP4, MOV. Everything stays on your computer.</div>
        </div>
        <div className="text-xs text-ink-400">You can also drop .cube, .xmp or GCam .xml presets</div>
      </button>
    </div>
  )
}
