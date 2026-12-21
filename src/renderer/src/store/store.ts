import { create } from 'zustand'
import type { AppSettings, FaceSide, Project, PsdInfo } from '@shared/types'
import type { BookletApi } from '@shared/api'

declare global {
  interface Window {
    api: BookletApi
  }
}
export const api = window.api

export type View = '2d' | '3d' | 'split' | 'board'
export type Layout2D = 'leaves' | 'spreads' | 'free'
export type { Arrange } from '../model/layout2d'
import type { Arrange } from '../model/layout2d'
export type Modal = null | 'prefs' | 'tools' | 'keys' | 'compare'
export type CameraCmd = 'fit' | 'selection' | 'real' | 'in' | 'out'
export type InspectorTab = 'item' | 'material' | 'binding' | 'project' | 'checks' | 'versions' | 'team'

export interface FaceRuntime {
  rev: number
  info?: PsdInfo | null
  busy?: boolean
  error?: string
}

export interface Selection {
  leafId: string | null
  side: FaceSide | null
  noteId: string | null
  /** A selected disc (leafId is then null). */
  discId?: string | null
  /** A selected pocket (leafId is its leaf). */
  pocketId?: string | null
}

export type Light3D = 'neutral' | 'desk' | 'daylight' | 'lighttable' | 'mat' | 'black'

export interface Toast {
  id: number
  text: string
  level: 'info' | 'error'
}

interface State {
  dir: string | null
  project: Project | null
  past: Project[]
  future: Project[]
  lastMerge: { key: string | null; t: number }
  dirty: boolean
  selection: Selection
  materialId: string | null
  view: View
  layout2d: Layout2D
  /** how the automatic layouts flow: grid fits the viewport, row is one line, column is one stack */
  arrange2d: Arrange
  tab: InspectorTab
  /** last 2D viewport aspect (for seeding the free layout) */
  aspect2d: number
  runtime: Record<string, FaceRuntime>
  flip: number
  unfold: Record<string, boolean>
  /** 3D: discs slid out of their pockets */
  pulled: Record<string, boolean>
  /** 3D lighting preset */
  light3d: Light3D
  /** 3D: leaves spread apart in a tower (0 = on the rings) */
  explode: boolean
  /** 3D: every sheet see-through, edges drawn, to read the layering */
  xray: boolean
  settings: AppSettings
  toasts: Toast[]
  hint: string
  frameRequest: number
  /** one-shot 2D camera commands from menus / MCP (Canvas2D reacts when n changes) */
  camera: { n: number; kind: CameraCmd }
  editingNote: string | null
  renaming: string | null
  modal: Modal
  /** selected moodboard items */
  moodSel: string[]
  /** one-shot moodboard camera command: frame all / frame selection */
  moodCamera: { n: number; kind: 'fit' | 'selection' | 'item'; id?: string; /** start typing in this note */ edit?: boolean }

  load(dir: string, project: Project): void
  close(): void
  update(fn: (p: Project) => void, mergeKey?: string): void
  undo(): void
  redo(): void
  select(s: Partial<Selection>): void
  set<K extends keyof State>(k: K, v: State[K]): void
  setRuntime(key: string, r: Partial<FaceRuntime>): void
  toast(text: string, level?: Toast['level']): void
  cameraCmd(kind: CameraCmd): void
}

const HISTORY = 200
let toastId = 0

export const useStore = create<State>((set, get) => ({
  dir: null,
  project: null,
  past: [],
  future: [],
  lastMerge: { key: null, t: 0 },
  dirty: false,
  selection: { leafId: null, side: null, noteId: null },
  materialId: null,
  view: 'split',
  layout2d: (localStorage.getItem('layout2d') as Layout2D) || 'spreads',
  arrange2d: (localStorage.getItem('arrange2d') as Arrange) || 'grid',
  tab: 'item',
  aspect2d: 1.6,
  runtime: {},
  flip: 0,
  unfold: {},
  pulled: {},
  light3d: (localStorage.getItem('light3d') as Light3D) || 'neutral',
  explode: false,
  xray: false,
  settings: { editorCommand: '', author: 'me', recent: [] },
  toasts: [],
  hint: '',
  frameRequest: 0,
  camera: { n: 0, kind: 'fit' },
  editingNote: null,
  renaming: null,
  modal: null,
  moodSel: [],
  moodCamera: { n: 0, kind: 'fit' },

  load(dir, project) {
    set({
      dir,
      project,
      past: [],
      future: [],
      dirty: false,
      runtime: {},
      flip: 0,
      unfold: {},
      pulled: {},
      selection: { leafId: project.leaves[0]?.id ?? null, side: 'front', noteId: null },
      moodSel: [],
      materialId: project.materials[0]?.id ?? null,
      frameRequest: get().frameRequest + 1
    })
  },
  close() {
    set({ dir: null, project: null, past: [], future: [], runtime: {} })
  },
  update(fn, mergeKey) {
    const cur = get().project
    if (!cur) return
    const next = structuredClone(cur)
    fn(next)
    const now = performance.now()
    const { lastMerge, past } = get()
    // drag-* keys merge for the whole gesture; others merge while edits keep coming within 1.5s
    const merge = !!mergeKey && lastMerge.key === mergeKey && (mergeKey.startsWith('drag-') || now - lastMerge.t < 1500)
    set({
      project: next,
      past: merge ? past : [...past.slice(-(HISTORY - 1)), cur],
      future: [],
      lastMerge: { key: mergeKey ?? null, t: now },
      dirty: true
    })
  },
  undo() {
    const { past, project, future } = get()
    if (!past.length || !project) return
    set({ project: past[past.length - 1], past: past.slice(0, -1), future: [project, ...future], lastMerge: { key: null, t: 0 }, dirty: true })
  },
  redo() {
    const { past, project, future } = get()
    if (!future.length || !project) return
    set({ project: future[0], future: future.slice(1), past: [...past, project], lastMerge: { key: null, t: 0 }, dirty: true })
  },
  select(s) {
    // picking a leaf drops the disc / pocket selection and vice versa
    const drop = s.discId ? { leafId: null, side: null, pocketId: null } : s.pocketId ? { discId: null } : s.leafId ? { discId: null, pocketId: null } : {}
    set({ selection: { ...get().selection, noteId: null, ...drop, ...s } })
  },
  set(k, v) {
    set({ [k]: v } as Partial<State>)
  },
  setRuntime(key, r) {
    const prev = get().runtime[key] ?? { rev: 0 }
    set({ runtime: { ...get().runtime, [key]: { ...prev, ...r } } })
  },
  cameraCmd(kind) {
    set({ camera: { n: get().camera.n + 1, kind } })
  },
  toast(text, level = 'info') {
    const id = ++toastId
    set({ toasts: [...get().toasts, { id, text, level }] })
    setTimeout(() => set({ toasts: get().toasts.filter((t) => t.id !== id) }), level === 'error' ? 6000 : 3200)
  }
}))

export const S = () => useStore.getState()

/** URL of a cached face preview, or null. */
export function previewUrl(dir: string, key: string, rev: number) {
  const enc = btoa(unescape(encodeURIComponent(dir))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  return `bkt://preview/${enc}/${key}.png?r=${rev}`
}
/** The face's #cut mask (black = cut through), or null when its PSD has no #cut layer. */
export function cutUrl(dir: string, key: string, rt: FaceRuntime | undefined) {
  return rt && rt.rev > 0 && rt.info?.cutLayers ? previewUrl(dir, key + '--cut', rt.rev) : null
}
/** A finish mask (#foil, #spotuv, #emboss, #white, #diecut) of a face, or null when its PSD has none. */
export function finishUrl(dir: string, key: string, rt: FaceRuntime | undefined, ch: import('@shared/types').FinishChannel) {
  return rt && rt.rev > 0 && rt.info?.finishes?.includes(ch) ? previewUrl(dir, `${key}--${ch}`, rt.rev) : null
}
