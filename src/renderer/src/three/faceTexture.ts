import { useEffect, useMemo, useState } from 'react'
import * as THREE from 'three'

const MAX = 1600

export function useImage(url: string | null) {
  const [img, setImg] = useState<HTMLImageElement | null>(null)
  useEffect(() => {
    if (!url) {
      setImg(null)
      return
    }
    let alive = true
    const im = new Image()
    im.crossOrigin = 'anonymous'
    im.onload = () => alive && setImg(im)
    im.onerror = () => alive && setImg(null)
    im.src = url
    return () => {
      alive = false
    }
  }, [url])
  return img
}

function canvasFor(img: HTMLImageElement | null, aspect: number) {
  let w: number
  let h: number
  if (img) {
    const k = Math.min(1, MAX / Math.max(img.naturalWidth, img.naturalHeight))
    w = Math.max(2, Math.round(img.naturalWidth * k))
    h = Math.max(2, Math.round(img.naturalHeight * k))
  } else {
    w = aspect >= 1 ? 768 : Math.round(768 * aspect)
    h = aspect >= 1 ? Math.round(768 / aspect) : 768
  }
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  return c
}

function toTexture(c: HTMLCanvasElement, srgb = true) {
  const t = new THREE.CanvasTexture(c)
  if (srgb) t.colorSpace = THREE.SRGBColorSpace
  t.anisotropy = 8
  t.generateMipmaps = true
  t.minFilter = THREE.LinearMipmapLinearFilter
  return t
}

export interface FaceLook {
  /** This side's artwork (transparent where unprinted). */
  img: HTMLImageElement | null
  /** The other side's artwork: shows through translucent stock, mirrored. */
  other: HTMLImageElement | null
  paper: string
  opacity: number
  /** 0 clear … 1 milky: blurs and pales the show-through. */
  frost: number
  label: string
  aspect: number
  /** Face image width in mm (incl. bleed), to size the frost blur physically. */
  widthMm: number
  /** #white mask: white ink flooded under the art. On clear stock, art elsewhere stays see-through. */
  white?: HTMLImageElement | null
}

/**
 * One face as seen from its own side. Only the near face of a sheet is drawn from any angle, so the
 * paper tint carries the material's full opacity and the far side's print is baked in underneath.
 */
function bake(f: FaceLook): THREE.CanvasTexture {
  const c = canvasFor(f.img, f.aspect)
  const { width: w, height: h } = c
  const x = c.getContext('2d')!
  const translucent = f.opacity < 0.999
  x.globalAlpha = f.opacity
  x.fillStyle = f.paper
  x.fillRect(0, 0, w, h)
  x.globalAlpha = 1
  if (translucent && f.other) {
    const pxPerMm = w / Math.max(1, f.widthMm)
    const blur = (0.08 + f.frost * 1.4) * pxPerMm
    x.save()
    x.filter = `blur(${blur.toFixed(2)}px)`
    x.globalAlpha = 1 - 0.55 * f.frost
    x.translate(w, 0)
    x.scale(-1, 1) // printed on the far side: reads mirrored through the sheet
    x.drawImage(f.other, 0, 0, w, h)
    x.restore()
    // the fibres / matte film scatter light over it
    if (f.frost > 0) {
      x.globalCompositeOperation = 'source-atop'
      x.globalAlpha = 0.3 * f.frost
      x.fillStyle = f.paper
      x.fillRect(0, 0, w, h)
      x.globalCompositeOperation = 'source-over'
      x.globalAlpha = 1
    }
  }
  if (f.img && f.white) {
    // white ink first, then process colour: translucent where it has no white under it
    const m = document.createElement('canvas')
    m.width = w
    m.height = h
    const mx = m.getContext('2d')!
    mx.drawImage(f.white, 0, 0, w, h)
    mx.globalCompositeOperation = 'source-in'
    mx.fillStyle = '#ffffff'
    mx.fillRect(0, 0, w, h)
    x.drawImage(m, 0, 0)
    x.globalAlpha = translucent ? 0.6 : 1
    x.drawImage(f.img, 0, 0, w, h)
    x.globalAlpha = 1
    if (translucent) {
      mx.globalCompositeOperation = 'source-in'
      mx.drawImage(f.img, 0, 0, w, h)
      x.drawImage(m, 0, 0)
    }
  } else if (f.img) x.drawImage(f.img, 0, 0, w, h)
  else {
    x.fillStyle = 'rgba(0,0,0,0.28)'
    x.font = `600 ${Math.round(h * 0.035)}px "Inter Variable", sans-serif`
    x.textBaseline = 'top'
    x.fillText(f.label, w * 0.07, h * 0.06)
  }
  return toTexture(c)
}

export function useFaceTexture(f: FaceLook) {
  const tex = useMemo(
    () => bake(f),
    [f.img, f.other, f.paper, f.opacity, f.frost, f.label, f.aspect, f.widthMm, f.white] // eslint-disable-line react-hooks/exhaustive-deps
  )
  useEffect(() => () => tex.dispose(), [tex])
  return tex
}

/**
 * Alpha maps (white = keep, black = cut) for both faces of a leaf from their #cut masks.
 * A cut goes through the whole sheet, so each face gets the union: its own mask plus the other side's, mirrored.
 */
export function useCutMaps(front: HTMLImageElement | null, back: HTMLImageElement | null) {
  const maps = useMemo(() => {
    const ref = front ?? back
    if (!ref) return null
    const c = canvasFor(ref, 1)
    const { width: w, height: h } = c
    const x = c.getContext('2d')!
    x.fillStyle = '#fff'
    x.fillRect(0, 0, w, h)
    if (front) x.drawImage(front, 0, 0, w, h)
    if (back) {
      x.save()
      x.translate(w, 0)
      x.scale(-1, 1)
      x.drawImage(back, 0, 0, w, h)
      x.restore()
    }
    const m = document.createElement('canvas')
    m.width = w
    m.height = h
    const mx = m.getContext('2d')!
    mx.translate(w, 0)
    mx.scale(-1, 1)
    mx.drawImage(c, 0, 0)
    return { front: toTexture(c, false), back: toTexture(m, false) }
  }, [front, back])
  useEffect(() => () => void (maps && (maps.front.dispose(), maps.back.dispose())), [maps])
  return maps
}
