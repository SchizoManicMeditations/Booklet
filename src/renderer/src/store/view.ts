// Per-machine viewport preferences (what to show, tools, units). Persisted to localStorage, not the project.
import { create } from 'zustand'

export interface Overlays {
  /** master switch for every mark below (Ctrl H) */
  extras: boolean
  artwork: boolean
  bleed: boolean
  trim: boolean
  safe: boolean
  holes: boolean
  ring: boolean
  folds: boolean
  spine: boolean
  labels: boolean
  notes: boolean
  guides: boolean
  grid: boolean
  rulers: boolean
}

export type OverlayKey = Exclude<keyof Overlays, 'extras'>
/** Keys that the master switch does not hide. */
const ALWAYS: OverlayKey[] = ['artwork', 'rulers']

export type Tool = 'select' | 'hand' | 'measure' | 'note'
export type Units = 'mm' | 'cm' | 'in' | 'px'

export interface ViewPrefs {
  overlays: Overlays
  snap: boolean
  lockGuides: boolean
  units: Units
  /** Physical screen pixels per inch, used for "real size" zoom. */
  screenPpi: number
}

interface ViewState extends ViewPrefs {
  tool: Tool
  /** temporary hand while Space is held */
  spaceHand: boolean
  set<K extends keyof ViewState>(k: K, v: ViewState[K]): void
  toggle(k: keyof Overlays): void
  preset(name: 'all' | 'proof' | 'production'): void
}

const ALL_ON: Overlays = {
  extras: true, artwork: true, bleed: true, trim: true, safe: true, holes: true, ring: true,
  folds: true, spine: true, labels: true, notes: true, guides: true, grid: true, rulers: false
}

const KEY = 'viewPrefs.v1'
function load(): ViewPrefs {
  const def: ViewPrefs = { overlays: ALL_ON, snap: true, lockGuides: false, units: 'mm', screenPpi: Math.round(96 * (window.devicePixelRatio || 1)) }
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null')
    if (raw) return { ...def, ...raw, overlays: { ...def.overlays, ...raw.overlays } }
  } catch {
    /* ignore */
  }
  return def
}

export const useView = create<ViewState>((set, get) => ({
  ...load(),
  tool: 'select',
  spaceHand: false,
  set(k, v) {
    set({ [k]: v } as Partial<ViewState>)
  },
  toggle(k) {
    set({ overlays: { ...get().overlays, [k]: !get().overlays[k] } })
  },
  preset(name) {
    const rulers = get().overlays.rulers
    if (name === 'all') set({ overlays: { ...ALL_ON, rulers } })
    if (name === 'production')
      set({ overlays: { ...ALL_ON, rulers, labels: false, notes: false, grid: false } })
    if (name === 'proof')
      set({
        overlays: {
          ...ALL_ON, rulers, bleed: false, trim: false, safe: false, holes: false, ring: false,
          folds: false, spine: false, notes: false, guides: false, grid: false, labels: true
        }
      })
  }
}))

useView.subscribe((s) => {
  const prefs: ViewPrefs = { overlays: s.overlays, snap: s.snap, lockGuides: s.lockGuides, units: s.units, screenPpi: s.screenPpi }
  localStorage.setItem(KEY, JSON.stringify(prefs))
})

export const V = () => useView.getState()

/** Effective visibility (respects the master switch). */
export function shown(o: Overlays): Record<OverlayKey, boolean> {
  const r = {} as Record<OverlayKey, boolean>
  for (const k of Object.keys(o) as (keyof Overlays)[]) if (k !== 'extras') r[k] = o[k] && (o.extras || ALWAYS.includes(k))
  return r
}
export const useShown = () => shown(useView((s) => s.overlays))

/** Units per mm. */
export function unitScale(u: Units, dpi = 300) {
  return u === 'mm' ? 1 : u === 'cm' ? 0.1 : u === 'in' ? 1 / 25.4 : dpi / 25.4
}
export function fmtUnit(mm: number, u: Units, dpi = 300) {
  const v = mm * unitScale(u, dpi)
  const d = u === 'px' ? 0 : u === 'in' ? 3 : u === 'cm' ? 2 : 1
  return `${(Math.round(v * 10 ** d) / 10 ** d).toString()}${u === 'px' ? 'px' : u === 'in' ? '″' : u}`
}

/** Pointer position for rulers and status bar; kept out of the main store so it re-renders only its readers. */
export interface Cursor {
  wx: number
  wy: number
  sx: number
  sy: number
  face: { label: string; x: number; y: number; dpi: number } | null
}
export const useCursor = create<{ c: Cursor | null }>(() => ({ c: null }))
