import * as THREE from 'three'
import type { FaceSide } from '@shared/types'

export interface PanelGeoOpts {
  /** x of this panel's left edge in the unfolded leaf (from binding edge). */
  x0: number
  w: number
  h: number
  /** Holes in panel-local coords (x from panel left, y from top). */
  holes: { x: number; y: number; r: number }[]
  /** Panel outline in panel-local coords (y down); default the w × h rectangle. */
  outline?: [number, number][]
  /** Polygon windows (die-cut shapes), panel-local, y down. */
  polyHoles?: [number, number][][]
  /** Unfolded leaf width, height and bleed: used for UVs into the face image (which includes bleed). */
  W: number
  H: number
  bleed: number
  side: FaceSide
  /** z of the leaf top edge (along the spine). */
  zTop: number
  /** y offset of this surface (±thickness/2). */
  y: number
}

/**
 * One face of one panel as a flat mesh lying in the XZ plane, normal +Y (front) or −Y (back).
 * x runs from 0..w (panel-local), z from zTop..zTop+h.
 */
export function panelGeometry(o: PanelGeoOpts): THREE.BufferGeometry {
  const sgn = o.side === 'front' ? -1 : 1 // shape y = sgn * yDown
  const shape = new THREE.Shape()
  const outline = o.outline && o.outline.length > 2 ? o.outline : [[0, 0], [o.w, 0], [o.w, o.h], [0, o.h]]
  // keep the winding ShapeGeometry expects (counter-clockwise after the y flip)
  const pts = outline.map(([x, y]) => new THREE.Vector2(x, sgn * y))
  if (THREE.ShapeUtils.isClockWise(pts)) pts.reverse()
  shape.setFromPoints(pts)
  shape.closePath()
  for (const hole of o.holes) {
    const p = new THREE.Path()
    p.absarc(hole.x, sgn * hole.y, hole.r, 0, Math.PI * 2, true)
    shape.holes.push(p)
  }
  for (const poly of o.polyHoles ?? []) {
    if (poly.length < 3) continue
    const hp = poly.map(([x, y]) => new THREE.Vector2(x, sgn * y))
    if (!THREE.ShapeUtils.isClockWise(hp)) hp.reverse()
    shape.holes.push(new THREE.Path(hp))
  }
  const g = new THREE.ShapeGeometry(shape, 20)
  const pos = g.attributes.position as THREE.BufferAttribute
  const uv = new Float32Array(pos.count * 2)
  const UW = o.W + 2 * o.bleed
  const UH = o.H + 2 * o.bleed
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i)
    const yDown = sgn * pos.getY(i)
    const ux = (o.x0 + x + o.bleed) / UW
    uv[i * 2] = o.side === 'front' ? ux : 1 - ux
    uv[i * 2 + 1] = 1 - (yDown + o.bleed) / UH
  }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
  g.rotateX(o.side === 'front' ? -Math.PI / 2 : Math.PI / 2)
  g.translate(0, o.y, o.zTop)
  g.computeVertexNormals()
  return g
}
