import { faceFileKind, MATERIAL_PRESETS, RING_PRESETS, SIZE_PRESETS } from '@shared/defaults'
import type { Face, FaceSide, FaceSource, PsdInfo } from '@shared/types'
import { faceKey, pocketById, pocketLabel, unfoldedWidth } from '../model/geometry'
import { LIGHTS } from '../three/lights'
import type { Light3D } from '../store/store'
import * as C from '../store/commands'
import * as Mb from '../store/moodboard'
import { run as R } from '../store/registry'
import { api, S } from '../store/store'
import { V } from '../store/view'
import type { MenuItem } from './ContextMenu'
import { askText, openCompare } from './VersionsPanel'
import * as T from '../store/collab'
import { MOD } from './keys'

// Top-bar menus run registry commands (store/registry.ts), the same ones the MCP server exposes.
// Context menus below reuse most of them.

const leaf = (id: string) => S().project!.leaves.find((l) => l.id === id)!

/** Wrap a menu action that only shows in the 2D layout: from 3D or the moodboard, switch to Split first so the change is visible. */
const in2d = (fn: () => unknown) => () => {
  if (S().view === '3d' || S().view === 'board') S().set('view', 'split')
  void fn()
}
/** Same for actions that only show in the 3D preview. */
const in3d = (fn: () => unknown) => () => {
  if (S().view === '2d' || S().view === 'board') S().set('view', 'split')
  void fn()
}
/** Frame / zoom: the moodboard has its own camera; otherwise the 2D one. */
const frameCmd = (target: 'all' | 'selection' | 'real_size' | 'zoom_in' | 'zoom_out') => () => {
  if (S().view === 'board' && (target === 'all' || target === 'selection')) {
    S().set('moodCamera', { n: S().moodCamera.n + 1, kind: target === 'all' ? 'fit' : 'selection' })
    return
  }
  in2d(() => R('frame', { target }))()
}

export function leafItems(id: string): MenuItem[] {
  const p = S().project!
  const l = leaf(id)
  const i = p.leaves.indexOf(l)
  return [
    {
      label: 'Material',
      submenu: p.materials.map((m) => ({ label: m.name, checked: m.id === l.materialId, action: () => C.setMaterial(id, m.id) }))
    },
    {
      label: 'Size',
      submenu: SIZE_PRESETS.map((s) => ({
        label: `${s.name}  ${s.w}×${s.h}`,
        checked: s.w === l.widthMm && s.h === l.heightMm,
        action: () => C.setSize(id, s.w, s.h)
      }))
    },
    {
      label: 'Foldout',
      submenu: [
        { label: 'Add panel, folds to front', action: () => C.addPanel(id, 'front') },
        { label: 'Add panel, folds to back', action: () => C.addPanel(id, 'back') },
        { label: 'Remove last panel', disabled: !l.extraPanels.length, action: () => C.removePanel(id) },
        { sep: true },
        { label: 'Unfold in 3D', checked: !!S().unfold[id], disabled: !l.extraPanels.length, action: in3d(() => C.toggleUnfold(id)) }
      ]
    },
    { label: 'Punched', checked: l.punched, action: () => C.editLeaf(id, (x) => void (x.punched = !x.punched)) },
    {
      label: 'Pocket',
      submenu: [
        { label: 'Add Pocket on Back', action: () => void R('add_pocket', { leaf: id, side: 'back' }) },
        { label: 'Add Pocket on Front', action: () => void R('add_pocket', { leaf: id, side: 'front' }) },
        ...((l.pockets ?? []).length ? [{ sep: true } as MenuItem] : []),
        ...(l.pockets ?? []).map((k) => ({ label: `${pocketLabel(p, k.id)} ${k.name}`, submenu: pocketItems(k.id) }))
      ]
    },
    {
      label: 'Tabs',
      submenu: [
        { label: 'Add Tab on Fore Edge', action: () => void R('add_tab', { leaf: id, edge: 'fore' }) },
        { label: 'Add Tab on Top Edge', action: () => void R('add_tab', { leaf: id, edge: 'top' }) },
        { label: 'Add Tab on Bottom Edge', action: () => void R('add_tab', { leaf: id, edge: 'bottom' }) },
        { sep: true },
        { label: 'Stagger Index Tabs from Here to the End', disabled: i >= p.leaves.length - 1, action: () => void R('stagger_tabs', { from: id, to: String(p.leaves.length), edge: 'fore', replace: true }) },
        { label: 'Remove Tabs', disabled: !l.tabs?.length, action: () => C.editLeaf(id, (x) => void (x.tabs = [])) }
      ]
    },
    {
      label: 'Die-cut',
      submenu: [
        { label: 'Add Window from SVG…', action: () => void R('add_svg_cut', { leaf: id }) },
        { label: 'Outline from SVG (resize leaf)…', action: () => void R('set_outline', { leaf: id, fit: 'resize' }) },
        { label: 'Outline from SVG (stretch to leaf)…', action: () => void R('set_outline', { leaf: id, fit: 'stretch' }) },
        { label: 'Clear Outline', disabled: !l.outline, action: () => void R('set_outline', { leaf: id, clear: true }) }
      ]
    },
    { sep: true },
    { label: 'Insert Leaf Before', action: () => C.insertLeafBefore(id) },
    { label: 'Insert Leaf After', shortcut: 'N', action: () => C.addLeaf(id) },
    { label: 'Duplicate Leaf', shortcut: `${MOD} D`, action: () => C.duplicateLeaf(id) },
    { label: 'Move Up', shortcut: 'Alt ↑', disabled: i === 0, action: () => C.moveLeafBy(id, -1) },
    { label: 'Move Down', shortcut: 'Alt ↓', disabled: i === p.leaves.length - 1, action: () => C.moveLeafBy(id, 1) },
    { label: 'Rename…', shortcut: 'F2', action: () => S().set('renaming', id) },
    { sep: true },
    { label: 'Show in 3D', action: in3d(() => C.flipTo(i)) },
    { label: 'Delete Leaf', shortcut: 'Del', action: () => void C.deleteLeaf(id) }
  ]
}

/** "Open in …" for a face file: the app that edits it. */
export function openLabel(f: Face, none = 'Create PSD & Open'): string {
  const k = f.psd ? faceFileKind(f.psd) : null
  return k === 'vector' ? 'Open in VectorCraft' : k === 'layout' ? `Open in DesignCraft (page ${(f.page ?? 0) + 1})` : f.psd ? 'Open in Editor' : none
}

/** Art-file items shared by leaf faces, disc labels and pockets: VectorCraft file, another file, artboard / page. */
function artItems(id: string, side: FaceSide, f: Face, info: PsdInfo | null | undefined): MenuItem[] {
  const k = f.psd ? faceFileKind(f.psd) : null
  const n = info?.pages ?? 0
  return [
    { label: k === 'vector' ? 'Open in VectorCraft' : 'New VectorCraft File & Open', action: () => void C.openFaceInVectorCraft(id, side) },
    { label: 'Use Art File (PSD, AI, SVG, PDF, DesignCraft, InDesign)…', action: () => void C.linkFaceFile(id, side) },
    ...(k === 'vector' || k === 'layout'
      ? [
          {
            label: k === 'vector' ? 'Artboard' : 'Page',
            disabled: n < 2,
            submenu: Array.from({ length: Math.min(n, 200) }, (_, i) => ({ label: `${k === 'vector' ? 'Artboard' : 'Page'} ${i + 1}`, checked: (f.page ?? 0) === i, action: () => void C.setFacePage(id, side, i) }))
          } as MenuItem
        ]
      : [])
  ]
}

export function faceItems(id: string, side: FaceSide, at?: { x: number; y: number }): MenuItem[] {
  const l = leaf(id)
  const f = l.faces[side]
  const rt = S().runtime[faceKey(id, side)]
  return [
    { label: openLabel(f), shortcut: 'E', action: () => void C.openFace(id, side) },
    { label: 'Reload Preview', shortcut: 'R', disabled: !f.psd, action: () => void C.refreshFace(id, side) },
    { label: 'Reveal in Folder', action: () => void C.revealFace(id, side) },
    ...artItems(id, side, f, rt?.info),
    {
      label: 'File Info',
      disabled: !rt?.info,
      action: () => {
        S().select({ leafId: id, side })
        S().set('tab', 'item')
      }
    },
    { sep: true },
    {
      label: 'Status',
      submenu: C.STATUSES.map((s) => ({ label: s.label, checked: f.status === s.id, action: () => C.setStatus(id, side, s.id) }))
    },
    {
      label: 'Image Source',
      submenu: (
        [
          ['auto', 'Auto'],
          ['layers', 'Composite layers (in app)'],
          ['composite', 'Embedded composite'],
          ['png', 'Sidecar PNG']
        ] as [FaceSource, string][]
      ).map(([v, label]) => ({
        label,
        checked: f.source === v,
        action: () => {
          C.editLeaf(id, (x) => void (x.faces[side].source = v))
          if (f.psd) void C.refreshFace(id, side)
        }
      }))
    },
    ...(at ? [{ label: 'Add Note Here', shortcut: `${MOD} Click`, action: () => C.addNote(id, side, at.x, at.y) } as MenuItem] : []),
    ...(at
      ? [
          {
            label: 'Add Cut-out Here',
            action: () => {
              const x = side === 'front' ? at.x : unfoldedWidth(l) - at.x
              C.addCutout([id], x, at.y - l.heightMm / 2 + l.offsetYMm, [20])
              S().select({ leafId: id, side })
              S().set('tab', 'item')
            }
          } as MenuItem
        ]
      : []),
    { label: 'Regenerate Template…', disabled: !f.psd, action: () => void C.createPsd(id, side, true) },
    { sep: true },
    { label: `Leaf: ${l.name}`, submenu: leafItems(id) }
  ]
}

export function discItems(id: string): MenuItem[] {
  const p = S().project!
  const d = (p.discs ?? []).find((x) => x.id === id)
  if (!d) return []
  return [
    { label: d.face.psd ? 'Open Label in Editor' : 'Create Label PSD & Open', action: () => void R('disc_psd', { disc: id, open: true }) },
    { label: 'Reveal Label File', disabled: !d.face.psd, action: () => void C.revealFace(id, 'front') },
    { label: 'Reload Label Preview', disabled: !d.face.psd, action: () => void C.refreshFace(id, 'front') },
    ...artItems(id, 'front', d.face, S().runtime[faceKey(id, 'front')]?.info),
    {
      label: 'Status',
      submenu: C.STATUSES.map((s) => ({ label: `${s.glyph}  ${s.label}`, checked: d.face.status === s.id, action: () => C.setStatus(id, 'front', s.id) }))
    },
    { sep: true },
    {
      label: 'Holder',
      submenu: [
        { label: 'Beside the booklet', checked: !d.holder.leafId, action: () => void R('set_disc', { disc: id, leaf: 'none' }) },
        ...p.leaves.map((l, i) => ({ label: `${String(i + 1).padStart(2, '0')} ${l.name}`, checked: d.holder.leafId === l.id, action: () => void R('set_disc', { disc: id, leaf: l.id }) }))
      ]
    },
    {
      label: 'Lies on',
      submenu: (['front', 'back'] as FaceSide[]).map((s) => ({ label: s === 'front' ? 'Front of leaf' : 'Back of leaf', checked: d.holder.side === s, action: () => void R('set_disc', { disc: id, side: s }) }))
    },
    {
      label: 'Finish',
      submenu: (['silver', 'gold', 'black'] as const).map((f) => ({ label: f[0].toUpperCase() + f.slice(1), checked: d.finish === f, action: () => void R('set_disc', { disc: id, finish: f }) }))
    },
    { label: 'White Base', checked: d.whiteBase, action: () => void R('set_disc', { disc: id, white_base: !d.whiteBase }) },
    { label: 'Slide Out / In (3D)', action: in3d(() => C.togglePull(id)) },
    { sep: true },
    { label: 'Delete Disc', action: () => void R('delete_disc', { disc: id }) }
  ]
}

export function pocketItems(id: string): MenuItem[] {
  const p = S().project!
  const f = pocketById(p, id)
  if (!f) return []
  const k = f.pocket
  const discs = p.discs ?? []
  return [
    { label: k.face.psd ? openLabel(k.face) : 'Create Pocket PSD & Open', action: () => void C.openFace(id, 'front') },
    { label: 'Reload Pocket Preview', disabled: !k.face.psd, action: () => void C.refreshFace(id, 'front') },
    ...artItems(id, 'front', k.face, S().runtime[faceKey(id, 'front')]?.info),
    { label: 'Select Pocket', action: () => (S().select({ leafId: f.leaf.id, side: k.side, pocketId: id }), S().set('tab', 'item')) },
    { sep: true },
    {
      label: 'Opens at',
      submenu: (['fore', 'top', 'bottom', 'binding'] as const).map((o) => ({ label: o === 'fore' ? 'Fore edge' : o === 'binding' ? 'Binding edge' : o[0].toUpperCase() + o.slice(1), checked: k.open === o, action: () => void R('set_pocket', { pocket: id, open: o }) }))
    },
    {
      label: 'Material',
      submenu: p.materials.map((m) => ({ label: m.name, checked: m.id === k.materialId, action: () => void R('set_pocket', { pocket: id, material: m.id }) }))
    },
    {
      label: 'Put Disc Inside',
      disabled: !discs.length,
      submenu: discs.map((d, i) => ({ label: `CD${i + 1} ${d.name}`, action: () => void R('set_pocket', { pocket: id, put_disc: d.id }) }))
    },
    { label: 'Add Insert Card', action: () => void R('add_pocket_item', { pocket: id }) },
    { sep: true },
    { label: 'Delete Pocket', action: () => void R('delete_pocket', { pocket: id }) }
  ]
}

export function view3dItems(): MenuItem[] {
  const st = S()
  return [
    { label: 'Lighting', submenu: (Object.keys(LIGHTS) as Light3D[]).map((k) => ({ label: LIGHTS[k].label, checked: st.light3d === k, action: in3d(() => R('set_3d', { lighting: k })) })) },
    { label: 'Exploded View', checked: st.explode, action: in3d(() => R('set_3d', { exploded: !S().explode })) },
    { label: 'X-ray', checked: st.xray, action: in3d(() => R('set_3d', { xray: !S().xray })) }
  ]
}

export function addItems(after?: string | null): MenuItem[] {
  const p = S().project!
  const sel = S().selection
  const l = sel.leafId ? leaf(sel.leafId) : null
  const side = sel.side ?? 'front'
  return [
    { label: 'Leaf (same as selected)', shortcut: 'N', action: () => void R('add_leaf', { after: after ?? undefined }) },
    { label: 'Leaf Before Selected', disabled: !l, action: () => void R('add_leaf', { before: l?.id }) },
    { label: 'Leaf at End', action: () => void R('add_leaf', { at_end: true }) },
    {
      label: 'Leaf of Size',
      submenu: SIZE_PRESETS.map((s) => ({ label: `${s.name}  ${s.w}×${s.h}`, action: () => void R('add_leaf', { after: after ?? undefined, size: s.name }) }))
    },
    {
      label: 'Leaf of Material',
      submenu: p.materials.map((m) => ({ label: m.name, action: () => void R('add_leaf', { after: after ?? undefined, material: m.id }) }))
    },
    {
      label: 'Foldout Leaf',
      submenu: [
        { label: 'Gatefold (1 panel, to front)', action: () => void R('add_leaf', { after: after ?? undefined, foldout: 'gatefold' }) },
        { label: 'Roll fold (2 panels)', action: () => void R('add_leaf', { after: after ?? undefined, foldout: 'roll' }) },
        { label: 'Accordion (3 panels)', action: () => void R('add_leaf', { after: after ?? undefined, foldout: 'accordion' }) }
      ]
    },
    { label: 'Duplicate of Selected', shortcut: `${MOD} D`, disabled: !l, action: () => void R('duplicate_leaf', { leaf: l?.id }) },
    { sep: true },
    { label: 'Disc (CD)', action: () => void R('add_disc', {}) },
    { label: 'Disc on Selected Leaf', disabled: !l, action: () => void R('add_disc', { leaf: l?.id, side: sel.side ?? 'back' }) },
    { label: 'Pocket on Selected Face', disabled: !l, action: () => void R('add_pocket', { leaf: l?.id, side }) },
    { label: 'Tab on Selected Leaf', disabled: !l, action: () => void R('add_tab', { leaf: l?.id }) },
    { label: 'Die-cut Window from SVG…', disabled: !l, action: () => void R('add_svg_cut', { leaf: l?.id }) },
    { sep: true },
    {
      label: 'Foldout Panel on Selected',
      disabled: !l,
      submenu: [
        { label: 'Folds to front', action: () => void R('add_fold', { leaf: l?.id, fold: 'front' }) },
        { label: 'Folds to back', action: () => void R('add_fold', { leaf: l?.id, fold: 'back' }) }
      ]
    },
    { label: 'Note on Selected Face', shortcut: 'T', disabled: !l, action: in2d(() => l && C.addNote(l.id, side, unfoldedWidth(l) / 2, l.heightMm / 2)) },
    {
      label: 'Guide on Selected Face',
      disabled: !l,
      submenu: l
        ? [
            { label: 'Vertical at centre', action: in2d(() => R('add_guide', { leaf: l.id, side, axis: 'v', mm: unfoldedWidth(l) / 2 })) },
            { label: 'Horizontal at centre', action: in2d(() => R('add_guide', { leaf: l.id, side, axis: 'h', mm: l.heightMm / 2 })) },
            ...l.extraPanels.length
              ? [{ label: 'Vertical at each panel centre', action: in2d(() => {
                  const ws = [l.widthMm, ...l.extraPanels.map((x) => x.widthMm)]
                  const W = unfoldedWidth(l)
                  let x = 0
                  const steps = ws.map((w) => {
                    const c = x + w / 2
                    x += w
                    return { tool: 'add_guide', args: { leaf: l.id, side, axis: 'v', mm: side === 'front' ? c : W - c } }
                  })
                  return R('batch', { steps })
                }) }]
              : []
          ]
        : []
    },
    { sep: true },
    {
      label: 'Moodboard',
      submenu: [
        {
          label: 'Images…',
          action: async () => {
            const paths = await api.mood.pick()
            for (const src of paths) await R('add_mood_image', { src })
            if (paths.length) S().set('view', 'board')
          }
        },
        {
          label: l ? `Images Linked to ${l.name}…` : 'Images Linked to Selected Page…',
          disabled: !l,
          action: async () => {
            const paths = await api.mood.pick()
            for (const src of paths) await R('add_mood_image', { src, leaf: l!.id, side })
            if (paths.length) S().set('view', 'board')
          }
        },
        {
          label: 'Note',
          action: () => {
            // add_mood_note needs text (agents always give some); from the menu the note starts empty and opens for typing
            S().set('view', 'board')
            const id = Mb.addNoteItem('')
            S().set('moodSel', [id])
            S().set('moodCamera', { n: S().moodCamera.n + 1, kind: 'item', id, edit: true })
          }
        },
        { label: 'From Browser Inbox', action: () => { S().set('view', 'board'); void R('import_mood_inbox') } }
      ]
    },
    { sep: true },
    {
      label: 'Material',
      submenu: [
        { label: 'New (copy of first)', action: () => void R('add_material') },
        { label: 'From Preset', submenu: MATERIAL_PRESETS.map((m) => ({ label: m.name, action: () => void R('add_material', { base: m.name, name: m.name }) })) },
        { label: 'Copy of', submenu: p.materials.map((m) => ({ label: m.name, action: () => void R('add_material', { base: m.id }) })) }
      ]
    }
  ]
}

export function guideItems(id: string, side: FaceSide, guideId: string): MenuItem[] {
  return [
    { label: 'Mirror to Other Side', action: () => C.mirrorGuide(id, side, guideId) },
    { label: `Copy to Every ${side === 'front' ? 'Front' : 'Back'}`, action: () => C.guideToAll(id, side, guideId) },
    { sep: true },
    { label: 'Lock Guides', checked: V().lockGuides, action: () => V().set('lockGuides', !V().lockGuides) },
    { label: 'Clear Guides on This Face', action: () => C.clearGuides(id, side) },
    { label: 'Delete Guide', action: () => C.deleteGuide(id, side, guideId) }
  ]
}

export function layoutItems(): MenuItem[] {
  const s = S()
  return [
    { label: 'Spreads (reading order)', checked: s.layout2d === 'spreads', action: in2d(() => C.setLayout2d('spreads')) },
    { label: 'Leaves (front | back)', checked: s.layout2d === 'leaves', action: in2d(() => C.setLayout2d('leaves')) },
    { label: 'Free (drag anywhere)', checked: s.layout2d === 'free', action: in2d(() => C.setLayout2d('free')) },
    { sep: true },
    { label: 'Grid (fit the view)', checked: s.arrange2d === 'grid', disabled: s.layout2d === 'free', action: in2d(() => C.setArrange('grid')) },
    { label: 'One Row', checked: s.arrange2d === 'row', disabled: s.layout2d === 'free', action: in2d(() => C.setArrange('row')) },
    { label: 'One Column', checked: s.arrange2d === 'column', disabled: s.layout2d === 'free', action: in2d(() => C.setArrange('column')) },
    { sep: true },
    {
      label: 'Tidy Free Layout',
      submenu: (['spreads', 'leaves'] as const).flatMap((from) =>
        (['row', 'grid', 'column'] as const).map((a) => ({
          label: `${from === 'spreads' ? 'Spreads' : 'Leaves'} in ${a === 'row' ? 'a row' : a === 'column' ? 'a column' : 'a grid'}`,
          action: in2d(() => C.arrangeFree(from, a))
        }))
      )
    }
  ]
}

/** View menu shared by the top bar and the canvas context menu. */
export function viewItems(): MenuItem[] {
  const v = V()
  const st = S()
  const o = v.overlays
  const t = (k: keyof typeof o, label: string, shortcut?: string): MenuItem => ({ label, shortcut, checked: o[k], action: in2d(() => R('set_overlays', { [k]: !V().overlays[k] })) })
  const p = st.project
  const sel = p?.leaves.find((l) => l.id === st.selection.leafId)
  return [
    {
      label: 'Mode',
      submenu: (
        [
          ['2d', '2D Layout', '1'],
          ['split', 'Split', '3'],
          ['3d', '3D Preview', '2'],
          ['board', 'Moodboard', '4']
        ] as const
      ).map(([m, label, shortcut]) => ({ label, shortcut, checked: st.view === m, action: () => void R('set_view', { mode: m }) }))
    },
    { label: 'Layout', submenu: layoutItems() },
    { sep: true },
    t('extras', 'Show Overlays', `${MOD} H`),
    t('rulers', 'Rulers', `${MOD} R`),
    t('guides', 'Guides', `${MOD} ;`),
    t('grid', 'Grid', `${MOD} '`),
    { label: 'Snap', shortcut: `${MOD} ⇧ ;`, checked: v.snap, action: in2d(() => R('set_view_options', { snap: !V().snap })) },
    { label: 'Lock Guides', checked: v.lockGuides, action: in2d(() => R('set_view_options', { lock_guides: !V().lockGuides })) },
    {
      label: 'Page Marks',
      submenu: [
        t('artwork', 'Artwork'),
        t('bleed', 'Bleed'),
        t('trim', 'Trim line'),
        t('safe', 'Safe area'),
        t('holes', 'Ring holes'),
        t('ring', 'Ring zone'),
        t('folds', 'Folds'),
        t('spine', 'Spine & rings'),
        t('labels', 'Labels'),
        t('notes', 'Notes')
      ]
    },
    {
      label: 'Preset',
      submenu: [
        { label: 'Proof (artwork only)', action: in2d(() => R('set_overlays', { preset: 'proof' })) },
        { label: 'Production marks', action: in2d(() => R('set_overlays', { preset: 'production' })) },
        { label: 'Everything', action: in2d(() => R('set_overlays', { preset: 'all' })) }
      ]
    },
    { sep: true },
    {
      label: 'Tool',
      submenu: (
        [
          ['select', 'Select / Move', 'V'],
          ['hand', 'Hand', 'H'],
          ['measure', 'Measure', 'M'],
          ['note', 'Note', 'T']
        ] as const
      ).map(([id, label, shortcut]) => ({ label, shortcut, checked: v.tool === id, action: in2d(() => R('set_tool', { tool: id })) }))
    },
    {
      label: 'Units',
      submenu: (['mm', 'cm', 'in', 'px'] as const).map((u) => ({ label: u, checked: v.units === u, action: in2d(() => R('set_view_options', { units: u })) }))
    },
    { sep: true },
    { label: 'Frame All', shortcut: 'F', action: frameCmd('all') },
    { label: 'Frame Selection', shortcut: 'Shift F', disabled: st.view === 'board' ? !st.moodSel.length : !sel, action: frameCmd('selection') },
    { label: 'Real Size', shortcut: `${MOD} 1`, action: frameCmd('real_size') },
    { label: 'Zoom In', shortcut: `${MOD} +`, action: frameCmd('zoom_in') },
    { label: 'Zoom Out', shortcut: `${MOD} −`, action: frameCmd('zoom_out') },
    { sep: true },
    {
      label: '3D Booklet',
      disabled: !p,
      submenu: p
        ? [
            { label: 'Previous Page', shortcut: '←', disabled: st.flip <= 0, action: in3d(() => R('flip_to', { page: S().flip - 1 })) },
            { label: 'Next Page', shortcut: '→', disabled: st.flip >= p.leaves.length, action: in3d(() => R('flip_to', { page: S().flip + 1 })) },
            { label: 'Close (Front Cover)', action: in3d(() => R('flip_to', { page: 0 })) },
            { label: 'Show Back Cover', action: in3d(() => R('flip_to', { page: p.leaves.length })) },
            { label: 'Open at Selected Leaf', disabled: !sel, action: in3d(() => R('flip_to', { leaf: sel?.id })) },
            { sep: true },
            { label: 'Unfold Selected', checked: !!(sel && st.unfold[sel.id]), disabled: !sel?.extraPanels.length, action: in3d(() => R('unfold', { leaf: sel?.id })) },
            { sep: true },
            ...view3dItems()
          ]
        : []
    },
    {
      label: 'Inspector',
      submenu: (
        [
          ['item', 'Item'],
          ['material', 'Material'],
          ['project', 'Booklet (Project & Binding)'],
          ['checks', 'Checks'],
          ['versions', 'Versions'],
          ['team', 'Team']
        ] as const
      ).map(([tab, label]) => ({ label, checked: st.tab === tab || (tab === 'project' && st.tab === 'binding'), action: () => void R('show_inspector', { tab }) }))
    }
  ]
}

/** File menu (top bar and the brand mark). Modals are opened through the store. */
export function fileItems(): MenuItem[] {
  const s = S()
  const recent = s.settings.recent
  return [
    { label: 'New Booklet…', action: () => void R('new_booklet', { name: 'Untitled booklet' }) },
    { label: 'Open…', shortcut: `${MOD} O`, action: () => void R('open_booklet') },
    {
      label: 'Open Recent',
      disabled: !recent.length,
      submenu: [
        ...recent.map((d) => ({ label: d.split(/[\\/]/).pop() ?? d, shortcut: d === s.dir ? 'open' : undefined, action: () => void R('open_booklet', { dir: d }) })),
        { sep: true } as MenuItem,
        { label: 'Clear Recent', action: () => void api.settings.set({ recent: [] }).then((x) => S().set('settings', x)) }
      ]
    },
    { sep: true },
    { label: 'Save Now', shortcut: `${MOD} S`, disabled: !s.project, action: () => void R('save').then((r) => r && S().toast('Saved')) },
    {
      label: 'Reload All Previews',
      disabled: !s.project,
      action: () =>
        void R('reload_previews').then((r) => {
          const n = (r as { reloaded?: number } | undefined)?.reloaded
          if (n !== undefined) S().toast(n ? `Reloaded ${n} preview${n === 1 ? '' : 's'}` : 'No PSDs to reload yet')
        })
    },
    { label: 'Reveal Project Folder', disabled: !s.project, action: () => void R('reveal_project_folder') },
    {
      label: 'DesignCraft / InDesign',
      disabled: !s.project,
      submenu: s.project
        ? (() => {
            const doc = C.layoutDocOf(s.project)
            const linked = !!doc && C.layoutFaces(s.project).some((f) => f.face.psd === doc)
            const err = (e: Error) => S().toast(String(e.message ?? e), 'error')
            return [
              { label: doc ? 'Open Booklet Layout in DesignCraft' : 'Lay Out Booklet in DesignCraft', action: () => void C.openLayoutInDesignCraft().catch(err) },
              { label: 'Place Face PSDs in Layout Document…', disabled: !doc, action: () => void C.placeArtInLayout(undefined, true).catch(err) },
              { label: 'Edit Faces in Photocraft / VectorCraft Again', disabled: !linked, action: () => void R('unlink_layout', {}) },
              { sep: true } as MenuItem,
              { label: 'New Layout Document…', action: () => void R('create_layout', { open: true }) },
              { label: 'Open Layout Document as Booklet (DesignCraft, IDML, InDesign)…', action: () => void R('link_layout', {}) }
            ] as MenuItem[]
          })()
        : []
    },
    {
      label: 'Ring Binding',
      disabled: !s.project,
      submenu: s.project
        ? [
            ...RING_PRESETS.map((r) => ({ label: r.name, action: () => void R('set_binding', { preset: r.name }) })),
            { sep: true } as MenuItem,
            ...(['silver', 'black', 'gold'] as const).map((f) => ({ label: `Finish: ${f}`, checked: s.project!.binding.finish === f, action: () => void R('set_binding', { finish: f }) })),
            { sep: true } as MenuItem,
            { label: 'Edit Binding…', action: () => void R('show_inspector', { tab: 'binding' }) }
          ]
        : []
    },
    {
      label: 'Versions',
      disabled: !s.project,
      submenu: [
        { label: 'Save Version…', shortcut: `${MOD} ⇧ S`, action: () => void askText('Save version: what changed?').then((m) => m && void R('save_version', { message: m })) },
        { label: 'Show Versions', action: () => void R('show_inspector', { tab: 'versions' }) },
        { label: 'New Variation…', action: () => void askText('Name of the new variation', `${S().settings.author || 'me'}: `).then((n) => n && void R('new_variation', { name: n })) },
        { label: 'Compare…', action: () => openCompare('work', '') },
        { sep: true },
        { label: 'Send Variation Pack…', action: () => void R('send_pack', {}) },
        { label: 'Send Whole Booklet…', action: () => void R('send_pack', { full: true }) },
        { label: 'Import Pack…', action: () => void R('import_pack', {}) }
      ]
    },
    {
      label: 'Live Session',
      submenu: (() => {
        const st = T.useCollab.getState().status
        const live = st.state === 'live' || st.state === 'reconnecting' || st.state === 'connecting'
        return [
          { label: 'Start Session', disabled: !s.project || live, action: () => void R('start_session', {}) },
          { label: 'Join Session…', disabled: live, action: () => void (s.project ? R('show_inspector', { tab: 'team' }) : askText('Session code').then((c) => c && void R('join_session', { code: c }))) },
          { label: 'Copy Session Code', disabled: !st.code || !live, action: () => void navigator.clipboard.writeText(st.code ?? '') },
          { label: 'Pull All Files', disabled: !live || !T.pullable().length, action: () => void R('pull_file', { all: true }) },
          { label: 'Show Team', disabled: !s.project, action: () => void R('show_inspector', { tab: 'team' }) },
          { sep: true },
          { label: st.role === 'host' ? 'End Session' : 'Leave Session', disabled: !live, action: () => void R('leave_session') }
        ] as MenuItem[]
      })()
    },
    { label: 'Open Booklet from Pack…', action: () => void R('open_pack', {}) },
    { label: 'Project Info…', disabled: !s.project, action: () => void R('show_inspector', { tab: 'project' }) },
    { sep: true },
    { label: 'Preferences…', shortcut: `${MOD} ,`, action: () => s.set('modal', 'prefs') },
    { label: 'Commands & MCP Tools…', action: () => s.set('modal', 'tools') },
    { label: 'Keyboard Shortcuts', shortcut: '?', action: () => s.set('modal', 'keys') },
    { label: 'Check for Updates…', action: () => void api.checkForUpdates() },
    { sep: true },
    { label: 'Close Booklet', disabled: !s.project, action: () => void R('close_booklet') }
  ]
}

/** Edit menu: history, selection and the selected leaf/face. */
export function editItems(): MenuItem[] {
  const s = S()
  const p = s.project!
  const sel = s.selection
  const l = p.leaves.find((x) => x.id === sel.leafId)
  const i = l ? p.leaves.indexOf(l) : -1
  const side = sel.side ?? 'front'
  return [
    { label: 'Undo', shortcut: `${MOD} Z`, disabled: !s.past.length, action: () => void R('undo') },
    { label: 'Redo', shortcut: `${MOD} ⇧ Z`, disabled: !s.future.length, action: () => void R('redo') },
    { sep: true },
    { label: 'Select Previous Leaf', shortcut: '↑', disabled: i <= 0, action: () => void R('select', { leaf: p.leaves[i - 1]?.id, side }) },
    { label: 'Select Next Leaf', shortcut: '↓', disabled: i < 0 || i >= p.leaves.length - 1, action: () => void R('select', { leaf: p.leaves[i + 1]?.id, side }) },
    { label: 'Other Side', shortcut: 'B', disabled: !l, action: () => void R('select', { leaf: l?.id, side: side === 'front' ? 'back' : 'front' }) },
    { sep: true },
    { label: 'Rename Leaf…', shortcut: 'F2', disabled: !l, action: () => l && s.set('renaming', l.id) },
    { label: 'Duplicate Leaf', shortcut: `${MOD} D`, disabled: !l, action: () => void R('duplicate_leaf', { leaf: l?.id }) },
    { label: 'Move Leaf Up', shortcut: 'Alt ↑', disabled: i <= 0, action: () => void R('move_leaf', { leaf: l?.id, by: -1 }) },
    { label: 'Move Leaf Down', shortcut: 'Alt ↓', disabled: i < 0 || i >= p.leaves.length - 1, action: () => void R('move_leaf', { leaf: l?.id, by: 1 }) },
    { label: 'Delete Leaf', shortcut: 'Del', disabled: !l || p.leaves.length <= 1, action: () => void R('delete_leaf', { leaf: l?.id }) },
    { sep: true },
    {
      label: 'Face Status',
      disabled: !l,
      submenu: C.STATUSES.map((st) => ({ label: `${st.glyph}  ${st.label}`, checked: l?.faces[side].status === st.id, action: () => void R('set_status', { leaf: l?.id, side, status: st.id }) }))
    },
    { label: 'Clear Guides on Face', disabled: !l?.faces[side].guides?.length, action: in2d(() => R('clear_guides', { leaf: l?.id, side })) },
    { label: 'Clear All Guides', action: () => void R('clear_guides', { all: true }) },
    { label: 'Resolve All Notes on Face', disabled: !l?.faces[side].notes.some((n) => !n.resolved), action: () => {
        const steps = l!.faces[side].notes.filter((n) => !n.resolved).map((n) => ({ tool: 'update_note', args: { note: n.id, resolved: true } }))
        void R('batch', { steps })
      } }
  ]
}

/** Leaf / Face menus for the current selection (top bar). */
export function selectionLeafItems(): MenuItem[] {
  const { leafId, discId } = S().selection
  const p = S().project
  // a selected disc: the leaf that holds it
  const id = leafId ?? (discId ? p?.discs?.find((d) => d.id === discId)?.holder.leafId : null)
  return id && p?.leaves.some((l) => l.id === id) ? leafItems(id) : [{ label: 'Select a leaf first', disabled: true }]
}
export function selectionFaceItems(): MenuItem[] {
  const { leafId, side, discId, pocketId } = S().selection
  // a disc's label and a pocket's art are faces too
  if (discId) return discItems(discId)
  if (pocketId && pocketById(S().project!, pocketId)) return pocketItems(pocketId)
  if (!leafId || !S().project?.leaves.some((l) => l.id === leafId)) return [{ label: 'Select a face first', disabled: true }]
  return faceItems(leafId, side ?? 'front').filter((it, i, all) => !(!it.sep && it.label.startsWith('Leaf:')) && !(it.sep && i === all.length - 2))
}

export function canvasItems(): MenuItem[] {
  const s = S()
  return [
    { label: 'Add', submenu: addItems(s.selection.leafId) },
    { sep: true },
    { label: 'Frame All', shortcut: 'F', action: () => s.set('frameRequest', s.frameRequest + 1) },
    { label: 'Layout', submenu: layoutItems() },
    { label: 'View', submenu: viewItems() },
    { sep: true },
    { label: 'Undo', shortcut: `${MOD} Z`, disabled: !s.past.length, action: s.undo },
    { label: 'Redo', shortcut: `${MOD} ⇧ Z`, disabled: !s.future.length, action: s.redo }
  ]
}
