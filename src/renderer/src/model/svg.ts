// SVG → closed contours in mm, for die-cut windows and leaf outlines.
import type { Pt } from '@shared/types'

const UNIT_MM: Record<string, number> = { mm: 1, cm: 10, in: 25.4, pt: 25.4 / 72, pc: 25.4 / 6, px: 25.4 / 96, '': 25.4 / 96 }

function lengthMm(v: string | null): number | null {
  if (!v) return null
  const m = /^\s*([\d.]+(?:e[-+]?\d+)?)\s*(mm|cm|in|pt|pc|px)?\s*$/i.exec(v)
  if (!m) return null
  return Number(m[1]) * UNIT_MM[(m[2] ?? '').toLowerCase()]
}

/** Distance from a point to a segment (to the point itself when the segment has no length). */
function segDist(p: Pt, a: Pt, b: Pt) {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const l = dx * dx + dy * dy
  const t = l ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l)) : 0
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy)
}

/** Ramer–Douglas–Peucker. A closed ring starts and ends on the same point, hence the point-to-segment distance. */
function simplify(pts: Pt[], tol: number): Pt[] {
  if (pts.length < 4) return pts
  const keep = new Uint8Array(pts.length)
  keep[0] = keep[pts.length - 1] = 1
  const stack: [number, number][] = [[0, pts.length - 1]]
  while (stack.length) {
    const [a, b] = stack.pop()!
    let best = -1
    let d = tol
    for (let i = a + 1; i < b; i++) {
      const di = segDist(pts[i], pts[a], pts[b])
      if (di > d) {
        d = di
        best = i
      }
    }
    if (best >= 0) {
      keep[best] = 1
      stack.push([a, best], [best, b])
    }
  }
  const out = pts.filter((_, i) => keep[i])
  // drop the closing duplicate
  const [f, l] = [out[0], out[out.length - 1]]
  if (out.length > 3 && Math.hypot(f[0] - l[0], f[1] - l[1]) < 1e-6) out.pop()
  return out
}

export const polyArea = (p: Pt[]) => p.reduce((s, [x, y], i) => s + x * p[(i + 1) % p.length][1] - p[(i + 1) % p.length][0] * y, 0) / 2

export interface SvgShape {
  contours: Pt[][]
  /** Bounding box of all contours, mm. */
  bbox: { x: number; y: number; w: number; h: number }
}

/**
 * Every closed shape in an SVG (path, rect, circle, ellipse, polygon, polyline), flattened to points in mm.
 * Sizes come from the SVG's width / height units and viewBox (unitless = 96 px per inch, as Inkscape and Illustrator export).
 */
export function svgContours(text: string, tolMm = 0.08): SvgShape {
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml')
  const root0 = doc.documentElement
  if (!root0 || root0.nodeName.toLowerCase() !== 'svg' || doc.querySelector('parsererror')) throw new Error('Not a valid SVG')
  // geometry methods need the element in a live document
  const host = document.createElement('div')
  host.style.cssText = 'position:absolute;left:-99999px;top:0;width:1px;height:1px;overflow:hidden;visibility:hidden'
  const root = document.importNode(root0, true) as unknown as SVGSVGElement
  host.appendChild(root)
  document.body.appendChild(host)
  try {
    const vb = root.viewBox?.baseVal
    const wMm = lengthMm(root.getAttribute('width'))
    const hMm = lengthMm(root.getAttribute('height'))
    let kx = UNIT_MM.px
    let ky = UNIT_MM.px
    if (vb && vb.width > 0 && vb.height > 0) {
      kx = wMm ? wMm / vb.width : hMm ? hMm / vb.height : UNIT_MM.px
      ky = hMm ? hMm / vb.height : kx
    }
    const ox = vb && vb.width > 0 ? vb.x : 0
    const oy = vb && vb.height > 0 ? vb.y : 0
    const els = [...root.querySelectorAll('path,rect,circle,ellipse,polygon,polyline')] as SVGGeometryElement[]
    const contours: Pt[][] = []
    for (const el of els) {
      if (el.closest('defs,clipPath,mask,symbol,marker,pattern')) continue
      // user space of the element → root user space
      let m = new DOMMatrix()
      for (let n: Element | null = el; n && n !== root; n = n.parentElement) {
        const t = (n as SVGGraphicsElement).transform?.baseVal?.consolidate()
        if (t) m = new DOMMatrix([t.matrix.a, t.matrix.b, t.matrix.c, t.matrix.d, t.matrix.e, t.matrix.f]).multiply(m)
      }
      const scale = Math.sqrt(Math.abs(m.a * m.d - m.b * m.c)) || 1
      const total = el.getTotalLength()
      if (!(total > 0)) continue
      const step = Math.max(total / 6000, tolMm / 2 / (kx * scale))
      const n = Math.ceil(total / step)
      let cur: Pt[] = []
      let prev: DOMPoint | null = null
      const flush = () => {
        if (cur.length > 2) contours.push(simplify(cur, tolMm))
        cur = []
      }
      for (let i = 0; i <= n; i++) {
        const p = el.getPointAtLength(Math.min(total, i * step))
        // a jump longer than a step is a moveTo: a new subpath starts
        if (prev && Math.hypot(p.x - prev.x, p.y - prev.y) > step * 3) flush()
        prev = p
        const q = m.transformPoint(p)
        cur.push([(q.x - ox) * kx, (q.y - oy) * ky])
      }
      flush()
    }
    if (!contours.length) throw new Error('The SVG has no closed shapes (path, rect, circle, ellipse, polygon)')
    const all = contours.flat()
    const x0 = Math.min(...all.map((p) => p[0]))
    const y0 = Math.min(...all.map((p) => p[1]))
    const x1 = Math.max(...all.map((p) => p[0]))
    const y1 = Math.max(...all.map((p) => p[1]))
    return { contours, bbox: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } }
  } finally {
    host.remove()
  }
}

const r2 = (v: number) => Math.round(v * 100) / 100
export const roundPts = (pts: Pt[]): Pt[] => pts.map(([x, y]) => [r2(x), r2(y)])
