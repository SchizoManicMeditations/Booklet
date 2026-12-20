// Fill layers, vector shapes and layer styles (effects) for the in-app PSD compositor.
// The worker draws only pixel data by itself; a Solid Color / Gradient fill layer or a layer style lives in
// the PSD as a description, so it is rendered here from that description.
import type { BezierPath, BlendMode, Color, EffectSolidGradient, Layer, LayerEffectGradientOverlay, LayerEffectShadow, LayerEffectStroke, LayerEffectsInfo, UnitsValue, VectorContent, VectorPathData } from 'ag-psd'

type C2D = OffscreenCanvasRenderingContext2D
const ctx2d = (c: OffscreenCanvas) => c.getContext('2d') as C2D

export interface StyleCtx {
  W: number
  H: number
  /** document resolution, for effect sizes given in points / mm */
  dpi: number
  /** Photoshop's global light angle (degrees) */
  globalAngle: number
  warnings: Set<string>
}

export const BLEND: Record<string, GlobalCompositeOperation> = {
  normal: 'source-over',
  'pass through': 'source-over',
  dissolve: 'source-over',
  multiply: 'multiply',
  screen: 'screen',
  overlay: 'overlay',
  darken: 'darken',
  lighten: 'lighten',
  'color dodge': 'color-dodge',
  'color burn': 'color-burn',
  'hard light': 'hard-light',
  'soft light': 'soft-light',
  difference: 'difference',
  exclusion: 'exclusion',
  hue: 'hue',
  saturation: 'saturation',
  color: 'color',
  luminosity: 'luminosity',
  'linear dodge': 'lighter'
}
const opOf = (m: string | undefined, cx: StyleCtx): GlobalCompositeOperation => {
  const op = BLEND[m ?? 'normal']
  if (!op) cx.warnings.add(`Blend mode "${m}" approximated as normal`)
  return op ?? 'source-over'
}

// ---------------------------------------------------------------- colour

type RGB = [number, number, number]
const clamp255 = (v: number) => Math.max(0, Math.min(255, Math.round(v)))

/** Any ag-psd colour (RGB, float RGB, HSB, CMYK, Lab, grey) as sRGB 0..255. */
export function rgbOf(c: Color | undefined): RGB {
  if (!c) return [0, 0, 0]
  const o = c as unknown as Record<string, number>
  if ('h' in o) {
    // HSB, all 0..1
    const h = ((o.h % 1) + 1) % 1
    const s = o.s
    const v = o.b
    const i = Math.floor(h * 6)
    const f = h * 6 - i
    const p = v * (1 - s)
    const q = v * (1 - f * s)
    const t = v * (1 - (1 - f) * s)
    const rgb = [[v, t, p], [q, v, p], [p, v, t], [p, q, v], [t, p, v], [v, p, q]][i % 6]
    return rgb.map((x) => clamp255(x * 255)) as RGB
  }
  if ('l' in o && 'a' in o) {
    // Lab (l 0..1, a/b -1..1) -> XYZ (D50) -> sRGB (Bradford to D65 folded in)
    const L = o.l * 100
    const A = o.a * (o.a < 0 ? 128 : 127)
    const B = o.b * (o.b < 0 ? 128 : 127)
    const fy = (L + 16) / 116
    const fx = fy + A / 500
    const fz = fy - B / 200
    const inv = (t: number) => (t ** 3 > 0.008856 ? t ** 3 : (t - 16 / 116) / 7.787)
    const X = 0.9642 * inv(fx)
    const Y = 1.0 * inv(fy)
    const Z = 0.8249 * inv(fz)
    const lin = [3.1339 * X - 1.6169 * Y - 0.4906 * Z, -0.9785 * X + 1.9161 * Y + 0.0335 * Z, 0.072 * X - 0.229 * Y + 1.4057 * Z]
    return lin.map((x) => clamp255(255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(Math.max(0, x), 1 / 2.4) - 0.055))) as RGB
  }
  if ('r' in o) return [clamp255(o.r), clamp255(o.g), clamp255(o.b)]
  if ('fr' in o) return [clamp255(o.fr * 255), clamp255(o.fg * 255), clamp255(o.fb * 255)]
  if ('c' in o) {
    const k = 1 - o.k / 255
    return [clamp255((255 - o.c) * k), clamp255((255 - o.m) * k), clamp255((255 - o.y) * k)]
  }
  if ('k' in o) return [clamp255(255 - o.k), clamp255(255 - o.k), clamp255(255 - o.k)]
  return [0, 0, 0]
}
const css = (c: RGB, a = 1) => `rgba(${c[0]},${c[1]},${c[2]},${a})`

// ---------------------------------------------------------------- gradients

/** Colour + alpha at t (0..1) of a Photoshop gradient, midpoints included. */
function sampler(g: EffectSolidGradient): (t: number) => [number, number, number, number] {
  const cs = [...g.colorStops].sort((a, b) => a.location - b.location)
  const os = [...(g.opacityStops?.length ? g.opacityStops : [{ opacity: 1, location: 0, midpoint: 0.5 }])].sort((a, b) => a.location - b.location)
  const cols = cs.map((s) => rgbOf(s.color))
  // between stops a and b, the midpoint m (0..1 of the span) is where the mix is 50/50
  const mix = (u: number, m: number) => (m <= 0 ? 1 : m >= 1 ? 0 : u < m ? (0.5 * u) / m : 0.5 + (0.5 * (u - m)) / (1 - m))
  const along = <S extends { location: number; midpoint: number }>(stops: S[], t: number): [number, number, number] => {
    if (t <= stops[0].location) return [0, 0, 0]
    const n = stops.length - 1
    if (t >= stops[n].location) return [n, n, 0]
    let i = 0
    while (i < n - 1 && t > stops[i + 1].location) i++
    const span = stops[i + 1].location - stops[i].location
    const u = span > 0 ? (t - stops[i].location) / span : 1
    return [i, i + 1, mix(u, stops[i + 1].midpoint ?? stops[i].midpoint ?? 0.5)]
  }
  return (t) => {
    if (!cs.length) return [0, 0, 0, 0]
    const [a, b, k] = along(cs, t)
    const c = cols[a].map((v, j) => v + (cols[b][j] - v) * k)
    const [oa, ob, ok] = along(os, t)
    const alpha = os[oa].opacity + (os[ob].opacity - os[oa].opacity) * ok
    return [c[0], c[1], c[2], alpha]
  }
}

interface GradSpec {
  gradient: EffectSolidGradient
  style?: string
  angle?: number
  scale?: number
  reverse?: boolean
  offset?: { x: number; y: number }
}
type Box = { x: number; y: number; w: number; h: number }

/** Fill the whole canvas with a Photoshop gradient laid out on box. */
function paintGradient(c: C2D, g: GradSpec, box: Box, cx: StyleCtx) {
  const sample = sampler(g.gradient)
  const s = g.scale ?? 1
  const a = ((g.angle ?? 90) * Math.PI) / 180
  const ox = box.x + box.w / 2 + (g.offset?.x ?? 0) * box.w
  const oy = box.y + box.h / 2 + (g.offset?.y ?? 0) * box.h
  const dx = Math.cos(a)
  const dy = -Math.sin(a)
  const style = g.style ?? 'linear'
  const N = 48
  const stopsOf = (fill: CanvasGradient, map: (t: number) => number) => {
    for (let i = 0; i <= N; i++) {
      const t = i / N
      const [r, gg, b, al] = sample(g.reverse ? 1 - map(t) : map(t))
      fill.addColorStop(t, `rgba(${Math.round(r)},${Math.round(gg)},${Math.round(b)},${al})`)
    }
    return fill
  }
  let fill: CanvasGradient
  if (style === 'radial' || style === 'diamond') {
    if (style === 'diamond') cx.warnings.add('Diamond gradients are drawn as radial')
    const R = (Math.hypot(box.w, box.h) / 2) * s
    fill = stopsOf(c.createRadialGradient(ox, oy, 0, ox, oy, Math.max(1, R)), (t) => t)
  } else if (style === 'angle') {
    // Photoshop sweeps counter-clockwise from the angle; canvas sweeps clockwise
    fill = stopsOf(c.createConicGradient(-a, ox, oy), (t) => 1 - t)
  } else {
    const L = ((Math.abs(box.w * dx) + Math.abs(box.h * dy)) * s) / 2
    fill = stopsOf(c.createLinearGradient(ox - dx * L, oy - dy * L, ox + dx * L, oy + dy * L), style === 'reflected' ? (t) => Math.abs(2 * t - 1) : (t) => t)
  }
  c.fillStyle = fill
  c.fillRect(0, 0, cx.W, cx.H)
}

/** Paint a fill-layer / shape / stroke content (colour or gradient) over the whole canvas. false if it can't. */
function paintContent(c: C2D, v: VectorContent | undefined, box: Box, cx: StyleCtx): boolean {
  if (!v) return false
  if (v.type === 'color') {
    c.fillStyle = css(rgbOf(v.color))
    c.fillRect(0, 0, cx.W, cx.H)
    return true
  }
  if (v.type === 'solid') {
    paintGradient(c, { gradient: v, style: v.style, angle: v.angle, scale: v.scale, reverse: v.reverse, offset: v.offset }, box, cx)
    return true
  }
  cx.warnings.add(v.type === 'pattern' ? 'Pattern fills are not drawn (rasterize the layer to see it)' : 'Noise gradients are not drawn (rasterize the layer to see it)')
  return false
}

// ---------------------------------------------------------------- vector paths

function trace(c: C2D, p: BezierPath) {
  const k = p.knots
  if (!k.length) return
  c.moveTo(k[0].points[2], k[0].points[3])
  const seg = (a: number[], b: number[]) => c.bezierCurveTo(a[4], a[5], b[0], b[1], b[2], b[3])
  for (let i = 1; i < k.length; i++) seg(k[i - 1].points, k[i].points)
  if (!p.open) {
    seg(k[k.length - 1].points, k[0].points)
    c.closePath()
  }
}

/** Bounds of a path's anchor and control points. */
function pathBox(v: VectorPathData): Box | null {
  let x0 = Infinity
  let y0 = Infinity
  let x1 = -Infinity
  let y1 = -Infinity
  for (const p of v.paths)
    for (const k of p.knots)
      for (let i = 0; i < 6; i += 2) {
        x0 = Math.min(x0, k.points[i])
        x1 = Math.max(x1, k.points[i])
        y0 = Math.min(y0, k.points[i + 1])
        y1 = Math.max(y1, k.points[i + 1])
      }
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null
}

/** Coverage of a vector mask (white = inside) with the subpaths' boolean operations. */
function vectorMaskCanvas(v: VectorPathData & { invert?: boolean }, cx: StyleCtx): OffscreenCanvas {
  const out = new OffscreenCanvas(cx.W, cx.H)
  const c = ctx2d(out)
  if (v.fillStartsWithAllPixels) {
    c.fillStyle = '#fff'
    c.fillRect(0, 0, cx.W, cx.H)
  }
  const OPS: Record<string, GlobalCompositeOperation> = { combine: 'source-over', subtract: 'destination-out', intersect: 'destination-in', exclude: 'xor' }
  let first = true
  for (const p of v.paths) {
    if (p.open || !p.knots.length) continue
    const op = first && !v.fillStartsWithAllPixels ? 'source-over' : OPS[p.operation ?? 'combine'] ?? 'source-over'
    first = false
    if (op === 'destination-in') {
      // intersect: draw the shape on its own, then keep only the overlap
      const t = new OffscreenCanvas(cx.W, cx.H)
      const tc = ctx2d(t)
      tc.fillStyle = '#fff'
      tc.beginPath()
      trace(tc, p)
      tc.fill(p.fillRule === 'non-zero' ? 'nonzero' : 'evenodd')
      c.globalCompositeOperation = 'destination-in'
      c.drawImage(t, 0, 0)
    } else {
      c.globalCompositeOperation = op
      c.fillStyle = '#fff'
      c.beginPath()
      trace(c, p)
      c.fill(p.fillRule === 'non-zero' ? 'nonzero' : 'evenodd')
    }
  }
  c.globalCompositeOperation = 'source-over'
  if (v.invert) {
    c.globalCompositeOperation = 'xor'
    c.fillStyle = '#fff'
    c.fillRect(0, 0, cx.W, cx.H)
    c.globalCompositeOperation = 'source-over'
  }
  return out
}

/** Vector mask as a canvas, or null when the layer has none (or it is switched off). */
export function vectorMaskOf(l: Layer, cx: StyleCtx): OffscreenCanvas | null {
  const vm = l.vectorMask
  if (!vm || vm.disable || !vm.paths?.length) return null
  return vectorMaskCanvas(vm, cx)
}

/** A fill layer (Solid Color / Gradient) or vector shape, drawn from its description. null if not drawable. */
export function renderVectorLayer(l: Layer, cx: StyleCtx): OffscreenCanvas | null {
  const vf = l.vectorFill
  if (!vf) return null
  if (vf.type !== 'color' && vf.type !== 'solid') {
    // pattern / noise: use the pixels the editor stored, if any
    cx.warnings.add(vf.type === 'pattern' ? 'Pattern fill layers show their stored pixels only' : 'Noise gradient fill layers show their stored pixels only')
    return null
  }
  const vm = l.vectorMask && !l.vectorMask.disable && l.vectorMask.paths?.length ? l.vectorMask : null
  const box = (vm && pathBox(vm)) || { x: 0, y: 0, w: cx.W, h: cx.H }
  const out = new OffscreenCanvas(cx.W, cx.H)
  const c = ctx2d(out)
  const vs = l.vectorStroke
  if (vs?.fillEnabled !== false) {
    paintContent(c, vf, box, cx)
    const shape = vm ? vectorMaskCanvas(vm, cx) : null
    if (shape) {
      c.globalCompositeOperation = 'destination-in'
      c.drawImage(shape, 0, 0)
      c.globalCompositeOperation = 'source-over'
    }
  }
  if (vm && vs?.strokeEnabled) {
    const w = Math.max(0.5, px(vs.lineWidth, cx) || 1)
    const t = new OffscreenCanvas(cx.W, cx.H)
    const tc = ctx2d(t)
    paintContent(tc, vs.content ?? { type: 'color', color: { r: 0, g: 0, b: 0 } }, box, cx)
    const line = new OffscreenCanvas(cx.W, cx.H)
    const lc = ctx2d(line)
    const align = vs.lineAlignment ?? 'center'
    lc.lineWidth = align === 'center' ? w : w * 2
    lc.lineJoin = vs.lineJoinType === 'round' ? 'round' : vs.lineJoinType === 'bevel' ? 'bevel' : 'miter'
    lc.lineCap = vs.lineCapType === 'round' ? 'round' : vs.lineCapType === 'square' ? 'square' : 'butt'
    lc.miterLimit = vs.miterLimit ?? 4
    if (vs.lineDashSet?.length) lc.setLineDash(vs.lineDashSet.map((d) => d.value * w))
    lc.strokeStyle = '#000'
    lc.beginPath()
    for (const p of vm.paths) trace(lc, p)
    lc.stroke()
    if (align !== 'center') {
      const shape = vectorMaskCanvas(vm, cx)
      lc.globalCompositeOperation = align === 'inside' ? 'destination-in' : 'destination-out'
      lc.drawImage(shape, 0, 0)
    }
    tc.globalCompositeOperation = 'destination-in'
    tc.drawImage(line, 0, 0)
    c.globalAlpha = vs.opacity ?? 1
    c.globalCompositeOperation = opOf(vs.blendMode, cx)
    c.drawImage(t, 0, 0)
    c.globalAlpha = 1
    c.globalCompositeOperation = 'source-over'
  }
  return out
}

// ---------------------------------------------------------------- layer styles

/** An effect size in pixels. */
function px(u: UnitsValue | undefined, cx: StyleCtx): number {
  if (!u) return 0
  switch (u.units) {
    case 'Points':
      return (u.value * cx.dpi) / 72
    case 'Millimeters':
      return (u.value * cx.dpi) / 25.4
    case 'Centimeters':
      return (u.value * cx.dpi) / 2.54
    case 'Inches':
      return u.value * cx.dpi
    default:
      return u.value
  }
}
const on = (e: { enabled?: boolean; present?: boolean } | undefined): boolean => !!e && e.enabled !== false && e.present !== false

/** Alpha channel of a canvas inside a box (one byte per pixel). */
function alphaOf(src: OffscreenCanvas, b: Box): Uint8ClampedArray {
  const d = ctx2d(src).getImageData(b.x, b.y, b.w, b.h).data
  const a = new Uint8ClampedArray(b.w * b.h)
  for (let i = 0; i < a.length; i++) a[i] = d[i * 4 + 3]
  return a
}

/** Box around everything opaque, grown by pad and clipped to the document. null if empty. */
function opaqueBox(src: OffscreenCanvas, cx: StyleCtx, pad: number): Box | null {
  // find bounds on a reduced copy first (fast), then pad generously
  const k = Math.max(1, Math.ceil(Math.max(cx.W, cx.H) / 512))
  const sw = Math.ceil(cx.W / k)
  const sh = Math.ceil(cx.H / k)
  const s = new OffscreenCanvas(sw, sh)
  const sc = ctx2d(s)
  sc.drawImage(src, 0, 0, sw, sh)
  const d = sc.getImageData(0, 0, sw, sh).data
  let x0 = sw
  let y0 = sh
  let x1 = -1
  let y1 = -1
  for (let y = 0; y < sh; y++)
    for (let x = 0; x < sw; x++)
      if (d[(y * sw + x) * 4 + 3]) {
        if (x < x0) x0 = x
        if (x > x1) x1 = x
        if (y < y0) y0 = y
        if (y > y1) y1 = y
      }
  if (x1 < 0) return null
  const X0 = Math.max(0, Math.floor((x0 - 1) * k - pad))
  const Y0 = Math.max(0, Math.floor((y0 - 1) * k - pad))
  const X1 = Math.min(cx.W, Math.ceil((x1 + 2) * k + pad))
  const Y1 = Math.min(cx.H, Math.ceil((y1 + 2) * k + pad))
  return { x: X0, y: Y0, w: X1 - X0, h: Y1 - Y0 }
}

/** Exact Euclidean distance (Felzenszwalb) from every pixel to the nearest pixel where on[i] is set. */
function distance(onPx: Uint8Array, w: number, h: number): Float32Array {
  const INF = 1e20
  const f = new Float64Array(Math.max(w, h))
  const d = new Float64Array(Math.max(w, h))
  const v = new Int32Array(Math.max(w, h))
  const z = new Float64Array(Math.max(w, h) + 1)
  const g = new Float64Array(w * h)
  for (let i = 0; i < g.length; i++) g[i] = onPx[i] ? 0 : INF
  const pass = (n: number) => {
    let k = 0
    v[0] = 0
    z[0] = -INF
    z[1] = INF
    for (let q = 1; q < n; q++) {
      let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k])
      while (s <= z[k]) {
        k--
        s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k])
      }
      k++
      v[k] = q
      z[k] = s
      z[k + 1] = INF
    }
    k = 0
    for (let q = 0; q < n; q++) {
      while (z[k + 1] < q) k++
      d[q] = (q - v[k]) * (q - v[k]) + f[v[k]]
    }
  }
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) f[y] = g[y * w + x]
    pass(h)
    for (let y = 0; y < h; y++) g[y * w + x] = d[y]
  }
  const out = new Float32Array(w * h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) f[x] = g[y * w + x]
    pass(w)
    for (let x = 0; x < w; x++) out[y * w + x] = Math.sqrt(d[x])
  }
  return out
}

/** Distances outside (to the shape) and inside (to the outside) of an alpha channel, thresholded at 50%. */
function distances(a: Uint8ClampedArray, w: number, h: number) {
  const inside = new Uint8Array(a.length)
  const outside = new Uint8Array(a.length)
  for (let i = 0; i < a.length; i++) {
    inside[i] = a[i] >= 128 ? 1 : 0
    outside[i] = 1 - inside[i]
  }
  return { dOut: distance(inside, w, h), dIn: distance(outside, w, h) }
}

const sat = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v)

/** A canvas of the document size holding coverage (0..1 per pixel of box) as black alpha. */
function coverage(b: Box, cx: StyleCtx, alpha: (i: number) => number): OffscreenCanvas {
  const out = new OffscreenCanvas(cx.W, cx.H)
  const img = new ImageData(b.w, b.h)
  for (let i = 0; i < b.w * b.h; i++) img.data[i * 4 + 3] = Math.round(255 * sat(alpha(i)))
  ctx2d(out).putImageData(img, b.x, b.y)
  return out
}

/** Shape grown (r > 0) or shrunk (r < 0) by r px, anti-aliased. */
function morph(shape: OffscreenCanvas, r: number, b: Box, cx: StyleCtx): OffscreenCanvas {
  if (Math.abs(r) < 0.5) return shape
  const a = alphaOf(shape, b)
  const { dOut, dIn } = distances(a, b.w, b.h)
  return coverage(b, cx, r > 0 ? (i) => (a[i] >= 128 ? 1 : r + 0.5 - dOut[i]) : (i) => (a[i] >= 128 ? dIn[i] + r + 0.5 : 0))
}

/** Gaussian blur of a canvas (radius ≈ Photoshop's "size"). */
function blurred(src: OffscreenCanvas, size: number, cx: StyleCtx): OffscreenCanvas {
  if (size < 0.5) return src
  const out = new OffscreenCanvas(cx.W, cx.H)
  const c = ctx2d(out)
  c.filter = `blur(${size / 2}px)`
  c.drawImage(src, 0, 0)
  c.filter = 'none'
  return out
}

/** Recolour a coverage canvas: colour where it is opaque. */
function tint(src: OffscreenCanvas, color: RGB, cx: StyleCtx): OffscreenCanvas {
  const out = new OffscreenCanvas(cx.W, cx.H)
  const c = ctx2d(out)
  c.drawImage(src, 0, 0)
  c.globalCompositeOperation = 'source-in'
  c.fillStyle = css(color)
  c.fillRect(0, 0, cx.W, cx.H)
  return out
}

/** The inverse of a shape's coverage (transparent inside, opaque outside). */
function inverse(shape: OffscreenCanvas, cx: StyleCtx): OffscreenCanvas {
  const out = new OffscreenCanvas(cx.W, cx.H)
  const c = ctx2d(out)
  c.fillStyle = '#000'
  c.fillRect(0, 0, cx.W, cx.H)
  c.globalCompositeOperation = 'destination-out'
  c.drawImage(shape, 0, 0)
  return out
}

function draw(target: C2D, src: OffscreenCanvas, blend: string | undefined, opacity: number | undefined, cx: StyleCtx, dx = 0, dy = 0) {
  target.globalCompositeOperation = opOf(blend, cx)
  target.globalAlpha = opacity ?? 1
  target.drawImage(src, dx, dy)
  target.globalAlpha = 1
  target.globalCompositeOperation = 'source-over'
}

function clipTo(src: OffscreenCanvas, shape: OffscreenCanvas) {
  const c = ctx2d(src)
  c.globalCompositeOperation = 'destination-in'
  c.drawImage(shape, 0, 0)
  c.globalCompositeOperation = 'source-over'
  return src
}

function shadowOffset(e: LayerEffectShadow, cx: StyleCtx, scale: number) {
  const ang = (((e.useGlobalLight ?? true) ? cx.globalAngle : e.angle ?? 120) * Math.PI) / 180
  const dist = px(e.distance, cx) * scale
  // the angle is where the light comes from; the shadow falls the other way
  return { dx: -Math.cos(ang) * dist, dy: Math.sin(ang) * dist }
}
/** Photoshop "spread" / "choke" is a percent of size spent on a hard edge. */
const spreadOf = (u: UnitsValue | undefined) => sat((u?.value ?? 0) / 100)

/** Stroke ring around / inside / centred on the shape. */
function strokeRing(shape: OffscreenCanvas, s: LayerEffectStroke, size: number, b: Box, cx: StyleCtx): OffscreenCanvas {
  const a = alphaOf(shape, b)
  const { dOut, dIn } = distances(a, b.w, b.h)
  const pos = s.position ?? 'outside'
  return coverage(b, cx, (i) => {
    const A = a[i] / 255
    const inside = a[i] >= 128
    if (pos === 'outside') return inside ? 1 - A : size + 0.5 - dOut[i]
    if (pos === 'inside') return inside ? A * (size + 0.5 - dIn[i]) : 0
    return inside ? A * (size / 2 + 0.5 - dIn[i]) : size / 2 + 0.5 - dOut[i]
  })
}

/** Gradient overlay / gradient stroke content laid over the layer (or the document when not aligned). */
function gradientCanvas(g: LayerEffectGradientOverlay | (LayerEffectStroke['gradient'] & object), box: Box, cx: StyleCtx): OffscreenCanvas | null {
  // an overlay carries the gradient in .gradient and its style in .type; a stroke's gradient is the object itself, style in .style
  const overlay = 'gradient' in g
  const grad = (overlay ? g.gradient : g) as EffectSolidGradient | undefined
  if (!grad || grad.type !== 'solid') {
    cx.warnings.add('Noise gradients in layer styles are not drawn')
    return null
  }
  const o = g as { type?: string; style?: string; angle?: number; scale?: number; reverse?: boolean; offset?: { x: number; y: number }; align?: boolean }
  const out = new OffscreenCanvas(cx.W, cx.H)
  paintGradient(ctx2d(out), { gradient: grad, style: overlay ? o.type : o.style, angle: o.angle, scale: o.scale, reverse: o.reverse, offset: o.offset }, o.align === false ? { x: 0, y: 0, w: cx.W, h: cx.H } : box, cx)
  return out
}

/**
 * The layer as it shows with its layer style: content at fill opacity, plus shadows, glows, overlays and strokes.
 * shape is the layer's own pixels (masks applied). Returns shape itself when there is nothing to add.
 */
export function applyStyle(l: Layer, shape: OffscreenCanvas, cx: StyleCtx): OffscreenCanvas {
  const fx: LayerEffectsInfo | undefined = l.effects
  const fill = l.fillOpacity ?? 1
  const active = fx && !fx.disabled ? fx : null
  const dropShadows = (active?.dropShadow ?? []).filter(on)
  const innerShadows = (active?.innerShadow ?? []).filter(on)
  const strokes = (active?.stroke ?? []).filter(on)
  const colorOverlays = (active?.solidFill ?? []).filter(on)
  const gradOverlays = (active?.gradientOverlay ?? []).filter(on)
  const outerGlow = on(active?.outerGlow) ? active!.outerGlow! : null
  const innerGlow = on(active?.innerGlow) ? active!.innerGlow! : null
  if (on(active?.bevel)) cx.warnings.add('Bevel & Emboss is not shown (rasterize the layer style to see it)')
  if (on(active?.satin)) cx.warnings.add('Satin is not shown (rasterize the layer style to see it)')
  if (on(active?.patternOverlay)) cx.warnings.add('Pattern Overlay is not shown (rasterize the layer style to see it)')
  const any = dropShadows.length || innerShadows.length || strokes.length || colorOverlays.length || gradOverlays.length || outerGlow || innerGlow
  if (!any) {
    if (fill >= 1) return shape
    const out = new OffscreenCanvas(cx.W, cx.H)
    draw(ctx2d(out), shape, 'normal', fill, cx)
    return out
  }

  const scale = active!.scale ?? 1
  const sizes = [
    ...dropShadows.map((e) => px(e.size, cx) * scale + px(e.distance, cx) * scale),
    ...strokes.map((e) => px(e.size, cx) * scale),
    outerGlow ? px(outerGlow.size, cx) * scale : 0
  ]
  const pad = Math.ceil(Math.max(0, ...sizes) * 1.5) + 4
  const box = opaqueBox(shape, cx, pad)
  if (!box) return shape
  const layerBox = opaqueBox(shape, cx, 0) ?? box

  const out = new OffscreenCanvas(cx.W, cx.H)
  const oc = ctx2d(out)

  // behind the layer: drop shadows, outer glow
  for (const e of [...dropShadows].reverse()) {
    const size = px(e.size, cx) * scale
    const sp = spreadOf(e.choke)
    const sil = blurred(morph(shape, size * sp, box, cx), size * (1 - sp), cx)
    const { dx, dy } = shadowOffset(e, cx, scale)
    const sh = new OffscreenCanvas(cx.W, cx.H)
    const sc = ctx2d(sh)
    sc.drawImage(tint(sil, rgbOf(e.color), cx), dx, dy)
    // "layer knocks out drop shadow": hidden under a see-through layer
    if (e.layerConceals !== false && fill < 1) {
      sc.globalCompositeOperation = 'destination-out'
      sc.drawImage(shape, 0, 0)
    }
    draw(oc, sh, e.blendMode ?? 'multiply', e.opacity ?? 0.75, cx)
  }
  if (outerGlow) {
    const size = px(outerGlow.size, cx) * scale
    const sp = spreadOf(outerGlow.choke)
    const color = outerGlow.color ? rgbOf(outerGlow.color) : outerGlow.gradient?.type === 'solid' ? rgbOf(outerGlow.gradient.colorStops[0]?.color) : ([255, 255, 190] as RGB)
    const glow = tint(blurred(morph(shape, size * sp, box, cx), size * (1 - sp), cx), color, cx)
    if (fill < 1) {
      const gc = ctx2d(glow)
      gc.globalCompositeOperation = 'destination-out'
      gc.drawImage(shape, 0, 0)
    }
    draw(oc, glow, outerGlow.blendMode ?? 'screen', outerGlow.opacity ?? 0.75, cx)
  }

  // the layer itself, then interior effects clipped to its shape (fill opacity does not dim them)
  const body = new OffscreenCanvas(cx.W, cx.H)
  const bc = ctx2d(body)
  draw(bc, shape, 'normal', fill, cx)
  for (const e of [...innerShadows].reverse()) {
    const size = px(e.size, cx) * scale
    const sp = spreadOf(e.choke)
    const { dx, dy } = shadowOffset(e, cx, scale)
    const inv = new OffscreenCanvas(cx.W, cx.H)
    ctx2d(inv).drawImage(inverse(shape, cx), dx, dy)
    // outside the canvas after the offset counts as "outside the shape" too
    const ic = ctx2d(inv)
    ic.fillStyle = '#000'
    if (dx > 0) ic.fillRect(0, 0, Math.ceil(dx), cx.H)
    if (dx < 0) ic.fillRect(cx.W + Math.floor(dx), 0, Math.ceil(-dx), cx.H)
    if (dy > 0) ic.fillRect(0, 0, cx.W, Math.ceil(dy))
    if (dy < 0) ic.fillRect(0, cx.H + Math.floor(dy), cx.W, Math.ceil(-dy))
    const sh = clipTo(tint(blurred(morph(inv, size * sp, { x: 0, y: 0, w: cx.W, h: cx.H }, cx), size * (1 - sp), cx), rgbOf(e.color), cx), shape)
    draw(bc, sh, e.blendMode ?? 'multiply', e.opacity ?? 0.75, cx)
  }
  if (innerGlow) {
    const size = px(innerGlow.size, cx) * scale
    const color = innerGlow.color ? rgbOf(innerGlow.color) : innerGlow.gradient?.type === 'solid' ? rgbOf(innerGlow.gradient.colorStops[0]?.color) : ([255, 255, 190] as RGB)
    let glow = blurred(inverse(shape, cx), size, cx)
    if (innerGlow.source === 'center') glow = inverse(glow, cx)
    draw(bc, clipTo(tint(glow, color, cx), shape), innerGlow.blendMode ?? 'screen', innerGlow.opacity ?? 0.75, cx)
  }
  for (const e of [...gradOverlays].reverse()) {
    const g = gradientCanvas(e, layerBox, cx)
    if (g) draw(bc, clipTo(g, shape), e.blendMode, e.opacity, cx)
  }
  for (const e of [...colorOverlays].reverse()) {
    draw(bc, clipTo(tint(shape, rgbOf(e.color), cx), shape), e.blendMode, e.opacity, cx)
  }
  oc.drawImage(body, 0, 0)

  // on top: strokes
  for (const s of [...strokes].reverse()) {
    const size = px(s.size, cx) * scale
    if (size <= 0) continue
    const ring = strokeRing(shape, s, size, box, cx)
    let paint: OffscreenCanvas | null
    if (s.fillType === 'gradient' && s.gradient) paint = gradientCanvas(s.gradient, layerBox, cx)
    else {
      if (s.fillType === 'pattern') cx.warnings.add('Pattern strokes are drawn in black')
      paint = new OffscreenCanvas(cx.W, cx.H)
      const pc = ctx2d(paint)
      pc.fillStyle = css(s.fillType === 'pattern' ? [0, 0, 0] : rgbOf(s.color))
      pc.fillRect(0, 0, cx.W, cx.H)
    }
    if (paint) draw(oc, clipTo(paint, ring), s.blendMode, s.opacity, cx)
  }
  return out
}

/** Does a layer (or anything inside a group) carry a fill, shape or layer style? For PSD Info. */
export function countStyled(ls: Layer[] | undefined): number {
  return (ls ?? []).reduce((n, l) => n + (l.vectorFill || (l.effects && !l.effects.disabled) ? 1 : 0) + countStyled(l.children), 0)
}

export type { BlendMode }
