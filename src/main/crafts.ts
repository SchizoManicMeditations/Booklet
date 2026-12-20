// VectorCraft and DesignCraft (open-source Illustrator / InDesign) through their command-line tools.
// A vector face file is converted to a layered PSD (layer names and hidden state kept, so _guides and the
// #cut / #foil … tags work as in a PSD); a layout document is rendered page by page to PNG.
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import type { CraftPage, CraftRender, CraftStatus } from '@shared/types'

export type CraftApp = 'vectorcraft' | 'designcraft'
const NAME: Record<CraftApp, string> = { vectorcraft: 'VectorCraft', designcraft: 'DesignCraft' }
const PT_MM = 25.4 / 72
const mmOf = (pt: number) => Math.round(pt * PT_MM * 100) / 100
/** Raster size of conversions: the preview is at most 2400 px on its long side. */
const TARGET_PX = 2400

interface Tool {
  /** cli: argv[0] and the arguments before the tool's own; gui: the same for the desktop app (null = system default). */
  cli: string[]
  gui: string[] | null
  flatpak: boolean
  via: string
}

let overrides: Partial<Record<CraftApp, string>> = {}
const found = new Map<CraftApp, Promise<Tool | null>>()

export function setCraftCommands(o: { vectorcraftCommand?: string; designcraftCommand?: string }) {
  const next = { vectorcraft: o.vectorcraftCommand?.trim() || undefined, designcraft: o.designcraftCommand?.trim() || undefined }
  if (next.vectorcraft !== overrides.vectorcraft) found.delete('vectorcraft')
  if (next.designcraft !== overrides.designcraft) found.delete('designcraft')
  overrides = next
}

const splitCmd = (cmd: string) => (cmd.match(/"[^"]*"|\S+/g) ?? []).map((p) => p.replace(/^"|"$/g, ''))

function exec(cmd: string, args: string[], timeout = 120_000): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout, maxBuffer: 256 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (err) reject(Object.assign(err, { stdout: String(stdout), stderr: String(stderr) }))
      else resolve({ stdout: String(stdout), stderr: String(stderr) })
    }).stdin?.end()
  })
}

function onPath(file: string): string | null {
  for (const d of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!d) continue
    const f = path.join(d, file)
    if (existsSync(f)) return f
  }
  return null
}

async function detect(app: CraftApp): Promise<Tool | null> {
  const o = overrides[app]
  if (o) {
    const cli = splitCmd(o)
    const exe = cli[0]
    // the desktop app sits next to the cli: vectorcraft-cli → vectorcraft
    const gui = /-cli(\.exe)?$/i.test(exe) ? [exe.replace(/-cli(\.exe)?$/i, '$1'), ...cli.slice(1)] : null
    return { cli, gui: gui && (gui[0].includes(path.sep) ? existsSync(gui[0]) : true) ? gui : null, flatpak: false, via: o }
  }
  const exe = process.platform === 'win32' ? `${app}-cli.exe` : `${app}-cli`
  const p = onPath(exe)
  if (p) {
    const g = p.replace(/-cli(\.exe)?$/i, '$1')
    return { cli: [p], gui: existsSync(g) ? [g] : null, flatpak: false, via: p }
  }
  const dirs: string[] = []
  if (process.platform === 'win32') {
    for (const base of [process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs'), process.env.ProgramFiles, process.env['ProgramFiles(x86)']])
      if (base) dirs.push(path.join(base, NAME[app]), path.join(base, 'ArtCraft', NAME[app]))
  } else if (process.platform === 'darwin') {
    dirs.push(`/Applications/${NAME[app]}.app/Contents/MacOS`)
  }
  for (const d of dirs) {
    const f = path.join(d, exe)
    if (existsSync(f)) {
      const g = f.replace(/-cli(\.exe)?$/i, '$1')
      return { cli: [f], gui: existsSync(g) ? [g] : null, flatpak: false, via: f }
    }
  }
  if (process.platform === 'linux') {
    const id = `ai.storyteller.${app}`
    try {
      await exec('flatpak', ['info', id], 15_000)
      return { cli: ['flatpak', 'run', `--command=${app}-cli`, id], gui: ['flatpak', 'run', id], flatpak: true, via: `Flatpak ${id}` }
    } catch {
      /* not installed */
    }
  }
  return null
}

function tool(app: CraftApp): Promise<Tool | null> {
  let t = found.get(app)
  if (!t) found.set(app, (t = detect(app)))
  return t
}

export async function craftStatus(): Promise<CraftStatus> {
  const [v, d] = await Promise.all([tool('vectorcraft'), tool('designcraft')])
  return { vectorcraft: { found: !!v, via: v?.via ?? '' }, designcraft: { found: !!d, via: d?.via ?? '' } }
}

/** Run the cli; `dirs` are the folders it reads and writes (a Flatpak only sees what it is given). Returns the JSON lines of stdout. */
async function run(app: CraftApp, args: string[], dirs: string[]): Promise<Record<string, unknown>[]> {
  const t = await tool(app)
  if (!t) throw new Error(`${NAME[app]} was not found. Install it, or set the ${app}-cli command in Preferences`)
  let argv = [...t.cli.slice(1), ...args]
  if (t.flatpak) argv = ['run', ...[...new Set(dirs)].map((d) => `--filesystem=${d}`), ...t.cli.slice(2), ...args]
  let stdout: string
  try {
    stdout = (await exec(t.cli[0], argv)).stdout
  } catch (err) {
    const e = err as Error & { stderr?: string; stdout?: string; killed?: boolean }
    const why = (e.stderr || e.stdout || e.message).trim().split('\n').filter(Boolean).slice(-3).join(' · ')
    throw new Error(`${NAME[app]}: ${e.killed ? 'timed out' : why}`)
  }
  // one pretty-printed JSON document (info), or JSON lines (run, convert)
  try {
    const one = JSON.parse(stdout)
    if (one && typeof one === 'object' && !Array.isArray(one)) return [one]
  } catch {
    /* JSON lines */
  }
  return stdout
    .split('\n')
    .filter((l) => l.startsWith('{'))
    .flatMap((l) => {
      try {
        return [JSON.parse(l) as Record<string, unknown>]
      } catch {
        return []
      }
    })
}

// ---------------------------------------------------------------- rendering face files

const cacheDir = (dir: string) => path.join(dir, '.booklet', 'craft')
const hashOf = (rel: string) => createHash('sha1').update(rel).digest('hex').slice(0, 12)
const jobs = new Map<string, Promise<unknown>>()
/** One conversion per file version at a time: the faces of one layout document all ask at once after a save. */
function once<T>(key: string, fn: () => Promise<T>): Promise<T> {
  let j = jobs.get(key) as Promise<T> | undefined
  if (!j) {
    j = fn().finally(() => jobs.delete(key))
    jobs.set(key, j)
  }
  return j
}

/** Remove conversions of older versions of the file. */
async function prune(dir: string, hash: string, keep: string) {
  const names = await fs.readdir(cacheDir(dir)).catch(() => [] as string[])
  for (const n of names) if (n.startsWith(hash) && !n.startsWith(keep)) await fs.rm(path.join(cacheDir(dir), n), { recursive: true, force: true })
}

interface VectorInfo {
  pages: CraftPage[]
  warnings: string[]
}

async function vectorInfo(abs: string, dir: string): Promise<VectorInfo> {
  const [r] = await run('vectorcraft', ['info', abs], [dir])
  const boards = (r?.artboards as { name: string; rect: number[] }[] | undefined) ?? []
  return {
    pages: boards.map((b, index) => ({ index, name: b.name, wMm: mmOf(b.rect[2] - b.rect[0]), hMm: mmOf(b.rect[3] - b.rect[1]) })),
    warnings: ((r?.warnings as unknown[]) ?? []).map(String)
  }
}

async function renderVector(dir: string, abs: string, key: string, page: number): Promise<CraftRender> {
  const base = path.join(cacheDir(dir), key)
  const infoFile = `${base}.json`
  const info: VectorInfo = existsSync(infoFile)
    ? JSON.parse(await fs.readFile(infoFile, 'utf8'))
    : await once(infoFile, async () => {
        const i = await vectorInfo(abs, dir)
        await fs.writeFile(infoFile, JSON.stringify(i))
        return i
      })
  if (!info.pages.length) throw new Error('The file has no artboards')
  const idx = Math.max(0, Math.min(info.pages.length - 1, page))
  const warnings = [...info.warnings]
  if (page !== idx) warnings.push(`Artboard ${page + 1} does not exist (the file has ${info.pages.length}); showing ${idx + 1}`)
  const ab = info.pages[idx]
  const out = `${base}-a${idx}.psd`
  if (!existsSync(out))
    await once(out, async () => {
      const ppi = Math.max(72, Math.min(300, Math.round((TARGET_PX * 25.4) / Math.max(ab.wMm, ab.hMm, 1))))
      const [r] = await run('vectorcraft', ['convert', abs, out, '--artboard', String(idx), '--ppi', String(ppi)], [dir])
      for (const w of (r?.warnings as unknown[]) ?? []) warnings.push(String(w))
    })
  return { kind: 'vector', data: bufOf(await fs.readFile(out)), page: idx, pages: info.pages, warnings }
}

interface LayoutRender {
  pages: (CraftPage & { file: string; bleedMm: [number, number, number, number]; links: string[] })[]
  warnings: string[]
}

const LAYOUT_PPI = 200

async function renderLayoutDoc(dir: string, abs: string, folder: string): Promise<LayoutRender> {
  await fs.mkdir(folder, { recursive: true })
  const res = await run(
    'designcraft',
    [
      'run',
      '--cmd', `file.open=${JSON.stringify({ path: abs })}`,
      '--cmd', 'layout.documentSetup={}',
      '--cmd', 'document.inspect={}',
      '--cmd', `file.exportPng=${JSON.stringify({ path: path.join(folder, 'page.png'), ppi: LAYOUT_PPI, bleed: true, transparent: true })}`
    ],
    [dir]
  )
  const steps = res.filter((r) => !('wrote' in r))
  const [opened, setup, doc, exp] = steps as Record<string, any>[]
  const bl: number[] = setup?.bleed ?? [0, 0, 0, 0] // top, bottom, inside, outside (pt)
  const files = new Map<number, string>(((exp?.files ?? []) as { page: number; path: string }[]).map((f) => [f.page, f.path]))
  const pages: LayoutRender['pages'] = []
  for (const sp of (doc?.spreads ?? []) as { pages: { bounds: number[]; index: number; name: string; side: string }[] }[])
    for (const pg of sp.pages) {
      const [x0, y0, x1, y1] = pg.bounds
      // inside / outside become left / right by the page's side (single pages: inside is left)
      const [l, r] = pg.side === 'left' ? [bl[3], bl[2]] : [bl[2], bl[3]]
      pages.push({
        index: pg.index,
        name: pg.name,
        wMm: mmOf(x1 - x0),
        hMm: mmOf(y1 - y0),
        file: files.get(pg.index + 1) ?? '',
        links: [],
        bleedMm: [mmOf(bl[0]), mmOf(r), mmOf(bl[1]), mmOf(l)]
      })
    }
  pages.sort((a, b) => a.index - b.index)
  // linked graphics per page, so a face showing a page updates when a PSD placed on it changes
  for (const a of await linkUses(dir, abs).catch(() => []))
    for (const u of a.uses) pages.find((p) => p.index === u.pageIndex)?.links.push(a.path)
  const warnings = [...((opened?.warnings ?? []) as unknown[]), ...((exp?.warnings ?? []) as unknown[])].map(String)
  return { pages, warnings }
}

async function renderLayout(dir: string, abs: string, key: string, page: number): Promise<CraftRender> {
  const folder = path.join(cacheDir(dir), key)
  const meta = path.join(folder, 'pages.json')
  const doc: LayoutRender = existsSync(meta)
    ? JSON.parse(await fs.readFile(meta, 'utf8'))
    : await once(meta, async () => {
        const d = await renderLayoutDoc(dir, abs, folder)
        await fs.writeFile(meta, JSON.stringify(d))
        return d
      })
  if (!doc.pages.length) throw new Error('The document has no pages')
  const idx = Math.max(0, Math.min(doc.pages.length - 1, page))
  const warnings = [...doc.warnings]
  if (page !== idx) warnings.push(`Page ${page + 1} does not exist (the document has ${doc.pages.length}); showing ${idx + 1}`)
  const pg = doc.pages[idx]
  if (!pg.file) throw new Error(`Page ${idx + 1} was not exported`)
  return {
    kind: 'layout',
    data: bufOf(await fs.readFile(pg.file)),
    page: idx,
    pages: doc.pages.map(({ index, name, wMm, hMm }) => ({ index, name, wMm, hMm })),
    bleedMm: pg.bleedMm,
    links: pg.links ?? [],
    warnings
  }
}

const bufOf = (b: Buffer) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer

/** Render one artboard / page of a face file (abs: inside dir). Results are cached per file version. */
export async function renderCraft(dir: string, abs: string, rel: string, kind: 'vector' | 'layout', page = 0): Promise<CraftRender> {
  const st = await fs.stat(abs)
  const hash = hashOf(rel)
  let key = `${hash}-${Math.round(st.mtimeMs)}-${st.size}`
  await fs.mkdir(cacheDir(dir), { recursive: true })
  // a layout document is also out of date when a file placed in it changed (the links of its last render)
  const linksFile = path.join(cacheDir(dir), `links-${hash}.json`)
  if (kind === 'layout') {
    const links: string[] = existsSync(linksFile) ? JSON.parse(await fs.readFile(linksFile, 'utf8')) : []
    const times = await Promise.all(links.map((l) => fs.stat(l).then((x) => Math.round(x.mtimeMs), () => 0)))
    if (times.length) key += `-${createHash('sha1').update(times.join(',')).digest('hex').slice(0, 8)}`
  }
  const r = kind === 'vector' ? await renderVector(dir, abs, key, page) : await renderLayout(dir, abs, key, page)
  if (kind === 'layout') {
    const all = [...new Set((await readLinks(path.join(cacheDir(dir), key, 'pages.json'))).sort())]
    await fs.writeFile(linksFile, JSON.stringify(all))
  }
  void prune(dir, hash, key)
  return r
}

async function readLinks(meta: string): Promise<string[]> {
  try {
    return (JSON.parse(await fs.readFile(meta, 'utf8')) as LayoutRender).pages.flatMap((p) => p.links ?? [])
  } catch {
    return []
  }
}

/** Artboards / pages of a face file, without rendering them (a layout document is rendered once anyway). */
export async function craftPages(dir: string, abs: string, rel: string, kind: 'vector' | 'layout'): Promise<CraftPage[]> {
  return (await renderCraft(dir, abs, rel, kind, 0)).pages
}

// ---------------------------------------------------------------- creating files

/** Write a .vectorcraft (or any writable format VectorCraft picks by extension) from SVG markup. */
export async function createVector(dir: string, absOut: string, svg: string): Promise<void> {
  await fs.mkdir(cacheDir(dir), { recursive: true })
  await fs.mkdir(path.dirname(absOut), { recursive: true })
  const tmp = path.join(cacheDir(dir), `new-${Date.now()}.svg`)
  await fs.writeFile(tmp, svg)
  try {
    await run('vectorcraft', ['convert', tmp, absOut], [dir])
  } finally {
    await fs.rm(tmp, { force: true })
  }
}

export interface LayoutPageSpec {
  wMm: number
  hMm: number
  /** Guides image (bleed box) for the non-printing "_Booklet guides" layer. */
  guides?: ArrayBuffer
  /** Fold lines, mm from the page's left trim. */
  folds?: number[]
}

/** Write a DesignCraft document with one page per spec (sizes of their own), the guides on a locked non-printing layer. */
export async function createLayout(dir: string, absOut: string, pages: LayoutPageSpec[], bleedMm: number, safeMm: number, title: string): Promise<void> {
  if (!pages.length) throw new Error('No pages')
  const pt = (mm: number) => (mm * 72) / 25.4
  const tmp = path.join(cacheDir(dir), `new-${Date.now()}`)
  await fs.mkdir(tmp, { recursive: true })
  await fs.mkdir(path.dirname(absOut), { recursive: true })
  try {
    const b = pt(bleedMm)
    const steps: string[] = [
      `file.new=${JSON.stringify({ width: pt(pages[0].wMm), height: pt(pages[0].hMm), pages: pages.length, facingPages: false, bleed: b, margins: pt(safeMm), units: 'millimeters', title })}`
    ]
    pages.forEach((p, i) => {
      if (i && (p.wMm !== pages[0].wMm || p.hMm !== pages[0].hMm)) steps.push(`layout.pageSize=${JSON.stringify({ pages: [i + 1], width: pt(p.wMm), height: pt(p.hMm) })}`)
    })
    const layerStep = steps.length
    steps.push(`layer.new=${JSON.stringify({ name: '_Booklet guides' })}`)
    for (const [i, p] of pages.entries()) {
      if (p.guides) {
        const f = path.join(tmp, `guides-${i}.png`)
        await fs.writeFile(f, new Uint8Array(p.guides))
        steps.push(`file.place=${JSON.stringify({ path: f, embed: true, spread: i, x: -b, y: -b, width: pt(p.wMm) + 2 * b })}`)
      }
      for (const x of p.folds ?? []) steps.push(`guide.add=${JSON.stringify({ orientation: 'vertical', position: pt(x), spread: i })}`)
    }
    steps.push(`layer.set=${JSON.stringify({ id: `$${layerStep}.id`, printable: false, locked: true })}`)
    steps.push(`layer.set=${JSON.stringify({ id: 1, name: 'Artwork' })}`, `layer.activate=${JSON.stringify({ id: 1 })}`)
    steps.push(`file.save=${JSON.stringify({ path: absOut })}`)
    await run('designcraft', ['run', ...steps.flatMap((s) => ['--cmd', s])], [dir])
  } finally {
    await fs.rm(tmp, { recursive: true, force: true })
  }
}

export interface PlaceArtItem {
  /** 0-based page of the document. */
  page: number
  /** Absolute path of the face's art (PSD, or a vector file DesignCraft places: .ai, .pdf, .svg, .eps). */
  abs: string
  /** The art covers the face's trim + this bleed. */
  bleedMm: number
}

export const ART_LAYER = 'Face art (linked from Booklet)'

/**
 * Place each face's art, linked, on its page of a layout document (bleed box), on a locked layer under the others,
 * so the document shows the whole booklet. Art already placed on its page is skipped. Saves the document.
 */
export async function placeArt(dir: string, absDoc: string, items: PlaceArtItem[]): Promise<{ placed: number; skipped: number; warnings: string[] }> {
  const pt = (mm: number) => (mm * 72) / 25.4
  const open = `file.open=${JSON.stringify({ path: absDoc })}`
  const read = await run('designcraft', ['run', '--cmd', open, '--cmd', 'document.inspect={}'], [dir])
  const doc = read.filter((r) => !('wrote' in r))[1] as Record<string, any>
  const pages = new Map<number, { spread: number; x: number; y: number }>()
  for (const sp of (doc?.spreads ?? []) as { index: number; pages: { index: number; bounds: number[] }[] }[])
    for (const pg of sp.pages) pages.set(pg.index, { spread: sp.index, x: pg.bounds[0], y: pg.bounds[1] })
  // what is already placed where: page items of image kind whose link path matches
  const placedOn = new Set<string>()
  const assets = await linkUses(dir, absDoc)
  for (const a of assets) for (const u of a.uses) placedOn.add(`${u.pageIndex}|${a.path}`)
  const layers = (doc?.layers ?? []) as { id: number; name: string; locked: boolean }[]
  const artLayer = layers.find((l) => l.name === ART_LAYER)
  const out: string[] = [open]
  const layerRef = artLayer ? artLayer.id : `$${out.length}.id`
  if (!artLayer) out.push(`layer.new=${JSON.stringify({ name: ART_LAYER })}`)
  else out.push(`layer.set=${JSON.stringify({ id: artLayer.id, locked: false })}`)
  out.push(`layer.activate=${JSON.stringify({ id: layerRef })}`)
  let placed = 0
  let skipped = 0
  const warnings: string[] = []
  for (const it of items) {
    const pg = pages.get(it.page)
    if (!pg) {
      warnings.push(`${path.basename(it.abs)}: the document has no page ${it.page + 1}`)
      skipped++
      continue
    }
    if (placedOn.has(`${it.page}|${it.abs}`) || !existsSync(it.abs)) {
      skipped++
      continue
    }
    // the art's width is the face's unfolded width + bleed: read from the page bounds
    const pgInfo = (doc.spreads as any[]).flatMap((s) => s.pages).find((p: any) => p.index === it.page)
    const wPt = pgInfo.bounds[2] - pgInfo.bounds[0]
    const b = pt(it.bleedMm)
    out.push(`file.place=${JSON.stringify({ path: it.abs, spread: pg.spread, x: pg.x - b, y: pg.y - b, width: wPt + 2 * b })}`)
    placed++
  }
  if (!placed) return { placed, skipped, warnings }
  out.push(`layer.set=${JSON.stringify({ id: layerRef, locked: true })}`)
  out.push(`layer.move=${JSON.stringify({ id: layerRef, to: artLayer ? layers.length - 1 : layers.length })}`)
  const artwork = layers.find((l) => l.name === 'Artwork') ?? layers.find((l) => !l.name.startsWith('_') && l.name !== ART_LAYER)
  if (artwork) out.push(`layer.activate=${JSON.stringify({ id: artwork.id })}`)
  out.push('file.save={}')
  await run('designcraft', ['run', ...out.flatMap((s) => ['--cmd', s])], [dir, ...items.map((i) => path.dirname(i.abs))])
  return { placed, skipped, warnings }
}

/** The document's linked graphics and the pages they are on (links.list prints a JSON array). */
async function linkUses(dir: string, absDoc: string): Promise<{ path: string; uses: { pageIndex: number }[] }[]> {
  const t = await tool('designcraft')
  if (!t) return []
  const args = ['run', '--cmd', `file.open=${JSON.stringify({ path: absDoc })}`, '--cmd', 'links.list={}']
  const argv = t.flatpak ? ['run', `--filesystem=${dir}`, ...t.cli.slice(2), ...args] : [...t.cli.slice(1), ...args]
  const { stdout } = await exec(t.cli[0], argv)
  const line = stdout.split('\n').find((l) => l.startsWith('['))
  try {
    return line ? JSON.parse(line) : []
  } catch {
    return []
  }
}

/** Save a DesignCraft-readable document (e.g. InDesign .indd) as .designcraft, so it can be edited and watched. */
export async function convertLayout(dir: string, absIn: string, absOut: string): Promise<string[]> {
  const res = await run('designcraft', ['run', '--cmd', `file.open=${JSON.stringify({ path: absIn })}`, '--cmd', `file.saveAs=${JSON.stringify({ path: absOut })}`], [dir, path.dirname(absIn)])
  return res.flatMap((r) => ((r.warnings as unknown[]) ?? []).map(String))
}

/** Open a face file in the app that edits it. Returns an error message, or null. */
export async function openInApp(app: CraftApp, abs: string, dir: string, fallback: (abs: string) => Promise<string>): Promise<string | null> {
  const t = await tool(app)
  if (!t?.gui) return (await fallback(abs)) || null
  let argv = [...t.gui.slice(1), abs]
  if (t.flatpak) argv = ['run', `--filesystem=${dir}`, ...t.gui.slice(2), abs]
  try {
    const child = spawn(t.gui[0], argv, { detached: true, stdio: 'ignore' })
    child.on('error', () => void fallback(abs))
    child.unref()
    return null
  } catch (err) {
    return String(err)
  }
}
