import { useState } from 'react'
import type { FaceSide, Material } from '@shared/types'
import { discsInPocket, fmt, materialOf, pocketLabel, stackThickness, unfoldedWidth } from '../model/geometry'
import * as C from '../store/commands'
import { S, useStore } from '../store/store'
import { showMenu } from './ContextMenu'
import { addItems, discItems, faceItems, leafItems, pocketItems } from './menus'
import { faceFileKind } from '@shared/defaults'

/** Short tag for a face file: psd, vec (artboard), dc p3 (layout page). */
const fileTag = (rel: string, page?: number) => {
  const k = faceFileKind(rel)
  return k === 'vector' ? (page ? `vec ${page + 1}` : 'vec') : k === 'layout' ? `p${(page ?? 0) + 1}` : 'psd'
}
import { StatusIcon } from './StatusIcon'
import { LeafPeers } from './TeamPanel'

export function MatDot({ m }: { m: Material }) {
  return (
    <span
      className={'mat-dot' + (m.opacity < 0.95 ? ' translucent' : '') + (m.metalness > 0.5 ? ' metal' : '')}
      style={{ backgroundColor: m.opacity < 0.95 ? `color-mix(in srgb, ${m.color} ${Math.round(m.opacity * 100)}%, transparent)` : m.color }}
    />
  )
}

const collapsed = new Set<string>()

export function Outliner() {
  const project = useStore((s) => s.project)!
  const sel = useStore((s) => s.selection)
  const renaming = useStore((s) => s.renaming)
  const materialId = useStore((s) => s.materialId)
  const tab = useStore((s) => s.tab)
  const [, force] = useState(0)
  const [drop, setDrop] = useState<{ id: string; after: boolean } | null>(null)
  const [dragId, setDragId] = useState<string | null>(null)

  const usage = (id: string) => project.leaves.filter((l) => l.materialId === id).length

  return (
    <div className="panel left" style={{ flex: 1 }}>
      <div className="panel-head">
        <span className="title">Outliner</span>
        <span className="muted">
          {project.leaves.length} leaves · {fmt(stackThickness(project), 2)}mm
        </span>
        <span className="spacer" />
        <button className="btn ghost icon" title="Add (Shift+A)" onClick={(e) => showMenu(e, addItems(sel.leafId), 'Add')}>
          +
        </button>
      </div>
      <div className="panel-body" style={{ flex: 3 }} onContextMenu={(e) => showMenu(e, addItems(sel.leafId), 'Add')}>
        {project.leaves.map((l, i) => {
          const m = materialOf(project, l)
          const open = !collapsed.has(l.id)
          const isSel = sel.leafId === l.id
          const dropCls = drop?.id === l.id && dragId !== l.id ? (drop.after ? ' drop-after' : ' drop-before') : ''
          return (
            <div key={l.id}>
              <div
                className={'ol-row' + (isSel && !sel.side ? ' sel' : isSel ? ' sel-soft' : '') + dropCls}
                draggable={renaming !== l.id}
                onDragStart={(e) => {
                  setDragId(l.id)
                  e.dataTransfer.effectAllowed = 'move'
                }}
                onDragOver={(e) => {
                  e.preventDefault()
                  const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
                  setDrop({ id: l.id, after: e.clientY > r.top + r.height / 2 })
                }}
                onDragLeave={() => setDrop(null)}
                onDrop={(e) => {
                  e.preventDefault()
                  if (dragId && drop && dragId !== l.id) {
                    const from = project.leaves.findIndex((x) => x.id === dragId)
                    let to = i + (drop.after ? 1 : 0)
                    if (from < to) to--
                    C.moveLeaf(dragId, to)
                  }
                  setDrop(null)
                  setDragId(null)
                }}
                onDragEnd={() => {
                  setDrop(null)
                  setDragId(null)
                }}
                onClick={() => S().select({ leafId: l.id, side: null })}
                onDoubleClick={() => S().set('renaming', l.id)}
                onContextMenu={(e) => {
                  S().select({ leafId: l.id, side: null })
                  showMenu(e, leafItems(l.id), `${String(i + 1).padStart(2, '0')} · ${l.name}`)
                }}
              >
                <span
                  className="tw"
                  onClick={(e) => {
                    e.stopPropagation()
                    if (open) collapsed.add(l.id)
                    else collapsed.delete(l.id)
                    force((n) => n + 1)
                  }}
                >
                  {open ? '▼' : '▶'}
                </span>
                <span className="idx">{String(i + 1).padStart(2, '0')}</span>
                <MatDot m={m} />
                {renaming === l.id ? (
                  <input
                    className="field"
                    autoFocus
                    defaultValue={l.name}
                    onFocus={(e) => e.target.select()}
                    onClick={(e) => e.stopPropagation()}
                    onBlur={(e) => {
                      const v = e.target.value.trim()
                      if (v && v !== l.name) C.editLeaf(l.id, (x) => void (x.name = v))
                      S().set('renaming', null)
                    }}
                    onKeyDown={(e) => {
                      e.stopPropagation()
                      if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
                      if (e.key === 'Escape') S().set('renaming', null)
                    }}
                  />
                ) : (
                  <span className="name grow">{l.name}</span>
                )}
                <LeafPeers leafId={l.id} />
                {l.extraPanels.length > 0 && <span className="tag" title="Foldout panels">⟷{l.extraPanels.length + 1}</span>}
                {!l.punched && <span className="tag" title="Not punched (loose)">○</span>}
                {(l.outline || l.shapes?.length) && <span className="tag" title="Die-cut from SVG">✂</span>}
                {l.tabs?.length ? <span className="tag" title="Index tabs">⊐{l.tabs.length}</span> : null}
                <span className="tag">{fmt(unfoldedWidth(l), 0)}×{fmt(l.heightMm, 0)}</span>
              </div>
              {open &&
                (['front', 'back'] as FaceSide[]).map((side) => {
                  const f = l.faces[side]
                  const fsel = isSel && sel.side === side
                  const notes = f.notes.filter((n) => !n.resolved).length
                  return (
                    <div
                      key={side}
                      className={'ol-row face' + (fsel ? ' sel' : '')}
                      onClick={() => S().select({ leafId: l.id, side })}
                      onDoubleClick={() => void C.openFace(l.id, side)}
                      onContextMenu={(e) => {
                        S().select({ leafId: l.id, side })
                        showMenu(e, faceItems(l.id, side), `${l.name} · ${side}`)
                      }}
                    >
                      <span className="glyph" title={f.status}>
                        <StatusIcon s={f.status} />
                      </span>
                      <span className="grow">{side === 'front' ? 'Front' : 'Back'}</span>
                      {notes > 0 && <span className="tag" title="Open notes">✎{notes}</span>}
                      <span className="tag">{f.psd ? fileTag(f.psd, f.page) : '—'}</span>
                    </div>
                  )
                })}
              {open &&
                (l.pockets ?? []).map((k) => {
                  const inside = discsInPocket(project, k).length + k.contents.length
                  return (
                    <div
                      key={k.id}
                      className={'ol-row face' + (sel.pocketId === k.id ? ' sel' : '')}
                      onClick={() => S().select({ leafId: l.id, side: k.side, pocketId: k.id })}
                      onDoubleClick={() => void C.openFace(k.id, 'front')}
                      onContextMenu={(e) => {
                        S().select({ leafId: l.id, side: k.side, pocketId: k.id })
                        showMenu(e, pocketItems(k.id), `${pocketLabel(project, k.id)} · ${k.name}`)
                      }}
                      title={`Pocket on the ${k.side}, open at the ${k.open} edge`}
                    >
                      <span className="glyph" title={k.face.status}>
                        <StatusIcon s={k.face.status} />
                      </span>
                      <span className="grow">⊔ {k.name}</span>
                      <span className="tag" title="Discs and items inside">{inside ? `${inside} in` : 'empty'}</span>
                      <span className="tag">{k.side === 'front' ? 'F' : 'B'}</span>
                    </div>
                  )
                })}
            </div>
          )
        })}
        {(project.discs ?? []).length > 0 && (
          <div className="ol-row" style={{ marginTop: 6, pointerEvents: 'none' }}>
            <span className="muted">Discs</span>
          </div>
        )}
        {(project.discs ?? []).map((d, i) => {
          const holder = project.leaves.findIndex((l) => l.id === d.holder.leafId)
          return (
            <div
              key={d.id}
              className={'ol-row' + (sel.discId === d.id ? ' sel' : '')}
              onClick={() => S().select({ discId: d.id })}
              onDoubleClick={() => void C.openFace(d.id, 'front')}
              onContextMenu={(e) => {
                S().select({ discId: d.id })
                showMenu(e, discItems(d.id), `CD${i + 1} · ${d.name}`)
              }}
              title={holder >= 0 ? `On the ${d.holder.side} of ${project.leaves[holder].name}` : 'Beside the booklet'}
            >
              <span className="glyph">
                <StatusIcon s={d.face.status} />
              </span>
              <span className="idx">CD{i + 1}</span>
              <span className="name grow">{d.name}</span>
              <span className="tag">{holder >= 0 ? `in ${String(holder + 1).padStart(2, '0')}` : 'loose'}</span>
              <span className="tag">Ø{fmt(d.diameterMm, 0)}</span>
            </div>
          )
        })}
        <div style={{ height: 30 }} />
      </div>
      <div className="panel-head" style={{ borderTop: '1px solid var(--line-2)' }}>
        <span className="title">Materials</span>
        <span className="spacer" />
        <button className="btn ghost icon" title="New material" onClick={() => C.addMaterial()}>
          +
        </button>
      </div>
      <div className="panel-body" style={{ flex: 2 }}>
        {project.materials.map((m) => (
          <div
            key={m.id}
            className={'ol-row' + (materialId === m.id && tab === 'material' ? ' sel' : '')}
            onClick={() => {
              S().set('materialId', m.id)
              S().set('tab', 'material')
            }}
            onContextMenu={(e) =>
              showMenu(e, [
                { label: 'Edit', action: () => { S().set('materialId', m.id); S().set('tab', 'material') } },
                { label: 'Duplicate', action: () => C.addMaterial(m) },
                { label: 'Apply to Selected Leaf', disabled: !sel.leafId, action: () => sel.leafId && C.setMaterial(sel.leafId, m.id) },
                { sep: true },
                { label: 'Delete', disabled: usage(m.id) > 0, action: () => C.deleteMaterial(m.id) }
              ], m.name)
            }
          >
            <span className="tw" />
            <MatDot m={m} />
            <span className="name grow">{m.name}</span>
            <span className="tag">{m.thicknessMm}mm</span>
            <span className="tag" style={{ width: 18, textAlign: 'right' }}>
              {usage(m.id) || ''}
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}
