import { useRef, useState } from 'react'
import { Layers, Move, RotateCcw, Save, X } from 'lucide-react'
import { NEUTRAL, PARAM_GROUPS, type LookParams } from '../engine/params'
import type { Lut } from '../engine/presets'
import type { StabMode } from '../stabilizer'
import { Slider } from './Slider'

interface Props {
  params: LookParams
  strength: number
  lut: Lut | null
  presetName: string | null
  onParam: (k: keyof LookParams, v: number) => void
  onStrength: (v: number) => void
  onReset: () => void
  onSave: (name: string) => void
  onLoadLut: (file: File) => void
  onRemoveLut: () => void
  mediaKind: 'image' | 'video' | null
  stabMode: StabMode
  onStabMode: (m: StabMode) => void
  /** 0..1 while analysing, null otherwise */
  stabProgress: number | null
  stabZoom: number | null
  onCancelStab: () => void
}

const STAB_OPTIONS: [StabMode, string][] = [
  ['off', 'Off'],
  ['light', 'Light'],
  ['medium', 'Medium'],
  ['strong', 'Strong'],
  ['tripod', 'Tripod'],
]

export function AdjustPanel(p: Props) {
  const [name, setName] = useState('')
  const lutRef = useRef<HTMLInputElement>(null)

  return (
    <div className="flex flex-col gap-5">
      {p.mediaKind === 'video' && (
        <section className="rounded-xl bg-ink-850 p-3.5">
          <div className="mb-2 flex items-center gap-2">
            <Move size={15} className="text-ink-400" />
            <span className="flex-1 text-xs font-semibold uppercase tracking-wider text-ink-400">Stabilizer</span>
            {p.stabZoom && p.stabProgress === null && (
              <span className="text-[11px] text-emerald-300">crop {Math.round((1 - 1 / p.stabZoom) * 100)}%</span>
            )}
          </div>
          <div className="flex rounded-lg bg-ink-900 p-0.5">
            {STAB_OPTIONS.map(([m, label]) => (
              <button
                key={m}
                disabled={p.stabProgress !== null}
                onClick={() => p.onStabMode(m)}
                className={`flex-1 rounded-md px-1 py-1.5 text-xs font-medium transition disabled:opacity-50 ${
                  m === p.stabMode ? 'bg-ink-600 text-white shadow' : 'text-ink-400 hover:text-white'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          {p.stabProgress !== null ? (
            <div className="mt-3">
              <div className="mb-1.5 flex justify-between text-[11px] text-ink-300">
                <span>Analysing motion… {Math.round(p.stabProgress * 100)}%</span>
                <button onClick={p.onCancelStab} className="text-ink-400 hover:text-white">
                  Cancel
                </button>
              </div>
              <div className="h-1 overflow-hidden rounded-full bg-ink-700">
                <div className="h-full bg-accent transition-[width]" style={{ width: `${p.stabProgress * 100}%` }} />
              </div>
            </div>
          ) : (
            <p className="mt-2 text-[11px] leading-snug text-ink-400">
              {p.stabMode === 'off'
                ? 'Pick a level. The video is analysed once, then the preview is stable. Export uses the same motion.'
                : p.stabMode === 'tripod'
                  ? 'Locks the camera in one place, as if on a tripod.'
                  : 'Stronger is smoother, but crops more.'}
            </p>
          )}
        </section>
      )}

      <section className="rounded-xl bg-ink-850 p-3.5">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-xs font-semibold uppercase tracking-wider text-ink-400">Preset</span>
          <span className="truncate pl-2 text-xs text-white">{p.presetName ?? 'Custom'}</span>
        </div>
        <Slider
          label="Intensity"
          value={p.strength}
          min={0}
          max={1.5}
          step={0.01}
          def={1}
          format={(v) => `${Math.round(v * 100)}%`}
          onChange={p.onStrength}
        />
      </section>

      <section className="rounded-xl bg-ink-850 p-3.5">
        <div className="flex items-center gap-2">
          <Layers size={15} className="text-ink-400" />
          <span className="flex-1 truncate text-[13px]">{p.lut ? `${p.lut.name} (${p.lut.size}³)` : 'No LUT'}</span>
          {p.lut && (
            <button onClick={p.onRemoveLut} className="text-ink-400 hover:text-white" title="Remove LUT">
              <X size={15} />
            </button>
          )}
          <button
            onClick={() => lutRef.current?.click()}
            className="rounded-lg bg-ink-700 px-2.5 py-1 text-xs font-medium hover:bg-ink-600"
          >
            Load .cube
          </button>
          <input
            ref={lutRef}
            type="file"
            accept=".cube"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) p.onLoadLut(f)
              e.target.value = ''
            }}
          />
        </div>
      </section>

      {PARAM_GROUPS.map((g) => (
        <section key={g.title}>
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-ink-400">{g.title}</h3>
          <div className="flex flex-col gap-2.5">
            {g.params.filter((s) => !s.videoOnly || p.mediaKind === 'video').map((s) => (
              <Slider
                key={s.key}
                label={s.label}
                value={p.params[s.key]}
                min={s.min}
                max={s.max}
                step={s.step}
                def={NEUTRAL[s.key]}
                hue={s.hue}
                onChange={(v) => p.onParam(s.key, v)}
              />
            ))}
          </div>
        </section>
      ))}

      <section className="sticky -bottom-4 -mx-4 -mb-4 flex flex-col gap-2 border-t border-white/5 bg-ink-900/95 px-4 py-3 backdrop-blur">
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            p.onSave(name.trim() || 'My preset')
            setName('')
          }}
        >
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="New preset name…"
            className="min-w-0 flex-1 rounded-lg border border-ink-700 bg-ink-850 px-3 py-2 text-sm outline-none placeholder:text-ink-400 focus:border-accent"
          />
          <button type="submit" className="flex items-center gap-1.5 rounded-lg bg-accent px-3 py-2 text-sm font-semibold text-black hover:brightness-110">
            <Save size={15} /> Save
          </button>
        </form>
        <button onClick={p.onReset} className="flex items-center justify-center gap-1.5 py-1 text-xs text-ink-400 hover:text-white">
          <RotateCcw size={13} /> Reset all sliders
        </button>
      </section>
    </div>
  )
}
