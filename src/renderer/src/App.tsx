import { useEffect, useMemo, useRef, useState } from 'react'
import { validate } from './model/validate'
import { askText, CompareModal, PromptHost } from './ui/VersionsPanel'
import * as C from './store/commands'
import { api, S, useStore, type View } from './store/store'
import { Canvas2D } from './ui/Canvas2D'
import { ContextMenuHost, showMenu, useMenu } from './ui/ContextMenu'
import { Check, Prop, Section, Seg, TextField } from './ui/controls'
import { Inspector } from './ui/Inspector'
import { addItems, editItems, faceItems, fileItems, layoutItems, leafItems, selectionFaceItems, selectionLeafItems, viewItems } from './ui/menus'
import * as Menus from './ui/menus'
import { commands, run as R, runForMcp, toolSpecs } from './store/registry'
import type { CraftStatus, McpStatus } from '@shared/types'
import type { Arrange } from './store/store'
import { fmtUnit, useCursor, useView, V } from './store/view'
import { Outliner } from './ui/Outliner'
import { Viewport3D } from './three/Viewport3D'
import { MoodBoard } from './ui/MoodBoard'
import * as Mood from './store/moodboard'
import * as Vn from './store/versions'
import { JoinForm, LiveBadge } from './ui/TeamPanel'
import { keys, MOD } from './ui/keys'

export function App() {
  const project = useStore((s) => s.project)
  const modal = useStore((s) => s.modal)
  useEffect(() => {
    void api.settings.get().then((s) => S().set('settings', s))
    // the MCP server in main lists these and forwards calls here
    api.mcp.register(toolSpecs())
    const offPack = api.onOpenPack((file) => void openPackFile(file))
    const offMcp = api.mcp.onCall(runForMcp)
    return () => (offPack(), offMcp())
  }, [])
  useGlobalShortcuts()
  const close = () => S().set('modal', null)
  return (
    <>
      {project ? <Workspace /> : <Welcome />}
      {modal === 'prefs' && <PrefsModal onClose={close} />}
      {modal === 'tools' && <ToolsModal onClose={close} />}
      {modal === 'keys' && <KeysModal onClose={close} />}
      {modal === 'compare' && project && <CompareModal onClose={close} />}
      <PromptHost />
      <ContextMenuHost />
      <Toasts />
    </>
  )
}

/** A pack opened from the file manager: into the open booklet if it belongs to it, else as a new booklet. */
async function openPackFile(file: string) {
  try {
    const info = await api.versions.peek(file)
    if (!info) return
    if (S().project) {
      const st = await api.versions.status(S().dir!)
      const mine = st.initialized
      if (mine || !info.full) {
        try {
          await Vn.importPack(file)
          S().set('tab', 'versions')
          return
        } catch (e) {
          if (!info.full) throw e
        }
      }
      if (!(await api.dialog.confirm(`Open "${info.project}" from ${info.by} as a new booklet?`, `${info.versions} versions · ${info.variations.join(', ')}`, 'Open'))) return
    }
    await Vn.openPack(file)
    S().set('tab', 'versions')
  } catch (e) {
    S().toast(e instanceof Error ? e.message : String(e), 'error')
  }
}

// exposed for scripted smoke tests (BOOKLET_AUTOTEST)
;(window as unknown as Record<string, unknown>).__booklet = { S, C, V, R, Menus, runForMcp, open: (d: string) => api.project.open(d).then(openResult) }

const openResult = C.openResult

// ------------------------------------------------------------------ welcome

function Welcome() {
  const settings = useStore((s) => s.settings)
  const [name, setName] = useState('Untitled booklet')
  return (
    <div className="welcome">
      <div className="welcome-card">
        <div className="hero">
          <div className="brand" style={{ marginBottom: 14 }}>
            <span className="brand-mark" />
            <span>Booklet Builder</span>
            <span className="muted mono">v2</span>
          </div>
          <h1>Lay out the physical object.</h1>
          <div className="muted" style={{ lineHeight: 1.5 }}>
            Leaves, materials, rings and foldouts. Each face opens as a PSD in your editor, and saves show up live in 2D and 3D.
          </div>
        </div>
        <div className="body">
          <div className="row">
            <input className="field" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void api.project.create(name).then(openResult)} />
            <button className="btn primary" onClick={() => void api.project.create(name).then(openResult)}>
              New booklet…
            </button>
            <button className="btn" onClick={() => void api.project.open().then(openResult)}>
              Open…
            </button>
            <button className="btn" title="A .bkpack someone sent you: makes the booklet folder and opens it" onClick={() => void R('open_pack')}>
              Open pack…
            </button>
            <button className="btn ghost" title={`Preferences (${MOD} ,)`} onClick={() => S().set('modal', 'prefs')}>
              Preferences…
            </button>
          </div>
          <div className="caps muted" style={{ marginTop: 6 }} title="Someone is hosting a live session: type their code to get the booklet and work on it together">Join a live session</div>
          <JoinForm compact />
          {settings.recent.length > 0 && (
            <>
              <div className="caps muted" style={{ marginTop: 6 }}>Recent</div>
              <div className="recent">
                {settings.recent.map((d) => (
                  <div key={d} className="recent-row" onClick={() => void api.project.open(d).then(openResult)}>
                    <span>{d.split(/[\\/]/).pop()}</span>
                    <span className="muted mono">{d}</span>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

// ------------------------------------------------------------------ workspace

function Workspace() {
  const view = useStore((s) => s.view)
  const dir = useStore((s) => s.dir)!
  const project = useStore((s) => s.project)!
  const [leftW, setLeftW] = useState(() => Number(localStorage.getItem('leftW')) || 248)
  const [rightW, setRightW] = useState(() => Number(localStorage.getItem('rightW')) || 300)
  const [splitK, setSplitK] = useState(() => Number(localStorage.getItem('splitK')) || 0.55)
  const splitRef = useRef<HTMLDivElement>(null)

  // autosave (debounced)
  useEffect(() => {
    if (!S().dirty) return
    const t = setTimeout(() => {
      void api.project
        .save(dir, project)
        .then(() => S().set('dirty', false))
        .then(() => Mood.writeDigest(dir, project))
        .catch((e) => S().toast(`Save failed: ${e}`, 'error'))
    }, 400)
    return () => clearTimeout(t)
  }, [project, dir])

  // browser inbox: tell main where images go, import what is waiting, then on every arrival
  useEffect(() => {
    api.mood.setTarget(dir, S().project?.name)
    void Mood.drainInbox()
    const off = api.mood.onInbox(() => void Mood.drainInbox())
    return () => {
      off()
      api.mood.setTarget(null)
    }
  }, [dir])

  // watcher events + messages from main
  useEffect(() => {
    const off1 = api.onFaceFileChanged((rel) => C.onFaceFileChanged(rel))
    const off3 = api.onFaceSavedElsewhere((abs, rel) => void C.offerAdopt(abs, rel))
    const off2 = api.onMenu((cmd) => cmd.startsWith('toast:') && S().toast(cmd.slice(6), 'error'))
    return () => {
      off1()
      off2()
      off3()
    }
  }, [])

  useShortcuts(() => S().set('modal', S().modal === 'keys' ? null : 'keys'))

  const dragPanel = (side: 'left' | 'right') => (e: React.PointerEvent) => {
    const startX = e.clientX
    const start = side === 'left' ? leftW : rightW
    const el = e.currentTarget as HTMLElement
    el.setPointerCapture(e.pointerId)
    el.classList.add('active')
    const move = (ev: PointerEvent) => {
      const d = ev.clientX - startX
      const w = Math.max(180, Math.min(520, start + (side === 'left' ? d : -d)))
      if (side === 'left') setLeftW(w)
      else setRightW(w)
      localStorage.setItem(side === 'left' ? 'leftW' : 'rightW', String(w))
    }
    const up = () => {
      el.classList.remove('active')
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
  }
  const dragSplit = (e: React.PointerEvent) => {
    const el = e.currentTarget as HTMLElement
    el.setPointerCapture(e.pointerId)
    const box = splitRef.current!.getBoundingClientRect()
    const move = (ev: PointerEvent) => {
      const k = Math.max(0.2, Math.min(0.8, (ev.clientX - box.left) / box.width))
      setSplitK(k)
      localStorage.setItem('splitK', String(k))
    }
    const up = () => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
  }

  return (
    <div className="app" style={{ ['--left-w' as string]: `${leftW}px`, ['--right-w' as string]: `${rightW}px` }}>
      <TopBar onKeys={() => S().set('modal', 'keys')} />
      <div style={{ gridRow: 2, gridColumn: 1, display: 'flex', minHeight: 0, position: 'relative' }}>
        <Outliner />
        <div className="resizer" style={{ right: -3, position: 'absolute' }} onPointerDown={dragPanel('left')} />
      </div>
      <div className="workspace" style={{ gridRow: 2, gridColumn: 2 }}>
        {view === 'board' && (
          <div className="ws-split">
            <div className="ws-pane">
              <div className="pane-label caps">Moodboard</div>
              <MoodBoard />
            </div>
          </div>
        )}
        {view !== 'board' && (
        <div ref={splitRef} className={'ws-split' + (view === 'split' ? ' split' : '')}>
          {(view === '2d' || view === 'split') && (
            <div className="ws-pane" style={view === 'split' ? { flex: `0 0 ${splitK * 100}%` } : undefined}>
              <div className="pane-label caps">2D · Layout</div>
              <Canvas2D />
            </div>
          )}
          {view === 'split' && <div className="ws-divider" onPointerDown={dragSplit} />}
          {(view === '3d' || view === 'split') && (
            <div className="ws-pane">
              <div className="pane-label caps" style={{ color: 'rgba(255,255,255,0.7)', mixBlendMode: 'difference' }}>3D · Preview</div>
              <Viewport3D />
            </div>
          )}
        </div>
        )}
      </div>
      <div style={{ gridRow: 2, gridColumn: 3, display: 'flex', minHeight: 0, position: 'relative' }}>
        <div className="resizer" style={{ left: -3, position: 'absolute' }} onPointerDown={dragPanel('right')} />
        <div style={{ flex: 1, display: 'flex', minWidth: 0 }}>
          <Inspector />
        </div>
      </div>
      <StatusBar />
    </div>
  )
}

function TopBar({ onKeys }: { onKeys: () => void }) {
  const project = useStore((s) => s.project)!
  const view = useStore((s) => s.view)
  const layout = useStore((s) => s.layout2d)
  const arrange = useStore((s) => s.arrange2d)
  const past = useStore((s) => s.past.length)
  const future = useStore((s) => s.future.length)
  const dirty = useStore((s) => s.dirty)
  return (
    <div className="topbar">
      <div className="brand" onContextMenu={(e) => showMenu(e, fileItems(), 'File')}>
        <span className="brand-mark" />
      </div>
      <MenuButton label="File" items={fileItems} />
      <MenuButton label="Edit" items={editItems} />
      <MenuButton label="Add" items={() => addItems(S().selection.leafId)} />
      <MenuButton label="Leaf" items={selectionLeafItems} />
      <MenuButton label="Face" items={selectionFaceItems} />
      <MenuButton label="View" items={viewItems} />
      <span className="crumb">
        <b>{project.name}</b> <span className="dim">{dirty ? '· saving…' : '· saved'}</span>
      </span>
      <span className="spacer" />
      <Seg<View>
        value={view}
        onChange={(v) => S().set('view', v)}
        options={[
          { value: '2d', label: '2D', title: '1' },
          { value: 'split', label: 'Split', title: '3' },
          { value: '3d', label: '3D', title: '2' },
          { value: 'board', label: 'Board', title: 'Moodboard (4)' }
        ]}
      />
      <Seg
        value={layout}
        onChange={(v) => C.setLayout2d(v)}
        options={[
          { value: 'spreads', label: 'Spreads', title: 'Reading order. Drag a page to reorder' },
          { value: 'leaves', label: 'Leaves', title: 'Front | back per leaf. Drag a page to reorder' },
          { value: 'free', label: 'Free', title: 'Pages are artboards: drag them anywhere. Page order stays in the Outliner' }
        ]}
      />
      {layout === 'free' ? (
        <button className="btn ghost" title="Line the pages up again (undoable)" onClick={(e) => showMenu({ ...e, clientX: e.currentTarget.getBoundingClientRect().left, clientY: e.currentTarget.getBoundingClientRect().bottom + 2 }, tidyItems(), 'Tidy free layout')}>
          Tidy ▾
        </button>
      ) : (
        <Seg<Arrange>
          value={arrange}
          onChange={(v) => C.setArrange(v)}
          options={[
            { value: 'grid', label: <ArrangeIcon a="grid" />, title: 'Grid: wrap to fit the view' },
            { value: 'row', label: <ArrangeIcon a="row" />, title: 'One row, left to right' },
            { value: 'column', label: <ArrangeIcon a="column" />, title: 'One column, top to bottom' }
          ]}
        />
      )}
      <span className="spacer" />
      <button className="btn ghost icon" title={`Undo (${MOD}+Z)`} disabled={!past} onClick={() => S().undo()}>↶</button>
      <button className="btn ghost icon" title={`Redo (${MOD}+Shift+Z)`} disabled={!future} onClick={() => S().redo()}>↷</button>
      <button className="btn ghost" title="Keyboard shortcuts (?)" onClick={onKeys}>?</button>
    </div>
  )
}

function tidyItems() {
  const items = layoutItems()
  const tidy = items.find((i) => !i.sep && i.label === 'Tidy Free Layout')
  return tidy && !tidy.sep ? tidy.submenu ?? [] : []
}

function ArrangeIcon({ a }: { a: Arrange }) {
  const cells = a === 'row' ? [[0, 4], [5, 4], [10, 4]] : a === 'column' ? [[4, 0], [4, 5], [4, 10]] : [[1, 1], [8, 1], [1, 8], [8, 8]]
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" style={{ display: 'block' }}>
      {cells.map(([x, y], i) => <rect key={i} x={x} y={y} width={a === 'grid' ? 5 : 4} height={a === 'grid' ? 5 : 4} fill="currentColor" />)}
    </svg>
  )
}

/** A top-bar menu title. Hovering another title while a top-bar menu is open switches to it. */
function MenuButton({ label, items }: { label: string; items: () => import('./ui/ContextMenu').MenuItem[] }) {
  const open = (el: HTMLElement) => {
    const r = el.getBoundingClientRect()
    useMenu.getState().show(r.left, r.bottom + 2, items(), label)
  }
  return (
    <button
      className="btn ghost"
      onClick={(e) => open(e.currentTarget)}
      onPointerEnter={(e) => {
        const cur = useMenu.getState().open
        if (cur && cur.title !== label && TOP_MENUS.includes(cur.title ?? '')) open(e.currentTarget)
      }}
    >
      {label}
    </button>
  )
}
const TOP_MENUS = ['File', 'Edit', 'Add', 'Leaf', 'Face', 'View']

function StatusBar() {
  const hint = useStore((s) => s.hint)
  const project = useStore((s) => s.project)!
  const sel = useStore((s) => s.selection)
  const busy = useStore((s) => Object.values(s.runtime).filter((r) => r.busy).length)
  const runtime = useStore((s) => s.runtime)
  const issues = useMemo(() => validate(project, runtime), [project, runtime])
  const errs = issues.filter((i) => i.level === 'error').length
  const warns = issues.filter((i) => i.level === 'warn').length
  const leaf = project.leaves.find((l) => l.id === sel.leafId)
  return (
    <div className="statusbar">
      <span className="grow" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{hint || 'Right-click anything for actions · ? for shortcuts'}</span>
      {busy > 0 && <span>reading {busy} PSD…</span>}
      <span className="sep" />
      <span style={{ cursor: 'default' }} onClick={() => S().set('tab', 'checks')}>
        {errs ? `✕ ${errs}` : '✓'} {warns ? `! ${warns}` : ''}
      </span>
      <CursorReadout />
      <span className="sep" />
      <LiveBadge />
      <span>{leaf ? `${leaf.name}${sel.side ? ' · ' + sel.side : ''}` : '—'}</span>
      <span className="sep" />
      <span className="mono">watching faces/</span>
    </div>
  )
}

function CursorReadout() {
  const c = useCursor((s) => s.c)
  const units = useView((s) => s.units)
  if (!c) return null
  const f = c.face
  return (
    <>
      <span className="sep" />
      <span className="mono" style={{ minWidth: 170 }}>
        {f ? `${f.label}  x ${fmtUnit(f.x, units, f.dpi)}  y ${fmtUnit(f.y, units, f.dpi)}` : `x ${fmtUnit(c.wx, units)}  y ${fmtUnit(c.wy, units)}`}
      </span>
    </>
  )
}

function Toasts() {
  const toasts = useStore((s) => s.toasts)
  return (
    <div className="toasts">
      {toasts.map((t) => (
        <div key={t.id} className={'toast' + (t.level === 'error' ? ' error' : '')}>
          {t.text}
        </div>
      ))}
    </div>
  )
}

// ------------------------------------------------------------------ shortcuts

const KEYS: [string, string][] = [
  ['#View', ''],
  ['Cycle 2D / Split / 3D', 'Tab'],
  ['2D · 3D · Split · Moodboard', '1 · 2 · 3 · 4'],
  ['Frame all · Frame selection', 'F · Shift F'],
  ['Turn page (3D)', '← →'],
  ['Pan (2D)', 'Drag empty / Middle / Alt drag'],
  ['Zoom (2D)', `Wheel · Pinch · ${MOD} + / −`],
  ['Real size · Fit (2D)', `${MOD} 1 · ${MOD} 0`],
  ['Show overlays', `${MOD} H`],
  ['Rulers · Guides · Grid', `${MOD} R · ${MOD} ; · ${MOD} '`],
  ['Snap on / off', `${MOD} Shift ;`],
  ['Exploded 3D view', 'Shift E'],
  ['X-ray 3D view', 'X'],
  ['#Tools (2D)', ''],
  ['Select / move', 'V'],
  ['Hand · temporary hand', 'H · hold Space'],
  ['Measure', 'M'],
  ['Note', 'T'],
  ['Move page (Free) / reorder', 'Drag page'],
  ['Resize page', 'Drag edge · Alt: from centre'],
  ['Move a fold', 'Drag fold line'],
  ['Fine steps · no snap', `Shift · hold ${MOD}`],
  ['New guide', 'Drag from ruler'],
  ['Delete guide', 'Drag off the page'],
  ['Cancel drag · clear measure', 'Esc'],
  ['Orbit · Pan · Zoom (3D)', 'Left · Right · Wheel'],
  ['#Edit', ''],
  ['Undo · Redo', `${MOD} Z · ${MOD} Shift Z`],
  ['Add menu', 'Shift A'],
  ['New leaf after selection', 'N'],
  ['Duplicate leaf', `${MOD} D`],
  ['Delete leaf', 'Del'],
  ['Move leaf up / down', 'Alt ↑ / ↓'],
  ['Select previous / next leaf', '↑ / ↓'],
  ['Switch front / back', 'B'],
  ['Rename leaf', 'F2'],
  ['Cycle status', 'S'],
  ['#Faces', ''],
  ['Open in editor (creates PSD)', 'E · Double-click'],
  ['Reload preview', 'R'],
  ['Pin note', `${MOD} Click`],
  ['Context menu', 'Right-click · Shift F10'],
  ['#Moodboard', ''],
  ['Add images · note', 'I · T / Double-click'],
  ['Import by drop or paste', `Drop files / URLs · ${MOD} V`],
  ['Select several', 'Shift click · Shift drag'],
  ['View full size', 'Space · Double-click image'],
  ['Frame all · selection', 'F · Shift F'],
  ['Delete selected', 'Del'],
  ['#App', ''],
  ['Open booklet · Save now', `${MOD} O · ${MOD} S`],
  ['Save version', `${MOD} Shift S`],
  ['Preferences', `${MOD} ,`]
]

function KeysModal({ onClose }: { onClose: () => void }) {
  return (
    <div className="modal-bg" onPointerDown={onClose}>
      <div className="modal" onPointerDown={(e) => e.stopPropagation()}>
        <div className="panel-head">
          <span className="title">Keyboard shortcuts</span>
          <span className="spacer" />
          <button className="btn ghost icon" onClick={onClose}>×</button>
        </div>
        <div className="keys">
          {KEYS.map(([a, b]) =>
            a.startsWith('#') ? (
              <div key={a} className="h caps muted">{a.slice(1)}</div>
            ) : (
              [<span key={a}>{a}</span>, <span key={a + 'k'}>{b.split(' · ').map((k, i) => <span key={i}>{i > 0 && ' · '}<kbd>{keys(k)}</kbd></span>)}</span>]
            )
          )}
        </div>
      </div>
    </div>
  )
}

function useShortcuts(toggleKeys: () => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input,textarea,select,[contenteditable]')) return
      if (useMenu.getState().open) return
      const s = S()
      const p = s.project
      if (!p) return
      const sel = s.selection
      const ctrl = e.ctrlKey || e.metaKey
      const k = e.key
      const leafIdx = p.leaves.findIndex((l) => l.id === sel.leafId)
      const handled = () => e.preventDefault()

      if (ctrl && (k === 'z' || k === 'Z')) return handled(), e.shiftKey ? s.redo() : s.undo()
      if (ctrl && k === 'y') return handled(), s.redo()
      if (ctrl && (k === 'd' || k === 'D') && sel.leafId && s.view !== 'board') return handled(), C.duplicateLeaf(sel.leafId)
      // view toggles (Photoshop keys)
      if (ctrl && (k === 'h' || k === 'H')) return handled(), V().toggle('extras')
      if (ctrl && (k === 'r' || k === 'R')) return handled(), V().toggle('rulers')
      if (ctrl && k === "'") return handled(), V().toggle('grid')
      if (ctrl && (k === ';' || k === ':') && e.shiftKey) return handled(), V().set('snap', !V().snap)
      if (ctrl && k === ';') return handled(), V().toggle('guides')
      if (ctrl) return
      if (k === 'Tab') {
        handled()
        const order: View[] = ['2d', 'split', '3d', 'board']
        return s.set('view', order[(order.indexOf(s.view) + (e.shiftKey ? 3 : 1)) % 4])
      }
      if (k === '1') return s.set('view', '2d')
      if (k === '2') return s.set('view', '3d')
      if (k === '3') return s.set('view', 'split')
      if (k === '4') return s.set('view', 'board')
      // the moodboard has its own keys (Del, F, T, I, Space…); leaf shortcuts don't apply there
      if (s.view === 'board' && k !== '?') return
      if (k === '?') return toggleKeys()
      if ((k === 'E' || k === 'e') && e.shiftKey) return handled(), s.set('explode', !s.explode)
      if ((k === 'x' || k === 'X') && !ctrl) return handled(), s.set('xray', !s.xray)
      if (k === 'A' && e.shiftKey) {
        const at = lastMouse
        return useMenu.getState().show(at.x, at.y, addItems(sel.leafId), 'Add')
      }
      if (k === 'F10' && e.shiftKey && sel.leafId) {
        handled()
        const at = lastMouse
        return useMenu.getState().show(at.x, at.y, sel.side ? faceItems(sel.leafId, sel.side) : leafItems(sel.leafId))
      }
      if (k === 'n' || k === 'N') return handled(), C.addLeaf(sel.leafId)
      if (!sel.leafId) return
      if (k === 'Delete' || k === 'Backspace') return handled(), void C.deleteLeaf(sel.leafId)
      if (k === 'F2') return handled(), s.set('renaming', sel.leafId)
      if (e.altKey && k === 'ArrowUp') return handled(), C.moveLeafBy(sel.leafId, -1)
      if (e.altKey && k === 'ArrowDown') return handled(), C.moveLeafBy(sel.leafId, 1)
      if (k === 'ArrowUp' && leafIdx > 0) return handled(), s.select({ leafId: p.leaves[leafIdx - 1].id, side: sel.side ?? 'front' })
      if (k === 'ArrowDown' && leafIdx < p.leaves.length - 1) return handled(), s.select({ leafId: p.leaves[leafIdx + 1].id, side: sel.side ?? 'front' })
      if (k === 'b' || k === 'B') return s.select({ side: sel.side === 'front' ? 'back' : 'front' })
      const side = sel.side ?? 'front'
      if (k === 'e' || k === 'E' || k === 'Enter') return handled(), void C.openFace(sel.leafId, side)
      if (k === 'r' || k === 'R') return void C.refreshFace(sel.leafId, side)
      if (k === 's' || k === 'S') return C.cycleStatus(sel.leafId, side)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [toggleKeys])
}

const lastMouse = { x: 300, y: 200 }
window.addEventListener('mousemove', (e) => {
  lastMouse.x = e.clientX
  lastMouse.y = e.clientY
})

// ------------------------------------------------------------------ app-wide shortcuts (also on the welcome screen)

function useGlobalShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const ctrl = e.ctrlKey || e.metaKey
      if (!ctrl || e.altKey) return
      if (e.key === ',') return e.preventDefault(), S().set('modal', S().modal === 'prefs' ? null : 'prefs')
      if ((e.target as HTMLElement).closest('input,textarea,select,[contenteditable]')) return
      if (e.key === 'o' || e.key === 'O') return e.preventDefault(), void R('open_booklet')
      if ((e.key === 's' || e.key === 'S') && e.shiftKey && S().project)
        return e.preventDefault(), void askText('Save version: what changed?').then((m) => m && void R('save_version', { message: m }))
      if ((e.key === 's' || e.key === 'S') && S().project) return e.preventDefault(), void R('save').then(() => S().toast('Saved'))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
}

// ------------------------------------------------------------------ preferences

function useMcpStatus() {
  const [st, setSt] = useState<McpStatus | null>(null)
  useEffect(() => void api.mcp.status().then(setSt), [])
  return [st, setSt] as const
}

const claudeCmd = (url: string) => `claude mcp add --transport http booklet ${url}`

/** VectorCraft / DesignCraft command-line tools: found automatically, or a command set here. */
function CraftPrefs({ setSetting }: { setSetting: (patch: { vectorcraftCommand?: string; designcraftCommand?: string }) => Promise<void> }) {
  const settings = useStore((s) => s.settings)
  const [st, setSt] = useState<CraftStatus | null>(null)
  useEffect(() => void api.craft.status().then(setSt), [settings.vectorcraftCommand, settings.designcraftCommand])
  const row = (app: 'vectorcraft' | 'designcraft', label: string, key: 'vectorcraftCommand' | 'designcraftCommand') => (
    <>
      <Prop label={label} title={`Command for ${app}-cli. Empty: found on PATH, as a Flatpak or in the usual install folder`}>
        <TextField value={settings[key] ?? ''} placeholder="automatic" onChange={(v) => void setSetting({ [key]: v })} />
      </Prop>
      <div className="muted mono" style={{ marginTop: -2 }}>{st ? (st[app].found ? `● ${st[app].via}` : '✕ not found') : '…'}</div>
    </>
  )
  return (
    <Section id="prefs-crafts" title="VectorCraft & DesignCraft">
      <div className="muted" style={{ lineHeight: 1.45 }}>
        Faces can be VectorCraft / Illustrator artboards (.vectorcraft, .ai, .svg, .pdf) or pages of one DesignCraft / InDesign document (.designcraft, .idml, .indd). Their command-line tools render them.
      </div>
      {row('vectorcraft', 'VectorCraft', 'vectorcraftCommand')}
      {row('designcraft', 'DesignCraft', 'designcraftCommand')}
      <div className="muted" style={{ lineHeight: 1.45 }}>
        e.g. <span className="mono">C:\Program Files\VectorCraft\vectorcraft-cli.exe</span>
      </div>
    </Section>
  )
}

function PrefsModal({ onClose }: { onClose: () => void }) {
  const settings = useStore((s) => s.settings)
  const [mcp, setMcp] = useMcpStatus()
  const [port, setPort] = useState('')
  useEffect(() => {
    if (mcp && !port) setPort(String(mcp.port))
  }, [mcp]) // eslint-disable-line react-hooks/exhaustive-deps
  const setSetting = async (patch: Partial<typeof settings>) => S().set('settings', await api.settings.set(patch))
  const portN = Number(port)
  const portOk = Number.isInteger(portN) && portN >= 1024 && portN <= 65535
  const apply = async (on: boolean, newPort?: number) => {
    const st = await api.mcp.setEnabled(on, newPort)
    setMcp(st)
    if (st.error) S().toast(`MCP server: ${st.error}`, 'error')
  }
  const copy = (text: string) => void navigator.clipboard.writeText(text).then(() => S().toast('Copied'))
  return (
    <div className="modal-bg" onPointerDown={onClose} onKeyDown={(e) => e.key === 'Escape' && onClose()}>
      <div className="modal prefs" onPointerDown={(e) => e.stopPropagation()}>
        <div className="panel-head">
          <span className="title">Preferences</span>
          <span className="muted">this machine only, not saved in the booklet</span>
          <span className="spacer" />
          <button className="btn ghost icon" onClick={onClose}>×</button>
        </div>
        <Section id="prefs-editor" title="PSD editor">
          <Prop label="Command" title="Command used to open PSDs. {file} is replaced by the path; otherwise the path is appended.">
            <TextField value={settings.editorCommand} placeholder="system default" onChange={(v) => void setSetting({ editorCommand: v })} />
          </Prop>
          <div className="muted" style={{ lineHeight: 1.45 }}>
            e.g. <span className="mono">photocraft</span>, <span className="mono">flatpak run org.gimp.GIMP {'{file}'}</span>. Leave empty to use the app your system has for .psd.
          </div>
          <Prop label="Your name" title="Stamped on notes you pin">
            <TextField value={settings.author} onChange={(v) => void setSetting({ author: v })} />
          </Prop>
        </Section>
        <CraftPrefs setSetting={setSetting} />
        <Section id="prefs-mcp" title="MCP server (agents)">
          <div className="muted" style={{ lineHeight: 1.45 }}>
            Lets Claude Code or another MCP client drive this window with the same commands as the menus. It listens on 127.0.0.1 only.
          </div>
          <Prop label="Enabled">
            <Check value={!!mcp?.enabled} onChange={(v) => void apply(v)} label={mcp ? (mcp.running ? <span className="mono">● running</span> : mcp.enabled ? <span className="mono">✕ {mcp.error ?? 'not running'}</span> : <span className="mono muted">○ off</span>) : '…'} />
          </Prop>
          <Prop label="Port" title="1024–65535. Default 3917">
            <input
              className="field mono"
              style={{ width: 90 }}
              value={port}
              onChange={(e) => setPort(e.target.value.replace(/\D/g, '').slice(0, 5))}
              onKeyDown={(e) => e.key === 'Enter' && portOk && void apply(!!mcp?.enabled, portN)}
            />
            <button className="btn" disabled={!portOk || portN === mcp?.port} onClick={() => void apply(!!mcp?.enabled, portN)}>
              Apply
            </button>
            <button className="btn ghost" title="Back to 3917" onClick={() => (setPort('3917'), void apply(!!mcp?.enabled, 3917))}>
              Default
            </button>
          </Prop>
          {!portOk && port !== '' && <div className="muted">Use a port between 1024 and 65535.</div>}
          {mcp && (
            <>
              <Prop label="URL">
                <span className="mono grow" style={{ userSelect: 'text' }}>{mcp.url}</span>
                <button className="btn ghost" onClick={() => copy(mcp.url)}>Copy</button>
              </Prop>
              <Prop label="Claude Code" title="Run once in a terminal to register the server">
                <span className="mono grow" style={{ userSelect: 'text', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={claudeCmd(mcp.url)}>{claudeCmd(mcp.url)}</span>
                <button className="btn ghost" onClick={() => copy(claudeCmd(mcp.url))}>Copy</button>
              </Prop>
            </>
          )}
          <Prop label="">
            <button className="btn ghost" onClick={() => S().set('modal', 'tools')}>Show the {commands().length + 1} tools…</button>
          </Prop>
        </Section>
      </div>
    </div>
  )
}

// ------------------------------------------------------------------ commands / MCP tools

function ToolsModal({ onClose }: { onClose: () => void }) {
  const [q, setQ] = useState('')
  const hasProject = useStore((s) => !!s.project)
  const all = [
    ...commands(),
    { name: 'screenshot', title: 'Screenshot window', group: 'Query', description: 'Capture the whole window as a PNG (MCP only).', readOnly: true, noProject: true, params: {} }
  ]
  const list = all.filter((c) => !q || (c.name + ' ' + c.title + ' ' + c.description).toLowerCase().includes(q.toLowerCase()))
  const groups = [...new Set(list.map((c) => c.group))]
  return (
    <div className="modal-bg" onPointerDown={onClose}>
      <div className="modal tools" onPointerDown={(e) => e.stopPropagation()}>
        <div className="panel-head">
          <span className="title">Commands & MCP tools</span>
          <span className="muted">{all.length}</span>
          <span className="spacer" />
          <input className="field" autoFocus placeholder="Filter…" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && onClose()} style={{ width: 160 }} />
          <button className="btn ghost icon" onClick={onClose}>×</button>
        </div>
        <div className="tool-list">
          {groups.map((g) => (
            <div key={g}>
              <div className="caps muted tool-group">{g}</div>
              {list.filter((c) => c.group === g).map((c) => (
                <div key={c.name} className="tool-row" title={Object.keys(c.params ?? {}).length ? 'Parameters: ' + Object.keys(c.params ?? {}).join(', ') : 'No parameters'}>
                  <span className="mono">{c.name}</span>
                  <span>
                    {c.description}
                    {c.params && Object.keys(c.params).length > 0 && <span className="mono muted tool-params"> ({Object.keys(c.params).join(', ')})</span>}
                  </span>
                  <span className="muted">{c.readOnly ? 'read' : ''}{!hasProject && !c.noProject ? ' · needs booklet' : ''}</span>
                </div>
              ))}
            </div>
          ))}
        </div>
        <div className="statusbar" style={{ position: 'static' }}>
          <span className="grow">Every menu entry runs one of these. Agents call them through File → Preferences → MCP server.</span>
        </div>
      </div>
    </div>
  )
}
