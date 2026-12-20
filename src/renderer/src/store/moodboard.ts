// Moodboard: reference images and notes, linked to pages, with takeaways and a written description
// ("context") of each image. The context is what makes the board cheap for agents: it is written once
// (by a person or an agent), carries the hash of the image it describes, and is served as text, so
// an image only has to be looked at again when it has no context or was replaced.
import { uid } from '@shared/defaults'
import type { FaceSide, MoodBy, MoodEntry, MoodItem, MoodLink, MoodSource, Project, TakeawayStatus } from '@shared/types'
import { faceLabel } from '../model/geometry'
import { edit } from './commands'
import { api, S } from './store'

export const MOOD_DIR = 'moodboard'
export const THUMB_DIR = '.booklet/mood'
export const DIGEST = 'moodboard/CONTEXT.md'
const THUMB_PX = 1024
const IMAGE_RE = /\.(png|jpe?g|webp|gif|avif|bmp)$/i

// ---------------------------------------------------------------- who is acting
// Commands run through MCP are marked as the agent's; everything else is the user's.
let actor: MoodBy = 'user'
export async function asAgent<T>(fn: () => Promise<T> | T): Promise<T> {
  const prev = actor
  actor = 'agent'
  try {
    return await fn()
  } finally {
    actor = prev
  }
}
export const currentActor = () => actor
const authorName = () => (actor === 'agent' ? 'agent' : S().settings.author || 'me')

// ---------------------------------------------------------------- lookup
const items = (p: Project) => p.moodboard?.items ?? []
export const moodItems = () => items(S().project!)

export function findItem(ref: unknown): MoodItem {
  const list = moodItems()
  const s = String(ref ?? '').trim()
  if (!s) {
    const sel = S().moodSel
    const it = sel.length === 1 ? list.find((i) => i.id === sel[0]) : undefined
    if (it) return it
    throw new Error('No mood item given and exactly one is not selected')
  }
  const it =
    list.find((i) => i.id === s) ??
    list.find((i) => i.title.toLowerCase() === s.toLowerCase()) ??
    list.find((i) => i.file?.toLowerCase().endsWith('/' + s.toLowerCase()))
  if (!it) throw new Error(`No mood item "${s}"`)
  return it
}
export function findEntry(id: string) {
  for (const it of moodItems()) {
    const e = it.entries.find((x) => x.id === id)
    if (e) return { item: it, entry: e }
  }
  throw new Error(`No takeaway or comment ${id}`)
}

export const isStale = (it: MoodItem) => it.kind === 'image' && !!it.context && !!it.hash && it.context.forHash !== it.hash
/** An image nobody has described yet, or whose description is for an older version of the file. */
export const needsLook = (it: MoodItem) => it.kind === 'image' && (!it.context?.text || isStale(it))

/** Does this item point at the face (or its whole leaf)? */
export const linksTo = (it: MoodItem, leafId: string, side?: FaceSide) =>
  it.links.some((l) => l.leafId === leafId && (!l.side || !side || l.side === side))

// ---------------------------------------------------------------- edits
function editItem(id: string, fn: (it: MoodItem) => void, mergeKey?: string) {
  edit((d) => {
    const it = d.moodboard?.items.find((x) => x.id === id)
    if (it) fn(it)
  }, mergeKey)
}

const topZ = () => moodItems().reduce((m, i) => Math.max(m, i.z), 0) + 1

/** First free spot on the board for a w×h box: scans rows left to right. */
function freeSpot(w: number, h: number) {
  const list = moodItems()
  if (!list.length) return { x: 0, y: 0 }
  const gap = 32
  const hit = (x: number, y: number) => list.some((i) => x < i.x + i.w + gap && x + w + gap > i.x && y < i.y + i.h + gap && y + h + gap > i.y)
  const x0 = Math.min(...list.map((i) => i.x))
  const y0 = Math.min(...list.map((i) => i.y))
  const rowW = Math.max(1600, Math.max(...list.map((i) => i.x + i.w)) - x0)
  for (let y = y0; y < y0 + 20000; y += 40) for (let x = x0; x + w <= x0 + rowW; x += 40) if (!hit(x, y)) return { x, y }
  return { x: x0, y: Math.max(...list.map((i) => i.y + i.h)) + gap }
}

async function sha(buf: ArrayBuffer) {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', buf))
  return [...h.slice(0, 8)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** Dominant colours from a small downscale: 4-bit buckets, merged when close. */
function paletteOf(bmp: ImageBitmap): string[] {
  const c = new OffscreenCanvas(64, 64)
  const g = c.getContext('2d')!
  g.drawImage(bmp, 0, 0, 64, 64)
  const d = g.getImageData(0, 0, 64, 64).data
  const bins = new Map<number, { n: number; r: number; g: number; b: number }>()
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 128) continue
    const k = ((d[i] >> 4) << 8) | ((d[i + 1] >> 4) << 4) | (d[i + 2] >> 4)
    const b = bins.get(k) ?? { n: 0, r: 0, g: 0, b: 0 }
    b.n++
    b.r += d[i]
    b.g += d[i + 1]
    b.b += d[i + 2]
    bins.set(k, b)
  }
  const sorted = [...bins.values()].sort((a, b) => b.n - a.n).map((b) => [b.r / b.n, b.g / b.n, b.b / b.n])
  const out: number[][] = []
  for (const col of sorted) {
    if (out.every((o) => Math.hypot(o[0] - col[0], o[1] - col[1], o[2] - col[2]) > 42)) out.push(col)
    if (out.length === 6) break
  }
  return out.map((c) => '#' + c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join(''))
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/\.[a-z0-9]+$/, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 32) || 'image'

/** Write the file into moodboard/, make a thumbnail, hash and palette. */
async function ingest(id: string, name: string, data: ArrayBuffer) {
  const dir = S().dir!
  if (!IMAGE_RE.test(name)) throw new Error(`${name}: only png, jpg, webp, gif, avif or bmp`)
  const ext = name.split('.').pop()!.toLowerCase().replace('jpeg', 'jpg')
  const hash = await sha(data)
  let bmp: ImageBitmap
  try {
    bmp = await createImageBitmap(new Blob([data]))
  } catch {
    throw new Error(`${name}: could not decode the image`)
  }
  const file = `${MOOD_DIR}/${slug(name)}-${id.slice(0, 4)}-${hash.slice(0, 6)}.${ext}`
  const k = Math.min(1, THUMB_PX / Math.max(bmp.width, bmp.height))
  const tc = new OffscreenCanvas(Math.max(1, Math.round(bmp.width * k)), Math.max(1, Math.round(bmp.height * k)))
  const tg = tc.getContext('2d')!
  tg.fillStyle = '#ffffff'
  tg.fillRect(0, 0, tc.width, tc.height)
  tg.drawImage(bmp, 0, 0, tc.width, tc.height)
  const thumb = await (await tc.convertToBlob({ type: 'image/jpeg', quality: 0.85 })).arrayBuffer()
  const palette = paletteOf(bmp)
  const px = { w: bmp.width, h: bmp.height }
  bmp.close()
  await api.fs.write(dir, file, data)
  await api.fs.write(dir, thumbPath(id, hash), thumb)
  return { file, hash, palette, px }
}
export const thumbPath = (id: string, hash = '') => `${THUMB_DIR}/${id}-${hash.slice(0, 6)}.jpg`

/** Thumbnails are a cache (not in versions or packs): make any that are missing, e.g. after opening a teammate's pack. */
export async function ensureThumbs() {
  const dir = S().dir
  const items = (S().project?.moodboard?.items ?? []).filter((it) => it.kind === 'image' && it.file)
  if (!dir || !items.length) return 0
  const stats = await api.fs.stat(dir, items.map((it) => thumbPath(it.id, it.hash)))
  let made = 0
  for (const [i, it] of items.entries()) {
    if (stats[i].exists) continue
    try {
      const bmp = await createImageBitmap(new Blob([await api.fs.read(dir, it.file!)]))
      const k = Math.min(1, THUMB_PX / Math.max(bmp.width, bmp.height))
      const tc = new OffscreenCanvas(Math.max(1, Math.round(bmp.width * k)), Math.max(1, Math.round(bmp.height * k)))
      const tg = tc.getContext('2d')!
      tg.fillStyle = '#ffffff'
      tg.fillRect(0, 0, tc.width, tc.height)
      tg.drawImage(bmp, 0, 0, tc.width, tc.height)
      bmp.close()
      await api.fs.write(dir, thumbPath(it.id, it.hash), await (await tc.convertToBlob({ type: 'image/jpeg', quality: 0.85 })).arrayBuffer())
      made++
    } catch {
      /* the image itself is missing: the board shows its title */
    }
  }
  // remount image elements that already failed
  if (made) S().set('moodSel', [...S().moodSel])
  return made
}

export interface AddOpts {
  title?: string
  x?: number
  y?: number
  w?: number
  links?: MoodLink[]
  tags?: string[]
  source?: MoodSource
}

/** Import image bytes as a new board item. Returns its id. */
export async function addImage(name: string, data: ArrayBuffer, o: AddOpts = {}) {
  const id = uid()
  const info = await ingest(id, name, data)
  const w = o.w ?? Math.min(360, Math.max(160, info.px.w))
  const h = Math.round((w * info.px.h) / info.px.w)
  const at = o.x !== undefined && o.y !== undefined ? { x: o.x - w / 2, y: o.y - h / 2 } : freeSpot(w, h)
  const now = Date.now()
  const it: MoodItem = {
    id,
    kind: 'image',
    x: Math.round(at.x),
    y: Math.round(at.y),
    w,
    h,
    z: topZ(),
    title: o.title ?? name.replace(/\.[a-z0-9]+$/i, ''),
    ...info,
    context: null,
    ...(o.source ? { source: o.source } : {}),
    tags: o.tags ?? [],
    links: o.links ?? [],
    entries: [],
    createdAt: now
  }
  edit((d) => {
    d.moodboard = { items: [...(d.moodboard?.items ?? []), it] }
  })
  return id
}

/** Read a path or URL through main, with Electron's IPC prefix stripped from errors. */
async function fetchSrc(src: string) {
  try {
    return await api.mood.fetch(src)
  } catch (err) {
    throw new Error(String(err instanceof Error ? err.message : err).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
  }
}

/** Import from a path or URL (agents, file dialog). */
export async function addImageFrom(src: string, o: AddOpts = {}) {
  const r = await fetchSrc(src)
  return addImage(r.name, r.data, o)
}

/** Swap the picture but keep title, links, takeaways; the old context becomes stale. */
export async function replaceImage(id: string, src: string | { name: string; data: ArrayBuffer }) {
  const r = typeof src === 'string' ? await fetchSrc(src) : src
  const info = await ingest(id, r.name, r.data)
  editItem(id, (it) => {
    Object.assign(it, info)
    it.h = Math.round((it.w * info.px.h) / info.px.w)
  })
}

// ---------------------------------------------------------------- browser inbox
// Images sent from the browser (integrations/pinterest-to-booklet) wait in the app's inbox folder
// until a project is open; then they are imported here, one undo step each.
let draining = false
let drainAgain = false

/** Import everything waiting in the inbox. Returns how many were added. */
export async function drainInbox(): Promise<{ added: number; skipped: number }> {
  const r = { added: 0, skipped: 0 }
  if (!S().project || !S().dir) return r
  if (draining) {
    drainAgain = true
    return r
  }
  draining = true
  const added: string[] = []
  try {
    do {
      drainAgain = false
      for (const e of await api.mood.inbox()) {
        if (!S().project) return r
        let img: { name: string; data: ArrayBuffer }
        try {
          img = await api.mood.inboxRead(e.id)
        } catch {
          continue // half-written or already taken; the watcher calls again
        }
        const book = S().project!.name
        let result: Parameters<typeof api.mood.inboxDone>[1]
        try {
          const hash = await sha(img.data)
          const dup = moodItems().find((i) => i.hash === hash)
          if (dup) {
            r.skipped++
            S().toast(`Already on the board: ${dup.title || 'image'}`)
            result = { status: 'duplicate', message: `Already on the moodboard of ${book}${dup.title ? ` (“${dup.title}”)` : ''}.` }
          } else {
            added.push(await addImage(img.name, img.data, { title: e.title || undefined, source: e.source }))
            r.added++
            result = { status: 'added', message: `Added to the moodboard of ${book}.` }
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          S().toast(`Could not import ${e.title || img.name}: ${msg}`, 'error')
          result = { status: 'failed', message: msg }
        }
        await api.mood.inboxDone(e.id, result)
      }
    } while (drainAgain)
  } finally {
    draining = false
  }
  if (added.length) {
    S().set('moodSel', added)
    const one = added.length === 1 ? moodItems().find((i) => i.id === added[0]) : undefined
    S().toast(one ? `Added “${one.title}” to the moodboard` : `Added ${added.length} images to the moodboard`)
  }
  return r
}

export function addNoteItem(text: string, o: AddOpts = {}) {
  const id = uid()
  const w = o.w ?? 220
  const h = 140
  const at = o.x !== undefined && o.y !== undefined ? { x: o.x - w / 2, y: o.y - h / 2 } : freeSpot(w, h)
  edit((d) => {
    const it: MoodItem = {
      id, kind: 'note', x: Math.round(at.x), y: Math.round(at.y), w, h, z: topZ(),
      title: o.title ?? '', text, context: null, tags: o.tags ?? [], links: o.links ?? [], entries: [], createdAt: Date.now()
    }
    d.moodboard = { items: [...(d.moodboard?.items ?? []), it] }
  })
  return id
}

export function updateItem(id: string, patch: Partial<Pick<MoodItem, 'title' | 'text' | 'tags' | 'x' | 'y' | 'w' | 'h'>>, mergeKey?: string) {
  editItem(id, (it) => {
    if (patch.w !== undefined && it.kind === 'image' && it.px && patch.h === undefined) patch.h = Math.round((patch.w * it.px.h) / it.px.w)
    Object.assign(it, patch)
  }, mergeKey)
}
export function moveItems(ids: string[], dx: number, dy: number, mergeKey?: string, from?: Record<string, { x: number; y: number }>) {
  edit((d) => {
    for (const it of d.moodboard?.items ?? [])
      if (ids.includes(it.id)) {
        const o = from?.[it.id] ?? it
        it.x = Math.round(o.x + dx)
        it.y = Math.round(o.y + dy)
      }
  }, mergeKey)
}
export function bringToFront(ids: string[]) {
  const z = topZ()
  edit((d) => {
    let k = 0
    for (const it of d.moodboard?.items ?? []) if (ids.includes(it.id)) it.z = z + k++
  })
}
export function deleteItems(ids: string[]) {
  edit((d) => {
    if (d.moodboard) d.moodboard.items = d.moodboard.items.filter((i) => !ids.includes(i.id))
  })
  S().set('moodSel', S().moodSel.filter((i) => !ids.includes(i)))
}

export function setContext(id: string, text: string) {
  editItem(id, (it) => {
    it.context = text.trim() ? { text, by: actor, author: authorName(), updatedAt: Date.now(), forHash: it.hash ?? '' } : null
  }, `ctx-${id}`)
}
/** Confirm the existing context still holds for a replaced image. */
export const confirmContext = (id: string) =>
  editItem(id, (it) => {
    if (it.context) it.context = { ...it.context, forHash: it.hash ?? '', updatedAt: Date.now() }
  })

export function link(id: string, leafId: string, side?: FaceSide) {
  editItem(id, (it) => {
    it.links = it.links.filter((l) => !(l.leafId === leafId && (l.side === side || !side || !l.side)))
    it.links.push(side ? { leafId, side } : { leafId })
  })
}
export function unlink(id: string, leafId?: string, side?: FaceSide) {
  editItem(id, (it) => {
    it.links = leafId ? it.links.filter((l) => !(l.leafId === leafId && (!side || l.side === side))) : []
  })
}

export function addEntry(id: string, kind: MoodEntry['kind'], text: string, detail?: string) {
  const eid = uid()
  const now = Date.now()
  editItem(id, (it) =>
    it.entries.push({
      id: eid, kind, text, by: actor, author: authorName(), createdAt: now, updatedAt: now,
      ...(kind === 'takeaway' ? { status: 'open' as TakeawayStatus } : {}),
      ...(detail ? { detail, detailBy: actor } : {})
    })
  )
  return eid
}
export function updateEntry(entryId: string, patch: { text?: string; detail?: string; status?: TakeawayStatus }, mergeKey?: string) {
  const { item } = findEntry(entryId)
  editItem(item.id, (it) => {
    const e = it.entries.find((x) => x.id === entryId)
    if (!e) return
    if (patch.text !== undefined) e.text = patch.text
    if (patch.detail !== undefined) {
      e.detail = patch.detail
      e.detailBy = actor
    }
    if (patch.status) e.status = patch.status
    e.updatedAt = Date.now()
  }, mergeKey)
}
export function deleteEntry(entryId: string) {
  const { item } = findEntry(entryId)
  editItem(item.id, (it) => void (it.entries = it.entries.filter((e) => e.id !== entryId)))
}

// ---------------------------------------------------------------- views for agents / digest
const linkLabel = (p: Project, l: MoodLink) => {
  const leaf = p.leaves.find((x) => x.id === l.leafId)
  if (!leaf) return null
  return { leafId: l.leafId, side: l.side ?? null, label: l.side ? faceLabel(p, l.leafId, l.side) : faceLabel(p, l.leafId, 'front').slice(0, 2), leaf: leaf.name }
}

/** Text-only description of an item: everything an agent needs without looking at pixels. */
export function itemSummary(p: Project, it: MoodItem, opts: { comments?: boolean } = {}) {
  const takeaways = it.entries.filter((e) => e.kind === 'takeaway')
  const comments = it.entries.filter((e) => e.kind === 'comment')
  return {
    id: it.id,
    kind: it.kind,
    title: it.title,
    ...(it.kind === 'image' ? { file: it.file, px: it.px, palette: it.palette } : { text: it.text }),
    ...(it.source ? { source: it.source } : {}),
    tags: it.tags,
    links: it.links.map((l) => linkLabel(p, l)).filter(Boolean),
    context: it.context ? { text: it.context.text, by: it.context.by, author: it.context.author, updatedAt: new Date(it.context.updatedAt).toISOString(), stale: isStale(it) } : null,
    needsLook: needsLook(it),
    takeaways: takeaways.map((e) => ({ id: e.id, text: e.text, detail: e.detail ?? null, status: e.status ?? 'open', by: e.by, detailBy: e.detailBy ?? null })),
    ...(opts.comments === false ? { comments: comments.length } : { comments: comments.map((e) => ({ id: e.id, text: e.text, by: e.by, author: e.author })) })
  }
}

/** Markdown digest written to moodboard/CONTEXT.md, for agents and people reading the folder. */
export function digest(p: Project): string {
  const list = items(p)
  const out: string[] = [
    `# Moodboard: ${p.name}`,
    '',
    '_Generated by Booklet Builder on every save. Edit the moodboard in the app (or through its MCP tools), not this file._',
    '',
    `${list.filter((i) => i.kind === 'image').length} images, ${list.filter((i) => i.kind === 'note').length} notes, ` +
      `${list.reduce((n, i) => n + i.entries.filter((e) => e.kind === 'takeaway' && e.status !== 'dropped').length, 0)} active takeaways.`,
    ''
  ]
  // board-wide takeaways first: the short list a designer or agent should keep in mind
  const active = list.flatMap((i) => i.entries.filter((e) => e.kind === 'takeaway' && e.status === 'open').map((e) => ({ i, e })))
  if (active.length) {
    out.push('## Open takeaways', '')
    for (const { i, e } of active) out.push(`- ${e.text} _(from “${i.title || 'note'}”${i.links.length ? ', ' + i.links.map((l) => linkLabel(p, l)?.label).filter(Boolean).join(' ') : ''})_`)
    out.push('')
  }
  out.push('## Items', '')
  for (const it of [...list].sort((a, b) => a.y - b.y || a.x - b.x)) {
    const links = it.links.map((l) => linkLabel(p, l)).filter(Boolean).map((l) => `${l!.label} ${l!.leaf}`)
    out.push(`### ${it.title || (it.kind === 'note' ? 'Note' : 'Untitled image')}  \`${it.id}\``)
    if (it.kind === 'image') out.push(`- file: \`${it.file}\` (${it.px?.w}×${it.px?.h})`, `- palette: ${it.palette?.join(' ') ?? '—'}`)
    if (links.length) out.push(`- pages: ${links.join(', ')}`)
    if (it.tags.length) out.push(`- tags: ${it.tags.join(', ')}`)
    if (it.source) out.push(`- source: ${it.source.page || it.source.url}`)
    if (it.source?.alt) out.push(`- ${it.source.site ?? 'site'} alt text (unverified): ${it.source.alt.replace(/\n+/g, ' ')}`)
    if (it.kind === 'note' && it.text) out.push('', it.text)
    if (it.kind === 'image')
      out.push('', it.context?.text ? `**Context** (${it.context.by}${isStale(it) ? ', STALE: image replaced since' : ''}): ${it.context.text}` : '**Context:** not described yet.')
    const tk = it.entries.filter((e) => e.kind === 'takeaway')
    if (tk.length) {
      out.push('', '**Takeaways**')
      for (const e of tk) {
        out.push(`- [${e.status === 'applied' ? 'x' : e.status === 'dropped' ? '-' : ' '}] ${e.text}`)
        if (e.detail) out.push(`  - ${e.detail.replace(/\n+/g, ' ')}`)
      }
    }
    const cm = it.entries.filter((e) => e.kind === 'comment')
    if (cm.length) {
      out.push('', '**Comments**')
      for (const e of cm) out.push(`- ${e.author}: ${e.text.replace(/\n+/g, ' ')}`)
    }
    out.push('')
  }
  return out.join('\n')
}

let lastDigest = ''
/** Called after autosave. Writes CONTEXT.md when the moodboard part changed. */
export async function writeDigest(dir: string, p: Project) {
  if (!p.moodboard?.items.length && !lastDigest) return
  const text = digest(p)
  if (text === lastDigest) return
  lastDigest = text
  await api.fs.write(dir, DIGEST, new TextEncoder().encode(text).buffer as ArrayBuffer)
}
export const resetDigest = () => void (lastDigest = '')

/** URL of an item's thumbnail (or the file for full size). */
export function moodUrl(dir: string, rel: string) {
  const enc = btoa(unescape(encodeURIComponent(dir))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  return `bkt://file/${enc}/${rel.split('/').map(encodeURIComponent).join('/')}`
}
