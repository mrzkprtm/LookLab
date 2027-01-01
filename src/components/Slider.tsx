interface Props {
  label: string
  value: number
  min: number
  max: number
  step: number
  def?: number
  hue?: boolean
  format?: (v: number) => string
  onChange: (v: number) => void
}

export function Slider({ label, value, min, max, step, def = 0, hue, format, onChange }: Props) {
  const pct = (v: number) => ((v - min) / (max - min)) * 100
  const origin = min < 0 ? pct(0) : 0
  const cur = pct(value)
  const style = {
    '--fill-start': `${Math.min(origin, cur)}%`,
    '--fill-end': `${Math.max(origin, cur)}%`,
  } as React.CSSProperties
  const shown = format
    ? format(value)
    : hue
      ? `${Math.round(value)}°`
      : max <= 1 && min >= -1
        ? `${value > 0 && min < 0 ? '+' : ''}${Math.round(value * 100)}`
        : `${value > 0 && min < 0 ? '+' : ''}${value.toFixed(2)}`
  const changed = Math.abs(value - def) > 1e-6
  return (
    <label className="group block" onDoubleClick={() => onChange(def)} title="Double-click to reset">
      <div className="mb-0.5 flex items-center justify-between text-[13px]">
        <span className={changed ? 'text-white' : 'text-ink-300'}>{label}</span>
        <span className={`tabular-nums text-xs ${changed ? 'text-accent' : 'text-ink-400'}`}>{shown}</span>
      </div>
      <input
        type="range"
        className={`slider ${hue ? 'hue' : ''}`}
        min={min}
        max={max}
        step={step}
        value={value}
        style={style}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </label>
  )
}
