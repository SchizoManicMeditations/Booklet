/// <reference lib="webworker" />
// PSD worker: builds template PSDs and composites saved PSDs into preview PNGs.
import { initializeCanvas, readPsd, writePsd, type Layer, type Psd } from 'ag-psd'
import type { FaceSource, FinishChannel, PsdInfo } from '@shared/types'
import { FINISH_CHANNELS, FINISH_UNPRINTED, PSD_RENDERER } from '@shared/defaults'
import { applyStyle, BLEND, countStyled, renderVectorLayer, vectorMaskOf, type StyleCtx } from './styles'

initializeCanvas((w, h) => new OffscreenCanvas(Math.max(1, w), Math.max(1, h)) as unknown as HTMLCanvasElement)

type C2D = OffscreenCanvasRenderingContext2D
const ctx2d = (c: OffscreenCanvas) => c.getContext('2d') as C2D

// ---------------------------------------------------------------- template

export interface TemplateSpec {
  wPx: number
  hPx: number
  dpi: number
  pxPerMm: number
  bleedPx: number
  safePx: number
  paper: string
  label: string
  folds: { xPx: number; kind: 'valley' | 'mountain' }[]
  holes: { xPx: number; yPx: number; rPx: number }[]
  /** Drilled / die-cut circles: drawn as cut lines with the inside tinted. */
  cuts?: { xPx: number; yPx: number; rPx: number }[]
  /** user guides (face px incl. bleed) */
  guides?: { axis: 'v' | 'h'; px: number }[]
  /** x-range of the no-art band near the rings (face coords, px). */
  ringBand: [number, number] | null
  /** Die line of a shaped leaf (SVG outline or tabs), px incl. bleed. */
  outline?: [number, number][]
  /** Vector die-cut windows, px incl. bleed. */
  shapes?: [number, number][][]
  /** Pockets glued onto this face: rect px, glue strip px, opening edge. */
  pockets?: { x: number; y: number; w: number; h: number; glue: number; open: 'left' | 'right' | 'top' | 'bottom'; label: string }[]
  /** Disc label: circles in px (centre, radii). */
  disc?: { cx: number; cy: number; rOuter: number; rPrintOuter: number; rPrintInner: number; rHub: number; rHole: number }
}

function layerFrom(name: string, w: number, h: number, draw: (c: C2D) => void, extra: Partial<Layer> = {}): Layer {
  const c = new OffscreenCanvas(w, h)
  draw(ctx2d(c))
  return { name, canvas: c as unknown as HTMLCanvasElement, top: 0, left: 0, ...extra }
}

function guideLayers(s: TemplateSpec) {
  const { wPx: W, hPx: H, bleedPx: b, safePx: sf } = s
  const line = Math.max(2, Math.round(s.pxPerMm * 0.25))
  const trim = { x: b, y: b, w: W - 2 * b, h: H - 2 * b }

  const paper = layerFrom('_PAPER', W, H, (c) => {
    c.fillStyle = s.paper
    c.fillRect(0, 0, W, H)
  }, { protected: { all: true } })

  const bleed = layerFrom('_bleed', W, H, (c) => {
    c.fillStyle = 'rgba(40,40,40,0.18)'
    c.fillRect(0, 0, W, H)
    c.clearRect(trim.x, trim.y, trim.w, trim.h)
    c.strokeStyle = '#1a1a1a'
    c.lineWidth = line
    c.strokeRect(trim.x, trim.y, trim.w, trim.h)
    c.font = `${Math.round(s.pxPerMm * 2.2)}px sans-serif`
    c.fillStyle = '#1a1a1a'
    c.fillText(`${s.label}  ·  trim ${Math.round(trim.w / s.pxPerMm)}×${Math.round(trim.h / s.pxPerMm)}mm  ·  ${s.dpi}dpi  ·  layers starting with _ are ignored`, b + line * 2, Math.max(12, b - line * 2))
  })

  const safe = layerFrom('_safe', W, H, (c) => {
    c.strokeStyle = 'rgba(30,30,30,0.55)'
    c.lineWidth = line
    c.setLineDash([line * 6, line * 4])
    c.strokeRect(trim.x + sf, trim.y + sf, trim.w - 2 * sf, trim.h - 2 * sf)
  })

  const folds = layerFrom('_folds', W, H, (c) => {
    c.strokeStyle = '#111'
    c.lineWidth = line
    for (const f of s.folds) {
      c.setLineDash(f.kind === 'valley' ? [line * 8, line * 5] : [line * 10, line * 3, line * 2, line * 3])
      c.beginPath()
      c.moveTo(f.xPx, 0)
      c.lineTo(f.xPx, H)
      c.stroke()
    }
  })

  const holes = layerFrom('_holes', W, H, (c) => {
    if (s.disc) {
      const d = s.disc
      const ring = (r: number) => (c.beginPath(), c.arc(d.cx, d.cy, r, 0, Math.PI * 2))
      // unprinted: outside the print ring and inside it
      c.fillStyle = 'rgba(40,40,40,0.28)'
      c.beginPath()
      c.rect(0, 0, W, H)
      c.arc(d.cx, d.cy, d.rPrintOuter, 0, Math.PI * 2, true)
      c.fill()
      c.fillStyle = 'rgba(40,40,40,0.28)'
      ring(d.rPrintInner)
      c.fill()
      c.fillStyle = 'rgba(20,20,20,0.85)'
      ring(d.rHole)
      c.fill()
      c.lineWidth = line
      c.strokeStyle = '#111'
      ring(d.rOuter)
      c.stroke()
      c.setLineDash([line * 4, line * 3])
      for (const r of [d.rPrintOuter, d.rPrintInner, d.rHub]) (ring(r), c.stroke())
      c.setLineDash([])
      c.font = `${Math.round(s.pxPerMm * 2)}px sans-serif`
      c.fillStyle = '#111'
      c.textAlign = 'center'
      c.fillText('print area', d.cx, d.cy - d.rPrintOuter + s.pxPerMm * 4)
      c.fillText('clear hub', d.cx, d.cy - d.rHub - s.pxPerMm * 1)
      c.textAlign = 'start'
    }
    if (s.ringBand) {
      c.fillStyle = 'rgba(30,30,30,0.08)'
      c.fillRect(s.ringBand[0], trim.y, s.ringBand[1] - s.ringBand[0], trim.h)
    }
    for (const h of s.holes) {
      c.fillStyle = 'rgba(20,20,20,0.75)'
      c.beginPath()
      c.arc(h.xPx, h.yPx, h.rPx, 0, Math.PI * 2)
      c.fill()
      c.strokeStyle = 'rgba(20,20,20,0.6)'
      c.lineWidth = line / 2
      c.beginPath()
      c.moveTo(h.xPx - h.rPx * 2, h.yPx)
      c.lineTo(h.xPx + h.rPx * 2, h.yPx)
      c.moveTo(h.xPx, h.yPx - h.rPx * 2)
      c.lineTo(h.xPx, h.yPx + h.rPx * 2)
      c.stroke()
    }
    const poly = (pts: [number, number][]) => {
      c.beginPath()
      pts.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)))
      c.closePath()
    }
    if (s.outline?.length) {
      // everything outside the die line is cut away
      c.fillStyle = 'rgba(40,40,40,0.45)'
      c.beginPath()
      c.rect(0, 0, W, H)
      s.outline.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)))
      c.closePath()
      c.fill('evenodd')
      c.strokeStyle = '#111'
      c.lineWidth = line
      poly(s.outline)
      c.stroke()
    }
    for (const sh of s.shapes ?? []) {
      c.fillStyle = 'rgba(20,20,20,0.35)'
      poly(sh)
      c.fill()
      c.strokeStyle = 'rgba(20,20,20,0.9)'
      c.lineWidth = line
      c.setLineDash([line * 4, line * 3])
      c.stroke()
      c.setLineDash([])
    }
    for (const k of s.pockets ?? []) {
      c.strokeStyle = 'rgba(20,20,20,0.85)'
      c.lineWidth = line
      c.setLineDash([line * 6, line * 3])
      c.strokeRect(k.x, k.y, k.w, k.h)
      c.setLineDash([])
      // glue strips on the closed edges
      c.fillStyle = 'rgba(20,20,20,0.14)'
      const g = k.glue
      if (k.open !== 'top') c.fillRect(k.x, k.y, k.w, g)
      if (k.open !== 'bottom') c.fillRect(k.x, k.y + k.h - g, k.w, g)
      if (k.open !== 'left') c.fillRect(k.x, k.y, g, k.h)
      if (k.open !== 'right') c.fillRect(k.x + k.w - g, k.y, g, k.h)
      c.font = `${Math.round(s.pxPerMm * 2)}px sans-serif`
      c.fillStyle = '#111'
      c.fillText(`${k.label} · open ${k.open} edge · covered by the pocket`, k.x + g + line * 2, k.y + g + s.pxPerMm * 3)
    }
    for (const h of s.cuts ?? []) {
      c.fillStyle = 'rgba(20,20,20,0.35)'
      c.beginPath()
      c.arc(h.xPx, h.yPx, h.rPx, 0, Math.PI * 2)
      c.fill()
      c.strokeStyle = 'rgba(20,20,20,0.9)'
      c.lineWidth = line
      c.setLineDash([line * 4, line * 3])
      c.stroke()
      c.setLineDash([])
    }
  })

  return { paper, bleed, safe, folds, holes, trim }
}

/** The template's guides without the paper, as one PNG (for VectorCraft and DesignCraft templates). */
async function buildGuidesPng(s: TemplateSpec): Promise<ArrayBuffer> {
  const g = guideLayers(s)
  const c = new OffscreenCanvas(s.wPx, s.hPx)
  const cc = ctx2d(c)
  for (const l of [g.holes, g.folds, g.safe, g.bleed]) cc.drawImage(l.canvas as unknown as OffscreenCanvas, 0, 0)
  return (await c.convertToBlob({ type: 'image/png' })).arrayBuffer()
}

function buildTemplate(s: TemplateSpec): ArrayBuffer {
  const { wPx: W, hPx: H, safePx: sf } = s
  const { paper, bleed, safe, folds, holes, trim } = guideLayers(s)
  const art = layerFrom('Artwork', W, H, () => {})

  // Composite for file browsers / editors that show it.
  const comp = new OffscreenCanvas(W, H)
  const cc = ctx2d(comp)
  for (const l of [paper, holes, folds, safe, bleed]) cc.drawImage(l.canvas as unknown as OffscreenCanvas, 0, 0)

  const user = s.guides ?? []
  const vGuides = [trim.x, trim.x + trim.w, trim.x + sf, trim.x + trim.w - sf, ...s.folds.map((f) => f.xPx), ...user.filter((g) => g.axis === 'v').map((g) => g.px)]
  const hGuides = [trim.y, trim.y + trim.h, trim.y + sf, trim.y + trim.h - sf, ...user.filter((g) => g.axis === 'h').map((g) => g.px)]

  const psd: Psd = {
    width: W,
    height: H,
    children: [
      paper,
      { name: 'ART', opened: true, children: [art] },
      { name: '_GUIDES (hidden from preview)', opened: false, children: [holes, folds, safe, bleed] }
    ],
    canvas: comp as unknown as HTMLCanvasElement,
    imageResources: {
      resolutionInfo: {
        horizontalResolution: s.dpi,
        horizontalResolutionUnit: 'PPI',
        widthUnit: 'Inches',
        verticalResolution: s.dpi,
        verticalResolutionUnit: 'PPI',
        heightUnit: 'Inches'
      },
      gridAndGuidesInformation: {
        guides: [
          ...vGuides.map((location) => ({ location, direction: 'vertical' as const })),
          ...hGuides.map((location) => ({ location, direction: 'horizontal' as const }))
        ]
      }
    }
  }
  return writePsd(psd, { generateThumbnail: true, noBackground: true })
}

// ---------------------------------------------------------------- compositing


interface Ctx extends StyleCtx {
  adjustments: number
}

const isGuide = (l: Layer) => (l.name ?? '').trim().startsWith('_')
/** `#cut` in a layer or group name: its pixels are cut through the leaf (3D shows a hole), never printed. */
export const CUT_TAG = /#cut\b/i
const isCut = (l: Layer) => CUT_TAG.test(l.name ?? '')
const FINISH_TAG: Record<FinishChannel, RegExp> = Object.fromEntries(FINISH_CHANNELS.map((c) => [c, new RegExp(`#${c}\\b`, 'i')])) as Record<FinishChannel, RegExp>
const finishOf = (l: Layer): FinishChannel | null => FINISH_CHANNELS.find((c) => FINISH_TAG[c].test(l.name ?? '')) ?? null
/** Left out of the colour composite: cut masks and finishes that are not ink. */
const isUnprinted = (l: Layer) => isCut(l) || FINISH_UNPRINTED.includes(finishOf(l) as FinishChannel)

function collectTagged(ls: Layer[] | undefined, test: (l: Layer) => boolean, out: Layer[] = []): Layer[] {
  for (const l of ls ?? []) {
    if (test(l)) out.push(l)
    else collectTagged(l.children, test, out)
  }
  return out
}
const collectCuts = (ls: Layer[] | undefined) => collectTagged(ls, isCut)

/** Union of every tagged layer (hidden ones too: hide them in the editor to keep them out of the way). */
function renderCutMask(cuts: Layer[], cx: Ctx, keepTone = false): OffscreenCanvas {
  const out = new OffscreenCanvas(cx.W, cx.H)
  const oc = ctx2d(out)
  for (const l of cuts) {
    // inside a tagged group every layer counts, whatever its own name says
    const img = l.children ? renderStack(l.children.map((c) => ({ ...c, hidden: false, name: (c.name ?? '').replace(/#\w+/g, '') })), cx) : renderLayer({ ...l, name: '' }, cx)
    if (img) oc.drawImage(img, 0, 0)
  }
  if (keepTone) {
    // emboss: grey levels are heights (white = highest); keep luminance as alpha
    const d = oc.getImageData(0, 0, cx.W, cx.H)
    for (let i = 0; i < d.data.length; i += 4) {
      const lum = (d.data[i] * 0.3 + d.data[i + 1] * 0.59 + d.data[i + 2] * 0.11) / 255
      d.data[i + 3] = Math.round(d.data[i + 3] * Math.max(lum, 0.0))
      d.data[i] = d.data[i + 1] = d.data[i + 2] = 0
    }
    oc.putImageData(d, 0, 0)
    return out
  }
  // black wherever anything was drawn
  oc.globalCompositeOperation = 'source-in'
  oc.fillStyle = '#000'
  oc.fillRect(0, 0, cx.W, cx.H)
  return out
}

function maskCanvas(l: Layer, cx: Ctx): OffscreenCanvas | null {
  const m = l.mask
  if (!m || m.disabled || !m.canvas) return null
  const src = m.canvas as unknown as OffscreenCanvas
  const out = new OffscreenCanvas(cx.W, cx.H)
  const c = ctx2d(out)
  const def = (m.defaultColor ?? 0) / 255
  if (def > 0) {
    c.fillStyle = `rgba(0,0,0,${def})`
    c.fillRect(0, 0, cx.W, cx.H)
    c.clearRect(m.left ?? 0, m.top ?? 0, src.width, src.height)
  }
  // grayscale -> alpha
  const tmp = new OffscreenCanvas(src.width, src.height)
  const tc = ctx2d(tmp)
  tc.drawImage(src, 0, 0)
  const d = tc.getImageData(0, 0, src.width, src.height)
  for (let i = 0; i < d.data.length; i += 4) {
    d.data[i + 3] = d.data[i]
    d.data[i] = d.data[i + 1] = d.data[i + 2] = 0
  }
  tc.putImageData(d, 0, 0)
  c.drawImage(tmp, m.left ?? 0, m.top ?? 0)
  return out
}

/**
 * Render one layer (or group) to a full-size canvas, masks applied: its own pixels (its "shape"), before
 * fill opacity and layer style. null if nothing to draw.
 */
function renderLayer(l: Layer, cx: Ctx): OffscreenCanvas | null {
  let out: OffscreenCanvas | null = null
  if (l.children) {
    out = renderStack(l.children, cx)
  } else if (l.adjustment) {
    cx.adjustments++
    cx.warnings.add('Adjustment layers are not applied in layer mode')
    return null
  } else if (l.vectorFill && (out = renderVectorLayer(l, cx))) {
    // Solid Color / Gradient fill layer or vector shape: drawn from its description, since editors may store
    // no pixels for it (the vector mask is already applied)
  } else if (l.canvas) {
    out = new OffscreenCanvas(cx.W, cx.H)
    ctx2d(out).drawImage(l.canvas as unknown as OffscreenCanvas, l.left ?? 0, l.top ?? 0)
    // a pixel layer with a vector mask
    const vm = l.vectorFill ? null : vectorMaskOf(l, cx)
    if (vm) {
      const c = ctx2d(out)
      c.globalCompositeOperation = 'destination-in'
      c.drawImage(vm, 0, 0)
      c.globalCompositeOperation = 'source-over'
    }
  } else if (l.placedLayer) {
    cx.warnings.add('Smart object without pixel data skipped')
  }
  if (!out) return null
  const mk = maskCanvas(l, cx)
  if (mk) {
    const c = ctx2d(out)
    c.globalCompositeOperation = 'destination-in'
    c.drawImage(mk, 0, 0)
    c.globalCompositeOperation = 'source-over'
  }
  return out
}

/** A layer as it shows: its pixels with fill opacity and layer style (shadows, overlays, strokes…). */
const styled = (l: Layer, shape: OffscreenCanvas, cx: Ctx) => applyStyle(l, shape, cx)

function drawOnto(target: C2D, src: OffscreenCanvas, l: Layer, cx: Ctx) {
  const mode = l.blendMode ?? 'normal'
  const op = BLEND[mode]
  if (!op) cx.warnings.add(`Blend mode "${mode}" approximated as normal`)
  target.globalCompositeOperation = op ?? 'source-over'
  // fill opacity is already applied by styled()
  target.globalAlpha = l.opacity ?? 1
  target.drawImage(src, 0, 0)
  target.globalAlpha = 1
  target.globalCompositeOperation = 'source-over'
}

/** Composite children bottom → top, honouring clipping groups. */
function renderStack(children: Layer[], cx: Ctx): OffscreenCanvas {
  const out = new OffscreenCanvas(cx.W, cx.H)
  const oc = ctx2d(out)
  let i = 0
  while (i < children.length) {
    const base = children[i]
    let j = i + 1
    while (j < children.length && children[j].clipping) j++
    const clipped = children.slice(i + 1, j)
    i = j
    if (base.hidden || isGuide(base) || isUnprinted(base)) continue
    const shape = renderLayer(base, cx)
    if (!shape) continue
    let img = styled(base, shape, cx)
    if (clipped.length) {
      // clipped layers show inside the base layer's pixels (even at fill opacity 0), each with its own blend mode
      if (img === shape) {
        img = new OffscreenCanvas(cx.W, cx.H)
        ctx2d(img).drawImage(shape, 0, 0)
      }
      const ic = ctx2d(img)
      for (const cl of clipped) {
        if (cl.hidden || isGuide(cl) || isUnprinted(cl)) continue
        const cs = renderLayer(cl, cx)
        if (!cs) continue
        const part = styled(cl, cs, cx)
        const pc = ctx2d(part)
        pc.globalCompositeOperation = 'destination-in'
        pc.drawImage(shape, 0, 0)
        pc.globalCompositeOperation = 'source-over'
        drawOnto(ic, part, cl, cx)
      }
    }
    drawOnto(oc, img, base, cx)
  }
  return out
}

function isBlank(c: OffscreenCanvas): boolean {
  const s = new OffscreenCanvas(48, 48)
  const sc = ctx2d(s)
  sc.drawImage(c, 0, 0, 48, 48)
  const d = sc.getImageData(0, 0, 48, 48).data
  let min = 255
  let max = 0
  for (let i = 0; i < d.length; i += 4) {
    const v = d[i + 3] === 0 ? 255 : (d[i] + d[i + 1] + d[i + 2]) / 3
    if (v < min) min = v
    if (v > max) max = v
  }
  return max - min < 2 && min > 250
}

function countLayers(ls: Layer[] | undefined): number {
  return (ls ?? []).reduce((n, l) => n + 1 + countLayers(l.children), 0)
}
function hasAdjust(ls: Layer[] | undefined): number {
  return (ls ?? []).reduce((n, l) => n + (l.adjustment && !l.hidden ? 1 : 0) + hasAdjust(l.children), 0)
}

export interface ReadRequest {
  /** null: the face image is `png` alone (a DesignCraft page). */
  psd: ArrayBuffer | null
  png: ArrayBuffer | null
  pngNewer: boolean
  source: FaceSource
  fileMtime: number
  maxPx: number
  /** Fit the image to the face's trim + bleed (mm). srcBleedMm: the bleed the image has (top, right, bottom, left);
   * left out, it is guessed: none when the image has the trim's proportions, else the face's. */
  fit?: { wMm: number; hMm: number; bleedMm: number; srcBleedMm?: [number, number, number, number] }
  format?: PsdInfo['format']
  page?: number
  pages?: number
  warnings?: string[]
}

/** Where the image goes on the face canvas: scale (px per mm), canvas size and the image's rect. */
function fitRect(iw: number, ih: number, f: NonNullable<ReadRequest['fit']>, warn: (m: string) => void) {
  const fw = f.wMm + 2 * f.bleedMm
  const fh = f.hMm + 2 * f.bleedMm
  let sb = f.srcBleedMm
  if (!sb) {
    const a = iw / ih
    const near = (x: number) => Math.abs(a - x) / x < 0.01
    if (near(fw / fh)) sb = [f.bleedMm, f.bleedMm, f.bleedMm, f.bleedMm]
    else if (near(f.wMm / f.hMm)) sb = [0, 0, 0, 0]
    else {
      warn(`Artboard proportions (${iw}×${ih}) differ from the face (${Math.round(fw)}×${Math.round(fh)} mm incl. bleed): stretched to fit`)
      return { k: iw / fw, cw: iw, ch: Math.round((iw / fw) * fh), x: 0, y: 0, w: iw, h: Math.round((iw / fw) * fh) }
    }
  }
  const [t, r, bt, l] = sb
  const k = iw / (f.wMm + l + r)
  const srcH = f.hMm + t + bt
  if (Math.abs(ih / k - srcH) / srcH > 0.01) warn(`The page is ${Math.round(iw / k - l - r)}×${Math.round(ih / k - t - bt)} mm, the face ${Math.round(f.wMm)}×${Math.round(f.hMm)} mm: stretched to fit`)
  if (f.bleedMm > 0 && Math.min(t, r, bt, l) === 0) warn('The art has no bleed: the bleed area stays empty')
  // always the face's proportions: a page of another height is stretched to the face
  return { k, cw: Math.round(fw * k), ch: Math.round(fh * k), x: (f.bleedMm - l) * k, y: (f.bleedMm - t) * k, w: iw, h: srcH * k }
}

export type MaskSet = Partial<Record<'cut' | FinishChannel, ArrayBuffer>>

async function readFace(r: ReadRequest): Promise<{ png: ArrayBuffer; masks: MaskSet; info: PsdInfo }> {
  const psd: Psd = r.psd ? readPsd(r.psd, { skipThumbnail: true, skipLinkedFilesData: true }) : await psdOfImage(r.png!)
  const W = psd.width
  const H = psd.height
  const res = psd.imageResources?.resolutionInfo
  const dpi = res ? (res.horizontalResolutionUnit === 'PPCM' ? res.horizontalResolution * 2.54 : res.horizontalResolution) : 300
  const cx: Ctx = { W, H, dpi: dpi || 300, globalAngle: psd.imageResources?.globalAngle ?? 120, warnings: new Set(r.warnings ?? []), adjustments: 0 }
  const layerCount = countLayers(psd.children)
  const adjustments = hasAdjust(psd.children)
  const comp = psd.canvas as unknown as OffscreenCanvas | undefined
  const compositeBlank = comp ? isBlank(comp) : true

  let source: PsdInfo['usedSource']
  if (r.source === 'png' || (r.source === 'auto' && r.png && r.pngNewer)) source = 'png'
  else if (r.source === 'layers') source = 'layers'
  else if (r.source === 'composite') source = 'composite'
  else if (layerCount && !adjustments) source = 'layers'
  else if (comp && !compositeBlank) source = 'composite'
  else source = 'layers'
  if (source === 'png' && !r.png) {
    cx.warnings.add('No sidecar PNG found, using layers')
    source = 'layers'
  }
  if (source === 'composite' && (!comp || compositeBlank)) {
    cx.warnings.add('Embedded composite is missing or blank, using layers')
    source = 'layers'
  }
  if (source === 'layers' && !layerCount) source = 'composite'

  let img: CanvasImageSource
  if (source === 'png') img = await createImageBitmap(new Blob([r.png!]))
  else if (source === 'composite') img = comp!
  else {
    img = renderStack(psd.children ?? [], cx)
    if (adjustments) cx.warnings.add(`${adjustments} adjustment layer(s) ignored. Export a PNG next to the PSD, or set source to composite`)
  }

  const iw = (img as { width: number }).width
  const ih = (img as { height: number }).height
  // the image's rect on the face canvas (trim-size artboards and other bleeds are fitted to the face's bleed)
  const fr = r.fit ? fitRect(iw, ih, r.fit, (m) => cx.warnings.add(m)) : { cw: iw, ch: ih, x: 0, y: 0, w: iw, h: ih }
  const k = Math.min(1, r.maxPx / Math.max(fr.cw, fr.ch))
  const out = new OffscreenCanvas(Math.max(1, Math.round(fr.cw * k)), Math.max(1, Math.round(fr.ch * k)))
  const oc = ctx2d(out)
  oc.imageSmoothingQuality = 'high'
  oc.drawImage(img, fr.x * k, fr.y * k, fr.w * k, fr.h * k)
  const blob = await out.convertToBlob({ type: 'image/png' })
  // masks: same size as the preview, black (alpha) = cut through / finish applied
  const masks: MaskSet = {}
  const toPng = async (mk: OffscreenCanvas) => {
    const mc = new OffscreenCanvas(out.width, out.height)
    const mx = ctx2d(mc)
    mx.imageSmoothingQuality = 'high'
    mx.drawImage(mk, fr.x * k, fr.y * k, fr.w * k, fr.h * k)
    return (await mc.convertToBlob({ type: 'image/png' })).arrayBuffer()
  }
  const cutLayers = collectCuts(psd.children)
  if (cutLayers.length) masks.cut = await toPng(renderCutMask(cutLayers, cx))
  const finishes: FinishChannel[] = []
  for (const ch of FINISH_CHANNELS) {
    const ls = collectTagged(psd.children, (l) => finishOf(l) === ch && !isCut(l))
    if (!ls.length) continue
    finishes.push(ch)
    masks[ch] = await toPng(renderCutMask(ls, cx, ch === 'emboss'))
  }
  // vector and layout faces report the size fitted to the face (their own size depends on the conversion)
  const fitted = r.format && r.format !== 'psd'
  const info: PsdInfo = {
    width: fitted ? Math.round(fr.cw) : W,
    height: fitted ? Math.round(fr.ch) : H,
    layerCount,
    hasComposite: !!comp,
    compositeBlank,
    adjustmentLayers: adjustments,
    usedSource: source,
    cutLayers: cutLayers.length,
    finishes,
    styledLayers: countStyled(psd.children),
    renderer: PSD_RENDERER,
    format: r.format ?? 'psd',
    page: r.page,
    pages: r.pages,
    warnings: [...cx.warnings],
    readAt: Date.now(),
    fileMtime: r.fileMtime
  }
  return { png: await blob.arrayBuffer(), masks, info }
}

/** A plain image as a one-layer document, so the rest of readFace treats it like a PSD. */
async function psdOfImage(png: ArrayBuffer): Promise<Psd> {
  const bmp = await createImageBitmap(new Blob([png]))
  const c = new OffscreenCanvas(bmp.width, bmp.height)
  ctx2d(c).drawImage(bmp, 0, 0)
  return { width: bmp.width, height: bmp.height, children: [{ name: 'Page', canvas: c as unknown as HTMLCanvasElement, top: 0, left: 0 }], canvas: c as unknown as HTMLCanvasElement }
}

// ---------------------------------------------------------------- messages

self.onmessage = async (e: MessageEvent) => {
  const { id, type, payload } = e.data
  try {
    if (type === 'template') {
      const buf = buildTemplate(payload as TemplateSpec)
      ;(self as unknown as Worker).postMessage({ id, ok: true, result: buf }, [buf])
    } else if (type === 'guides') {
      const buf = await buildGuidesPng(payload as TemplateSpec)
      ;(self as unknown as Worker).postMessage({ id, ok: true, result: buf }, [buf])
    } else if (type === 'read') {
      const res = await readFace(payload as ReadRequest)
      ;(self as unknown as Worker).postMessage({ id, ok: true, result: res }, [res.png, ...Object.values(res.masks)])
    }
  } catch (err) {
    ;(self as unknown as Worker).postMessage({ id, ok: false, error: err instanceof Error ? err.message : String(err) })
  }
}
