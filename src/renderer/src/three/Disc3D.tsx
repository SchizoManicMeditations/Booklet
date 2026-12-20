import { useFrame, type ThreeEvent } from '@react-three/fiber'
import { useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { DISC_METAL, DISC_PRINT, DISC_THICKNESS_MM } from '@shared/defaults'
import type { Disc } from '@shared/types'
import { discLabel, faceKey } from '../model/geometry'
import * as C from '../store/commands'
import { previewUrl, S, useStore } from '../store/store'
import { showMenu } from '../ui/ContextMenu'
import { discItems } from '../ui/menus'
import { useImage } from './faceTexture'
import { discAnisotropyMap } from './surface'

const SEG = 160

/** Flat ring in the XZ plane facing +Y, UVs mapped into a square image of side `span` mm centred on the disc. */
function ringGeo(r0: number, r1: number, span: number, y: number, down = false) {
  const g = new THREE.RingGeometry(r0, r1, SEG, 1)
  g.rotateX(down ? Math.PI / 2 : -Math.PI / 2)
  const pos = g.attributes.position as THREE.BufferAttribute
  const uv = g.attributes.uv as THREE.BufferAttribute
  for (let i = 0; i < pos.count; i++) {
    uv.setXY(i, (pos.getX(i) + span / 2) / span, 1 - (pos.getZ(i) + span / 2) / span)
  }
  g.translate(0, y, 0)
  g.computeVertexNormals()
  return g
}

/** The label: white flood (optional) with the art on top, clipped to the print ring by the mesh itself. */
function useLabelTexture(img: HTMLImageElement | null, whiteBase: boolean, label: string) {
  const tex = useMemo(() => {
    const c = document.createElement('canvas')
    c.width = img ? Math.min(1600, img.naturalWidth) : 512
    c.height = c.width
    const x = c.getContext('2d')!
    if (whiteBase) {
      x.fillStyle = '#ffffff'
      x.fillRect(0, 0, c.width, c.height)
    }
    if (img) x.drawImage(img, 0, 0, c.width, c.height)
    else {
      x.fillStyle = 'rgba(0,0,0,0.3)'
      x.font = `600 ${Math.round(c.width * 0.045)}px "Inter Variable", sans-serif`
      x.textAlign = 'center'
      x.fillText(label, c.width / 2, c.height * 0.16)
    }
    const t = new THREE.CanvasTexture(c)
    t.colorSpace = THREE.SRGBColorSpace
    t.anisotropy = 8
    return t
  }, [img, whiteBase, label])
  useEffect(() => () => tex.dispose(), [tex])
  return tex
}

/**
 * A CD lying label-up in its own frame (centre at the origin, label facing +Y).
 * Double-click slides it out toward the fore edge (+X) and back.
 */
/** `outDir`: which local x points to the fore edge (-1 when the disc's frame is turned over onto a leaf's back). */
export function Disc3D({ disc, outDir = 1, out: path }: { disc: Disc; outDir?: number; out?: { dir: [number, number]; dist: number } }) {
  const p = useStore((s) => s.project)!
  const dir = useStore((s) => s.dir)!
  const key = faceKey(disc.id, 'front')
  const rt = useStore((s) => s.runtime[key])
  const pulled = useStore((s) => !!s.pulled[disc.id])
  const selected = useStore((s) => s.selection.discId === disc.id)
  const img = useImage(rt && rt.rev > 0 ? previewUrl(dir, key, rt.rev) : null)
  const T = DISC_THICKNESS_MM
  const R = disc.diameterMm / 2
  const span = disc.diameterMm + 2 * DISC_PRINT.bleedMm
  const label = `${discLabel(p, disc.id)}  ${disc.name}`
  const labelTex = useLabelTexture(img, disc.whiteBase, label)

  const geo = useMemo(() => {
    const r = (d: number) => Math.max(0.1, d / 2)
    const hole = r(disc.holeMm)
    const hub = Math.max(hole + 0.5, r(disc.hubMm))
    const pin = Math.max(hub, r(disc.printInnerMm))
    const pout = Math.min(R, Math.max(pin + 1, r(disc.printOuterMm)))
    const edge = new THREE.CylinderGeometry(R, R, T, SEG, 1, true)
    const holeEdge = new THREE.CylinderGeometry(hole, hole, T, 64, 1, true)
    return {
      label: ringGeo(pin, pout, span, T / 2 + 0.02),
      metalTop: ringGeo(hub, R, span, T / 2),
      data: ringGeo(hub, R, span, -T / 2, true),
      hub: ringGeo(hole, hub, span, 0),
      edge,
      holeEdge
    }
  }, [disc.holeMm, disc.hubMm, disc.printInnerMm, disc.printOuterMm, R, span, T])
  useEffect(() => () => Object.values(geo).forEach((g) => g.dispose()), [geo])

  const mats = useMemo(() => {
    const metal = DISC_METAL[disc.finish] ?? DISC_METAL.silver
    return {
      label: new THREE.MeshPhysicalMaterial({ map: labelTex, transparent: !disc.whiteBase, roughness: 0.55, clearcoat: 0.2, polygonOffset: true, polygonOffsetFactor: -2 }),
      // the metal layer and the data side run in tracks: anisotropic highlights stretched round the disc
      metalTop: new THREE.MeshPhysicalMaterial({ color: metal, metalness: 1, roughness: 0.28, clearcoat: 0.6, anisotropy: 0.55, anisotropyMap: discAnisotropyMap() }),
      // the data side: mirror with thin-film rainbow
      data: new THREE.MeshPhysicalMaterial({
        color: disc.finish === 'black' ? '#2a2a2e' : '#e9ecef',
        metalness: 1,
        roughness: 0.12,
        anisotropy: 0.8,
        anisotropyMap: discAnisotropyMap(),
        iridescence: 1,
        iridescenceIOR: 1.6,
        iridescenceThicknessRange: [180, 820],
        side: THREE.FrontSide
      }),
      hub: new THREE.MeshPhysicalMaterial({ color: '#eef2f4', transparent: true, opacity: 0.32, roughness: 0.15, clearcoat: 1, side: THREE.DoubleSide, depthWrite: false }),
      edge: new THREE.MeshPhysicalMaterial({ color: '#d9dde0', transparent: true, opacity: 0.75, roughness: 0.2, side: THREE.DoubleSide })
    }
  }, [labelTex, disc.finish, disc.whiteBase])
  useEffect(() => () => Object.values(mats).forEach((m) => m.dispose()), [mats])
  mats.metalTop.emissive.set(selected ? '#202020' : '#000000')

  // slide out of the pocket
  const g = useRef<THREE.Group>(null)
  const out = useRef(0)
  useFrame((_, dt) => {
    out.current += ((pulled ? 1 : 0) - out.current) * (1 - Math.exp(-dt * 5))
    if (!g.current) return
    // out of a pocket: through its opening; otherwise toward the fore edge
    const [dx, dz] = path?.dir ?? [outDir, 0]
    const dist = path?.dist ?? disc.diameterMm * 0.72
    g.current.position.x = dx * out.current * dist
    g.current.position.z = dz * out.current * dist
  })

  const onClick = (ev: ThreeEvent<MouseEvent>) => {
    ev.stopPropagation()
    if (ev.delta > 4) return
    S().select({ discId: disc.id })
  }
  const onDouble = (ev: ThreeEvent<MouseEvent>) => {
    ev.stopPropagation()
    C.togglePull(disc.id)
  }
  const onContext = (ev: ThreeEvent<MouseEvent>) => {
    ev.stopPropagation()
    S().select({ discId: disc.id })
    showMenu(ev.nativeEvent, discItems(disc.id), `${label}`)
  }

  return (
    <group
      ref={g}
      onClick={onClick}
      onDoubleClick={onDouble}
      onContextMenu={onContext}
      onPointerOver={(ev) => {
        ev.stopPropagation()
        document.body.style.cursor = 'pointer'
        S().set('hint', `${label} · Click: select · Double-click: slide out / back in · Right-click: menu`)
      }}
      onPointerOut={() => (document.body.style.cursor = '')}
    >
      <mesh geometry={geo.metalTop} material={mats.metalTop} castShadow receiveShadow />
      <mesh geometry={geo.label} material={mats.label} receiveShadow />
      <mesh geometry={geo.data} material={mats.data} castShadow receiveShadow />
      <mesh geometry={geo.hub} material={mats.hub} />
      <mesh geometry={geo.edge} material={mats.edge} castShadow />
      <mesh geometry={geo.holeEdge} material={mats.edge} />
    </group>
  )
}
