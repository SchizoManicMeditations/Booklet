import type { FaceSide, Leaf, Project, PsdInfo, RingBinding } from '@shared/types'
import { DISC_PRINT, DISC_THICKNESS_MM } from '@shared/defaults'
import {
  discLabel,
  discOnFace,
  discsInPocket,
  faceKey,
  fmt,
  hasCustomOutline,
  leafCuts,
  leafHoles,
  leafShapes,
  materialOf,
  pocketInner,
  pocketLabel,
  pocketRect,
  polyInLeaf,
  stackThickness,
  tabSpan,
  unfoldedWidth
} from './geometry'

export interface Issue {
  level: 'error' | 'warn' | 'info'
  msg: string
  leafId?: string
  side?: FaceSide
}

/** Expected PSD pixel size for a leaf face at its material's dpi (incl. bleed). */
export function expectedPx(p: Project, leaf: Leaf) {
  const m = materialOf(p, leaf)
  const k = m.print.dpi / 25.4
  const b = m.print.bleedMm
  return { w: Math.round((unfoldedWidth(leaf) + 2 * b) * k), h: Math.round((leaf.heightMm + 2 * b) * k) }
}

/** Cheap physical sanity checks. Runs on every change. */
export function validate(p: Project, infos: Record<string, { info?: PsdInfo | null }> = {}): Issue[] {
  const out: Issue[] = []
  const b = p.binding

  p.leaves.forEach((leaf, i) => {
    const n = `${String(i + 1).padStart(2, '0')} ${leaf.name}`
    const holes = leafHoles(leaf, b)
    const bad = holes.filter((h) => h.outside).length
    if (bad) out.push({ level: 'error', msg: `${n}: ${bad} hole${bad > 1 ? 's' : ''} fall outside the leaf`, leafId: leaf.id })
    if (leaf.punched && holes.length && !holes.some((h) => !h.outside))
      out.push({ level: 'error', msg: `${n}: not held by any ring`, leafId: leaf.id })

    // Cut-outs: inside the leaf, clear of the ring holes, not across a fold.
    const widths = [leaf.widthMm, ...leaf.extraPanels.map((x) => x.widthMm)]
    for (const c of leafCuts(leaf)) {
      const nm = `${n}: cut-out${c.label ? ' "' + c.label + '"' : ''} Ø${fmt(c.diameter)}`
      if (c.outside) out.push({ level: 'warn', msg: `${nm} runs off the leaf`, leafId: leaf.id })
      if (holes.some((h) => Math.hypot(h.x - c.x, h.y - c.y) < h.r + c.r + 2))
        out.push({ level: 'error', msg: `${nm} touches a ring hole (keep 2 mm of paper between them)`, leafId: leaf.id })
      const x0 = widths.slice(0, c.panel).reduce((a, w) => a + w, 0)
      if ((c.panel > 0 && c.x - c.r < x0) || (c.panel < widths.length - 1 && c.x + c.r > x0 + widths[c.panel]))
        out.push({ level: 'warn', msg: `${nm} crosses a fold`, leafId: leaf.id })
    }

    // Die-cut shapes from SVG: on the leaf, clear of the rings, not across a fold.
    for (const sh of leafShapes(leaf)) {
      const nm = `${n}: die-cut${sh.label ? ' "' + sh.label + '"' : ''}`
      if (sh.outside) out.push({ level: 'warn', msg: `${nm} runs off the leaf`, leafId: leaf.id })
      if (sh.islands)
        out.push({ level: 'info', msg: `${nm}: ${sh.islands} inner shape${sh.islands > 1 ? 's' : ''} would fall out, so only the outer outline is cut (add bridges in the SVG to keep them)`, leafId: leaf.id })
      if (sh.crossesFold) out.push({ level: 'warn', msg: `${nm} crosses a fold (it is cut on the panel its centre is on)`, leafId: leaf.id })
      const pts = sh.contours.flat()
      if (holes.some((h) => pts.some(([x, y]) => Math.hypot(x - h.x, y - h.y) < h.r + 2)))
        out.push({ level: 'error', msg: `${nm} touches a ring hole (keep 2 mm of paper between them)`, leafId: leaf.id })
    }

    // Tabs: on their edge, not where the rings are, not wider than the edge.
    for (const t of leaf.tabs ?? []) {
      const [a, z] = tabSpan(leaf, t)
      const nm = `${n}: ${t.edge} tab${t.label ? ' "' + t.label + '"' : ''}`
      const max = t.edge === 'fore' ? leaf.heightMm : unfoldedWidth(leaf)
      if (a < 0 || z > max) out.push({ level: 'warn', msg: `${nm} runs past the end of the edge`, leafId: leaf.id })
      if (t.edge !== 'fore' && leaf.punched && a < b.holeEdgeMm + b.holeDiameterMm / 2 + 3)
        out.push({ level: 'warn', msg: `${nm} reaches into the ring zone`, leafId: leaf.id })
      if (t.depthMm >= (t.edge === 'fore' ? leaf.widthMm / 3 : leaf.heightMm / 3))
        out.push({ level: 'warn', msg: `${nm} is ${fmt(t.depthMm)}mm deep: the body loses a third of its size`, leafId: leaf.id })
    }

    // Pockets: on the leaf, clear of the rings, and what is inside fits and can come out.
    for (const k of leaf.pockets ?? []) {
      const nm = `${n}: ${pocketLabel(p, k.id)} "${k.name}"`
      const r = pocketRect(leaf, k)
      const inner = pocketInner(leaf, k)
      const corners: [number, number][] = [[r.x, r.y], [r.x + r.w, r.y], [r.x + r.w, r.y + r.h], [r.x, r.y + r.h]]
      if (!polyInLeaf(leaf, corners)) out.push({ level: 'warn', msg: `${nm} hangs off the leaf`, leafId: leaf.id })
      if (leaf.punched && holes.some((h) => !h.outside && h.x + h.r > r.x - 1 && h.x - h.r < r.x + r.w + 1 && h.y + h.r > r.y - 1 && h.y - h.r < r.y + r.h + 1))
        out.push({ level: 'error', msg: `${nm} covers a ring hole. Move it toward the fore edge or narrow it`, leafId: leaf.id })
      const x0s = widths.map((_, i) => widths.slice(0, i).reduce((a2, w) => a2 + w, 0))
      if (x0s.slice(1).some((x) => x > r.x + 0.5 && x < r.x + r.w - 0.5))
        out.push({ level: 'warn', msg: `${nm} crosses a fold: it will not fold flat`, leafId: leaf.id })
      if (k.open === 'binding' && leaf.punched && r.x < b.holeEdgeMm + b.holeDiameterMm / 2 + 12)
        out.push({ level: 'warn', msg: `${nm} opens toward the rings: there is no room to pull anything out`, leafId: leaf.id })
      if (inner.w <= 0 || inner.h <= 0) out.push({ level: 'error', msg: `${nm}: the glue strips leave no room inside`, leafId: leaf.id })
      // the opening: how long it is, and the room inside across it
      const along = k.open === 'top' || k.open === 'bottom' ? inner.w : inner.h
      const fits = (w: number, h: number) => {
        const across = k.open === 'top' || k.open === 'bottom' ? w : h
        return w <= inner.w - 1 && h <= inner.h - 1 && across <= along - 1
      }
      const discs = discsInPocket(p, k)
      for (const d of discs) {
        if (!fits(d.diameterMm, d.diameterMm))
          out.push({ level: 'error', msg: `${nm}: Ø${fmt(d.diameterMm)} ${d.name} does not fit (inside ${fmt(inner.w)}×${fmt(inner.h)}mm, needs 1 mm play)`, leafId: leaf.id })
        else {
          const cy = leaf.heightMm / 2 + d.holder.yMm - leaf.offsetYMm
          const R = d.diameterMm / 2
          if (d.holder.xMm - R < inner.x - 0.01 || d.holder.xMm + R > inner.x + inner.w + 0.01 || cy - R < inner.y - 0.01 || cy + R > inner.y + inner.h + 0.01)
            out.push({ level: 'warn', msg: `${nm}: ${d.name} overlaps the glue. Centre it with set_pocket put_disc`, leafId: leaf.id })
        }
      }
      for (const c of k.contents) {
        if (!fits(c.widthMm, c.heightMm))
          out.push({
            level: fits(c.heightMm, c.widthMm) ? 'warn' : 'error',
            msg: `${nm}: "${c.name}" ${fmt(c.widthMm)}×${fmt(c.heightMm)}mm ${fits(c.heightMm, c.widthMm) ? 'only fits turned 90°' : `does not fit (inside ${fmt(inner.w)}×${fmt(inner.h)}mm)`}`,
            leafId: leaf.id
          })
      }
      const t = discs.length * DISC_THICKNESS_MM + k.contents.reduce((a2, c) => a2 + c.thicknessMm, 0)
      if (t > 3) out.push({ level: 'warn', msg: `${nm} holds ${fmt(t, 1)}mm: a flat pocket bulges past about 3 mm (add a gusset or split it)`, leafId: leaf.id })
      if (!discs.length && !k.contents.length) out.push({ level: 'info', msg: `${nm} is empty`, leafId: leaf.id })
      const info = infos[faceKey(k.id, 'front')]?.info
      const pm = p.materials.find((m) => m.id === k.materialId)
      if (!pm) out.push({ level: 'error', msg: `${nm}: material missing`, leafId: leaf.id })
      if (k.face.psd && info && pm) {
        const kk = pm.print.dpi / 25.4
        const ex = { w: Math.round((k.widthMm + 2 * pm.print.bleedMm) * kk), h: Math.round((k.heightMm + 2 * pm.print.bleedMm) * kk) }
        if (Math.abs(info.width / info.height - ex.w / ex.h) > 0.01)
          out.push({ level: 'warn', msg: `${nm}: PSD is ${info.width}×${info.height}px, the pocket needs ${ex.w}×${ex.h}px`, leafId: leaf.id })
      }
    }

    // Foldout clearance: a panel folding in must clear the rings / previous panel.
    const lim = foldLimits(leaf, b)
    leaf.extraPanels.forEach((pn, k) => {
      if (pn.widthMm > lim[k])
        out.push({
          level: 'warn',
          msg: `${n}: panel ${k + 2} is ${fmt(pn.widthMm)}mm. Max ${fmt(lim[k])}mm or it catches when folded in`,
          leafId: leaf.id
        })
    })

    for (const side of ['front', 'back'] as FaceSide[]) {
      const f = leaf.faces[side]
      if ((f.status === 'final' || f.status === 'approved') && !f.psd)
        out.push({ level: 'warn', msg: `${n} ${side}: marked ${f.status} but has no art file`, leafId: leaf.id, side })
      const info = infos[faceKey(leaf.id, side)]?.info
      if (f.psd && info) {
        const ex = expectedPx(p, leaf)
        const ratioOk = Math.abs(info.width / info.height - ex.w / ex.h) < 0.01
        if (!ratioOk)
          out.push({ level: 'warn', msg: `${n} ${side}: PSD is ${info.width}×${info.height}px, leaf needs ${ex.w}×${ex.h}px (shape changed since the template was made)`, leafId: leaf.id, side })
        else if ((info.format ?? 'psd') === 'psd' && info.width < ex.w * 0.97)
          out.push({ level: 'info', msg: `${n} ${side}: PSD is below ${materialOf(p, leaf).print.dpi}dpi (${info.width}px wide, expected ${ex.w}px)`, leafId: leaf.id, side })
      }
      const open = f.notes.filter((x) => !x.resolved).length
      if (open && f.status === 'approved')
        out.push({ level: 'info', msg: `${n} ${side}: approved with ${open} open note${open > 1 ? 's' : ''}`, leafId: leaf.id, side })
    }
    if (!p.materials.some((m) => m.id === leaf.materialId))
      out.push({ level: 'error', msg: `${n}: material missing (using ${materialOf(p, leaf).name})`, leafId: leaf.id })
  })

  // Discs: zones in order, sitting on their leaf, clear of the rings.
  for (const d of p.discs ?? []) {
    const n = `${discLabel(p, d.id)} ${d.name}`
    const z = [d.holeMm, d.hubMm, d.printInnerMm, d.printOuterMm, d.diameterMm]
    if (z.some((v, i) => i && v < z[i - 1]))
      out.push({ level: 'error', msg: `${n}: zones out of order (hole ≤ hub ≤ print inner < print outer ≤ disc Ø)` })
    if (d.holder.leafId && !p.leaves.some((l) => l.id === d.holder.leafId))
      out.push({ level: 'warn', msg: `${n}: its holder leaf is gone, so it lies beside the booklet` })
    const on = discOnFace(p, d)
    if (on) {
      const lw = unfoldedWidth(on.leaf)
      const ln = on.leaf.name
      const ring: [number, number][] = Array.from({ length: 24 }, (_, i) => [d.holder.xMm + on.r * Math.cos((i / 24) * 2 * Math.PI), on.y + on.r * Math.sin((i / 24) * 2 * Math.PI)])
      if (on.x - on.r < 0 || on.x + on.r > lw || on.y - on.r < 0 || on.y + on.r > on.leaf.heightMm || (hasCustomOutline(on.leaf) && !polyInLeaf(on.leaf, ring)))
        out.push({ level: 'warn', msg: `${n} hangs off "${ln}" (${fmt(lw)}×${fmt(on.leaf.heightMm)}mm)`, leafId: on.leaf.id })
      const holes = leafHoles(on.leaf, b).filter((h) => !h.outside)
      const cx = d.holder.xMm // hole x is from the binding edge too
      if (on.leaf.punched && holes.some((h) => Math.hypot(h.x - cx, h.y - on.y) < h.r + on.r + 1))
        out.push({ level: 'error', msg: `${n} covers a ring hole on "${ln}". Move it toward the fore edge`, leafId: on.leaf.id })
    }
    const info = infos[faceKey(d.id, 'front')]?.info
    if (d.face.psd && info && (info.format ?? 'psd') === 'psd') {
      const ex = Math.round(((d.diameterMm + 2 * DISC_PRINT.bleedMm) * DISC_PRINT.dpi) / 25.4)
      if (Math.abs(info.width - ex) > 4 || Math.abs(info.height - ex) > 4)
        out.push({ level: 'warn', msg: `${n}: label PSD is ${info.width}×${info.height}px, a Ø${fmt(d.diameterMm)} disc needs ${ex}×${ex}px` })
    }
  }

  // Ring capacity: a round ring holds roughly 85% of its inner diameter.
  const t = stackThickness(p)
  const cap = b.innerDiameterMm * 0.85
  if (t > cap) out.push({ level: 'error', msg: `Stack is ${fmt(t, 2)}mm. ${fmt(b.innerDiameterMm)}mm rings hold about ${fmt(cap)}mm` })
  else if (t > cap * 0.8) out.push({ level: 'info', msg: `Stack ${fmt(t, 2)}mm is ${Math.round((t / cap) * 100)}% of ring capacity` })

  return out
}

/** Widest each extra panel can be and still fold in without catching (Infinity = unconstrained). */
export function foldLimits(leaf: Leaf, b: RingBinding): number[] {
  const ringClear = leaf.punched ? b.holeEdgeMm + b.holeDiameterMm / 2 + 3 : 2
  let prevW = leaf.widthMm
  let prevDir: string | null = null
  return leaf.extraPanels.map((pn, k) => {
    const limit = k === 0 ? leaf.widthMm - ringClear : prevDir === pn.fold ? prevW - 2 : Infinity
    prevW = pn.widthMm
    prevDir = pn.fold
    return limit
  })
}
