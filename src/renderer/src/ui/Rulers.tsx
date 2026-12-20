import { useLayoutEffect, useRef } from 'react'
import { unitScale, useCursor, useView, type Units } from '../store/view'
import { showMenu } from './ContextMenu'

export const RULER = 18

interface Props {
  view: { x: number; y: number; z: number }
  /** world point shown as 0 */
  origin: { x: number; y: number }
  /** highlighted extent of the selected face (world) */
  span: { x0: number; x1: number; y0: number; y1: number } | null
  dpi: number
  width: number
  height: number
  onGuide: (axis: 'v' | 'h', e: React.PointerEvent) => void
}

const UNIT_LABEL: Record<Units, string> = { mm: 'mm', cm: 'cm', in: 'in', px: 'px' }

/** Photoshop-style rulers along the top and left of the 2D canvas. Zero sits at the selected face's trim corner. */
export function Rulers(p: Props) {
  const units = useView((s) => s.units)
  const top = useRef<HTMLCanvasElement>(null)
  const left = useRef<HTMLCanvasElement>(null)

  useLayoutEffect(() => {
    const f = unitScale(units, p.dpi)
    draw(top.current, p.width - RULER, 'x', p.view.x - RULER, p.view.z, p.origin.x, f, p.span && [p.span.x0, p.span.x1])
    draw(left.current, p.height - RULER, 'y', p.view.y - RULER, p.view.z, p.origin.y, f, p.span && [p.span.y0, p.span.y1])
  })

  const unitsMenu = (e: React.MouseEvent) =>
    showMenu(
      e,
      (['mm', 'cm', 'in', 'px'] as Units[]).map((u) => ({
        label: u === 'px' ? `Pixels (at ${p.dpi} dpi)` : u === 'in' ? 'Inches' : u === 'cm' ? 'Centimetres' : 'Millimetres',
        checked: u === units,
        action: () => useView.getState().set('units', u)
      })),
      'Ruler units'
    )

  return (
    <>
      <canvas
        ref={top}
        className="ruler top"
        style={{ left: RULER, top: 0, width: p.width - RULER, height: RULER }}
        title="Drag down to place a horizontal guide"
        onPointerDown={(e) => e.button === 0 && p.onGuide('h', e)}
        onContextMenu={unitsMenu}
      />
      <canvas
        ref={left}
        className="ruler left"
        style={{ left: 0, top: RULER, width: RULER, height: p.height - RULER }}
        title="Drag right to place a vertical guide"
        onPointerDown={(e) => e.button === 0 && p.onGuide('v', e)}
        onContextMenu={unitsMenu}
      />
      <div className="ruler corner" style={{ width: RULER, height: RULER }} title="Ruler units" onPointerDown={(e) => e.stopPropagation()} onClick={unitsMenu} onContextMenu={unitsMenu}>
        {UNIT_LABEL[units]}
      </div>
      <CursorMarks />
    </>
  )
}

function CursorMarks() {
  const c = useCursor((s) => s.c)
  if (!c) return null
  return (
    <>
      {c.sx > RULER && <div className="ruler-mark v" style={{ left: c.sx, top: 0, height: RULER }} />}
      {c.sy > RULER && <div className="ruler-mark h" style={{ top: c.sy, left: 0, width: RULER }} />}
    </>
  )
}

/**
 * Draw one ruler.
 * offset: screen position of world 0 relative to the ruler canvas; z: px per mm; f: units per mm.
 */
function draw(cv: HTMLCanvasElement | null, len: number, axis: 'x' | 'y', offset: number, z: number, origin: number, f: number, span: [number, number] | null) {
  if (!cv || len <= 0) return
  const dpr = window.devicePixelRatio || 1
  const W = axis === 'x' ? len : RULER
  const H = axis === 'x' ? RULER : len
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) {
    cv.width = Math.round(W * dpr)
    cv.height = Math.round(H * dpr)
  }
  const c = cv.getContext('2d')!
  c.setTransform(dpr, 0, 0, dpr, 0, 0)
  c.clearRect(0, 0, W, H)
  c.fillStyle = '#bdbdbd'
  c.fillRect(0, 0, W, H)

  const toScreen = (unit: number) => offset + (origin + unit / f) * z
  if (span) {
    c.fillStyle = 'rgba(0,0,0,0.12)'
    const a = offset + span[0] * z
    const b = offset + span[1] * z
    if (axis === 'x') c.fillRect(a, 0, b - a, RULER)
    else c.fillRect(0, a, RULER, b - a)
  }

  // pick a major step (1/2/5 × 10^k units) at least 56px apart
  const pxPerUnit = z / f
  let step = 1e-3
  for (let k = -3; k < 9; k++) {
    const found = [1, 2, 5].map((m) => m * 10 ** k).find((s) => s * pxPerUnit >= 56)
    if (found) {
      step = found
      break
    }
  }
  const lead = Math.round(step / 10 ** Math.floor(Math.log10(step) + 1e-9))
  const subs = (lead === 1 ? [10, 5, 2] : lead === 2 ? [4, 2] : [5]).find((n) => (step * pxPerUnit) / n >= 5) ?? 1
  const minor = step / subs

  const u0 = ((-offset / z - origin) * f)
  const u1 = (((len - offset) / z - origin) * f)
  c.strokeStyle = '#3c3c3c'
  c.fillStyle = '#262626'
  c.lineWidth = 1
  c.font = '9px "Inter Variable", system-ui, sans-serif'
  c.textBaseline = 'top'
  c.beginPath()
  const start = Math.floor(u0 / minor) - 1
  const end = Math.ceil(u1 / minor) + 1
  const labels: [number, string][] = []
  for (let i = start; i <= end; i++) {
    const u = i * minor
    const s = Math.round(toScreen(u)) + 0.5
    const major = i % subs === 0
    const half = !major && subs % 2 === 0 && i % (subs / 2) === 0
    const t = major ? RULER : half ? 7 : 4
    if (axis === 'x') {
      c.moveTo(s, RULER)
      c.lineTo(s, RULER - t)
    } else {
      c.moveTo(RULER, s)
      c.lineTo(RULER - t, s)
    }
    if (major) labels.push([s, fmtTick(u, step)])
  }
  c.stroke()
  for (const [s, txt] of labels) {
    if (axis === 'x') c.fillText(txt, s + 3, 2)
    else {
      c.save()
      c.translate(2, s + 3)
      c.rotate(Math.PI / 2)
      c.translate(0, -RULER + 4)
      c.fillText(txt, 0, 0)
      c.restore()
    }
  }
  // edge line toward the canvas
  c.fillStyle = 'rgba(0,0,0,0.35)'
  if (axis === 'x') c.fillRect(0, RULER - 1, W, 1)
  else c.fillRect(RULER - 1, 0, 1, H)
}

function fmtTick(u: number, step: number) {
  const d = step >= 1 ? 0 : Math.min(3, Math.ceil(-Math.log10(step)))
  const v = Math.abs(u) < step / 1e3 ? 0 : u
  return v.toFixed(d)
}
