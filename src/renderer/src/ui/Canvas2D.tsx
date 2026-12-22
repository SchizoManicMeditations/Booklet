import { createContext, memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { DISC_METAL, DISC_PRINT, SIZE_PRESETS } from '@shared/defaults'
import type { Disc, FaceSide, Guide, Leaf, Material, Note, Project, RingBinding } from '@shared/types'
import { allPockets, discLabel, discOnFace, faceCuts, faceFolds, faceHoles, faceKey, faceLabel, facePts, fmt, hasCustomOutline, leafOutline, leafShapes, materialOf, pageNumber, panelWidths, pocketLabel, pocketRect, ptsPath, unfoldedWidth } from '../model/geometry'
import { anchorOf, layout2d, placeAt, reflowFrozen, SPINE_GAP, type Layout, type Placed } from '../model/layout2d'
import { foldLimits } from '../model/validate'
import * as C from '../store/commands'
import { cutUrl, finishUrl, previewUrl, S, useStore } from '../store/store'
import { fmtUnit, useCursor, useShown, useView, V } from '../store/view'
import { showMenu } from './ContextMenu'
import { canvasItems, discItems, faceItems, guideItems, pocketItems } from './menus'
import { RULER, Rulers } from './Rulers'
import { StatusIcon } from './StatusIcon'
import { OverlayButton, Toolbar } from './ViewTools'
import { MOD } from './keys'

interface View {
  x: number
  y: number
  z: number // px per mm
}
type Pt = { x: number; y: number }
type Edge = 'o' | 't' | 'b' | 'ot' | 'ob'

/** Transient visuals of the gesture in progress. */
interface Viz {
  frozen?: { lay: Layout; project: Project }
  ghost?: { key: string; dx: number; dy: number }
  insert?: { x: number; y: number; h: number }
  snaps?: { axis: 'x' | 'y'; at: number; from: number; to: number }[]
  tip?: { sx: number; sy: number; text: string }
  draft?: { axis: 'v' | 'h'; s: number; dead?: boolean }
}

interface Handlers {
  boardDown(e: React.PointerEvent, b: Placed): void
  handleDown(e: React.PointerEvent, b: Placed, edge: Edge): void
  foldDown(e: React.PointerEvent, b: Placed, i: number): void
  guideDown(e: React.PointerEvent, b: Placed, g: Guide): void
  toFace(b: Placed, cx: number, cy: number): Pt
}
const Ctx = createContext<Handlers>(null!)

const MIN_MM = 10
const SNAP_PX = 6
let gestureSeq = 0

export function realZoom(ppi: number) {
  return ppi / (window.devicePixelRatio || 1) / 25.4
}

export function Canvas2D() {
  const project = useStore((s) => s.project)!
  const mode = useStore((s) => s.layout2d)
  const arrange = useStore((s) => s.arrange2d)
  const frameRequest = useStore((s) => s.frameRequest)
  const camera = useStore((s) => s.camera)
  const sel = useStore((s) => s.selection)
  const editingNote = useStore((s) => s.editingNote)
  const tool0 = useView((s) => s.tool)
  const spaceHand = useView((s) => s.spaceHand)
  const ppi = useView((s) => s.screenPpi)
  const ov = useShown()
  const tool = spaceHand ? 'hand' : tool0
  const ref = useRef<HTMLDivElement>(null)
  const [view, setView] = useState<View>({ x: 40, y: 40, z: 1.5 })
  const viewRef = useRef(view)
  viewRef.current = view
  const [panning, setPanning] = useState(false)
  const [size, setSize] = useState({ w: 800, h: 600 })
  const [aspect, setAspect] = useState(1.6)
  const [viz, setViz] = useState<Viz>({})
  const [measure, setMeasure] = useState<{ a: Pt; b: Pt } | null>(null)

  const baseLay = useMemo(() => layout2d(project, mode, aspect, arrange), [project, mode, aspect, arrange])
  const lay = useMemo(() => (viz.frozen ? reflowFrozen(viz.frozen.lay, viz.frozen.project, project) : baseLay), [viz.frozen, baseLay, project])
  const layRef = useRef(lay)
  layRef.current = lay
  const leafMap = useMemo(() => new Map(project.leaves.map((l) => [l.id, l])), [project.leaves])
  // discs: one row under the pages
  const discRow = useMemo(() => {
    let x = lay.bounds.x
    const y = lay.bounds.y + lay.bounds.h + 46
    return (project.discs ?? []).map((d) => {
      const at = { d, x, y }
      x += d.diameterMm + 2 * DISC_PRINT.bleedMm + 30
      return at
    })
  }, [project.discs, lay.bounds])
  // pocket sheets (their printable outer faces) continue the row
  const pocketRow = useMemo(() => {
    const last = discRow[discRow.length - 1]
    let x = last ? last.x + last.d.diameterMm + 2 * DISC_PRINT.bleedMm + 30 : lay.bounds.x
    const y = lay.bounds.y + lay.bounds.h + 46
    return allPockets(project).map(({ leaf, pocket }) => {
      const bl = (project.materials.find((m) => m.id === pocket.materialId) ?? materialOf(project, leaf)).print.bleedMm
      const at = { leaf, k: pocket, x, y, bl }
      x += pocket.widthMm + 2 * bl + 30
      return at
    })
  }, [project, discRow, lay.bounds])
  const fullBounds = useMemo(() => {
    const b = lay.bounds
    if (!discRow.length && !pocketRow.length) return b
    const ends = [...discRow.map((r) => ({ x: r.x + r.d.diameterMm + 2 * DISC_PRINT.bleedMm, y: r.y + r.d.diameterMm + 2 * DISC_PRINT.bleedMm })), ...pocketRow.map((r) => ({ x: r.x + r.k.widthMm + 2 * r.bl, y: r.y + r.k.heightMm + 2 * r.bl }))]
    const x1 = Math.max(b.x + b.w, ...ends.map((e) => e.x))
    const y1 = Math.max(...ends.map((e) => e.y))
    return { x: b.x, y: b.y, w: x1 - b.x, h: y1 - b.y }
  }, [lay.bounds, discRow, pocketRow])
  const bleedOf = useCallback((id: string) => materialOf(project, leafMap.get(id)!).print.bleedMm, [project, leafMap])

  const frame = useCallback(
    (target?: { x: number; y: number; w: number; h: number }) => {
      const el = ref.current
      if (!el) return
      const b = target ?? fullBounds
      const W = el.clientWidth
      const H = el.clientHeight
      if (!W || !H) return
      const pad = 60
      const z = Math.min((W - pad * 2) / b.w, (H - pad * 2) / b.h, 12)
      setView({ z, x: W / 2 - (b.x + b.w / 2) * z, y: H / 2 - (b.y + b.h / 2) * z })
    },
    [fullBounds]
  )
  const frameSelection = useCallback(() => {
    const bs = lay.boards.filter((b) => b.leafId === S().selection.leafId)
    if (!bs.length) return frame()
    const x0 = Math.min(...bs.map((b) => b.x))
    const y0 = Math.min(...bs.map((b) => b.y))
    const x1 = Math.max(...bs.map((b) => b.x + b.w))
    const y1 = Math.max(...bs.map((b) => b.y + b.h))
    frame({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 })
  }, [lay, frame])

  const zoomBy = useCallback((k: number, abs?: number) => {
    const el = ref.current
    if (!el) return
    setView((v) => zoomAt(v, abs ? abs / v.z : k, el.clientWidth / 2, el.clientHeight / 2))
  }, [])

  // frame on request, first mount and layout mode change
  useLayoutEffect(() => frame(), [frameRequest, mode, aspect, arrange]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!camera.n) return
    if (camera.kind === 'fit') frame()
    else if (camera.kind === 'selection') frameSelection()
    else if (camera.kind === 'real') zoomBy(1, realZoom(V().screenPpi))
    else zoomBy(camera.kind === 'in' ? 1.25 : 1 / 1.25)
  }, [camera]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => {
      if (!el.clientHeight) return
      setSize({ w: el.clientWidth, h: el.clientHeight })
      // quantised so small resizes don't reshuffle the grid
      const a = Math.round((el.clientWidth / el.clientHeight) * 4) / 4 || 0.25
      setAspect(a)
      S().set('aspect2d', a)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // keyboard: framing, zoom, tools, space-hand, escape
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input,textarea,select')) return
      const ctrl = e.ctrlKey || e.metaKey
      const k = e.key
      if (k === ' ' && !e.repeat) {
        e.preventDefault()
        V().set('spaceHand', true)
        return
      }
      if (ctrl) {
        if (k === '0') return e.preventDefault(), frame()
        if (k === '1') return e.preventDefault(), zoomBy(1, realZoom(V().screenPpi))
        if (k === '=' || k === '+') return e.preventDefault(), zoomBy(1.25)
        if (k === '-') return e.preventDefault(), zoomBy(1 / 1.25)
        return
      }
      if (e.altKey) return
      if (k === 'f' || k === 'F' || k === 'Home') return e.shiftKey ? frameSelection() : frame()
      if (k === 'v' || k === 'V') return V().set('tool', 'select')
      if (k === 'h' || k === 'H') return V().set('tool', 'hand')
      if (k === 'm' || k === 'M') return V().set('tool', 'measure')
      if (k === 't' || k === 'T') return V().set('tool', 'note')
      if (k === 'Escape') {
        setMeasure(null)
        if (V().tool !== 'select') V().set('tool', 'select')
      }
    }
    const onUp = (e: KeyboardEvent) => {
      if (e.key === ' ') {
        e.preventDefault()
        V().set('spaceHand', false)
      }
    }
    const onBlur = () => V().set('spaceHand', false)
    window.addEventListener('keydown', onKey)
    window.addEventListener('keyup', onUp)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('keyup', onUp)
      window.removeEventListener('blur', onBlur)
    }
  }, [frame, frameSelection, zoomBy])

  // zoom with wheel at cursor; shift+wheel pans (trackpad: two-finger pans, pinch zooms)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const r = el.getBoundingClientRect()
      const isPinch = e.ctrlKey
      const isTrackpadPan = !isPinch && e.deltaMode === 0 && Math.abs(e.deltaX) > 0
      setView((v) => {
        if (e.shiftKey || isTrackpadPan) return { ...v, x: v.x - (e.shiftKey ? e.deltaY : e.deltaX), y: v.y - (e.shiftKey ? 0 : e.deltaY) }
        return zoomAt(v, Math.exp(-e.deltaY * (isPinch ? 0.01 : 0.0015)), e.clientX - r.left, e.clientY - r.top)
      })
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  // ------------------------------------------------------------ coordinates
  const toLocal = (cx: number, cy: number): Pt => {
    const r = ref.current!.getBoundingClientRect()
    return { x: cx - r.left, y: cy - r.top }
  }
  const toWorld = (cx: number, cy: number): Pt => {
    const v = viewRef.current
    const l = toLocal(cx, cy)
    return { x: (l.x - v.x) / v.z, y: (l.y - v.y) / v.z }
  }
  const toFace = (b: Placed, cx: number, cy: number) => {
    const w = toWorld(cx, cy)
    return { x: Math.round((w.x - b.x) * 10) / 10, y: Math.round((w.y - b.y) * 10) / 10 }
  }
  const inRulers = (cx: number, cy: number) => {
    if (!V().overlays.rulers) return false
    const l = toLocal(cx, cy)
    return l.x < RULER || l.y < RULER
  }
  /** Face under a world point (trim + bleed). */
  const boardAt = (p: Pt, skipKey?: string) => {
    const bs = layRef.current.boards
    for (let i = bs.length - 1; i >= 0; i--) {
      const b = bs[i]
      if (skipKey && faceKey(b.leafId, b.side) === skipKey) continue
      const bl = bleedOf(b.leafId)
      if (p.x >= b.x - bl && p.x <= b.x + b.w + bl && p.y >= b.y - bl && p.y <= b.y + b.h + bl) return b
    }
    return null
  }
  const tol = () => SNAP_PX / viewRef.current.z
  const snapOn = (ev: { ctrlKey: boolean; metaKey: boolean }) => V().snap && !ev.ctrlKey && !ev.metaKey

  /** Pointer gesture on window. Escape restores the project as it was when the gesture started. */
  const gesture = (
    e: React.PointerEvent,
    move: (ev: PointerEvent, key: string) => void,
    up?: (ev: PointerEvent) => void
  ) => {
    e.stopPropagation()
    e.preventDefault()
    const key = `drag-${++gestureSeq}`
    const snap = { project: S().project, past: S().past.length }
    const mv = (ev: PointerEvent) => move(ev, key)
    const end = () => {
      window.removeEventListener('pointermove', mv)
      window.removeEventListener('pointerup', u)
      window.removeEventListener('keydown', esc, true)
      setViz({})
    }
    const u = (ev: PointerEvent) => {
      end()
      up?.(ev)
    }
    const esc = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return
      ev.stopPropagation()
      end()
      if (S().project !== snap.project) useStore.setState({ project: snap.project, past: S().past.slice(0, snap.past), future: [] })
    }
    window.addEventListener('pointermove', mv)
    window.addEventListener('pointerup', u)
    window.addEventListener('keydown', esc, true)
  }

  // ------------------------------------------------------------ board drag: free move or reorder
  const boardDown = (e: React.PointerEvent, b: Placed) => {
    const t = V().spaceHand ? 'hand' : V().tool
    if (e.button !== 0 || e.altKey || t === 'hand' || t === 'measure') return // bubble to canvas (pan / measure)
    const leaf = leafMap.get(b.leafId)!
    S().select({ leafId: leaf.id, side: b.side })
    S().set('editingNote', null)
    if (t === 'note' || e.ctrlKey || e.metaKey) {
      e.stopPropagation()
      const pt = toFace(b, e.clientX, e.clientY)
      C.addNote(leaf.id, b.side, pt.x, pt.y)
      return
    }
    const key = faceKey(b.leafId, b.side)
    const start = toWorld(e.clientX, e.clientY)
    const s0 = { x: e.clientX, y: e.clientY }
    const a0 = anchorOf(b, leaf)
    const free = S().layout2d === 'free'
    let moved = false
    let target: { index: number } | null = null
    gesture(
      e,
      (ev, mk) => {
        if (!moved && Math.hypot(ev.clientX - s0.x, ev.clientY - s0.y) < 4) return
        moved = true
        const w = toWorld(ev.clientX, ev.clientY)
        let dx = w.x - start.x
        let dy = w.y - start.y
        if (ev.shiftKey) Math.abs(dx) > Math.abs(dy) ? (dy = 0) : (dx = 0)
        const l = toLocal(ev.clientX, ev.clientY)
        if (free) {
          const me = placeAt({ x: a0.x + dx, y: a0.y + dy }, leaf, b.side)
          const snaps: Viz['snaps'] = []
          if (snapOn(ev)) {
            const others = layRef.current.boards.filter((o) => faceKey(o.leafId, o.side) !== key)
            const sx = snapEdges([me.x, me.x + me.w / 2, me.x + me.w], others.flatMap((o) => [o.x, o.x + o.w / 2, o.x + o.w]), tol())
            const sy = snapEdges([me.y, me.y + me.h / 2, me.y + me.h], others.flatMap((o) => [o.y, o.y + o.h / 2, o.y + o.h]), tol())
            if (sx && !(ev.shiftKey && dx === 0)) {
              dx += sx.d
              const o = others.filter((o) => [o.x, o.x + o.w / 2, o.x + o.w].some((v) => Math.abs(v - sx.at) < 0.01))
              snaps.push({ axis: 'x', at: sx.at, from: Math.min(me.y, ...o.map((o) => o.y)), to: Math.max(me.y + me.h, ...o.map((o) => o.y + o.h)) })
            }
            if (sy && !(ev.shiftKey && dy === 0)) {
              dy += sy.d
              const o = others.filter((o) => [o.y, o.y + o.h / 2, o.y + o.h].some((v) => Math.abs(v - sy.at) < 0.01))
              snaps.push({ axis: 'y', at: sy.at, from: Math.min(me.x, ...o.map((o) => o.x)), to: Math.max(me.x + me.w, ...o.map((o) => o.x + o.w)) })
            }
          }
          C.setAnchor(key, { x: a0.x + dx, y: a0.y + dy }, mk)
          setViz({ snaps, tip: { sx: l.x, sy: l.y, text: `Δ ${fmt(dx)} × ${fmt(dy)} mm` } })
        } else {
          // reorder: drop before/after the page under the pointer
          const over = boardAt(w, key) ?? nearest(layRef.current.boards.filter((o) => o.leafId !== leaf.id), w)
          target = null
          let insert: Viz['insert']
          if (over && over.leafId !== leaf.id) {
            const ids = S().project!.leaves.map((x) => x.id)
            const from = ids.indexOf(leaf.id)
            const ti = ids.indexOf(over.leafId)
            const before = w.x < over.x + over.w / 2
            let index = before ? ti : ti + 1
            if (from < index) index -= 1
            if (index !== from) {
              target = { index }
              insert = { x: before ? over.x : over.x + over.w, y: over.y, h: over.h }
            }
          }
          setViz({
            ghost: { key, dx, dy },
            insert,
            tip: { sx: l.x, sy: l.y, text: target ? `Move to position ${target.index + 1}` : 'Drop on a page to reorder · Free layout to place anywhere' }
          })
        }
      },
      () => {
        if (!free && moved && target) C.moveLeaf(leaf.id, target.index)
      }
    )
  }

  // ------------------------------------------------------------ resize from edges
  const handleDown = (e: React.PointerEvent, b: Placed, edge: Edge) => {
    if (e.button !== 0) return
    const leaf0 = structuredClone(leafMap.get(b.leafId)!)
    const project0 = S().project!
    const frozen = { lay: layRef.current, project: project0 }
    const sign = b.side === 'front' ? 1 : -1
    const start = toWorld(e.clientX, e.clientY)
    const last = leaf0.extraPanels.length
    const outer0 = last ? leaf0.extraPanels[last - 1].widthMm : leaf0.widthMm
    const rest = unfoldedWidth(leaf0) - outer0
    const others = project0.leaves.filter((l) => l.id !== leaf0.id)
    const lim = last ? foldLimits(leaf0, project0.binding)[last - 1] : Infinity
    const wCands: Cand[] = [
      ...others.flatMap((l) => [{ v: unfoldedWidth(l) - rest, label: `= ${l.name}` }, ...(last ? [] : [{ v: l.widthMm, label: `= ${l.name}` }])]),
      ...SIZE_PRESETS.map((p) => ({ v: p.w - rest, label: p.name })),
      ...(last ? panelWidths(leaf0).slice(0, -1).map((v, i) => ({ v, label: `= panel ${i + 1}` })) : []),
      ...(Number.isFinite(lim) ? [{ v: lim, label: 'max that folds in' }] : [])
    ]
    const hCands: Cand[] = [...others.map((l) => ({ v: l.heightMm, label: `= ${l.name}` })), ...SIZE_PRESETS.map((p) => ({ v: p.h, label: p.name }))]
    setViz({ frozen })
    gesture(e, (ev, mk) => {
      const w = toWorld(ev.clientX, ev.clientY)
      const fine = ev.shiftKey
      const step = fine ? 0.1 : 1
      const labels: string[] = []
      let outer = outer0
      let h = leaf0.heightMm
      let off = leaf0.offsetYMm
      if (edge.includes('o')) {
        const raw = outer0 + (w.x - start.x) * sign
        const s = snapOn(ev) && !fine ? snapVal(raw, wCands, tol()) : null
        outer = Math.max(MIN_MM, s ? s.v : roundTo(raw, step))
        if (s) labels.push(s.label)
      }
      if (edge.includes('t') || edge.includes('b')) {
        const dy = (w.y - start.y) * (edge.includes('t') ? -1 : 1) * (ev.altKey ? 2 : 1)
        const raw = leaf0.heightMm + dy
        const s = snapOn(ev) && !fine ? snapVal(raw, hCands, tol()) : null
        h = Math.max(MIN_MM, s ? s.v : roundTo(raw, step))
        if (s) labels.push(s.label)
        // keep the opposite edge where it is (Alt: from the centre)
        if (!ev.altKey) off = leaf0.offsetYMm + ((h - leaf0.heightMm) / 2) * (edge.includes('t') ? -1 : 1)
      }
      C.editLeaf(leaf0.id, (l) => {
        if (last) l.extraPanels[last - 1].widthMm = outer
        else l.widthMm = outer
        l.heightMm = h
        l.offsetYMm = Math.round(off * 100) / 100
      }, mk)
      const l = toLocal(ev.clientX, ev.clientY)
      const dims = `${fmt(rest + outer)} × ${fmt(h)} mm` + (last ? ` · panel ${last + 1}: ${fmt(outer)}` : '')
      setViz({ frozen, tip: { sx: l.x, sy: l.y, text: dims + (labels.length ? `  ${labels.join(' · ')}` : '') } })
    })
  }

  // ------------------------------------------------------------ drag a fold: moves width between the two panels it joins
  const foldDown = (e: React.PointerEvent, b: Placed, i: number) => {
    if (e.button !== 0) return
    const leaf0 = structuredClone(leafMap.get(b.leafId)!)
    const project0 = S().project!
    const frozen = { lay: layRef.current, project: project0 }
    const sign = b.side === 'front' ? 1 : -1
    const start = toWorld(e.clientX, e.clientY)
    const ws = panelWidths(leaf0)
    const pair = ws[i] + ws[i + 1]
    setViz({ frozen })
    gesture(e, (ev, mk) => {
      const w = toWorld(ev.clientX, ev.clientY)
      const fine = ev.shiftKey
      const raw = ws[i] + (w.x - start.x) * sign
      // snap so the outer panel lands on equal / max-that-folds-in
      const lim = (inner: number) => {
        const t = structuredClone(leaf0)
        if (i === 0) t.widthMm = inner
        else t.extraPanels[i - 1].widthMm = inner
        return foldLimits(t, project0.binding)[i]
      }
      const cands: Cand[] = [{ v: pair / 2, label: 'equal panels' }]
      // solve inner + outer = pair with outer = limit(inner) (limit is inner - k for the same fold dir)
      const k = lim(100) - 100
      if (Number.isFinite(k)) cands.push({ v: (pair - k) / 2, label: 'max that folds in' })
      const s = snapOn(ev) && !fine ? snapVal(raw, cands, tol()) : null
      const a = Math.min(pair - MIN_MM, Math.max(MIN_MM, s ? s.v : roundTo(raw, fine ? 0.1 : 1)))
      const round = (v: number) => Math.round(v * 10) / 10
      C.editLeaf(leaf0.id, (l) => {
        const set = (j: number, v: number) => (j === 0 ? (l.widthMm = v) : (l.extraPanels[j - 1].widthMm = v))
        set(i, round(a))
        set(i + 1, round(pair - a))
      }, mk)
      const l = toLocal(ev.clientX, ev.clientY)
      setViz({ frozen, tip: { sx: l.x, sy: l.y, text: `panel ${i + 1}: ${fmt(a)} · panel ${i + 2}: ${fmt(pair - a)} mm${s ? '  ' + s.label : ''}` } })
    })
  }

  // ------------------------------------------------------------ guides
  /** Snap targets on a face for a guide along an axis (face coords). */
  const guideCands = (b: Placed, axis: 'v' | 'h', skip?: string): Cand[] => {
    const leaf = leafMap.get(b.leafId)!
    const m = materialOf(project, leaf)
    const L = axis === 'v' ? b.w : b.h
    const sf = m.print.safeMm
    const bl = m.print.bleedMm
    const c: Cand[] = [
      { v: 0, label: 'trim' },
      { v: L, label: 'trim' },
      { v: L / 2, label: 'centre' },
      { v: sf, label: 'safe' },
      { v: L - sf, label: 'safe' },
      { v: -bl, label: 'bleed' },
      { v: L + bl, label: 'bleed' }
    ]
    if (axis === 'v') {
      const folds = faceFolds(leaf, b.side).map((f) => f.x)
      folds.forEach((x) => c.push({ v: x, label: 'fold' }))
      const edges = [0, ...folds.sort((p, q) => p - q), b.w]
      for (let k = 0; k < edges.length - 1 && folds.length; k++) c.push({ v: (edges[k] + edges[k + 1]) / 2, label: 'panel centre' })
    }
    for (const h of faceHoles(leaf, b.side, project.binding)) c.push({ v: axis === 'v' ? h.x : h.y, label: 'hole' })
    for (const h of faceCuts(leaf, b.side)) {
      c.push({ v: axis === 'v' ? h.x : h.y, label: 'cut-out centre' })
      c.push({ v: (axis === 'v' ? h.x : h.y) - h.r, label: 'cut-out edge' }, { v: (axis === 'v' ? h.x : h.y) + h.r, label: 'cut-out edge' })
    }
    for (const g of leaf.faces[b.side].guides ?? []) if (g.axis === axis && g.id !== skip) c.push({ v: g.mm, label: 'guide' })
    return c
  }

  const placeGuide = (b: Placed, axis: 'v' | 'h', w: Pt, ev: PointerEvent, skip?: string) => {
    const raw = axis === 'v' ? w.x - b.x : w.y - b.y
    const fine = ev.shiftKey
    const s = snapOn(ev) && !fine ? snapVal(raw, guideCands(b, axis, skip), tol()) : null
    const mm = s ? s.v : roundTo(raw, fine ? 0.1 : snapOn(ev) ? 0.5 : 0.1)
    return { mm, label: s?.label }
  }
  const guideScreen = (b: Placed, axis: 'v' | 'h', mm: number) => {
    const v = viewRef.current
    return axis === 'v' ? v.x + (b.x + mm) * v.z : v.y + (b.y + mm) * v.z
  }

  const startGuideFromRuler = (axis: 'v' | 'h', e: React.PointerEvent) => {
    const selB = layRef.current.boards.find((b) => b.leafId === S().selection.leafId && b.side === S().selection.side) ?? null
    gesture(e, (ev) => {
      const w = toWorld(ev.clientX, ev.clientY)
      const l = toLocal(ev.clientX, ev.clientY)
      const b = boardAt(w) ?? selB
      if (!b || inRulers(ev.clientX, ev.clientY)) {
        setViz({ draft: { axis, s: axis === 'v' ? l.x : l.y, dead: true }, tip: { sx: l.x, sy: l.y, text: 'Drop on a page' } })
        return
      }
      const g = placeGuide(b, axis, w, ev)
      const units = V().units
      const dpi = materialOf(project, leafMap.get(b.leafId)!).print.dpi
      setViz({
        draft: { axis, s: guideScreen(b, axis, g.mm) },
        tip: { sx: l.x, sy: l.y, text: `${faceLabel(project, b.leafId, b.side)} ${axis === 'v' ? 'X' : 'Y'} ${fmtUnit(g.mm, units, dpi)}${g.label ? '  ' + g.label : ''}` }
      })
    }, (ev) => {
      if (inRulers(ev.clientX, ev.clientY)) return
      const w = toWorld(ev.clientX, ev.clientY)
      const b = boardAt(w) ?? selB
      if (!b) return S().set('hint', 'Guides belong to a page: drop them onto one')
      const g = placeGuide(b, axis, w, ev)
      C.addGuide(b.leafId, b.side, axis, g.mm)
      S().select({ leafId: b.leafId, side: b.side })
    })
  }

  const guideDown = (e: React.PointerEvent, b: Placed, g: Guide) => {
    if (e.button !== 0 || V().lockGuides) return
    if ((V().spaceHand ? 'hand' : V().tool) !== 'select') return
    S().select({ leafId: b.leafId, side: b.side })
    const bl = bleedOf(b.leafId)
    const outside = (w: Pt) => {
      const pad = 12 / viewRef.current.z + bl
      return g.axis === 'v' ? w.x < b.x - pad || w.x > b.x + b.w + pad : w.y < b.y - pad || w.y > b.y + b.h + pad
    }
    gesture(e, (ev, mk) => {
      const w = toWorld(ev.clientX, ev.clientY)
      const l = toLocal(ev.clientX, ev.clientY)
      if (outside(w) || inRulers(ev.clientX, ev.clientY)) {
        setViz({ draft: { axis: g.axis, s: g.axis === 'v' ? l.x : l.y, dead: true }, tip: { sx: l.x, sy: l.y, text: 'Release to delete guide' } })
        return
      }
      const r = placeGuide(b, g.axis, w, ev, g.id)
      C.moveGuide(b.leafId, b.side, g.id, r.mm, mk)
      const dpi = materialOf(project, leafMap.get(b.leafId)!).print.dpi
      setViz({ tip: { sx: l.x, sy: l.y, text: `${g.axis === 'v' ? 'X' : 'Y'} ${fmtUnit(r.mm, V().units, dpi)}${r.label ? '  ' + r.label : ''}` } })
    }, (ev) => {
      const w = toWorld(ev.clientX, ev.clientY)
      if (outside(w) || inRulers(ev.clientX, ev.clientY)) C.deleteGuide(b.leafId, b.side, g.id)
    })
  }

  // ------------------------------------------------------------ measure
  const measurePoints = (): Pt[] => {
    const pts: Pt[] = []
    for (const b of layRef.current.boards) {
      for (const fx of [0, 0.5, 1]) for (const fy of [0, 0.5, 1]) pts.push({ x: b.x + b.w * fx, y: b.y + b.h * fy })
      const leaf = leafMap.get(b.leafId)!
      for (const h of faceHoles(leaf, b.side, project.binding)) pts.push({ x: b.x + h.x, y: b.y + h.y })
      for (const h of faceCuts(leaf, b.side)) pts.push({ x: b.x + h.x, y: b.y + h.y })
      for (const f of faceFolds(leaf, b.side)) pts.push({ x: b.x + f.x, y: b.y }, { x: b.x + f.x, y: b.y + b.h })
    }
    return pts
  }
  const snapPt = (p: Pt, pts: Pt[], ev: PointerEvent | React.PointerEvent) => {
    if (!snapOn(ev)) return p
    let best: Pt | null = null
    let bd = tol() * 1.5
    for (const q of pts) {
      const d = Math.hypot(q.x - p.x, q.y - p.y)
      if (d < bd) {
        bd = d
        best = q
      }
    }
    return best ?? p
  }
  const startMeasure = (e: React.PointerEvent) => {
    const pts = measurePoints()
    const a = snapPt(toWorld(e.clientX, e.clientY), pts, e)
    setMeasure({ a, b: a })
    gesture(e, (ev) => {
      let b = snapPt(toWorld(ev.clientX, ev.clientY), pts, ev)
      if (ev.shiftKey) {
        const ang = Math.round(Math.atan2(b.y - a.y, b.x - a.x) / (Math.PI / 4)) * (Math.PI / 4)
        const d = Math.hypot(b.x - a.x, b.y - a.y)
        b = { x: a.x + Math.cos(ang) * d, y: a.y + Math.sin(ang) * d }
      }
      setMeasure({ a, b })
    }, () => setMeasure((m) => (m && Math.hypot(m.b.x - m.a.x, m.b.y - m.a.y) * viewRef.current.z < 2 ? null : m)))
  }

  // ------------------------------------------------------------ canvas pointer: pan / measure
  const pan = useRef<{ x: number; y: number; vx: number; vy: number } | null>(null)
  const onPointerDown = (e: React.PointerEvent) => {
    const onBoard = (e.target as HTMLElement).closest('.artboard, .pin')
    if (e.button === 0 && tool === 'measure' && !e.altKey) return startMeasure(e)
    if (e.button === 1 || (e.button === 0 && (!onBoard || e.altKey || tool === 'hand'))) {
      e.preventDefault()
      ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
      pan.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y }
      setPanning(true)
      if (!onBoard && e.button === 0) S().set('editingNote', null)
    }
  }
  const onPointerMove = (e: React.PointerEvent) => {
    const p = pan.current
    if (p) setView((v) => ({ ...v, x: p.vx + e.clientX - p.x, y: p.vy + e.clientY - p.y }))
    // cursor readout for rulers + status bar
    const w = toWorld(e.clientX, e.clientY)
    const l = toLocal(e.clientX, e.clientY)
    const b = boardAt(w)
    const leaf = b && leafMap.get(b.leafId)
    useCursor.setState({
      c: {
        wx: w.x, wy: w.y, sx: l.x, sy: l.y,
        face: b && leaf ? { label: faceLabel(project, b.leafId, b.side), x: w.x - b.x, y: w.y - b.y, dpi: materialOf(project, leaf).print.dpi } : null
      }
    })
  }
  const onPointerUp = () => {
    pan.current = null
    setPanning(false)
  }

  const handlers = useRef<Handlers>(null!)
  handlers.current = { boardDown, handleDown, foldDown, guideDown, toFace }
  const ctx = useMemo<Handlers>(
    () => ({
      boardDown: (...a) => handlers.current.boardDown(...a),
      handleDown: (...a) => handlers.current.handleDown(...a),
      foldDown: (...a) => handlers.current.foldDown(...a),
      guideDown: (...a) => handlers.current.guideDown(...a),
      toFace: (...a) => handlers.current.toFace(...a)
    }),
    []
  )

  // ------------------------------------------------------------ render
  const zReal = realZoom(ppi)
  const zText = `${Math.round((view.z / zReal) * 100)}%`
  const inv = 1 / view.z

  // note popover position
  let pop: { note: Note; leaf: Leaf; side: FaceSide; sx: number; sy: number } | null = null
  if (editingNote) {
    for (const b of lay.boards) {
      const l = leafMap.get(b.leafId)!
      const n = l.faces[b.side].notes.find((x) => x.id === editingNote)
      if (n) {
        pop = { note: n, leaf: l, side: b.side, sx: view.x + (b.x + n.x) * view.z + 14, sy: view.y + (b.y + n.y) * view.z - 10 }
        break
      }
    }
  }

  const selBoard = lay.boards.find((b) => b.leafId === sel.leafId && b.side === sel.side) ?? null
  const selDpi = selBoard ? materialOf(project, leafMap.get(selBoard.leafId)!).print.dpi : 300
  const gridMm = [1, 5, 10, 50, 100, 500].find((g) => g * view.z >= 14) ?? 1000
  const R = ov.rulers ? RULER : 0
  const cursor = spaceHand || tool === 'hand' ? (panning ? 'grabbing' : 'grab') : tool === 'measure' || tool === 'note' ? 'crosshair' : undefined

  return (
    <Ctx.Provider value={ctx}>
      <div
        ref={ref}
        className={'canvas2d' + (panning ? ' panning' : '') + (ov.grid ? '' : ' nogrid') + (ov.rulers ? ' rulers' : '') + ` tool-${tool}`}
        style={{ backgroundSize: `${gridMm * view.z}px ${gridMm * view.z}px`, backgroundPosition: `${view.x}px ${view.y}px`, cursor }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={() => useCursor.setState({ c: null })}
        onContextMenu={(e) => showMenu(e, canvasItems(), 'Canvas')}
        onMouseMove={(e) => {
          if (!(e.target as HTMLElement).closest('.artboard')) S().set('hint', 'Drag: pan · Wheel: zoom · F: frame all · Right-click: menu')
        }}
      >
        <div className="world" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.z})`, ['--inv' as string]: inv }}>
          {mode === 'spreads' && ov.spine && lay.spines.map((s, i) => <SpineMark key={i} s={s} binding={project.binding} inv={inv} />)}
          {lay.boards.map((b) => {
            const l = leafMap.get(b.leafId)!
            const k = faceKey(b.leafId, b.side)
            const selected = sel.leafId === l.id && sel.side === b.side
            return (
              <Artboard
                key={k}
                b={b}
                leaf={l}
                mat={materialOf(project, l)}
                binding={project.binding}
                label={faceLabel(project, l.id, b.side)}
                page={pageNumber(project, l.id, b.side)}
                selected={selected}
                leafSelected={sel.leafId === l.id}
                editingNote={editingNote}
                zoom={view.z}
                handles={selected && tool === 'select' && !viz.ghost}
                ghost={viz.ghost?.key === k ? viz.ghost : undefined}
              />
            )
          })}
          {discRow.map(({ d, x, y }) => (
            <DiscBoard key={d.id} disc={d} x={x} y={y} zoom={view.z} selected={sel.discId === d.id} label={discLabel(project, d.id)} />
          ))}
          {pocketRow.map(({ leaf, k, x, y, bl }) => (
            <PocketBoard key={k.id} leafId={leaf.id} leafName={leaf.name} pocketId={k.id} x={x} y={y} bl={bl} zoom={view.z} selected={sel.pocketId === k.id} label={pocketLabel(project, k.id)} />
          ))}
          {viz.insert && <div className="insert-mark" style={{ left: viz.insert.x, top: viz.insert.y - 4 * inv, height: viz.insert.h + 8 * inv }} />}
          {(viz.snaps?.length || measure) && (
            <svg className="world-svg">
              {viz.snaps?.map((s, i) =>
                s.axis === 'x' ? (
                  <line key={i} x1={s.at} x2={s.at} y1={s.from - 6} y2={s.to + 6} stroke="#ff2bd6" strokeWidth={inv} />
                ) : (
                  <line key={i} y1={s.at} y2={s.at} x1={s.from - 6} x2={s.to + 6} stroke="#ff2bd6" strokeWidth={inv} />
                )
              )}
              {measure && <MeasureLine m={measure} inv={inv} />}
            </svg>
          )}
        </div>
        {measure && <MeasureLabel m={measure} view={view} dpi={selDpi} />}
        {viz.draft && (
          <div
            className={'guide-draft ' + viz.draft.axis + (viz.draft.dead ? ' dead' : '')}
            style={viz.draft.axis === 'v' ? { left: viz.draft.s } : { top: viz.draft.s }}
          />
        )}
        {viz.tip && (
          <div className="drag-tip mono" style={{ left: viz.tip.sx + 14, top: viz.tip.sy + 16 }}>
            {viz.tip.text}
          </div>
        )}
        {pop && <NotePopover {...pop} />}
        {ov.rulers && (
          <Rulers
            view={view}
            origin={selBoard ? { x: selBoard.x, y: selBoard.y } : { x: 0, y: 0 }}
            span={selBoard ? { x0: selBoard.x, x1: selBoard.x + selBoard.w, y0: selBoard.y, y1: selBoard.y + selBoard.h } : null}
            dpi={selDpi}
            width={size.w}
            height={size.h}
            onGuide={startGuideFromRuler}
          />
        )}
        <Toolbar top={30 + R} />
        <OverlayButton />
        <div className="hud br" onPointerDown={(e) => e.stopPropagation()}>
          <div className="hud-box">
            <button className="btn ghost" title={`Zoom out (${MOD} −)`} onClick={() => zoomBy(1 / 1.25)}>−</button>
            <button
              className="btn ghost mono"
              style={{ minWidth: 46 }}
              title="Zoom presets"
              onClick={(e) =>
                showMenu(e, [
                  ...[0.25, 0.5, 1, 2, 4].map((k) => ({ label: `${k * 100}%${k === 1 ? '  real size' : ''}`, shortcut: k === 1 ? `${MOD} 1` : undefined, action: () => zoomBy(1, zReal * k) })),
                  { sep: true as const },
                  { label: 'Frame All', shortcut: `F · ${MOD} 0`, action: () => frame() },
                  { label: 'Frame Selection', shortcut: 'Shift F', action: frameSelection }
                ], 'Zoom')
              }
            >
              {zText}
            </button>
            <button className="btn ghost" title={`Zoom in (${MOD} +)`} onClick={() => zoomBy(1.25)}>+</button>
            <button className="btn ghost" title={`Real size (${MOD} 1). Uses Screen PPI ${ppi} from Overlays`} onClick={() => zoomBy(1, zReal)}>1:1</button>
            <button className="btn ghost" title="Frame selection (Shift F)" onClick={frameSelection}>Sel</button>
            <button className="btn ghost" title="Frame all (F)" onClick={() => frame()}>Fit</button>
          </div>
        </div>
      </div>
    </Ctx.Provider>
  )
}

// ---------------------------------------------------------------- helpers

interface Cand {
  v: number
  label: string
}
const roundTo = (v: number, step: number) => Math.round(v / step) * step
function snapVal(v: number, cands: Cand[], tol: number): Cand | null {
  let best: Cand | null = null
  let bd = tol
  for (const c of cands) {
    const d = Math.abs(c.v - v)
    if (d < bd) {
      bd = d
      best = c
    }
  }
  return best && { v: Math.round(best.v * 100) / 100, label: best.label }
}
/** Smallest correction that aligns any of `mine` with any of `theirs`. */
function snapEdges(mine: number[], theirs: number[], tol: number) {
  let best: { d: number; at: number } | null = null
  for (const m of mine)
    for (const t of theirs) {
      const d = t - m
      if (Math.abs(d) < tol && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, at: t }
    }
  return best
}
function nearest(bs: Placed[], p: Pt) {
  let best: Placed | null = null
  let bd = Infinity
  for (const b of bs) {
    const dx = Math.max(b.x - p.x, 0, p.x - (b.x + b.w))
    const dy = Math.max(b.y - p.y, 0, p.y - (b.y + b.h))
    const d = Math.hypot(dx, dy)
    if (d < bd) {
      bd = d
      best = b
    }
  }
  return bd < 60 ? best : null
}
function zoomAt(v: View, k: number, mx: number, my: number): View {
  const z = Math.min(60, Math.max(0.1, v.z * k))
  const f = z / v.z
  return { z, x: mx - (mx - v.x) * f, y: my - (my - v.y) * f }
}

function MeasureLine({ m, inv }: { m: { a: Pt; b: Pt }; inv: number }) {
  const { a, b } = m
  const ang = Math.atan2(b.y - a.y, b.x - a.x) + Math.PI / 2
  const t = 5 * inv
  const tick = (p: Pt) => <line x1={p.x - Math.cos(ang) * t} y1={p.y - Math.sin(ang) * t} x2={p.x + Math.cos(ang) * t} y2={p.y + Math.sin(ang) * t} />
  return (
    <g stroke="#111" strokeWidth={inv * 1.2}>
      <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="#fff" strokeWidth={inv * 3} />
      <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} />
      {tick(a)}
      {tick(b)}
    </g>
  )
}
function MeasureLabel({ m, view, dpi }: { m: { a: Pt; b: Pt }; view: View; dpi: number }) {
  const units = useView((s) => s.units)
  const dx = m.b.x - m.a.x
  const dy = m.b.y - m.a.y
  const d = Math.hypot(dx, dy)
  if (d * view.z < 2) return null
  const ang = (-Math.atan2(dy, dx) * 180) / Math.PI
  const sx = view.x + ((m.a.x + m.b.x) / 2) * view.z
  const sy = view.y + ((m.a.y + m.b.y) / 2) * view.z
  return (
    <div className="measure-label mono" style={{ left: sx + 10, top: sy + 10 }}>
      <b>{fmtUnit(d, units, dpi)}</b>
      <span className="muted">
        {' '}Δ {fmtUnit(Math.abs(dx), units, dpi)} × {fmtUnit(Math.abs(dy), units, dpi)} · {fmt(ang, 1)}°
      </span>
    </div>
  )
}

function SpineMark({ s, binding, inv }: { s: { x: number; cy: number; top: number; bottom: number }; binding: RingBinding; inv: number }) {
  const reach = SPINE_GAP / 2 + binding.holeEdgeMm
  return (
    <svg className="spine-mark" style={{ left: s.x - reach, top: s.top, width: reach * 2, height: s.bottom - s.top, position: 'absolute', overflow: 'visible' }} viewBox={`${-reach} ${s.top} ${reach * 2} ${s.bottom - s.top}`}>
      <line x1={0} x2={0} y1={s.top} y2={s.bottom} stroke="rgba(0,0,0,0.35)" strokeWidth={inv} strokeDasharray={`${3 * inv} ${3 * inv}`} />
      {binding.positionsMm.map((p, i) => (
        <line key={i} x1={-reach} x2={reach} y1={s.cy + p} y2={s.cy + p} stroke="#2a2a2a" strokeWidth={binding.wireMm} strokeLinecap="round" opacity={0.85} />
      ))}
    </svg>
  )
}

const Artboard = memo(function Artboard(props: {
  b: Placed
  leaf: Leaf
  mat: Material
  binding: RingBinding
  label: string
  page: number
  selected: boolean
  leafSelected: boolean
  editingNote: string | null
  zoom: number
  handles: boolean
  ghost?: { dx: number; dy: number }
}) {
  const { b, leaf, mat, binding, selected, leafSelected } = props
  const h = useContext(Ctx)
  const side = b.side
  const face = leaf.faces[side]
  const key = faceKey(leaf.id, side)
  const rt = useStore((s) => s.runtime[key])
  const dir = useStore((s) => s.dir)!
  const ov = useShown()
  const lockGuides = useView((s) => s.lockGuides)
  const bl = mat.print.bleedMm
  const W = b.w
  const H = b.h
  const holes = faceHoles(leaf, side, binding)
  const cuts = faceCuts(leaf, side)
  const folds = faceFolds(leaf, side)
  const url = rt && rt.rev > 0 ? previewUrl(dir, key, rt.rev) : null
  const cutSrc = cutUrl(dir, key, rt)
  const project = useStore((s) => s.project)!
  // discs held by this leaf: dashed on the face they lie on, dotted on the other side (mirrored)
  const discs = (project.discs ?? []).flatMap((d) => {
    const on = d.holder.leafId === leaf.id ? discOnFace(project, d) : null
    if (!on) return []
    const mine = on.side === side
    return [{ id: d.id, name: d.name, side: on.side, mine, x: mine ? on.x : W - on.x, y: on.y, r: on.r, hole: d.holeMm / 2 }]
  })
  // die line (tabs / SVG outline), SVG windows and pockets, as seen on this face
  const outline = hasCustomOutline(leaf) ? facePts(leaf, side, leafOutline(leaf)) : null
  const shapes = leafShapes(leaf).map((sh) => ({ ...sh, d: sh.contours.map((c) => ptsPath(facePts(leaf, side, c))).join('') }))
  const pockets = (leaf.pockets ?? []).map((k) => {
    const r = pocketRect(leaf, k)
    const x = side === 'front' ? r.x : W - r.x - r.w
    const lr = (e: 'fore' | 'binding') => ((e === 'fore') === (side === 'front') ? 'r' : 'l')
    return { k, x, y: r.y, w: r.w, h: r.h, mine: k.side === side, open: k.open === 'top' ? 't' : k.open === 'bottom' ? 'b' : lr(k.open) }
  })
  const diecutSrc = finishUrl(dir, key, rt, 'diecut')
  const status = C.STATUSES.find((s) => s.id === face.status)!
  const sf = mat.print.safeMm
  const inv = 1 / props.zoom
  const band = binding.holeEdgeMm + binding.holeDiameterMm / 2 + 3
  const bandX = side === 'front' ? 0 : W - band
  const outerX = side === 'front' ? W : 0

  return (
    <div
      className={'artboard' + (selected ? ' sel' : '') + (side === 'back' ? ' back' : '') + (props.ghost ? ' ghost' : '')}
      style={{
        left: b.x - bl,
        top: b.y - bl,
        width: W + 2 * bl,
        height: H + 2 * bl,
        transform: props.ghost ? `translate(${props.ghost.dx}px, ${props.ghost.dy}px)` : undefined
      }}
      onPointerDown={(e) => h.boardDown(e, b)}
      onDoubleClick={() => void C.openFace(leaf.id, side)}
      onContextMenu={(e) => {
        S().select({ leafId: leaf.id, side })
        const pt = h.toFace(b, e.clientX, e.clientY)
        showMenu(e, faceItems(leaf.id, side, pt), `${props.label} · ${leaf.name} · ${side}`)
      }}
      onMouseMove={() => S().set('hint', `${props.label} ${leaf.name} · ${side} — Drag: move · Edges: resize · Double-click: open in editor · ${MOD}+click: note`)}
    >
      {ov.labels && (
        <div className="ab-label" title={`p${props.page} · ${mat.name} · ${fmt(W)}×${fmt(H)}mm · ${status.label}`}>
          <StatusIcon s={face.status} size={11 * inv} />
          <span className="mono">{props.label}</span>
          <span className="ab-name">{leaf.name}</span>
          {(W + 2 * bl) * props.zoom > 260 && (
            <span className="muted">
              p{props.page} · {mat.name}
            </span>
          )}
        </div>
      )}
      <div
        className="paper"
        style={{
          inset: 0,
          background: hexA(mat.color, Math.max(mat.opacity, 0.25)),
          clipPath: ov.bleed ? undefined : `inset(${bl}px)`
        }}
      >
        {url && ov.artwork && <img src={url} draggable={false} alt="" />}
        {cutSrc && ov.holes && (
          <div
            title="#cut layer: cut through the leaf"
            style={{ position: 'absolute', inset: 0, background: 'rgba(70,70,70,0.6)', WebkitMaskImage: `url("${cutSrc}")`, WebkitMaskSize: '100% 100%', maskImage: `url("${cutSrc}")`, maskSize: '100% 100%' }}
          />
        )}
        {diecutSrc && ov.holes && (
          <div
            title="#diecut layer: kiss-cut lines"
            style={{ position: 'absolute', inset: 0, background: 'rgba(20,20,20,0.85)', WebkitMaskImage: `url("${diecutSrc}")`, WebkitMaskSize: '100% 100%', maskImage: `url("${diecutSrc}")`, maskSize: '100% 100%' }}
          />
        )}
        {(!url || !ov.artwork) && ov.labels && (
          <div className="ab-empty">
            <div style={{ opacity: 0.6 }}><StatusIcon s={face.status} size={22 * inv} /></div>
            {H * props.zoom > 130 && <div>{!ov.artwork && url ? 'Artwork hidden' : face.psd ? (rt?.busy ? 'Reading…' : 'No preview yet') : 'Double-click to create PSD'}</div>}
          </div>
        )}
        {rt?.busy && <div className="busy">reading</div>}
      </div>
      <svg style={{ left: 0, top: 0, width: W + 2 * bl, height: H + 2 * bl }} viewBox={`${-bl} ${-bl} ${W + 2 * bl} ${H + 2 * bl}`}>
        {ov.bleed && bl > 0 && (
          <path d={`M${-bl} ${-bl}H${W + bl}V${H + bl}H${-bl}Z M0 0V${H}H${W}V0Z`} fillRule="evenodd" fill="rgba(143,143,143,0.62)" />
        )}
        {outline && (
          // cut away outside the die line, then draw the line itself
          <path d={`M${-bl} ${-bl}H${W + bl}V${H + bl}H${-bl}Z ${ptsPath(outline)}`} fillRule="evenodd" fill={ov.bleed ? 'rgba(143,143,143,0.8)' : '#8f8f8f'} />
        )}
        {ov.trim && !outline && <rect x={0} y={0} width={W} height={H} fill="none" stroke="rgba(0,0,0,0.55)" strokeWidth={inv} />}
        {ov.trim && outline && <path d={ptsPath(outline)} fill="none" stroke="rgba(0,0,0,0.75)" strokeWidth={inv * 1.2} />}
        {ov.holes &&
          shapes.map((sh) => (
            <g key={sh.id}>
              <title>{`Die-cut ${sh.label ?? ''}${sh.outside ? ' · runs off the leaf' : ''}`}</title>
              <path d={sh.d} fill={sh.outside ? 'none' : 'rgba(70,70,70,0.55)'} fillRule="evenodd" stroke="#111" strokeWidth={inv * 1.2} strokeDasharray={`${5 * inv} ${3 * inv}`} />
            </g>
          ))}
        {ov.holes &&
          pockets.map((pk) => {
            const g = pk.k.glueMm
            const { x, y, w, h } = pk
            const edge = pk.open === 't' ? [x, y, x + w, y] : pk.open === 'b' ? [x, y + h, x + w, y + h] : pk.open === 'l' ? [x, y, x, y + h] : [x + w, y, x + w, y + h]
            return (
              <g key={pk.k.id} opacity={pk.mine ? 1 : 0.45}>
                <title>{`${pk.k.name}: pocket on the ${pk.k.side}, open at the ${pk.k.open} edge${pk.mine ? '' : ' (other side)'}`}</title>
                {pk.mine && (
                  <path
                    d={`M${x} ${y}h${w}v${h}h${-w}Z M${x + (pk.open === 'l' ? 0 : g)} ${y + (pk.open === 't' ? 0 : g)}H${x + w - (pk.open === 'r' ? 0 : g)}V${y + h - (pk.open === 'b' ? 0 : g)}H${x + (pk.open === 'l' ? 0 : g)}Z`}
                    fillRule="evenodd"
                    fill="rgba(0,0,0,0.12)"
                  />
                )}
                <rect x={x} y={y} width={w} height={h} fill="none" stroke="#111" strokeWidth={inv} strokeDasharray={pk.mine ? `${7 * inv} ${2 * inv}` : `${1.5 * inv} ${2.5 * inv}`} />
                {pk.mine && <line x1={edge[0]} y1={edge[1]} x2={edge[2]} y2={edge[3]} stroke="#fff" strokeWidth={inv * 2.5} />}
              </g>
            )
          })}
        {ov.safe && sf > 0 && (
          <rect x={sf} y={sf} width={W - 2 * sf} height={H - 2 * sf} fill="none" stroke="rgba(0,0,0,0.3)" strokeWidth={inv} strokeDasharray={`${4 * inv} ${3 * inv}`} />
        )}
        {ov.ring && leaf.punched && <rect x={bandX} y={0} width={band} height={H} fill="rgba(0,0,0,0.05)" />}
        {ov.holes &&
          leaf.punched &&
          holes.map((h, i) => (
            <circle key={i} cx={h.x} cy={h.y} r={h.r} fill={h.outside ? 'none' : '#8f8f8f'} stroke={h.outside ? '#000' : 'rgba(0,0,0,0.6)'} strokeWidth={inv * (h.outside ? 1.5 : 1)} strokeDasharray={h.outside ? `${2 * inv} ${2 * inv}` : undefined} />
          ))}
        {ov.holes &&
          cuts.map((h) => (
            <g key={h.id}>
              <title>{`Cut-out ${h.label ? h.label + ' · ' : ''}Ø${fmt(h.diameter)}mm${h.outside ? ' · outside the leaf' : ''}`}</title>
              <circle cx={h.x} cy={h.y} r={h.r} fill={h.outside ? 'none' : 'rgba(70,70,70,0.55)'} stroke="#111" strokeWidth={inv * 1.2} strokeDasharray={`${5 * inv} ${3 * inv}`} />
              <path d={`M${h.x - h.r * 0.25} ${h.y}H${h.x + h.r * 0.25}M${h.x} ${h.y - h.r * 0.25}V${h.y + h.r * 0.25}`} stroke="rgba(255,255,255,0.8)" strokeWidth={inv} />
            </g>
          ))}
        {ov.holes &&
          discs.map((d) => (
            <g key={d.id}>
              <title>{`${d.name}: lies on the ${d.side} of this leaf`}</title>
              <circle cx={d.x} cy={d.y} r={d.r} fill="none" stroke="#111" strokeWidth={inv} strokeDasharray={d.mine ? `${7 * inv} ${3 * inv}` : `${1.5 * inv} ${2.5 * inv}`} />
              <circle cx={d.x} cy={d.y} r={d.hole} fill="none" stroke="#111" strokeWidth={inv} strokeDasharray={`${1.5 * inv} ${2.5 * inv}`} />
            </g>
          ))}
        {ov.folds &&
          folds.map((f, i) => (
            <line key={i} x1={f.x} x2={f.x} y1={-bl} y2={H + bl} stroke="#111" strokeWidth={inv * 1.2} strokeDasharray={f.kind === 'valley' ? `${6 * inv} ${4 * inv}` : `${8 * inv} ${3 * inv} ${2 * inv} ${3 * inv}`} />
          ))}
        {(selected || leafSelected) && (
          <rect x={-bl} y={-bl} width={W + 2 * bl} height={H + 2 * bl} fill="none" stroke={selected ? '#fff' : 'rgba(255,255,255,0.55)'} strokeWidth={inv * (selected ? 2 : 1)} />
        )}
      </svg>
      {ov.guides &&
        (face.guides ?? []).map((g) => (
          <div
            key={g.id}
            className={'guide ' + g.axis + (lockGuides ? ' locked' : '')}
            style={g.axis === 'v' ? { left: bl + g.mm, top: 0, height: H + 2 * bl } : { top: bl + g.mm, left: 0, width: W + 2 * bl }}
            onPointerDown={(e) => h.guideDown(e, b, g)}
            onContextMenu={(e) => showMenu(e, guideItems(leaf.id, side, g.id), `Guide · ${g.axis === 'v' ? 'X' : 'Y'} ${fmt(g.mm)}mm`)}
            title={`${g.axis === 'v' ? 'X' : 'Y'} ${fmt(g.mm)}mm. Drag off the page to delete`}
          />
        ))}
      {ov.notes &&
        face.notes.map((n, i) => <NotePin key={n.id} n={n} i={i} leafId={leaf.id} side={side} bl={bl} on={props.editingNote === n.id} zoom={props.zoom} />)}
      {props.handles && (
        <>
          {ov.folds &&
            folds.map((f, i) => (
              <div key={i} className="fold-handle" style={{ left: bl + f.x, top: bl, height: H }} title="Drag to move this fold" onPointerDown={(e) => h.foldDown(e, b, i)} />
            ))}
          <div className="edge-handle v" style={{ left: bl + outerX, top: bl, height: H }} onPointerDown={(e) => h.handleDown(e, b, 'o')} title="Drag to resize width. Binding edge stays on the rings" />
          <div className="edge-handle h" style={{ left: bl, top: bl, width: W }} onPointerDown={(e) => h.handleDown(e, b, 't')} title="Drag to resize height · Alt: from centre" />
          <div className="edge-handle h" style={{ left: bl, top: bl + H, width: W }} onPointerDown={(e) => h.handleDown(e, b, 'b')} title="Drag to resize height · Alt: from centre" />
          <div className={'corner-handle ' + (side === 'front' ? 'ne' : 'nw')} style={{ left: bl + outerX, top: bl }} onPointerDown={(e) => h.handleDown(e, b, 'ot')} />
          <div className={'corner-handle ' + (side === 'front' ? 'se' : 'sw')} style={{ left: bl + outerX, top: bl + H }} onPointerDown={(e) => h.handleDown(e, b, 'ob')} />
          <div className="bind-mark" style={{ left: bl + (side === 'front' ? 0 : W), top: bl, height: H }} title="Binding edge (fixed to the rings)" />
        </>
      )}
    </div>
  )
})

function NotePin(props: { n: Note; i: number; leafId: string; side: FaceSide; bl: number; on: boolean; zoom: number }) {
  const { n } = props
  const drag = useRef<{ x: number; y: number; nx: number; ny: number; moved: boolean; key: string } | null>(null)
  return (
    <div
      className={'pin' + (n.resolved ? ' resolved' : '') + (props.on ? ' on' : '')}
      style={{ left: props.bl + n.x, top: props.bl + n.y }}
      title={n.text || '(empty note)'}
      onPointerDown={(e) => {
        if (e.button !== 0) return
        e.stopPropagation()
        ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
        drag.current = { x: e.clientX, y: e.clientY, nx: n.x, ny: n.y, moved: false, key: `drag-pin-${n.id}-${Date.now()}` }
      }}
      onPointerMove={(e) => {
        const d = drag.current
        if (!d) return
        const dx = (e.clientX - d.x) / props.zoom
        const dy = (e.clientY - d.y) / props.zoom
        if (Math.abs(dx) + Math.abs(dy) > 1) d.moved = true
        if (d.moved) C.updateNote(props.leafId, props.side, n.id, { x: Math.round((d.nx + dx) * 10) / 10, y: Math.round((d.ny + dy) * 10) / 10 }, d.key)
      }}
      onPointerUp={() => {
        const d = drag.current
        drag.current = null
        if (d && !d.moved) {
          S().select({ leafId: props.leafId, side: props.side })
          S().set('editingNote', props.on ? null : n.id)
        }
      }}
      onContextMenu={(e) =>
        showMenu(e, [
          { label: 'Edit', action: () => S().set('editingNote', n.id) },
          { label: n.resolved ? 'Reopen' : 'Resolve', action: () => C.updateNote(props.leafId, props.side, n.id, { resolved: !n.resolved }) },
          { sep: true },
          { label: 'Delete Note', action: () => C.deleteNote(props.leafId, props.side, n.id) }
        ], 'Note')
      }
    >
      {n.resolved ? '✓' : props.i + 1}
    </div>
  )
}

function NotePopover(props: { note: Note; leaf: Leaf; side: FaceSide; sx: number; sy: number }) {
  const { note, leaf, side } = props
  const [text, setText] = useState(note.text)
  useEffect(() => setText(note.text), [note.id]) // eslint-disable-line react-hooks/exhaustive-deps
  const save = () => text !== note.text && C.updateNote(leaf.id, side, note.id, { text })
  return (
    <div className="note-pop" style={{ left: props.sx, top: props.sy }} onPointerDown={(e) => e.stopPropagation()} onContextMenu={(e) => e.stopPropagation()}>
      <div className="row">
        <span className="caps muted">Note</span>
        <span className="spacer" />
        <span className="muted" style={{ fontSize: 10 }}>
          {note.author} · {new Date(note.createdAt).toLocaleDateString()}
        </span>
      </div>
      <textarea
        className="field"
        autoFocus
        rows={4}
        value={text}
        placeholder="Idea, feedback, print note…"
        onChange={(e) => setText(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) {
            save()
            S().set('editingNote', null)
          }
        }}
      />
      <div className="row">
        <button className="btn" onClick={() => C.updateNote(leaf.id, side, note.id, { resolved: !note.resolved, text })}>
          {note.resolved ? 'Reopen' : 'Resolve'}
        </button>
        <button className="btn ghost" onClick={() => { C.deleteNote(leaf.id, side, note.id); S().set('editingNote', null) }}>
          Delete
        </button>
        <span className="spacer" />
        <button className="btn primary" onClick={() => { save(); S().set('editingNote', null) }}>
          Done
        </button>
      </div>
    </div>
  )
}

function hexA(hex: string, a: number) {
  const n = parseInt(hex.slice(1), 16)
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`
}

/** A disc label artboard: the print ring, hub and hole over the label preview. */
const DiscBoard = memo(function DiscBoard(props: { disc: Disc; x: number; y: number; zoom: number; selected: boolean; label: string }) {
  const { disc: d, x, y, zoom } = props
  const key = faceKey(d.id, 'front')
  const rt = useStore((s) => s.runtime[key])
  const dir = useStore((s) => s.dir)!
  const ov = useShown()
  const url = rt && rt.rev > 0 ? previewUrl(dir, key, rt.rev) : null
  const b = DISC_PRINT.bleedMm
  const S0 = d.diameterMm + 2 * b
  const c = S0 / 2
  const R = d.diameterMm / 2
  const inv = 1 / zoom
  const metal = DISC_METAL[d.finish] ?? DISC_METAL.silver
  const status = C.STATUSES.find((s) => s.id === d.face.status)!
  // print ring as an even-odd path, used to clip the art like the plant will
  const ring = (r0: number, r1: number) => `M${c + r1} ${c}A${r1} ${r1} 0 1 0 ${c - r1} ${c}A${r1} ${r1} 0 1 0 ${c + r1} ${c}ZM${c + r0} ${c}A${r0} ${r0} 0 1 1 ${c - r0} ${c}A${r0} ${r0} 0 1 1 ${c + r0} ${c}Z`
  const clipId = `disc-clip-${d.id}`
  return (
    <div
      className={'artboard disc' + (props.selected ? ' sel' : '')}
      style={{ left: x, top: y, width: S0, height: S0 }}
      onPointerDown={(e) => {
        if (e.button !== 0) return
        e.stopPropagation()
        S().select({ discId: d.id })
      }}
      onDoubleClick={() => void C.openFace(d.id, 'front')}
      onContextMenu={(e) => {
        e.stopPropagation()
        S().select({ discId: d.id })
        showMenu(e, discItems(d.id), `${props.label} · ${d.name}`)
      }}
      onMouseMove={() => S().set('hint', `${props.label} ${d.name} · Ø${fmt(d.diameterMm)} · print ${fmt(d.printInnerMm)}–${fmt(d.printOuterMm)}mm — Double-click: open label in editor · Right-click: menu`)}
    >
      {ov.labels && (
        <div className="ab-label" title={`${d.name} · ${status.label}`}>
          <StatusIcon s={d.face.status} size={11 * inv} />
          <span className="mono">{props.label}</span>
          <span className="ab-name">{d.name}</span>
        </div>
      )}
      <svg style={{ left: 0, top: 0, width: S0, height: S0, overflow: 'visible' }} viewBox={`0 0 ${S0} ${S0}`}>
        <defs>
          <clipPath id={clipId}>
            <path d={ring(d.printInnerMm / 2, d.printOuterMm / 2)} clipRule="evenodd" />
          </clipPath>
        </defs>
        {/* metal, clear hub, then the label */}
        <path d={ring(d.hubMm / 2, R)} fill={metal} fillRule="evenodd" />
        <path d={ring(d.holeMm / 2, d.hubMm / 2)} fill="rgba(235,240,242,0.55)" fillRule="evenodd" />
        <g clipPath={`url(#${clipId})`}>
          {d.whiteBase && <rect x={0} y={0} width={S0} height={S0} fill="#fff" />}
          {url && ov.artwork && <image href={url} x={0} y={0} width={S0} height={S0} preserveAspectRatio="none" />}
        </g>
        <circle cx={c} cy={c} r={R} fill="none" stroke="rgba(0,0,0,0.6)" strokeWidth={inv} />
        {(ov.safe || ov.trim) && (
          <>
            <circle cx={c} cy={c} r={d.printOuterMm / 2} fill="none" stroke="rgba(0,0,0,0.35)" strokeWidth={inv} strokeDasharray={`${4 * inv} ${3 * inv}`} />
            <circle cx={c} cy={c} r={d.printInnerMm / 2} fill="none" stroke="rgba(0,0,0,0.35)" strokeWidth={inv} strokeDasharray={`${4 * inv} ${3 * inv}`} />
          </>
        )}
        <circle cx={c} cy={c} r={d.holeMm / 2} fill="#8f8f8f" stroke="rgba(0,0,0,0.6)" strokeWidth={inv} />
        {props.selected && <circle cx={c} cy={c} r={R + 3 * inv} fill="none" stroke="#111" strokeWidth={2 * inv} />}
        {!url && ov.labels && (
          <text x={c} y={c - R * 0.55} textAnchor="middle" fontSize={4} fill="rgba(0,0,0,0.45)">
            {d.face.psd ? (rt?.busy ? 'Reading…' : 'No preview yet') : 'Double-click to create label PSD'}
          </text>
        )}
      </svg>
    </div>
  )
})

/** A pocket sheet's outer face: its preview, the glue strips and the opening. */
const PocketBoard = memo(function PocketBoard(props: { leafId: string; leafName: string; pocketId: string; x: number; y: number; bl: number; zoom: number; selected: boolean; label: string }) {
  const { x, y, bl, zoom } = props
  const project = useStore((s) => s.project)!
  const leaf = project.leaves.find((l) => l.id === props.leafId)
  const k = leaf?.pockets?.find((p) => p.id === props.pocketId)
  const key = faceKey(props.pocketId, 'front')
  const rt = useStore((s) => s.runtime[key])
  const dir = useStore((s) => s.dir)!
  const ov = useShown()
  if (!leaf || !k) return null
  const m = project.materials.find((mm) => mm.id === k.materialId) ?? materialOf(project, leaf)
  const url = rt && rt.rev > 0 ? previewUrl(dir, key, rt.rev) : null
  const W = k.widthMm
  const H = k.heightMm
  const inv = 1 / zoom
  const g = k.glueMm
  const lr = (e: 'fore' | 'binding') => ((e === 'fore') === (k.side === 'front') ? 'r' : 'l')
  const open = k.open === 'top' ? 't' : k.open === 'bottom' ? 'b' : lr(k.open)
  const edge = open === 't' ? [0, 0, W, 0] : open === 'b' ? [0, H, W, H] : open === 'l' ? [0, 0, 0, H] : [W, 0, W, H]
  const status = C.STATUSES.find((s) => s.id === k.face.status)!
  const select = () => S().select({ leafId: leaf.id, side: k.side, pocketId: k.id })
  return (
    <div
      className={'artboard' + (props.selected ? ' sel' : '')}
      style={{ left: x, top: y, width: W + 2 * bl, height: H + 2 * bl }}
      onPointerDown={(e) => {
        if (e.button !== 0) return
        e.stopPropagation()
        select()
      }}
      onDoubleClick={() => void C.openFace(k.id, 'front')}
      onContextMenu={(e) => {
        e.stopPropagation()
        select()
        showMenu(e, pocketItems(k.id), `${props.label} · ${k.name}`)
      }}
      onMouseMove={() => S().set('hint', `${props.label} ${k.name} · pocket on ${props.leafName} ${k.side} · ${fmt(W)}×${fmt(H)}mm · open ${k.open} — Double-click: open its art · Right-click: menu`)}
    >
      {ov.labels && (
        <div className="ab-label" title={`${k.name} · ${m.name} · ${status.label}`}>
          <StatusIcon s={k.face.status} size={11 * inv} />
          <span className="mono">{props.label}</span>
          <span className="ab-name">{k.name}</span>
        </div>
      )}
      <div className="paper" style={{ inset: 0, background: hexA(m.color, Math.max(m.opacity, 0.25)), clipPath: ov.bleed ? undefined : `inset(${bl}px)` }}>
        {url && ov.artwork && <img src={url} draggable={false} alt="" />}
      </div>
      <svg style={{ left: 0, top: 0, width: W + 2 * bl, height: H + 2 * bl }} viewBox={`${-bl} ${-bl} ${W + 2 * bl} ${H + 2 * bl}`}>
        {ov.trim && <rect x={0} y={0} width={W} height={H} fill="none" stroke="rgba(0,0,0,0.55)" strokeWidth={inv} />}
        {ov.safe && (
          <path
            d={`M0 0h${W}v${H}h${-W}Z M${open === 'l' ? 0 : g} ${open === 't' ? 0 : g}H${W - (open === 'r' ? 0 : g)}V${H - (open === 'b' ? 0 : g)}H${open === 'l' ? 0 : g}Z`}
            fillRule="evenodd"
            fill="rgba(0,0,0,0.12)"
          />
        )}
        <line x1={edge[0]} y1={edge[1]} x2={edge[2]} y2={edge[3]} stroke="#fff" strokeWidth={inv * 2.5} />
        {!url && ov.labels && (
          <text x={W / 2} y={H / 2} textAnchor="middle" fontSize={4} fill="rgba(0,0,0,0.45)">
            {k.face.psd ? (rt?.busy ? 'Reading…' : 'No preview yet') : 'Double-click to create pocket PSD'}
          </text>
        )}
        {props.selected && <rect x={-bl} y={-bl} width={W + 2 * bl} height={H + 2 * bl} fill="none" stroke="#fff" strokeWidth={2 * inv} />}
      </svg>
    </div>
  )
})
