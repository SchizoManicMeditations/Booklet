import { contextBridge, ipcRenderer } from 'electron'
import type { BookletApi } from '@shared/api'

const inv = ipcRenderer.invoke.bind(ipcRenderer)

const api: BookletApi = {
  platform: process.platform,
  project: {
    create: (name, parentDir) => inv('project:create', name, parentDir),
    open: (dir) => inv('project:open', dir),
    save: (dir, project) => inv('project:save', dir, project),
    watch: (dir) => inv('project:watch', dir)
  },
  fs: {
    adoptFace: (dir, abs, rel) => inv('face:adopt', dir, abs, rel),
    read: (dir, rel) => inv('fs:read', dir, rel),
    write: (dir, rel, data) => inv('fs:write', dir, rel, data),
    stat: (dir, rels) => inv('fs:stat', dir, rels)
  },
  preview: {
    write: (dir, key, png, info, masks) => inv('preview:write', dir, key, png, info, masks ?? null)
  },
  craft: {
    status: () => inv('craft:status'),
    render: (dir, rel, page) => inv('craft:render', dir, rel, page),
    createVector: (dir, rel, svg) => inv('craft:create-vector', dir, rel, svg),
    createLayout: (dir, rel, pages, bleedMm, safeMm, title) => inv('craft:create-layout', dir, rel, pages, bleedMm, safeMm, title),
    placeArt: (dir, rel, items) => inv('craft:place-art', dir, rel, items),
    importFile: (dir, src, kind) => inv('craft:import', dir, src, kind ?? 'any')
  },
  editor: {
    open: (dir, rel) => inv('editor:open', dir, rel),
    reveal: (dir, rel) => inv('editor:reveal', dir, rel)
  },
  settings: {
    get: () => inv('settings:get'),
    set: (patch) => inv('settings:set', patch)
  },
  versions: {
    status: (dir) => inv('versions:status', dir),
    log: (dir, names) => inv('versions:log', dir, names),
    save: (dir, message, allowEmpty) => inv('versions:save', dir, message, allowEmpty),
    branch: (dir, name, from, note) => inv('versions:branch', dir, name, from, note),
    switchTo: (dir, name) => inv('versions:switch', dir, name),
    restore: (dir, id) => inv('versions:restore', dir, id),
    discard: (dir) => inv('versions:discard', dir),
    meta: (dir, name, patch) => inv('versions:meta', dir, name, patch),
    remove: (dir, name) => inv('versions:delete', dir, name),
    tree: (dir, id) => inv('versions:tree', dir, id),
    blob: (dir, hash) => inv('versions:blob', dir, hash),
    exportPack: (dir, names, full, out) => inv('versions:export', dir, names, full, out),
    peek: (file) => inv('versions:peek', file),
    importPack: (dir, file) => inv('versions:import', dir, file),
    openPack: (file, parentDir) => inv('versions:open-pack', file, parentDir)
  },
  checkForUpdates: () => inv('update:check'),
  dialog: {
    confirm: (message, detail, ok) => inv('dialog:confirm', message, detail, ok),
    readSvg: (src, dir) => inv('svg:read', src, dir)
  },
  mood: {
    pick: () => inv('mood:pick'),
    fetch: (src) => inv('mood:fetch', src),
    inbox: () => inv('mood:inbox'),
    inboxRead: (id) => inv('mood:inbox-read', id),
    inboxDone: (id, result) => inv('mood:inbox-done', id, result),
    setTarget: (dir, name) => ipcRenderer.send('mood:target', dir, name),
    onInbox(cb) {
      const h = () => cb()
      ipcRenderer.on('mood-inbox', h)
      return () => ipcRenderer.removeListener('mood-inbox', h)
    }
  },
  mcp: {
    status: () => inv('mcp:status'),
    setEnabled: (on, port) => inv('mcp:set-enabled', on, port),
    register: (tools) => ipcRenderer.send('mcp:tools', tools),
    onCall(cb) {
      const h = async (_: unknown, id: number, name: string, args: Record<string, unknown>) => {
        let result
        try {
          result = await cb(name, args)
        } catch (err) {
          result = { text: err instanceof Error ? err.message : String(err), isError: true }
        }
        ipcRenderer.send('mcp:reply', id, result)
      }
      ipcRenderer.on('mcp:call', h)
      return () => ipcRenderer.removeListener('mcp:call', h)
    }
  },
  collab: {
    status: () => inv('collab:status'),
    host: (dir, project, opts) => inv('collab:host', dir, project, opts ?? {}),
    join: (code, opts) => inv('collab:join', code, opts ?? {}),
    place: (project, parentDir) => inv('collab:place', project, parentDir),
    attach: (dir) => inv('collab:attach', dir),
    op: (cseq, ops) => ipcRenderer.send('collab:op', cseq, ops),
    presence: (p) => ipcRenderer.send('collab:presence', p),
    pull: (rel, hash, size, mode) => inv('collab:pull', rel, hash, size, mode ?? 'safe'),
    leave: () => inv('collab:leave'),
    onEvent(cb) {
      const h = (_: unknown, e: import('@shared/types').CollabEvent) => cb(e)
      ipcRenderer.on('collab:event', h)
      return () => ipcRenderer.removeListener('collab:event', h)
    }
  },
  onFaceFileChanged(cb) {
    const h = (_: unknown, rel: string) => cb(rel)
    ipcRenderer.on('face-file-changed', h)
    return () => ipcRenderer.removeListener('face-file-changed', h)
  },
  onFaceSavedElsewhere(cb) {
    const h = (_: unknown, abs: string, rel: string) => cb(abs, rel)
    ipcRenderer.on('face-saved-elsewhere', h)
    return () => ipcRenderer.removeListener('face-saved-elsewhere', h)
  },
  onOpenPack: (cb) => {
    const h = (_e: unknown, file: string) => cb(file)
    ipcRenderer.on('open-pack', h)
    return () => ipcRenderer.removeListener('open-pack', h)
  },
  onMenu(cb) {
    const h = (_: unknown, cmd: string) => cb(cmd)
    ipcRenderer.on('menu', h)
    return () => ipcRenderer.removeListener('menu', h)
  }
}

contextBridge.exposeInMainWorld('api', api)
