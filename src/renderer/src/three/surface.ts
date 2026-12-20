// Surface detail for the 3D view: paper fibre and PVC crinkle relief, finish channels from PSD layer tags
// (#foil, #spotuv, #emboss, #diecut) and the radial anisotropy of a CD.
import { useEffect, useMemo } from 'react'
import * as THREE from 'three'
import type { Material } from '@shared/types'

const tile = new Map<string, HTMLCanvasElement>()

/** Tileable grey height noise. fibre: short streaks (paper); crinkle: soft blobs (PVC film). */
function noiseTile(kind: 'fibre' | 'crinkle'): HTMLCanvasElement {
  const hit = tile.get(kind)
  if (hit) return hit
  const N = 256
  const c = document.createElement('canvas')
  c.width = c.height = N
  const x = c.getContext('2d')!
  x.fillStyle = '#808080'
  x.fillRect(0, 0, N, N)
  let seed = kind === 'fibre' ? 7 : 13
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
  // draw every mark 9 times (wrapped) so the tile repeats without seams
  const wrap = (fn: (ox: number, oy: number) => void) => {
    for (const ox of [-N, 0, N]) for (const oy of [-N, 0, N]) fn(ox, oy)
  }
  if (kind === 'fibre') {
    for (let i = 0; i < 1400; i++) {
      const px = rnd() * N
      const py = rnd() * N
      const a = rnd() * Math.PI
      const l = 3 + rnd() * 14
      const v = rnd() > 0.5 ? 255 : 0
      x.strokeStyle = `rgba(${v},${v},${v},${0.05 + rnd() * 0.12})`
      x.lineWidth = 0.6 + rnd() * 1.2
      wrap((ox, oy) => {
        x.beginPath()
        x.moveTo(px + ox, py + oy)
        x.quadraticCurveTo(px + ox + Math.cos(a) * l * 0.5 + (rnd() - 0.5) * 3, py + oy + Math.sin(a) * l * 0.5, px + ox + Math.cos(a) * l, py + oy + Math.sin(a) * l)
        x.stroke()
      })
    }
    x.filter = 'blur(0.6px)'
    x.drawImage(c, 0, 0)
  } else {
    for (let i = 0; i < 90; i++) {
      const px = rnd() * N
      const py = rnd() * N
      const r = 10 + rnd() * 46
      const v = rnd() > 0.5 ? 255 : 0
      wrap((ox, oy) => {
        const g = x.createRadialGradient(px + ox, py + oy, 0, px + ox, py + oy, r)
        g.addColorStop(0, `rgba(${v},${v},${v},${0.1 + rnd() * 0.12})`)
        g.addColorStop(1, `rgba(${v},${v},${v},0)`)
        x.fillStyle = g
        x.fillRect(px + ox - r, py + oy - r, r * 2, r * 2)
      })
    }
    // a few creases
    for (let i = 0; i < 14; i++) {
      const px = rnd() * N
      const py = rnd() * N
      const a = rnd() * Math.PI
      const l = 30 + rnd() * 90
      x.strokeStyle = `rgba(255,255,255,${0.08 + rnd() * 0.1})`
      x.lineWidth = 1.2
      wrap((ox, oy) => {
        x.beginPath()
        x.moveTo(px + ox, py + oy)
        x.lineTo(px + ox + Math.cos(a) * l, py + oy + Math.sin(a) * l)
        x.stroke()
      })
    }
    x.filter = 'blur(1.5px)'
    x.drawImage(c, 0, 0)
  }
  tile.set(kind, c)
  return c
}

/** Paper-like stocks get fibres, plastic film gets crinkle, the rest stay smooth. */
export function reliefOf(m: Material): { kind: 'fibre' | 'crinkle'; mmPerTile: number; amount: number } | null {
  if (m.kind === 'paper' || m.kind === 'board') return { kind: 'fibre', mmPerTile: 22, amount: 0.9 * m.roughness }
  if (m.kind === 'vellum') return { kind: 'fibre', mmPerTile: 30, amount: 0.45 }
  if (m.kind === 'plastic') return { kind: 'crinkle', mmPerTile: 70, amount: 0.7 }
  return null
}

/** A mask PNG (alpha = where the tag's layers drew) recoloured to one colour. */
function tint(img: CanvasImageSource, w: number, h: number, color: string, mirror = false) {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const x = c.getContext('2d')!
  if (mirror) {
    x.translate(w, 0)
    x.scale(-1, 1)
  }
  x.drawImage(img, 0, 0, w, h)
  x.setTransform(1, 0, 0, 1, 0, 0)
  x.globalCompositeOperation = 'source-in'
  x.fillStyle = color
  x.fillRect(0, 0, w, h)
  return c
}

export interface FinishImages {
  foil: HTMLImageElement | null
  spotuv: HTMLImageElement | null
  emboss: HTMLImageElement | null
  diecut: HTMLImageElement | null
  /** The other side's emboss: shows as a deboss on this side (mirrored). */
  embossBack: HTMLImageElement | null
}

export interface SurfaceMaps {
  bump: THREE.Texture | null
  bumpScale: number
  /** G = roughness, B = metalness (absolute values; material scalars are set to 1). */
  rm: THREE.Texture | null
  /** R = clearcoat. */
  coat: THREE.Texture | null
}

const MAXPX = 1024

/**
 * Builds a face's relief (fibre / crinkle + emboss + kiss-cut grooves) and its finish maps.
 * widthMm / heightMm: the face image size incl. bleed, so the fibre scale is physical.
 */
export function useSurfaceMaps(m: Material, f: FinishImages, widthMm: number, heightMm: number): SurfaceMaps {
  const relief = reliefOf(m)
  const maps = useMemo<SurfaceMaps>(() => {
    const k = Math.min(MAXPX / widthMm, MAXPX / heightMm, 8)
    const w = Math.max(8, Math.round(widthMm * k))
    const h = Math.max(8, Math.round(heightMm * k))
    let bump: THREE.Texture | null = null
    let bumpScale = 1
    if (relief || f.emboss || f.diecut || f.embossBack) {
      const c = document.createElement('canvas')
      c.width = w
      c.height = h
      const x = c.getContext('2d')!
      x.fillStyle = '#808080'
      x.fillRect(0, 0, w, h)
      if (relief) {
        const t = noiseTile(relief.kind)
        const pat = x.createPattern(t, 'repeat')!
        pat.setTransform(new DOMMatrix().scale((relief.mmPerTile * k) / t.width))
        x.globalAlpha = relief.amount
        x.fillStyle = pat
        x.fillRect(0, 0, w, h)
        x.globalAlpha = 1
      }
      // emboss raises, the other side's emboss shows as a deboss, kiss-cuts are fine grooves
      if (f.emboss) x.drawImage(tint(f.emboss, w, h, '#ffffff'), 0, 0)
      if (f.embossBack) x.drawImage(tint(f.embossBack, w, h, '#000000', true), 0, 0)
      if (f.diecut) {
        x.globalAlpha = 0.85
        x.drawImage(tint(f.diecut, w, h, '#000000'), 0, 0)
        x.globalAlpha = 1
      }
      if (f.emboss || f.embossBack) {
        x.filter = 'blur(1.2px)'
        x.drawImage(c, 0, 0)
        x.filter = 'none'
      }
      const t = new THREE.CanvasTexture(c)
      t.colorSpace = THREE.NoColorSpace
      bump = t
      bumpScale = f.emboss || f.embossBack ? 2.2 : relief?.kind === 'crinkle' ? 1.2 : 0.8
    }
    let rm: THREE.Texture | null = null
    let coat: THREE.Texture | null = null
    if (f.foil || f.spotuv) {
      const c = document.createElement('canvas')
      c.width = w
      c.height = h
      const x = c.getContext('2d')!
      const g = Math.round(m.roughness * 255)
      const b = Math.round(m.metalness * 255)
      x.fillStyle = `rgb(0,${g},${b})`
      x.fillRect(0, 0, w, h)
      if (f.spotuv) x.drawImage(tint(f.spotuv, w, h, `rgb(0,20,${b})`), 0, 0)
      if (f.foil) x.drawImage(tint(f.foil, w, h, 'rgb(0,46,255)'), 0, 0)
      rm = new THREE.CanvasTexture(c)
      rm.colorSpace = THREE.NoColorSpace
      if (f.spotuv) {
        const cc = document.createElement('canvas')
        cc.width = w
        cc.height = h
        const cx = cc.getContext('2d')!
        const r = Math.round(m.clearcoat * 255)
        cx.fillStyle = `rgb(${r},0,0)`
        cx.fillRect(0, 0, w, h)
        cx.drawImage(tint(f.spotuv, w, h, 'rgb(255,0,0)'), 0, 0)
        coat = new THREE.CanvasTexture(cc)
        coat.colorSpace = THREE.NoColorSpace
      }
    }
    return { bump, bumpScale, rm, coat }
  }, [relief?.kind, relief?.amount, relief?.mmPerTile, f.foil, f.spotuv, f.emboss, f.diecut, f.embossBack, widthMm, heightMm, m.roughness, m.metalness, m.clearcoat]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => [maps.bump, maps.rm, maps.coat].forEach((t) => t?.dispose()), [maps])
  return maps
}

/** Apply maps to a leaf material (scalars become 1 where a map carries the absolute value). */
export function applySurface(mat: THREE.MeshPhysicalMaterial, m: Material, s: SurfaceMaps) {
  mat.bumpMap = s.bump
  mat.bumpScale = s.bumpScale
  mat.roughnessMap = s.rm
  mat.metalnessMap = s.rm
  mat.roughness = s.rm ? 1 : m.roughness
  mat.metalness = s.rm ? 1 : m.metalness
  mat.clearcoatMap = s.coat
  mat.clearcoat = s.coat ? 1 : m.clearcoat
}

let aniso: THREE.Texture | null = null
/**
 * CD anisotropy: the pits and the metal layer run in circles, so highlights stretch along the tracks.
 * RG = the track direction (tangent to the circle) in UV space, B = strength.
 */
export function discAnisotropyMap(): THREE.Texture {
  if (aniso) return aniso
  const N = 512
  const c = document.createElement('canvas')
  c.width = c.height = N
  const x = c.getContext('2d')!
  const d = x.createImageData(N, N)
  for (let j = 0; j < N; j++)
    for (let i = 0; i < N; i++) {
      const u = (i + 0.5) / N - 0.5
      const v = 0.5 - (j + 0.5) / N
      const r = Math.hypot(u, v) || 1e-6
      const o = (j * N + i) * 4
      d.data[o] = Math.round((-v / r * 0.5 + 0.5) * 255)
      d.data[o + 1] = Math.round((u / r * 0.5 + 0.5) * 255)
      d.data[o + 2] = 255
      d.data[o + 3] = 255
    }
  x.putImageData(d, 0, 0)
  aniso = new THREE.CanvasTexture(c)
  aniso.colorSpace = THREE.NoColorSpace
  return aniso
}
