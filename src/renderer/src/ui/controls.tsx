import { useEffect, useRef, useState, type ReactNode } from 'react'

let mergeSeq = 0

/** Tiny arithmetic parser: numbers, + - * / and parentheses. Returns null on bad input. */
export function evalExpr(src: string): number | null {
  const s = src.replace(/\s+/g, '').replace(/,/g, '.')
  let i = 0
  const num = (): number => {
    if (s[i] === '(') {
      i++
      const v = add()
      if (s[i++] !== ')') throw 0
      return v
    }
    if (s[i] === '-') {
      i++
      return -num()
    }
    const m = /^\d*\.?\d+(e[+-]?\d+)?/i.exec(s.slice(i))
    if (!m) throw 0
    i += m[0].length
    return parseFloat(m[0])
  }
  const mul = (): number => {
    let v = num()
    while (s[i] === '*' || s[i] === '/') v = s[i++] === '*' ? v * num() : v / num()
    return v
  }
  const add = (): number => {
    let v = mul()
    while (s[i] === '+' || s[i] === '-') v = s[i++] === '+' ? v + mul() : v - mul()
    return v
  }
  try {
    const v = add()
    return i === s.length ? v : null
  } catch {
    return null
  }
}

/** Blender-style number field: drag to scrub (Shift = fine, Ctrl = coarse), click to type, arrows to step. */
export function NumberField(props: {
  value: number
  onChange: (v: number, mergeKey: string) => void
  step?: number
  min?: number
  max?: number
  unit?: string
  decimals?: number
  slider?: boolean
}) {
  const { value, onChange, step = 1, min = -Infinity, max = Infinity, unit, decimals = 1, slider } = props
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState('')
  const drag = useRef<{ x: number; v: number; moved: boolean; key: string } | null>(null)
  const clamp = (v: number) => Math.min(max, Math.max(min, v))
  const round = (v: number) => Math.round(v * 10 ** decimals) / 10 ** decimals
  const shown = round(value).toString()

  const commitText = () => {
    setEditing(false)
    // allow simple expressions like 148-3 or 210/2
    const v = evalExpr(text)
    if (v !== null && Number.isFinite(v)) onChange(clamp(round(v)), `num-${++mergeSeq}`)
  }

  if (editing)
    return (
      <div className="num">
        <input
          autoFocus
          value={text}
          onChange={(e) => setText(e.target.value)}
          onFocus={(e) => e.target.select()}
          onBlur={commitText}
          onKeyDown={(e) => {
            e.stopPropagation()
            if (e.key === 'Enter') commitText()
            if (e.key === 'Escape') setEditing(false)
          }}
        />
      </div>
    )

  const frac = slider && Number.isFinite(min) && Number.isFinite(max) ? (value - min) / (max - min) : null
  return (
    <div
      className="num"
      onPointerDown={(e) => {
        if ((e.target as HTMLElement).classList.contains('arrow')) return
        ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
        drag.current = { x: e.clientX, v: value, moved: false, key: `scrub-${++mergeSeq}` }
      }}
      onPointerMove={(e) => {
        const d = drag.current
        if (!d) return
        const dx = e.clientX - d.x
        if (Math.abs(dx) > 2) d.moved = true
        if (!d.moved) return
        const k = e.shiftKey ? 0.1 : e.ctrlKey || e.metaKey ? 10 : 1
        const per = slider && frac !== null ? (max - min) / 160 : step / 4
        onChange(clamp(round(d.v + dx * per * k)), d.key)
      }}
      onPointerUp={() => {
        const d = drag.current
        drag.current = null
        if (d && !d.moved) {
          setText(shown)
          setEditing(true)
        }
      }}
      onWheel={(e) => {
        if (!e.altKey) return
        onChange(clamp(round(value - Math.sign(e.deltaY) * step)), 'wheel')
      }}
    >
      {frac !== null && <div className="fill" style={{ width: `${Math.max(0, Math.min(1, frac)) * 100}%` }} />}
      <span className="arrow l" onClick={() => onChange(clamp(round(value - step)), `step-${++mergeSeq}`)}>
        ◀
      </span>
      <span style={{ position: 'relative' }}>
        {shown}
        {unit && <span className="unit">{unit}</span>}
      </span>
      <span className="arrow r" onClick={() => onChange(clamp(round(value + step)), `step-${++mergeSeq}`)}>
        ▶
      </span>
    </div>
  )
}

export function TextField(props: { value: string; onChange: (v: string) => void; placeholder?: string; multiline?: boolean; rows?: number }) {
  const [v, setV] = useState(props.value)
  useEffect(() => setV(props.value), [props.value])
  const commit = () => v !== props.value && props.onChange(v)
  const common = {
    className: 'field',
    value: v,
    placeholder: props.placeholder,
    onChange: (e: { target: { value: string } }) => setV(e.target.value),
    onBlur: commit,
    onKeyDown: (e: React.KeyboardEvent) => {
      e.stopPropagation()
      if (e.key === 'Enter' && !props.multiline) (e.target as HTMLElement).blur()
      if (e.key === 'Escape') {
        setV(props.value)
        ;(e.target as HTMLElement).blur()
      }
    }
  }
  return props.multiline ? <textarea rows={props.rows ?? 4} {...common} /> : <input {...common} />
}

export function Select<T extends string>(props: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <select className="field" value={props.value} onChange={(e) => props.onChange(e.target.value as T)}>
      {props.options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  )
}

export function Check(props: { value: boolean; onChange: (v: boolean) => void; label?: ReactNode }) {
  return (
    <span className={'check' + (props.value ? ' on' : '')} onClick={() => props.onChange(!props.value)}>
      <span className="box">{props.value ? '✓' : ''}</span>
      {props.label}
    </span>
  )
}

export function ColorField(props: { value: string; onChange: (v: string, mergeKey: string) => void }) {
  const key = useRef(`color-${++mergeSeq}`)
  return (
    <div className="color">
      <div className="swatch" style={{ background: props.value }}>
        <input
          type="color"
          value={props.value}
          onFocus={() => (key.current = `color-${++mergeSeq}`)}
          onChange={(e) => props.onChange(e.target.value, key.current)}
        />
      </div>
      <TextField value={props.value} onChange={(v) => /^#[0-9a-f]{6}$/i.test(v) && props.onChange(v.toLowerCase(), `color-${++mergeSeq}`)} />
    </div>
  )
}

export function Seg<T extends string>(props: { value: T; options: { value: T; label: ReactNode; title?: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="seg">
      {props.options.map((o) => (
        <button key={o.value} title={o.title} className={o.value === props.value ? 'on' : ''} onClick={() => props.onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  )
}

const openSections = new Map<string, boolean>()
export function Section(props: { title: ReactNode; id: string; children: ReactNode; right?: ReactNode; defaultOpen?: boolean; onMenu?: (e: React.MouseEvent) => void }) {
  const [open, setOpen] = useState(openSections.get(props.id) ?? props.defaultOpen ?? true)
  return (
    <div className="section" id={'sec-' + props.id}>
      <div
        className="section-head"
        onContextMenu={props.onMenu}
        onClick={() => {
          openSections.set(props.id, !open)
          setOpen(!open)
        }}
      >
        <span className="tw">{open ? '▼' : '▶'}</span>
        <span className="grow">{props.title}</span>
        <span onClick={(e) => e.stopPropagation()}>{props.right}</span>
      </div>
      {open && <div className="section-body">{props.children}</div>}
    </div>
  )
}

export function Prop(props: { label: ReactNode; children: ReactNode; title?: string }) {
  return (
    <div className="prop" title={props.title}>
      <label>{props.label}</label>
      <div className="row">{props.children}</div>
    </div>
  )
}
