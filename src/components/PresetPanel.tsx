import { useMemo, useRef, useState } from 'react'
import { Download, FileUp, Trash2 } from 'lucide-react'
import type { Preset } from '../engine/presets'

interface Props {
  presets: Preset[]
  thumbs: Record<string, string>
  activeId: string | null
  onPick: (p: Preset) => void
  onImport: (files: File[]) => void
  onDelete: (p: Preset) => void
  onExport: (p: Preset) => void
}

export function PresetPanel({ presets, thumbs, activeId, onPick, onImport, onDelete, onExport }: Props) {
  const fileRef = useRef<HTMLInputElement>(null)
  const groups = useMemo(() => ['All', ...Array.from(new Set(presets.map((p) => p.group)))], [presets])
  const [group, setGroup] = useState('All')
  const list = group === 'All' ? presets : presets.filter((p) => p.group === group)

  return (
    <div className="flex flex-col gap-4">
      <button
        onClick={() => fileRef.current?.click()}
        className="flex items-center justify-center gap-2 rounded-xl border border-dashed border-ink-600 px-3 py-3 text-sm text-ink-300 transition hover:border-accent hover:bg-accent-soft hover:text-white"
      >
        <FileUp size={16} />
        <span>
          Import preset / LUT
          <span className="block text-[11px] text-ink-400">Lightroom .xmp/.dng/.lrtemplate · GCam .xml · .cube/.3dl/Hald .png</span>
        </span>
      </button>
      <input
        ref={fileRef}
        type="file"
        multiple
        accept=".cube,.3dl,.xmp,.dng,.lrtemplate,.xml,.json,.png"
        className="hidden"
        onChange={(e) => {
          if (e.target.files?.length) onImport(Array.from(e.target.files))
          e.target.value = ''
        }}
      />

      <div className="flex flex-wrap gap-1.5">
        {groups.map((g) => (
          <button
            key={g}
            onClick={() => setGroup(g)}
            className={`rounded-full px-3 py-1 text-xs font-medium transition ${
              g === group ? 'bg-white text-black' : 'bg-ink-800 text-ink-300 hover:bg-ink-700 hover:text-white'
            }`}
          >
            {g}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-2 gap-2.5">
        {list.map((p) => {
          const active = p.id === activeId
          return (
            <div key={p.id} className="group relative">
              <button
                onClick={() => onPick(p)}
                className={`block w-full overflow-hidden rounded-xl bg-ink-800 text-left ring-2 transition ${
                  active ? 'ring-accent' : 'ring-transparent hover:ring-ink-600'
                }`}
                title={p.description}
              >
                <div className="aspect-[4/3] w-full bg-ink-700">
                  {thumbs[p.id] && <img src={thumbs[p.id]} alt="" className="h-full w-full object-cover" draggable={false} />}
                </div>
                <div className="px-2.5 py-2">
                  <div className={`truncate text-[13px] font-medium ${active ? 'text-accent' : 'text-white'}`}>{p.name}</div>
                  <div className="truncate text-[11px] text-ink-400">{p.lut ? `LUT ${p.lut.size}³` : p.group}</div>
                </div>
              </button>
              {!p.builtin && (
                <div className="absolute right-1.5 top-1.5 flex gap-1 opacity-0 transition group-hover:opacity-100">
                  <IconBtn title="Export JSON" onClick={() => onExport(p)}>
                    <Download size={13} />
                  </IconBtn>
                  <IconBtn title="Delete" onClick={() => onDelete(p)}>
                    <Trash2 size={13} />
                  </IconBtn>
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

function IconBtn({ children, title, onClick }: { children: React.ReactNode; title: string; onClick: () => void }) {
  return (
    <button
      title={title}
      onClick={onClick}
      className="flex h-7 w-7 items-center justify-center rounded-lg bg-black/70 text-white backdrop-blur hover:bg-black"
    >
      {children}
    </button>
  )
}
