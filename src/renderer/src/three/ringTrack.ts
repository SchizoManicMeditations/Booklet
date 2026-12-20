import type { Leaf, Project } from '@shared/types'
import { extrasThickness, materialOf } from '../model/geometry'

/**
 * Where each leaf sits on the rings, in the ring's cross-section plane (x across the spine, y up).
 *
 * Model: a leaf is a rigid plate whose hole centre always lies on the ring's wire circle
 * (radius R, centre (0, cy), the ring standing on the table). A pose is two angles:
 *   beta  = where the hole sits on the circle (0 = right side, π/2 = top, π = left side)
 *   theta = the leaf's direction from binding edge to outer edge (0 = pointing right, π = left)
 * The binding edge is at hole − e·(cos θ, sin θ), where e is the hole's distance from the edge.
 *
 * At rest, a stack's holes are placed by stack height along the side of the ring. They start
 * low enough that the binding strips of the left and right stacks don't cross the spine centre,
 * so the two stacks never overlap. Each leaf then droops from its hole to rest on the table or
 * on the leaves under it. Turning a leaf moves its hole over the top of the ring
 * (β: right → π/2 → left) while it rotates (θ: ≈0 → π/2 → ≈π). Holes keep their order along
 * the arc, so leaves never pass through each other.
 */
export interface RingPose {
  beta: number
  theta: number
}
export interface LeafTrack {
  right: RingPose
  left: RingPose
}

/** Effective stack thickness of a leaf (folded panels add layers). */
export const leafStackT = (p: Project, l: Leaf) =>
  Math.max(materialOf(p, l).thicknessMm, 0.05) * (1 + 2 * l.extraPanels.length) +
  // the stack model is centred on the leaf, so a disc or pocket on one face needs its thickness on both sides
  2 * (extrasThickness(p, l) + ((p.discs ?? []).some((d) => d.holder.leafId === l.id) || l.pockets?.length ? 0.2 : 0))

export function ringGeometry(p: Project) {
  const b = p.binding
  const R = b.innerDiameterMm / 2 + b.wireMm / 2
  const cy = R + b.wireMm / 2 + 0.2
  return { R, cy, e: b.holeEdgeMm }
}

/**
 * Rest poses on one side. `order` lists leaf indices bottom-up. Computed for the right side;
 * the left side is the mirror image.
 */
function stackPoses(p: Project, order: number[], R: number, cy: number, e: number): Map<number, RingPose> {
  // lowest hole angle at which the binding edge still stays right of the spine centre
  const c = Math.min(1, (e + 0.6) / R)
  const yBase = cy - R * Math.sqrt(1 - c * c)
  type Placed = { px: number; h: number; tan: number; L: number; t: number }
  const placed: Placed[] = []
  const out = new Map<number, RingPose>()
  let cum = 0
  for (const i of order) {
    const leaf = p.leaves[i]
    const t = leafStackT(p, leaf)
    const h = Math.min(yBase + cum + t / 2, cy + R) // hole height
    cum += t
    const beta = Math.asin(Math.max(-1, Math.min(1, (h - cy) / R)))
    const px = R * Math.cos(beta)
    const L = Math.max(leaf.widthMm - e, 1) // hole → outer edge
    // droop to the table…
    let tan = (t / 2 - h) / L
    // …unless that would cut into a leaf below: both are straight lines, so checking the ends of
    // their overlap is enough
    for (const q of placed) {
      const gap = (q.t + t) / 2
      const lo = Math.max(px, q.px)
      const hi = Math.min(px + L, q.px + q.L)
      for (const x of [lo, hi]) {
        const dx = x - px
        if (dx < 0.5 || x > hi + 1e-6) continue
        const need = q.h + (x - q.px) * q.tan + gap
        tan = Math.max(tan, (need - h) / dx)
      }
    }
    placed.push({ px, h, tan, L, t })
    out.set(i, { beta, theta: Math.atan(tan) })
  }
  return out
}

export function ringTrack(p: Project): LeafTrack[] {
  const { R, cy, e } = ringGeometry(p)
  const idx = p.leaves.map((_, i) => i)
  // right stack: last leaf at the bottom; left stack: first leaf at the bottom
  const right = stackPoses(p, [...idx].reverse(), R, cy, e)
  const left = stackPoses(p, idx, R, cy, e)
  return idx.map((i) => {
    const r = right.get(i)!
    const l = left.get(i)!
    return { right: r, left: { beta: Math.PI - l.beta, theta: Math.PI - l.theta } }
  })
}

/** Pose at turn progress t (0 = on the right stack, 1 = on the left). */
export function poseAt(tr: LeafTrack, t: number): RingPose {
  return {
    beta: tr.right.beta + (tr.left.beta - tr.right.beta) * t,
    theta: tr.right.theta + (tr.left.theta - tr.right.theta) * t
  }
}
