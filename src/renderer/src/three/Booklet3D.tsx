import { useFrame, type ThreeEvent } from '@react-three/fiber'
import { useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { DISC_THICKNESS_MM, frostOf } from '@shared/defaults'
import type { Disc, FaceSide, Leaf, Material, Pocket, Project, Pt } from '@shared/types'
import {
  clipStrip,
  discsInPocket,
  faceKey,
  faceLabel,
  hasCustomOutline,
  leafCuts,
  leafHoles,
  leafOutline,
  leafShapes,
  materialOf,
  panelWidths,
  pocketInner,
  pocketLabel,
  pocketOfDisc,
  pocketOutDir,
  pocketRect,
  unfoldedWidth
} from '../model/geometry'
import * as C from '../store/commands'
import { cutUrl, finishUrl, previewUrl, S, useStore } from '../store/store'
import { showMenu } from '../ui/ContextMenu'
import { faceItems, leafItems, pocketItems } from '../ui/menus'
import { useCutMaps, useFaceTexture, useImage } from './faceTexture'
import { Disc3D } from './Disc3D'
import { applySurface, useSurfaceMaps } from './surface'
import { panelGeometry } from './leafGeometry'
import { poseAt, ringGeometry, ringTrack, type LeafTrack } from './ringTrack'

const RING_FINISH: Record<string, { color: string; metalness: number; roughness: number }> = {
  silver: { color: '#d9dadc', metalness: 1, roughness: 0.22 },
  black: { color: '#1d1d1f', metalness: 0.7, roughness: 0.35 },
  gold: { color: '#d8b66c', metalness: 1, roughness: 0.25 }
}

export function Booklet3D() {
  const project = useStore((s) => s.project)!
  const flip = useStore((s) => s.flip)
  const b = project.binding
  const { R, cy } = ringGeometry(project)
  const C0 = useMemo(() => new THREE.Vector3(0, cy, 0), [cy])
  // rest poses of every leaf on the ring track (independent of the current spread)
  const track = useMemo(() => ringTrack(project), [project])

  const finish = RING_FINISH[b.finish] ?? RING_FINISH.silver
  // exploded tower spacing: enough to see each sheet and what lies on it
  const gap = Math.max(14, Math.max(...project.leaves.map((l) => l.heightMm), 100) * 0.09)
  // discs that are not in a pocket lie on the table right of the booklet
  const leafIds = new Set(project.leaves.map((l) => l.id))
  const loose = (project.discs ?? []).filter((d) => !d.holder.leafId || !leafIds.has(d.holder.leafId))
  const looseX = Math.max(...project.leaves.map((l) => l.widthMm + l.extraPanels.reduce((s, p) => s + p.widthMm, 0)), 100) + 24 + (loose[0]?.diameterMm ?? 120) / 2
  return (
    <group>
      {project.leaves.map((l, i) => (
        <Leaf3D key={l.id} leaf={l} index={i} project={project} flipped={i < flip} center={C0} R={R} track={track[i]} count={project.leaves.length} gap={gap} />
      ))}
      {loose.map((d, i) => (
        <group key={d.id} position={[looseX + i * (d.diameterMm + 16), DISC_THICKNESS_MM / 2, 0]}>
          <Disc3D disc={d} />
        </group>
      ))}
      {b.positionsMm.map((z, i) => (
        <mesh key={i} position={[0, C0.y, z]} castShadow>
          <torusGeometry args={[R, b.wireMm / 2, 16, 96]} />
          <meshPhysicalMaterial color={finish.color} metalness={finish.metalness} roughness={finish.roughness} clearcoat={0.3} />
        </mesh>
      ))}
    </group>
  )
}

function Leaf3D(props: {
  leaf: Leaf
  index: number
  project: Project
  flipped: boolean
  center: THREE.Vector3
  R: number
  track: LeafTrack
  count: number
  gap: number
}) {
  const { leaf, project, center, R, track } = props
  const mat = materialOf(project, leaf)
  const root = useRef<THREE.Group>(null)
  const t = useRef(props.flipped ? 1 : 0)
  const hinges = useRef<(THREE.Group | null)[]>([])
  const fold = useRef(1) // 1 = folded, 0 = open
  const unfolded = useStore((s) => !!s.unfold[leaf.id])
  const explode = useStore((s) => s.explode)
  const xray = useStore((s) => s.xray)
  const ex = useRef(0)
  const e = project.binding.holeEdgeMm
  const th = Math.max(mat.thicknessMm, 0.05)
  const n = leaf.extraPanels.length
  const held = (project.discs ?? []).filter((d) => d.holder.leafId === leaf.id)

  useFrame((_, dt) => {
    const g = root.current
    if (!g) return
    const k = 1 - Math.exp(-dt * 7)
    t.current += ((props.flipped ? 1 : 0) - t.current) * k
    // the hole rides the ring's wire (angle beta); the leaf leaves it at angle theta
    const { beta, theta } = poseAt(track, t.current)
    // exploded: every leaf flat, front up, in a tower above the rings (first leaf on top)
    ex.current += ((explode ? 1 : 0) - ex.current) * (1 - Math.exp(-dt * 5))
    const x = ex.current
    const towerY = center.y + 2 * R + 6 + (props.count - 1 - props.index) * props.gap
    g.rotation.set(0, 0, theta * (1 - x))
    g.position.set(
      (center.x + R * Math.cos(beta) - e * Math.cos(theta)) * (1 - x) + (center.x + R - e) * x,
      (center.y + R * Math.sin(beta) - e * Math.sin(theta)) * (1 - x) + towerY * x,
      center.z
    )

    fold.current += ((unfolded ? 0 : 1) - fold.current) * (1 - Math.exp(-dt * 5))
    leaf.extraPanels.forEach((p, i) => {
      const h = hinges.current[i]
      if (h) h.rotation.z = (p.fold === 'front' ? 1 : -1) * Math.PI * fold.current
    })
  })

  const onClick = (ev: ThreeEvent<MouseEvent>) => {
    ev.stopPropagation()
    if (ev.delta > 4) return
    const flip = S().flip
    C.flipTo(props.index < flip ? props.index : props.index + 1)
  }
  const onDouble = (ev: ThreeEvent<MouseEvent>) => {
    ev.stopPropagation()
    if (n) C.toggleUnfold(leaf.id)
  }
  const onContext = (ev: ThreeEvent<MouseEvent>, side: FaceSide) => {
    ev.stopPropagation()
    const ne = ev.nativeEvent
    S().select({ leafId: leaf.id, side })
    showMenu(ne, [...faceItems(leaf.id, side).slice(0, 3), { sep: true }, ...leafItems(leaf.id)], `${faceLabel(project, leaf.id, side)} · ${leaf.name} · ${side}`)
  }

  // geometry per panel
  const widths = panelWidths(leaf)
  const W = unfoldedWidth(leaf)
  const H = leaf.heightMm
  const zTop = leaf.offsetYMm - H / 2
  const holes = leafHoles(leaf, project.binding).filter((h) => !h.outside)
  const cuts = leafCuts(leaf).filter((c) => !c.outside)
  const shapes = leafShapes(leaf).filter((x) => !x.outside)
  const outline = hasCustomOutline(leaf) ? leafOutline(leaf) : null
  const bleed = mat.print.bleedMm
  const geos = useMemo(() => {
    let x0 = 0
    return widths.map((w, i) => {
      const panelHoles = [...(i === 0 ? holes : []), ...cuts.filter((c) => c.panel === i).map((c) => ({ x: c.panelX, y: c.y, r: c.r }))]
      const shift = (pts: Pt[]) => pts.map(([x, y]): Pt => [x - x0, y])
      const own = outline ? shift(clipStrip(outline, x0, x0 + w)) : undefined
      const polyHoles = shapes.filter((x) => x.panel === i).flatMap((x) => x.contours.map((c) => shift(clipStrip(c, x0, x0 + w)))).filter((c) => c.length > 2)
      const base = { x0, w, h: H, W, H, bleed, zTop, holes: panelHoles, outline: own, polyHoles }
      x0 += w
      const front = panelGeometry({ ...base, side: 'front', y: th / 2 })
      return {
        front,
        back: panelGeometry({ ...base, side: 'back', y: -th / 2 }),
        edges: new THREE.EdgesGeometry(front, 5)
      }
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [widths.join(','), H, W, bleed, zTop, th, JSON.stringify(holes), JSON.stringify(cuts), JSON.stringify(shapes), JSON.stringify(outline)])
  useEffect(() => () => geos.forEach((g) => (g.front.dispose(), g.back.dispose(), g.edges.dispose())), [geos])

  const front = useFaceImages(leaf.id, 'front')
  const back = useFaceImages(leaf.id, 'back')
  const look = { paper: mat.color, opacity: mat.opacity, frost: frostOf(mat), aspect: (W + 2 * bleed) / (H + 2 * bleed), widthMm: W + 2 * bleed }
  const frontTex = useFaceTexture({ ...look, img: front.img, other: back.img, white: front.fin.white, label: `${faceLabel(project, leaf.id, 'front')}  ${leaf.name} · front` })
  const backTex = useFaceTexture({ ...look, img: back.img, other: front.img, white: back.fin.white, label: `${faceLabel(project, leaf.id, 'back')}  ${leaf.name} · back` })
  const cutMaps = useCutMaps(front.cut, back.cut)
  const sFront = useSurfaceMaps(mat, { ...front.fin, embossBack: back.fin.emboss }, W + 2 * bleed, H + 2 * bleed)
  const sBack = useSurfaceMaps(mat, { ...back.fin, embossBack: front.fin.emboss }, W + 2 * bleed, H + 2 * bleed)
  const mFront = useLeafMaterial(mat, frontTex, cutMaps?.front ?? null, xray, sFront)
  const mBack = useLeafMaterial(mat, backTex, cutMaps?.back ?? null, xray, sBack)
  // what lies on each panel: pockets and discs (x from the binding edge → panel-local)
  const x0s = widths.map((_, i) => widths.slice(0, i).reduce((a, b) => a + b, 0))
  const panelOf = (x: number) => {
    let i = 0
    while (i < widths.length - 1 && x > x0s[i] + widths[i]) i++
    return i
  }
  const pockets = leaf.pockets ?? []

  // recursive panel chain
  const chain = (i: number): React.ReactNode => {
    const g = geos[i]
    if (!g) return null
    const next = leaf.extraPanels[i]
    const s = next ? (next.fold === 'front' ? 1 : -1) * th * (n - i + 0.5) : 0
    return (
      <group>
        <mesh geometry={g.front} material={mFront} castShadow={!xray} receiveShadow onContextMenu={(ev) => onContext(ev, 'front')} />
        <mesh geometry={g.back} material={mBack} castShadow={!xray} receiveShadow onContextMenu={(ev) => onContext(ev, 'back')} />
        {xray && (
          <lineSegments geometry={g.edges}>
            <lineBasicMaterial color="#111" transparent opacity={0.7} depthWrite={false} />
          </lineSegments>
        )}
        {pockets.filter((k) => panelOf(k.xMm) === i).map((k) => (
          <group key={k.id} position={[-x0s[i], 0, 0]}>
            <Pocket3D leaf={leaf} pocket={k} project={project} th={th} xray={xray} />
          </group>
        ))}
        {held.filter((d) => panelOf(d.holder.xMm) === i).map((d) => (
          <group key={d.id} position={[-x0s[i], 0, 0]}>
            <HeldDisc disc={d} leaf={leaf} project={project} th={th} />
          </group>
        ))}
        {next && (
          <group position={[widths[i], s, 0]} ref={(el) => void (hinges.current[i] = el)}>
            <group position={[0, -s, 0]}>{chain(i + 1)}</group>
          </group>
        )}
      </group>
    )
  }

  return (
    <group
      ref={root}
      onClick={onClick}
      onDoubleClick={onDouble}
      onPointerOver={(ev) => {
        ev.stopPropagation()
        document.body.style.cursor = 'pointer'
        S().set('hint', `${leaf.name} · Click: turn · Double-click: unfold · Right-click: menu · Drag: orbit`)
      }}
      onPointerOut={() => (document.body.style.cursor = '')}
    >
      {chain(0)}
    </group>
  )
}

/** A face's preview, its #cut mask and its finish masks, as loaded images. */
function useFaceImages(id: string, side: FaceSide) {
  const key = faceKey(id, side)
  const rt = useStore((s) => s.runtime[key])
  const dir = useStore((s) => s.dir)!
  const img = useImage(rt && rt.rev > 0 ? previewUrl(dir, key, rt.rev) : null)
  const cut = useImage(cutUrl(dir, key, rt))
  const fin = {
    foil: useImage(finishUrl(dir, key, rt, 'foil')),
    spotuv: useImage(finishUrl(dir, key, rt, 'spotuv')),
    emboss: useImage(finishUrl(dir, key, rt, 'emboss')),
    diecut: useImage(finishUrl(dir, key, rt, 'diecut')),
    white: useImage(finishUrl(dir, key, rt, 'white'))
  }
  return { img, cut, fin }
}

const NO_SURFACE = { bump: null, bumpScale: 1, rm: null, coat: null }

function useLeafMaterial(m: Material, map: THREE.Texture, cut: THREE.Texture | null, xray = false, surface: import('./surface').SurfaceMaps = NO_SURFACE) {
  const mat = useMemo(() => new THREE.MeshPhysicalMaterial({ side: THREE.FrontSide }), [])
  useEffect(() => () => mat.dispose(), [mat])
  const translucent = m.opacity < 0.999 || xray
  mat.map = map
  mat.color.set('#ffffff')
  applySurface(mat, m, surface)
  mat.clearcoatRoughness = 0.15
  mat.transparent = translucent
  // x-ray: every sheet at a fraction of its opacity so the layering reads
  mat.opacity = xray ? 0.3 : 1
  // #cut mask: discard the cut-away pixels (and their shadow)
  mat.alphaMap = cut
  mat.alphaTest = cut ? (translucent ? 0.004 : 0.5) : 0
  mat.depthWrite = !translucent
  mat.sheen = m.kind === 'paper' || m.kind === 'board' ? 0.25 : 0
  mat.sheenRoughness = 0.8
  mat.needsUpdate = true
  return mat
}

/** A disc lying on its holder leaf (panel-local frame of the panel it sits on). Inside a pocket it slides out of the opening. */
function HeldDisc({ disc: d, leaf, project, th }: { disc: Disc; leaf: Leaf; project: Project; th: number }) {
  const s = d.holder.side === 'front' ? 1 : -1
  const k = pocketOfDisc(project, d)
  let out: { dir: [number, number]; dist: number } | undefined
  if (k) {
    const [dx, dy] = pocketOutDir(k)
    const r = pocketRect(leaf, k)
    const cy = leaf.heightMm / 2 + d.holder.yMm - leaf.offsetYMm
    const toEdge = dx > 0 ? r.x + r.w - d.holder.xMm : dx < 0 ? d.holder.xMm - r.x : dy > 0 ? r.y + r.h - cy : cy - r.y
    // the disc frame is turned over on the back, which flips its local x
    out = { dir: [dx * s, dy], dist: toEdge + d.diameterMm / 2 + 4 }
  }
  return (
    // the label faces away from the leaf: up on the front, down on the back (turned about the spine axis so it reads right when the leaf is turned)
    <group position={[d.holder.xMm, s * (th / 2 + DISC_THICKNESS_MM / 2 + 0.05), d.holder.yMm]} rotation={[0, 0, s > 0 ? 0 : Math.PI]}>
      <Disc3D disc={d} outDir={s} out={out} />
    </group>
  )
}

/** Pocket outline in pocket-local coords (x from its binding-side edge, y from its top), with a thumb notch on the opening. */
function pocketOutline(k: Pocket): Pt[] {
  const { widthMm: w, heightMm: h } = k
  const r = Math.min(k.notchMm / 2, (k.open === 'top' || k.open === 'bottom' ? w : h) / 2 - 1)
  const rect: Pt[] = [[0, 0], [w, 0], [w, h], [0, h]]
  if (!(r > 0.5)) return rect
  // a half circle into the sheet: c − t·r → c + n·r → c + t·r (t = walking direction, n = inward)
  const notch = (c: Pt, t: Pt, n: Pt): Pt[] => {
    const pts: Pt[] = []
    for (let i = 0; i <= 16; i++) {
      const a = (Math.PI * i) / 16
      pts.push([c[0] - t[0] * r * Math.cos(a) + n[0] * r * Math.sin(a), c[1] - t[1] * r * Math.cos(a) + n[1] * r * Math.sin(a)])
    }
    return pts
  }
  // clockwise (y down): top edge, fore edge, bottom edge, binding edge
  if (k.open === 'top') return [[0, 0], ...notch([w / 2, 0], [1, 0], [0, 1]), [w, 0], [w, h], [0, h]]
  if (k.open === 'fore') return [[0, 0], [w, 0], ...notch([w, h / 2], [0, 1], [-1, 0]), [w, h], [0, h]]
  if (k.open === 'bottom') return [[0, 0], [w, 0], [w, h], ...notch([w / 2, h], [-1, 0], [0, -1]), [0, h]]
  return [[0, 0], [w, 0], [w, h], [0, h], ...notch([0, h / 2], [0, -1], [1, 0])]
}

/** A pocket sheet glued over a face (in the leaf's frame, x from the binding edge, z = y from the spine centre), with its contents. */
function Pocket3D({ leaf, pocket: k, project, th, xray }: { leaf: Leaf; pocket: Pocket; project: Project; th: number; xray: boolean }) {
  const pm = project.materials.find((m) => m.id === k.materialId) ?? materialOf(project, leaf)
  const s = k.side === 'front' ? 1 : -1
  const r = pocketRect(leaf, k)
  const inner = pocketInner(leaf, k)
  const discs = discsInPocket(project, k)
  const itemsT = k.contents.reduce((a, c) => a + c.thicknessMm, 0)
  const gapT = Math.max(discs.length ? DISC_THICKNESS_MM + 0.1 : 0, itemsT) + 0.1
  const pth = Math.max(pm.thicknessMm, 0.05)
  const bleed = pm.print.bleedMm
  const zTop = leaf.offsetYMm - leaf.heightMm / 2 + r.y
  const geo = useMemo(() => {
    const base = { x0: 0, w: r.w, h: r.h, W: r.w, H: r.h, bleed, zTop, holes: [], outline: pocketOutline(k) }
    const outer = panelGeometry({ ...base, side: k.side, y: s * (th / 2 + gapT + pth) })
    const innerG = panelGeometry({ ...base, side: k.side === 'front' ? 'back' : 'front', y: s * (th / 2 + gapT) })
    outer.translate(r.x, 0, 0)
    innerG.translate(r.x, 0, 0)
    return { outer, inner: innerG, edges: new THREE.EdgesGeometry(outer, 5) }
  }, [r.x, r.w, r.h, bleed, zTop, th, gapT, pth, s, k.open, k.notchMm, k.side]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => (geo.outer.dispose(), geo.inner.dispose(), geo.edges.dispose()), [geo])
  const im = useFaceImages(k.id, 'front')
  const label = `${pocketLabel(project, k.id)}  ${k.name}`
  const look = { paper: pm.color, opacity: pm.opacity, frost: frostOf(pm), aspect: (r.w + 2 * bleed) / (r.h + 2 * bleed), widthMm: r.w + 2 * bleed }
  const tex = useFaceTexture({ ...look, img: im.img, other: null, white: im.fin.white, label })
  const backTex = useFaceTexture({ ...look, img: null, other: im.img, label: '' })
  const surf = useSurfaceMaps(pm, { ...im.fin, embossBack: null }, r.w + 2 * bleed, r.h + 2 * bleed)
  const mOuter = useLeafMaterial(pm, tex, null, xray, surf)
  const mInner = useLeafMaterial(pm, backTex, null, xray)
  const selected = useStore((st) => st.selection.pocketId === k.id)
  mOuter.emissive.set(selected ? '#1a1a1a' : '#000000')

  const onContext = (ev: ThreeEvent<MouseEvent>) => {
    ev.stopPropagation()
    S().select({ leafId: leaf.id, side: k.side, pocketId: k.id })
    showMenu(ev.nativeEvent, pocketItems(k.id), label)
  }
  // contents: stacked card-like boxes in the middle of the inner space
  let acc = 0
  return (
    <group>
      <mesh
        geometry={geo.outer}
        material={mOuter}
        castShadow={!xray}
        receiveShadow
        onContextMenu={onContext}
        onClick={(ev) => {
          if (ev.delta > 4 || !ev.altKey) return
          ev.stopPropagation()
          S().select({ leafId: leaf.id, side: k.side, pocketId: k.id })
        }}
      />
      <mesh geometry={geo.inner} material={mInner} receiveShadow />
      {xray && (
        <lineSegments geometry={geo.edges}>
          <lineBasicMaterial color="#111" transparent opacity={0.7} depthWrite={false} />
        </lineSegments>
      )}
      {k.contents.map((c) => {
        const y = s * (th / 2 + acc + c.thicknessMm / 2 + 0.05)
        acc += c.thicknessMm
        return (
          <mesh key={c.id} position={[inner.x + inner.w / 2, y, zTop - r.y + inner.y + inner.h / 2]} castShadow receiveShadow>
            <boxGeometry args={[Math.max(1, c.widthMm), Math.max(0.05, c.thicknessMm), Math.max(1, c.heightMm)]} />
            <meshStandardMaterial color="#f3f1ea" roughness={0.85} transparent={xray} opacity={xray ? 0.35 : 1} />
          </mesh>
        )
      })}
    </group>
  )
}
