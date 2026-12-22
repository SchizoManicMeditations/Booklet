import { app, BrowserWindow, dialog, ipcMain, Menu, net, protocol, shell } from 'electron'
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { pathToFileURL } from 'node:url'
import { watch, type FSWatcher } from 'chokidar'
import { faceFileKind, newProject } from '@shared/defaults'
import type { AppSettings, CollabEvent, CollabPresence, CollabStatus, CraftRender, FileStat, McpStatus, MoodInboxEntry, Project, ProjectOpenResult, PsdInfo, PullMode, ToolResult, ToolSpec } from '@shared/types'
import { convertLayout, craftStatus, createLayout, createVector, openInApp, placeArt, renderCraft, setCraftCommands, type LayoutPageSpec } from './crafts'
import { McpServer } from './mcp'
import { checkForUpdates, cleanUpdateLeftovers } from './updater'
import { CollabSession, noteOpenedInEditor } from './collab'
import { VersionStore } from './versions'

const PROJECT_FILE = 'booklet.json'
const CACHE_DIR = '.booklet/previews'
const MASK_CHANNELS = ['cut', 'foil', 'spotuv', 'emboss', 'white', 'diecut']
const MCP_PORT = 3917
const IMAGE_EXT = /\.(png|jpe?g|webp|gif|avif|bmp)$/i
const MAX_IMAGE = 60 * 1024 * 1024
const mimeOf = (f: string) => {
  const e = f.toLowerCase().split('.').pop()!
  return e === 'jpg' || e === 'jpeg' ? 'image/jpeg' : e === 'bmp' ? 'image/bmp' : `image/${e}`
}

protocol.registerSchemesAsPrivileged([
  { scheme: 'bkt', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }
])

let win: BrowserWindow | null = null
let watcher: FSWatcher | null = null
/** Desktop, Documents, … (top level only): an editor that saves a face there instead of faces/ is caught */
let elsewhereWatcher: FSWatcher | null = null
let collab: CollabSession | null = null
/** Directories the renderer has opened; file IPC is only allowed inside these. */
const openDirs = new Set<string>()

// ---------- settings ----------
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json')
let settings: AppSettings = { editorCommand: '', author: '', recent: [] }

async function loadSettings() {
  try {
    settings = { ...settings, ...JSON.parse(await fs.readFile(settingsFile(), 'utf8')) }
  } catch {
    /* first run */
  }
  if (!settings.author) settings.author = process.env.USER || process.env.USERNAME || 'me'
  setCraftCommands(settings)
}
async function saveSettings() {
  await fs.mkdir(path.dirname(settingsFile()), { recursive: true })
  await fs.writeFile(settingsFile(), JSON.stringify(settings, null, 2))
}
function pushRecent(dir: string) {
  settings.recent = [dir, ...settings.recent.filter((d) => d !== dir)].slice(0, 12)
  void saveSettings()
}

// ---------- helpers ----------
function inside(dir: string, rel: string): string {
  if (!openDirs.has(dir)) throw new Error('Project folder not open')
  const abs = path.resolve(dir, rel)
  if (abs !== dir && !abs.startsWith(dir + path.sep)) throw new Error('Path escapes project folder')
  return abs
}

let tmpN = 0
async function writeAtomic(abs: string, data: string | Uint8Array) {
  await fs.mkdir(path.dirname(abs), { recursive: true })
  // unique per write: an autosave and a save-before-version can overlap
  const tmp = `${abs}.tmp-${process.pid}-${++tmpN}`
  await fs.writeFile(tmp, data)
  await fs.rename(tmp, abs)
}

async function readProject(dir: string): Promise<ProjectOpenResult> {
  const project = JSON.parse(await fs.readFile(path.join(dir, PROJECT_FILE), 'utf8')) as Project
  const previews: ProjectOpenResult['previews'] = {}
  const cache = path.join(dir, CACHE_DIR)
  if (existsSync(cache)) {
    for (const f of await fs.readdir(cache)) {
      if (!f.endsWith('.png') || f.includes('--')) continue
      const key = f.slice(0, -4)
      const st = await fs.stat(path.join(cache, f))
      let info: PsdInfo | null = null
      try {
        info = JSON.parse(await fs.readFile(path.join(cache, key + '.json'), 'utf8'))
      } catch {
        /* no info */
      }
      previews[key] = { mtime: st.mtimeMs, info }
    }
  }
  openDirs.add(dir)
  pushRecent(dir)
  win?.setTitle(`${project.name} — Booklet Builder`)
  return { dir, project, previews }
}

// ---------- window ----------
function createWindow() {
  win = new BrowserWindow({
    width: 1600,
    height: 980,
    minWidth: 1000,
    minHeight: 640,
    backgroundColor: '#a7a7a7',
    autoHideMenuBar: true,
    title: 'Booklet Builder',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true
    }
  })
  Menu.setApplicationMenu(process.platform === 'darwin' ? macMenu() : null)
  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.once('did-finish-load', () => {
    if (pendingPack) win?.webContents.send('open-pack', pendingPack)
    pendingPack = null
  })
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(path.join(__dirname, '../renderer/index.html'))
}

/**
 * The app's menus live in the window; macOS still needs a menu bar, or Cmd+Q and Cmd+C/V in text fields do nothing.
 * Edit items only reach text fields: the page handles Cmd+Z etc. itself elsewhere (and preventDefault keeps them from the menu).
 * No Hide item: Cmd+H is View Extras, as in Photoshop.
 */
function macMenu() {
  return Menu.buildFromTemplate([
    { role: 'appMenu', submenu: [{ role: 'about' }, { type: 'separator' }, { role: 'services' }, { type: 'separator' }, { role: 'quit' }] },
    {
      role: 'editMenu',
      submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }]
    },
    { role: 'windowMenu', submenu: [{ role: 'minimize' }, { role: 'zoom' }, { type: 'separator' }, { role: 'togglefullscreen' }, { role: 'close' }] }
  ])
}

// ---------- IPC ----------
function registerIpc() {
  ipcMain.handle('project:create', async (_e, name: string, parentDir?: string) => {
    let parent = parentDir ? path.resolve(parentDir.replace(/^~(?=$|[\\/])/, app.getPath('home'))) : null
    if (!parent) {
      const r = await dialog.showOpenDialog(win!, {
        title: 'Choose where to create the booklet folder',
        properties: ['openDirectory', 'createDirectory']
      })
      if (r.canceled || !r.filePaths[0]) return null
      parent = r.filePaths[0]
    }
    const safe = name.trim().replace(/[\\/:*?"<>|]+/g, '-') || 'Booklet'
    const dir = path.join(parent, safe)
    if (existsSync(path.join(dir, PROJECT_FILE))) {
      if (parentDir) throw new Error(`A booklet already exists at ${dir}`)
      await dialog.showMessageBox(win!, { type: 'warning', message: 'A booklet already exists there.', detail: dir })
      return null
    }
    await fs.mkdir(path.join(dir, 'faces'), { recursive: true })
    await writeAtomic(path.join(dir, PROJECT_FILE), JSON.stringify(newProject(name), null, 2))
    return readProject(dir)
  })

  ipcMain.handle('project:open', async (_e, dir?: string) => {
    if (!dir) {
      const r = await dialog.showOpenDialog(win!, { title: 'Open booklet folder', properties: ['openDirectory'] })
      if (r.canceled || !r.filePaths[0]) return null
      dir = r.filePaths[0]
    }
    dir = path.resolve(dir)
    if (!existsSync(path.join(dir, PROJECT_FILE))) {
      await dialog.showMessageBox(win!, { type: 'warning', message: 'No booklet.json in that folder.', detail: dir })
      settings.recent = settings.recent.filter((d) => d !== dir)
      void saveSettings()
      return null
    }
    return readProject(dir)
  })

  ipcMain.handle('project:save', async (_e, dir: string, project: Project) => {
    await writeAtomic(inside(dir, PROJECT_FILE), JSON.stringify(project, null, 2))
  })

  ipcMain.handle('project:watch', async (_e, dir: string) => {
    inside(dir, '.')
    await watcher?.close()
    const facesDir = path.join(dir, 'faces')
    await fs.mkdir(facesDir, { recursive: true })
    watcher = watch(facesDir, {
      ignoreInitial: true,
      depth: 2,
      awaitWriteFinish: { stabilityThreshold: 350, pollInterval: 100 },
      ignored: (p: string) => /\.tmp-[\d-]+$|~$|\.swp$/.test(p)
    })
    const send = (abs: string) => {
      if (!/\.(psd|psb|png)$/i.test(abs) && !faceFileKind(abs)) return
      win?.webContents.send('face-file-changed', path.relative(dir, abs).split(path.sep).join('/'))
    }
    watcher.on('add', send).on('change', send)

    // An editor that "saves" a face file into Desktop / Documents / Pictures / Downloads instead of faces/ (PhotoCraft's
    // Save As starts there): offer to bring it in, else nobody (the preview, the session) ever sees the change.
    await elsewhereWatcher?.close()
    const places = (['desktop', 'documents', 'pictures', 'downloads'] as const)
      .map((k) => {
        try {
          return app.getPath(k)
        } catch {
          return ''
        }
      })
      .filter((p) => p && existsSync(p) && path.resolve(p) !== path.resolve(facesDir))
    elsewhereWatcher = watch([...new Set(places)], { ignoreInitial: true, depth: 0, awaitWriteFinish: { stabilityThreshold: 600, pollInterval: 150 } })
    const lastAsked = new Map<string, number>()
    const elsewhere = (abs: string) => {
      const name = path.basename(abs)
      if (!faceFileKind(name) || !existsSync(path.join(facesDir, name))) return
      if (Date.now() - (lastAsked.get(abs) ?? 0) < 20000) return
      lastAsked.set(abs, Date.now())
      win?.webContents.send('face-saved-elsewhere', abs, `faces/${name}`)
    }
    elsewhereWatcher.on('add', elsewhere).on('change', elsewhere)
  })
  /** Move a face file saved outside the booklet into faces/ (the copy there goes to .booklet/replaced/ first). */
  ipcMain.handle('face:adopt', async (_e, dir: string, abs: string, rel: string) => {
    const to = inside(dir, rel)
    if (!rel.startsWith('faces/') || !existsSync(abs)) throw new Error('That file is gone')
    if (existsSync(to)) {
      const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)
      const keep = inside(dir, `.booklet/replaced/${stamp}/${rel}`)
      await fs.mkdir(path.dirname(keep), { recursive: true })
      await fs.copyFile(to, keep)
    }
    await writeAtomic(to, await fs.readFile(abs))
    await fs.rm(abs, { force: true })
  })

  ipcMain.handle('fs:read', async (_e, dir: string, rel: string) => {
    const buf = await fs.readFile(inside(dir, rel))
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
  })
  ipcMain.handle('fs:write', async (_e, dir: string, rel: string, data: ArrayBuffer) => {
    await writeAtomic(inside(dir, rel), new Uint8Array(data))
  })
  ipcMain.handle('fs:stat', async (_e, dir: string, rels: string[]): Promise<FileStat[]> =>
    Promise.all(
      rels.map(async (rel) => {
        try {
          const st = await fs.stat(inside(dir, rel))
          return { rel, exists: true, mtime: st.mtimeMs }
        } catch {
          return { rel, exists: false, mtime: 0 }
        }
      })
    )
  )

  ipcMain.handle('preview:write', async (_e, dir: string, key: string, png: ArrayBuffer, info: PsdInfo, masks: Record<string, ArrayBuffer> | null) => {
    if (!/^[\w-]+$/.test(key)) throw new Error('bad key')
    await writeAtomic(inside(dir, `${CACHE_DIR}/${key}.png`), new Uint8Array(png))
    // one mask PNG per channel (#cut and the finishes); stale ones are removed
    for (const ch of MASK_CHANNELS) {
      const abs = inside(dir, `${CACHE_DIR}/${key}--${ch}.png`)
      const data = masks?.[ch]
      if (data) await writeAtomic(abs, new Uint8Array(data))
      else await fs.rm(abs, { force: true })
    }
    await writeAtomic(inside(dir, `${CACHE_DIR}/${key}.json`), JSON.stringify(info, null, 2))
  })

  ipcMain.handle('editor:open', async (_e, dir: string, rel: string) => {
    const abs = inside(dir, rel)
    noteOpenedInEditor(abs)
    // vector files and layout documents open in VectorCraft / DesignCraft; the editor command is for PSDs
    const kind = faceFileKind(rel)
    if (kind === 'vector' || kind === 'layout') return openInApp(kind === 'vector' ? 'vectorcraft' : 'designcraft', abs, dir, (f) => shell.openPath(f))
    const cmd = settings.editorCommand.trim()
    if (!cmd) {
      const err = await shell.openPath(abs)
      return err || null
    }
    // Command may contain {file}; otherwise the file is appended. Simple quoting with "..."
    const parts = (cmd.match(/"[^"]*"|\S+/g) ?? []).map((p) => p.replace(/^"|"$/g, ''))
    const args = parts.slice(1).map((p) => p.replace('{file}', abs))
    if (!cmd.includes('{file}')) args.push(abs)
    try {
      const child = spawn(parts[0], args, { detached: true, stdio: 'ignore' })
      child.on('error', (err) => win?.webContents.send('menu', `toast:Editor failed: ${err.message}`))
      child.unref()
      return null
    } catch (err) {
      return String(err)
    }
  })
  ipcMain.handle('editor:reveal', async (_e, dir: string, rel: string) => {
    const abs = inside(dir, rel)
    if (existsSync(abs)) shell.showItemInFolder(abs)
    else void shell.openPath(path.dirname(abs))
  })

  ipcMain.handle('update:check', async () => checkForUpdates(win, false))
  ipcMain.handle('settings:get', async () => settings)
  ipcMain.handle('settings:set', async (_e, patch: Partial<AppSettings>) => {
    settings = { ...settings, ...patch }
    setCraftCommands(settings)
    await saveSettings()
    return settings
  })

  // ---------- VectorCraft / DesignCraft face files (main/crafts.ts) ----------
  ipcMain.handle('craft:status', async () => craftStatus())
  ipcMain.handle('craft:render', async (_e, dir: string, rel: string, page: number): Promise<CraftRender> => {
    const kind = faceFileKind(rel)
    if (kind !== 'vector' && kind !== 'layout') throw new Error(`${rel} is not a vector file or layout document`)
    return renderCraft(dir, inside(dir, rel), rel, kind, page)
  })
  ipcMain.handle('craft:place-art', async (_e, dir: string, rel: string, items: { page: number; rel: string; bleedMm: number }[]) =>
    placeArt(dir, inside(dir, rel), items.map((i) => ({ page: i.page, abs: inside(dir, i.rel), bleedMm: i.bleedMm })))
  )
  ipcMain.handle('craft:create-vector', async (_e, dir: string, rel: string, svg: string) => createVector(dir, inside(dir, rel), svg))
  ipcMain.handle('craft:create-layout', async (_e, dir: string, rel: string, pages: LayoutPageSpec[], bleedMm: number, safeMm: number, title: string) =>
    createLayout(dir, inside(dir, rel), pages, bleedMm, safeMm, title)
  )
  /** Bring a face file into the booklet: a dialog when src is empty; files outside faces/ are copied in, InDesign files converted. */
  ipcMain.handle('craft:import', async (_e, dir: string, src: string | undefined, kind: 'any' | 'layout') => {
    inside(dir, '.')
    let abs = src ? path.resolve(dir, src.replace(/^~(?=$|[\\/])/, app.getPath('home'))) : ''
    if (!abs) {
      const layout = { name: 'Layout documents (DesignCraft, InDesign, IDML)', extensions: ['designcraft', 'idml', 'indd', 'indt'] }
      const r = await dialog.showOpenDialog(win!, {
        title: kind === 'layout' ? 'Open a layout document: its pages become the booklet faces, in order' : 'Choose the art file for this face',
        properties: ['openFile'],
        filters:
          kind === 'layout'
            ? [layout]
            : [
                { name: 'Art files', extensions: ['psd', 'psb', 'vectorcraft', 'drawcraft', 'ai', 'ait', 'svg', 'svgz', 'pdf', 'eps', 'afdesign', 'designcraft', 'idml', 'indd', 'indt'] },
                { name: 'Photoshop / PhotoCraft', extensions: ['psd', 'psb'] },
                { name: 'Vector (VectorCraft, Illustrator, SVG, PDF)', extensions: ['vectorcraft', 'drawcraft', 'ai', 'ait', 'svg', 'svgz', 'pdf', 'eps', 'afdesign'] },
                layout
              ]
      })
      if (r.canceled || !r.filePaths[0]) return null
      abs = r.filePaths[0]
    }
    if (!existsSync(abs)) throw new Error(`${src} not found`)
    const fk = faceFileKind(abs)
    if (!fk) throw new Error(`${path.basename(abs)}: not a PSD, vector file or layout document`)
    if (kind === 'layout' && fk !== 'layout') throw new Error(`${path.basename(abs)} is not a layout document (.designcraft, .idml, .indd)`)
    const faces = path.join(dir, 'faces')
    const indesign = /\.ind[dt]$/i.test(abs)
    const warnings: string[] = []
    if (abs.startsWith(faces + path.sep) && !indesign) return { rel: path.relative(dir, abs).split(path.sep).join('/'), warnings }
    // copy (or convert) into faces/ so versions and packs carry it
    const stem = fileSafe(path.basename(abs).replace(/\.[^.]+$/, '')) || 'art'
    const ext = indesign ? '.designcraft' : path.extname(abs).toLowerCase()
    let out = path.join(faces, stem + ext)
    for (let i = 2; existsSync(out); i++) out = path.join(faces, `${stem}-${i}${ext}`)
    await fs.mkdir(faces, { recursive: true })
    if (indesign) {
      warnings.push(...(await convertLayout(dir, abs, out)))
      warnings.unshift(`InDesign file converted to ${path.basename(out)} (edit that one in DesignCraft)`)
    } else await fs.copyFile(abs, out)
    return { rel: path.relative(dir, out).split(path.sep).join('/'), warnings }
  })

  // ---------- moodboard ----------
  ipcMain.handle('mood:pick', async () => {
    const r = await dialog.showOpenDialog(win!, {
      title: 'Add images to the moodboard',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif', 'bmp'] }]
    })
    return r.canceled ? [] : r.filePaths
  })
  /** Read an image from a local path or an http(s) URL, for importing into the moodboard. */
  ipcMain.handle('mood:fetch', async (_e, src: string) => {
    if (/^https?:\/\//i.test(src)) {
      const res = await net.fetch(src)
      if (!res.ok) throw new Error(`${res.status} ${res.statusText}`)
      const type = res.headers.get('content-type') ?? ''
      if (!type.startsWith('image/') || type.includes('svg')) throw new Error(`Not a supported image (${type || 'unknown type'})`)
      const buf = await res.arrayBuffer()
      if (buf.byteLength > MAX_IMAGE) throw new Error('Image is larger than 60 MB')
      const name = decodeURIComponent(new URL(src).pathname.split('/').pop() || 'image')
      const ext = type.split('/')[1].split(';')[0].replace('jpeg', 'jpg')
      return { name: IMAGE_EXT.test(name) ? name : `${name}.${ext}`, data: buf }
    }
    const abs = path.resolve(src.replace(/^file:\/\//, '').replace(/^~(?=$|[\\/])/, app.getPath('home')))
    if (!IMAGE_EXT.test(abs)) throw new Error('Only png, jpg, webp, gif, avif or bmp images can be added')
    const st = await fs.stat(abs)
    if (st.size > MAX_IMAGE) throw new Error('Image is larger than 60 MB')
    const buf = await fs.readFile(abs)
    return { name: path.basename(abs), data: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) }
  })

  // ---------- browser inbox (Pinterest extension → bridge → here) ----------
  ipcMain.handle('mood:inbox', () => listInbox())
  ipcMain.handle('mood:inbox-read', async (_e, id: string) => {
    // Claim the entry first: rename succeeds for one window only, so two running instances can't both import it.
    await fs.rename(path.join(inboxDir(), `${checkInboxId(id)}.json`), claimedPath(id))
    const { meta } = await readInboxMeta(id)
    const buf = await fs.readFile(path.join(inboxDir(), meta.file))
    return { name: meta.file.replace(/^\d+-/, ''), data: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) }
  })
  ipcMain.handle('mood:inbox-done', async (_e, id: string, result?: { status: string; message: string }) => {
    const { meta } = await readInboxMeta(id).catch(() => ({ meta: null }))
    // the result first, so the bridge finds it as soon as the entry is gone
    if (result) await writeAtomic(path.join(inboxDir(), `.${checkInboxId(id)}.result.json`), JSON.stringify(result)).catch(() => {})
    if (meta) await fs.rm(path.join(inboxDir(), meta.file), { force: true })
    await fs.rm(path.join(inboxDir(), `${checkInboxId(id)}.json`), { force: true })
    await fs.rm(claimedPath(id), { force: true })
  })
  ipcMain.on('mood:target', (_e, dir: string | null, name?: string) => {
    inboxTarget = dir && openDirs.has(dir) ? { dir, name: name ?? path.basename(dir) } : null
    void writeInboxStatus()
  })

  // ---------- MCP ----------
  ipcMain.on('mcp:tools', (_e, tools: ToolSpec[]) => {
    rendererTools = tools
  })
  ipcMain.on('mcp:reply', (_e, id: number, result: ToolResult) => {
    const p = mcpPending.get(id)
    if (!p) return
    mcpPending.delete(id)
    clearTimeout(p.timer)
    p.resolve(result)
  })
  ipcMain.handle('mcp:status', () => mcpStatus())
  ipcMain.handle('mcp:set-enabled', async (_e, on: boolean, port?: number) => {
    settings.mcpEnabled = on
    envOverride = null
    if (port) settings.mcpPort = port
    await saveSettings()
    await applyMcp()
    return mcpStatus()
  })

  // SVG die-cut shapes: pick a file (no path) or read one given by path (absolute, or relative to the project)
  ipcMain.handle('svg:read', async (_e, src?: string, dir?: string) => {
    let abs = src
    if (!abs) {
      const r = await dialog.showOpenDialog(win!, { title: 'Die-cut shape (SVG)', properties: ['openFile'], filters: [{ name: 'SVG', extensions: ['svg'] }] })
      if (r.canceled || !r.filePaths[0]) return null
      abs = r.filePaths[0]
    } else if (!path.isAbsolute(abs)) {
      if (!dir) throw new Error('Relative SVG path needs an open project')
      abs = inside(dir, abs)
    }
    if (!/\.svg$/i.test(abs)) throw new Error('Not an .svg file')
    return { name: path.basename(abs), text: await fs.readFile(abs, 'utf8') }
  })

  // ---------- versions (see versions.ts) ----------
  const vs = (dir: string) => (inside(dir, '.'), new VersionStore(dir))
  // one history operation at a time per booklet (a switch must not interleave with a status scan)
  const queues = new Map<string, Promise<unknown>>()
  const locked = <T>(dir: string, fn: () => Promise<T>): Promise<T> => {
    const prev = queues.get(dir) ?? Promise.resolve()
    const next = prev.then(fn, fn)
    queues.set(dir, next.catch(() => undefined))
    return next
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const handle = <A extends any[]>(ch: string, fn: (dir: string, ...a: A) => Promise<unknown>) =>
    ipcMain.handle(ch, (_e, dir: string, ...a: A) => locked(dir, () => fn(dir, ...a)))
  const stamp = () => new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '').replace(/^(\d{8})(\d{4})$/, '$1-$2')
  const fileSafe = (s: string) => s.replace(/[\\/:*?"<>|\s]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'booklet'
  handle('versions:status', (dir: string) => vs(dir).status())
  handle('versions:log', async (dir: string, names?: string[]) => {
    const v = vs(dir)
    const refs = await v.refs()
    const heads = (names?.length ? names : Object.keys(refs.branches)).map((n) => refs.branches[n]?.head).filter(Boolean) as string[]
    return (await v.walk(heads)).map(({ tree: _t, ...c }) => c)
  })
  handle('versions:save', async (dir: string, message: string, allowEmpty?: boolean) => {
    const c = await vs(dir).save(message, settings.author, { allowEmpty })
    if (!c) return null
    const { tree: _t, ...info } = c
    return info
  })
  handle('versions:branch', (dir: string, name: string, from?: string, note?: string) => vs(dir).branch(name, settings.author, from, note))
  handle('versions:switch', (dir: string, name: string) => vs(dir).switchTo(name))
  handle('versions:restore', (dir: string, id: string) => vs(dir).restore(id))
  handle('versions:discard', (dir: string) => vs(dir).discard())
  handle('versions:meta', (dir: string, name: string, patch: { note?: string; rename?: string }) => vs(dir).setBranchMeta(name, patch))
  handle('versions:delete', (dir: string, name: string) => vs(dir).deleteBranch(name))
  handle('versions:tree', async (dir: string, id: string) => (await vs(dir).commit(id)).tree)
  handle('versions:blob', async (dir: string, hash: string) => {
    const b = await vs(dir).blob(hash)
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)
  })
  handle('versions:export', async (dir: string, names: string[], full: boolean, out?: string) => {
    const v = vs(dir)
    if (!out) {
      const refs = await v.refs()
      const label = full ? 'full' : (names[0] ?? refs.current)
      let name = 'booklet'
      try {
        name = JSON.parse(await fs.readFile(path.join(dir, PROJECT_FILE), 'utf8')).name ?? name
      } catch {
        /* default */
      }
      const r = await dialog.showSaveDialog(win!, {
        title: full ? 'Save the whole booklet as a pack' : 'Save variation pack',
        defaultPath: path.join(app.getPath('documents'), `${fileSafe(name)}-${fileSafe(label)}-${stamp()}.bkpack`),
        filters: [{ name: 'Booklet pack', extensions: ['bkpack'] }]
      })
      if (r.canceled || !r.filePath) return null
      out = r.filePath
    } else out = path.resolve(out.replace(/^~(?=$|[\\/])/, app.getPath('home')))
    return v.exportPack(out, names, full, settings.author)
  })
  const pickPack = async (file?: string) => {
    if (file) return path.resolve(file.replace(/^~(?=$|[\\/])/, app.getPath('home')))
    const r = await dialog.showOpenDialog(win!, { title: 'Open a booklet pack', properties: ['openFile'], filters: [{ name: 'Booklet pack', extensions: ['bkpack'] }] })
    return r.canceled ? null : (r.filePaths[0] ?? null)
  }
  ipcMain.handle('versions:peek', async (_e, file?: string) => {
    const f = await pickPack(file)
    if (!f) return null
    const { header } = await VersionStore.peek(f)
    return { file: f, project: header.project, by: header.by, at: header.at, full: header.full, variations: Object.keys(header.branches), versions: header.commits.length, files: header.objects.length }
  })
  ipcMain.handle('versions:import', async (_e, dir: string, file?: string) => {
    const f = await pickPack(file)
    if (!f) return null
    return locked(dir, () => vs(dir).importPack(f))
  })
  /** A teammate's first pack: make a booklet folder from it and open it. */
  ipcMain.handle('versions:open-pack', async (_e, file?: string, parentDir?: string) => {
    const f = await pickPack(file)
    if (!f) return null
    const { header } = await VersionStore.peek(f)
    if (!header.full) throw new Error(`This pack only has the new versions of ${Object.keys(header.branches).join(', ')}. Open the booklet first, then import it (or ask ${header.by} for a full pack)`)
    let parent = parentDir ? path.resolve(parentDir.replace(/^~(?=$|[\\/])/, app.getPath('home'))) : null
    if (!parent) {
      // Ask in words first: a folder picker straight after the file picker looks like the same dialog changing mode (Windows).
      const name = fileSafe(header.project || 'Booklet')
      const next = path.dirname(f)
      const q = await dialog.showMessageBox(win!, {
        type: 'question',
        message: `Open “${header.project || 'Booklet'}” from ${header.by || 'a teammate'}`,
        detail: `The pack becomes a booklet folder named “${name}”.\nPut it next to the pack, in:\n${next}`,
        buttons: ['Create it there', 'Choose another folder…', 'Cancel'],
        defaultId: 0,
        cancelId: 2
      })
      if (q.response === 2) return null
      if (q.response === 0) parent = next
      else {
        const r = await dialog.showOpenDialog(win!, {
          title: `Choose the folder to create “${name}” in`,
          buttonLabel: 'Create booklet here',
          defaultPath: next,
          properties: ['openDirectory', 'createDirectory']
        })
        if (r.canceled || !r.filePaths[0]) return null
        parent = r.filePaths[0]
      }
    }
    let dir = path.join(parent, fileSafe(header.project || 'Booklet'))
    for (let i = 2; existsSync(dir); i++) dir = path.join(parent, `${fileSafe(header.project || 'Booklet')}-${i}`)
    await fs.mkdir(dir, { recursive: true })
    openDirs.add(dir)
    const v = new VersionStore(dir)
    await v.importPack(f)
    const refs = await v.refs()
    await v.writeTree((await v.commit(refs.branches[refs.current].head)).tree)
    return readProject(dir)
  })

  // ---------- live session (see collab.ts) ----------
  const emitCollab = (e: CollabEvent) => win?.webContents.send('collab:event', e)
  const offStatus = (): CollabStatus => ({ state: 'off', role: null, code: null, addresses: [], me: null, peers: [] })
  ipcMain.handle('collab:status', () => collab?.statusObj() ?? offStatus())
  ipcMain.handle('collab:host', async (_e, dir: string, project: Project, opts: { direct?: boolean; port?: number }) => {
    inside(dir, '.')
    await collab?.leave()
    collab = await CollabSession.host(dir, project, settings.author, emitCollab, opts)
    return collab.statusObj()
  })
  ipcMain.handle('collab:join', async (_e, code: string, opts: { address?: string; bookletId?: number | null }) => {
    await collab?.leave()
    collab = null
    const { session, welcome } = await CollabSession.join(code, settings.author, emitCollab, opts)
    collab = session
    return welcome
  })
  // a guest with no copy yet: make the booklet folder from the host's booklet.json (or reuse a copy of the same booklet)
  ipcMain.handle('collab:place', async (_e, project: Project, parentDir?: string) => {
    let parent = parentDir ? path.resolve(parentDir.replace(/^~(?=$|[\\/])/, app.getPath('home'))) : null
    if (!parent) {
      const r = await dialog.showOpenDialog(win!, { title: `Where should "${project.name}" go? (a folder is made inside)`, properties: ['openDirectory', 'createDirectory'] })
      if (r.canceled || !r.filePaths[0]) return null
      parent = r.filePaths[0]
    }
    const safe = project.name.trim().replace(/[\\/:*?"<>|]+/g, '-') || 'Booklet'
    let dir = path.join(parent, safe)
    if (existsSync(path.join(dir, PROJECT_FILE))) {
      let same = false
      try {
        same = JSON.parse(await fs.readFile(path.join(dir, PROJECT_FILE), 'utf8')).createdAt === project.createdAt
      } catch {
        /* unreadable: treat as different */
      }
      if (!same) for (let n = 2; existsSync(path.join(dir, PROJECT_FILE)); n++) dir = path.join(parent, `${safe} ${n}`)
    }
    await fs.mkdir(path.join(dir, 'faces'), { recursive: true })
    await writeAtomic(path.join(dir, PROJECT_FILE), JSON.stringify(project, null, 2))
    return readProject(dir)
  })
  ipcMain.handle('collab:attach', async (_e, dir: string) => collab?.attach(inside(dir, '.') && dir))
  ipcMain.on('collab:op', (_e, cseq: number, ops) => collab?.sendOp(cseq, ops))
  ipcMain.on('collab:presence', (_e, p: CollabPresence) => collab?.sendPresence(p))
  ipcMain.handle('collab:pull', async (_e, rel: string, hash: string | null, size?: number, mode?: PullMode) => {
    if (!collab) throw new Error('Not in a session')
    return collab.pull(rel, hash, size, mode === 'theirs' || mode === 'mine' ? mode : 'safe')
  })
  ipcMain.handle('collab:leave', async () => {
    await collab?.leave()
    collab = null
    emitCollab({ t: 'status', status: offStatus() })
  })

  ipcMain.handle('dialog:confirm', async (_e, message: string, detail?: string, ok = 'OK') => {
    // smoke tests: BOOKLET_CONFIRM_TEST=yes|no answers without showing the dialog
    if (process.env.BOOKLET_CONFIRM_TEST) return console.log(`[confirm] ${message}`), process.env.BOOKLET_CONFIRM_TEST === 'yes'
    const r = await dialog.showMessageBox(win!, { type: 'question', message, detail, buttons: [ok, 'Cancel'], defaultId: 0, cancelId: 1 })
    return r.response === 0
  })
}

// ---------- browser inbox ----------
// The Pinterest → Booklet bridge (integrations/pinterest-to-booklet) downloads an image into this
// folder and writes <id>.json next to it last, as the commit marker. The open window imports it
// into the moodboard and removes both. With no project open, entries wait. .app.json tells the
// bridge whether the app is running and which booklet the images will go to.
interface InboxMeta {
  file: string
  title?: string
  url?: string
  page?: string
  site?: string
  alt?: string
  receivedAt?: number
}
const inboxDir = () => path.join(app.getPath('userData'), 'inbox')
const statusFile = () => path.join(inboxDir(), '.app.json')
let inboxWatcher: FSWatcher | null = null
let inboxTarget: { dir: string; name: string } | null = null

function checkInboxId(id: string) {
  if (!/^[\w.-]+$/.test(id) || id.startsWith('.')) throw new Error('bad inbox id')
  return id
}
const claimedPath = (id: string) => path.join(inboxDir(), `.${checkInboxId(id)}.claimed-${process.pid}.json`)
async function readInboxMeta(id: string) {
  const own = claimedPath(id)
  const file = existsSync(own) ? own : path.join(inboxDir(), `${checkInboxId(id)}.json`)
  const meta = JSON.parse(await fs.readFile(file, 'utf8')) as InboxMeta
  if (typeof meta.file !== 'string' || meta.file !== path.basename(meta.file) || !IMAGE_EXT.test(meta.file)) throw new Error(`inbox ${id}: bad file`)
  return { meta }
}
async function listInbox(): Promise<MoodInboxEntry[]> {
  let names: string[] = []
  try {
    names = await fs.readdir(inboxDir())
  } catch {
    return []
  }
  const out: MoodInboxEntry[] = []
  for (const n of names.filter((n) => n.endsWith('.json') && !n.startsWith('.')).sort()) {
    const id = n.slice(0, -5)
    try {
      const { meta } = await readInboxMeta(id)
      if (!existsSync(path.join(inboxDir(), meta.file))) continue
      const str = (v: unknown, max = 2000) => (typeof v === 'string' && v ? v.slice(0, max) : undefined)
      const httpOnly = (v: unknown) => (typeof v === 'string' && /^https?:\/\//i.test(v) ? v.slice(0, 2000) : undefined)
      out.push({
        id,
        title: str(meta.title, 200) ?? '',
        source: { url: httpOnly(meta.url) ?? '', page: httpOnly(meta.page), site: str(meta.site, 40), alt: str(meta.alt) },
        receivedAt: typeof meta.receivedAt === 'number' ? meta.receivedAt : Date.now()
      })
    } catch (err) {
      console.warn(`[inbox] skipping ${n}: ${err}`)
    }
  }
  return out
}
let statusWrite = Promise.resolve()
/** Serialized: the window and startup both write it, and writeAtomic's temp name is per process. */
function writeInboxStatus() {
  statusWrite = statusWrite.then(writeInboxStatusNow, writeInboxStatusNow)
  return statusWrite
}
async function writeInboxStatusNow() {
  const body = { pid: process.pid, exe: process.execPath, app: 'booklet-builder', project: inboxTarget?.dir ?? null, name: inboxTarget?.name ?? null, updatedAt: Date.now() }
  await writeAtomic(statusFile(), JSON.stringify(body, null, 2)).catch((e) => console.warn(`[inbox] ${e}`))
}
function pidAlive(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}
async function startInbox() {
  await fs.mkdir(inboxDir(), { recursive: true })
  await writeInboxStatus()
  for (const n of await fs.readdir(inboxDir()).catch(() => [] as string[])) {
    // claims by a window that is gone (crashed mid-import): put them back in the queue
    const m = n.match(/^\.(.+)\.claimed-(\d+)\.json$/)
    if (m && !pidAlive(Number(m[2]))) await fs.rename(path.join(inboxDir(), n), path.join(inboxDir(), `${m[1]}.json`)).catch(() => {})
  }
  // results nobody collected (the bridge stopped waiting): drop after an hour
  for (const n of await fs.readdir(inboxDir()).catch(() => [] as string[]))
    if (n.endsWith('.result.json')) {
      const f = path.join(inboxDir(), n)
      const st = await fs.stat(f).catch(() => null)
      if (st && Date.now() - st.mtimeMs > 3600_000) await fs.rm(f, { force: true })
    }
  inboxWatcher = watch(inboxDir(), { ignoreInitial: true, depth: 0, awaitWriteFinish: { stabilityThreshold: 200, pollInterval: 50 } })
  inboxWatcher.on('add', (p: string) => {
    if (p.endsWith('.json') && !path.basename(p).startsWith('.')) win?.webContents.send('mood-inbox')
  })
}

// ---------- MCP server ----------
let rendererTools: ToolSpec[] = []
let mcpCallId = 0
const mcpPending = new Map<number, { resolve: (r: ToolResult) => void; timer: NodeJS.Timeout }>()

function callRenderer(name: string, args: Record<string, unknown>): Promise<ToolResult> {
  if (!win || win.isDestroyed()) return Promise.resolve({ text: 'The Booklet Builder window is not open', isError: true })
  const id = ++mcpCallId
  return new Promise((resolve) => {
    // long enough for a confirm dialog the user has to answer
    const timer = setTimeout(() => {
      mcpPending.delete(id)
      resolve({ text: `${name} timed out`, isError: true })
    }, 120_000)
    mcpPending.set(id, { resolve, timer })
    win!.webContents.send('mcp:call', id, name, args)
  })
}

const mcp = new McpServer({
  version: app.getVersion(),
  tools: () => rendererTools,
  call: callRenderer,
  local: [
    {
      spec: {
        name: 'screenshot',
        title: 'Screenshot window',
        group: 'Query',
        readOnly: true,
        description: 'Capture the whole Booklet Builder window (2D layout, 3D preview, panels) as a PNG.',
        inputSchema: { type: 'object', properties: {} }
      },
      async run() {
        if (!win || win.isDestroyed()) return { text: 'Window is not open', isError: true }
        // A background window stops painting: lift throttling and force a fresh frame so the capture is current.
        const wc = win.webContents
        wc.setBackgroundThrottling(false)
        wc.invalidate()
        await new Promise((r) => setTimeout(r, 300))
        const img = await wc.capturePage()
        wc.setBackgroundThrottling(true)
        const small = img.getSize().width > 1600 ? img.resize({ width: 1600 }) : img
        return { image: small.toPNG().toString('base64') }
      }
    }
  ]
})

/** BOOKLET_MCP=1 forces the server on for this run, =0 off, =<port> on at that port. Not saved. */
const envMcp = process.env.BOOKLET_MCP
const envPort = envMcp && /^\d{4,5}$/.test(envMcp) ? Number(envMcp) : 0
let envOverride = envMcp === undefined ? null : envMcp !== '0'
const mcpWanted = () => envOverride ?? !!settings.mcpEnabled
const mcpPortWanted = () => envPort || settings.mcpPort || MCP_PORT

function mcpStatus(): McpStatus {
  const port = mcp.running ? mcp.port : mcpPortWanted()
  return { enabled: mcpWanted(), running: mcp.running, port, url: `http://127.0.0.1:${port}/mcp`, error: mcp.error }
}

async function applyMcp() {
  const want = mcpWanted()
  const port = mcpPortWanted()
  if (!want) return mcp.stop()
  if (mcp.running && mcp.port === port) return
  await mcp.start(port)
  console.log(mcp.running ? `[mcp] listening on ${mcpStatus().url}` : `[mcp] ${mcp.error}`)
}

// ---------- bkt:// protocol: serves preview cache of open projects ----------
// bkt://preview/<base64url(dir)>/<key>.png
function registerProtocol() {
  protocol.handle('bkt', async (req) => {
    const url = new URL(req.url)
    const [, enc, file] = url.pathname.split('/')
    const dir = Buffer.from(enc ?? '', 'base64url').toString('utf8')
    // bkt://file/<base64url(dir)>/<rel path> : moodboard images and their cached thumbnails
    if (url.host === 'file') {
      const rel = decodeURIComponent(url.pathname.split('/').slice(2).join('/'))
      if (!openDirs.has(dir) || !/^(moodboard|\.booklet\/mood)\/[^/]+$/.test(rel) || !IMAGE_EXT.test(rel)) return new Response('not found', { status: 404 })
      const abs = path.join(dir, rel)
      if (!existsSync(abs)) return new Response('not found', { status: 404 })
      const res = await net.fetch(pathToFileURL(abs).toString())
      return new Response(res.body, { headers: { 'content-type': mimeOf(rel), 'cache-control': 'max-age=31536000, immutable', 'access-control-allow-origin': '*' } })
    }
    if ((url.host !== 'preview' && url.host !== 'vpreview') || !openDirs.has(dir) || !/^[\w-]+\.png$/.test(file ?? '')) {
      return new Response('not found', { status: 404 })
    }
    // vpreview: previews of files in the version history, by content hash
    const abs = path.join(dir, url.host === 'vpreview' ? '.versions/previews' : CACHE_DIR, file!)
    if (!existsSync(abs)) return new Response('not found', { status: 404 })
    const res = await net.fetch(pathToFileURL(abs).toString())
    return new Response(res.body, { headers: { 'content-type': 'image/png', 'cache-control': 'no-store', 'access-control-allow-origin': '*' } })
  })
}

// ---------- one window; a double-clicked .bkpack goes to it ----------
const packArg = (argv: string[]) => argv.find((a) => /\.bkpack$/i.test(a) && existsSync(a))
let pendingPack = packArg(process.argv) ?? null
if (!process.env.BOOKLET_AUTOTEST && !app.requestSingleInstanceLock()) app.quit()
app.on('second-instance', (_e, argv) => {
  if (win) {
    if (win.isMinimized()) win.restore()
    win.focus()
  }
  const f = packArg(argv)
  if (f) win?.webContents.send('open-pack', f)
})
app.on('open-file', (e, f) => {
  // macOS hands files over this way
  if (!/\.bkpack$/i.test(f)) return
  e.preventDefault()
  if (win) win.webContents.send('open-pack', f)
  else pendingPack = f
})

app.whenReady().then(async () => {
  await loadSettings()
  void applyMcp()
  registerProtocol()
  registerIpc()
  createWindow()
  void startInbox()
  void cleanUpdateLeftovers()
  if (process.env.BOOKLET_AUTOTEST) void runAutotest(process.env.BOOKLET_AUTOTEST)
  else if (app.isPackaged) setTimeout(() => void checkForUpdates(win, true), 8000)
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('will-quit', () => {
  void inboxWatcher?.close()
  try {
    // only our own status: another instance may have taken over the inbox
    const cur = JSON.parse(readFileSync(statusFile(), 'utf8'))
    if (cur.pid === process.pid) rmSync(statusFile(), { force: true })
  } catch {
    /* already gone */
  }
})

app.on('window-all-closed', () => {
  void watcher?.close()
  void elsewhereWatcher?.close()
  void collab?.leave()
  void mcp.stop()
  // quit on macOS too: one window, and MCP / the watcher stop with it
  app.quit()
})

/**
 * Dev-only scripted run: BOOKLET_AUTOTEST=<steps.json>. Each step is { js?: string, input?: InputEvent[], inputJs?: string, wait?: ms, shot?: path }.
 * input events go through webContents.sendInputEvent (real pointer/keyboard events); a mouseMove with `steps` is interpolated.
 * Used to smoke-test the UI and take screenshots without manual clicking.
 */
async function runAutotest(stepsFile: string) {
  type Ev = { type: string; x?: number; y?: number; button?: 'left' | 'middle' | 'right'; keyCode?: string; modifiers?: string[]; steps?: number; deltaY?: number }
  const steps = JSON.parse(await fs.readFile(stepsFile, 'utf8')) as { js?: string; inputJs?: string; input?: Ev[]; wait?: number; shot?: string }[]
  let last = { x: 0, y: 0 }
  await new Promise<void>((r) => win!.webContents.once('did-finish-load', () => r()))
  for (const st of steps) {
    try {
      if (st.js) console.log('[autotest js]', JSON.stringify(await win!.webContents.executeJavaScript(st.js, true)))
      // inputJs: page script that returns the input events (for clicks on elements whose position is only known at run time)
      const input = st.inputJs ? ((await win!.webContents.executeJavaScript(st.inputJs, true)) as Ev[]) : st.input
      for (const ev of input ?? []) {
        const mods = (ev.modifiers ?? []) as Electron.InputEvent['modifiers']
        if (ev.type === 'mouseMove' && ev.steps) {
          const from = { ...last }
          for (let i = 1; i <= ev.steps; i++) {
            const x = Math.round(from.x + ((ev.x! - from.x) * i) / ev.steps)
            const y = Math.round(from.y + ((ev.y! - from.y) * i) / ev.steps)
            win!.webContents.sendInputEvent({ type: 'mouseMove', x, y, modifiers: [...(mods ?? []), 'leftButtonDown'] as Electron.InputEvent['modifiers'] })
            await new Promise((r) => setTimeout(r, 16))
          }
        } else if (ev.type === 'mouseWheel') {
          win!.webContents.sendInputEvent({ type: 'mouseWheel', x: ev.x!, y: ev.y!, deltaX: 0, deltaY: ev.deltaY ?? -120, modifiers: mods })
        } else if (ev.type.startsWith('key') || ev.type === 'char') {
          win!.webContents.sendInputEvent({ type: ev.type as 'keyDown', keyCode: ev.keyCode!, modifiers: mods })
        } else {
          win!.webContents.sendInputEvent({ type: ev.type as 'mouseDown', x: ev.x!, y: ev.y!, button: ev.button ?? 'left', clickCount: 1, modifiers: mods })
        }
        if (ev.x !== undefined) last = { x: ev.x, y: ev.y! }
        await new Promise((r) => setTimeout(r, 30))
      }
    } catch (err) {
      console.log('[autotest error]', String(err))
    }
    if (st.wait) await new Promise((r) => setTimeout(r, st.wait))
    if (st.shot) {
      const img = await win!.webContents.capturePage()
      await fs.writeFile(st.shot, img.toPNG())
      console.log('[autotest shot]', st.shot)
    }
  }
  app.quit()
}
