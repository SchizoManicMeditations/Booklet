import { useEffect, useMemo } from 'react'
import { showMenu, type MenuItem } from './ContextMenu'
import { faceFileKind, frostOf, RING_PRESETS, SIZE_PRESETS } from '@shared/defaults'
import type { Disc, Face, FaceSide, FaceSource, FoldDir, Material, MaterialKind, Pocket, PocketOpen, TabEdge } from '@shared/types'
import { discLabel, discsInPocket, faceKey, faceLabel, fmt, materialOf, pageNumber, pocketById, pocketInner, pocketLabel, stackThickness, unfoldedWidth } from '../model/geometry'
import { run as R } from '../store/registry'
import { expectedPx, validate } from '../model/validate'
import * as C from '../store/commands'
import { api, S, useStore, type InspectorTab } from '../store/store'
import { Check, ColorField, NumberField, Prop, Section, Select, Seg, TextField } from './controls'
import { MatDot } from './Outliner'
import { StatusIcon } from './StatusIcon'
import { discItems, faceItems, leafItems, openLabel, pocketItems } from './menus'
import { MoodTab, PageMoodSection } from './MoodInspector'
import { VersionsTab } from './VersionsPanel'
import { TeamTab } from './TeamPanel'
import { useCollab } from '../store/collab'
import { MOD } from './keys'

export function Inspector() {
  const tab = useStore((s) => s.tab)
  const project = useStore((s) => s.project)!
  const runtime = useStore((s) => s.runtime)
  const issues = useMemo(() => validate(project, runtime), [project, runtime])
  const errs = issues.filter((i) => i.level !== 'info').length
  // 'binding' is kept as an id (menus, MCP show_inspector) but lives in the Booklet tab
  const shown: InspectorTab = tab === 'binding' ? 'project' : tab
  const tabs: [InspectorTab, string, string][] = [
    ['item', 'Item', 'The selected leaf, face, pocket, disc or moodboard item'],
    ['material', 'Material', 'Stocks: weight, surface and print settings'],
    ['project', 'Booklet', 'Project, binding rings and notes'],
    ['checks', 'Checks', 'Problems found in the booklet'],
    ['versions', 'Versions', 'Saved versions and variations'],
    ['team', 'Team', 'Live session']
  ]
  const live = useCollab((s) => s.status.state === 'live' || s.status.state === 'reconnecting')
  const waiting = useCollab((s) => s.log.filter((l) => l.file && l.state === 'new').length)
  useEffect(() => {
    if (tab === 'binding') document.getElementById('sec-rings')?.scrollIntoView({ block: 'start' })
  }, [tab])
  return (
    <div className="panel right" style={{ flex: 1 }}>
      <div className="tabs">
        {tabs.map(([id, label, title]) => (
          <button key={id} title={title} className={shown === id ? 'on' : ''} onClick={() => S().set('tab', id)}>
            {label}
            {id === 'checks' && errs > 0 && <span className="badge">{errs}</span>}
            {id === 'team' && live && (waiting > 0 ? <span className="badge">{waiting}</span> : <span className="live-dot" />)}
          </button>
        ))}
      </div>
      <div className="panel-body">
        {shown === 'item' && <ItemTab />}
        {shown === 'material' && <MaterialTab />}
        {shown === 'project' && <BookletTab />}
        {tab === 'checks' && <ChecksTab issues={issues} />}
        {tab === 'versions' && <VersionsTab />}
        {tab === 'team' && <TeamTab />}
      </div>
    </div>
  )
}

// ------------------------------------------------------------------ item

function ItemTab() {
  const view = useStore((s) => s.view)
  return view === 'board' ? <MoodTab /> : <LeafTab />
}

/** Status as five icon buttons plus its name: the same control for faces, disc labels and pocket art. */
function StatusProp({ f, onChange }: { f: Face; onChange: (v: Face['status']) => void }) {
  return (
    <Prop label="Status">
      <Seg value={f.status} options={C.STATUSES.map((s) => ({ value: s.id, label: <StatusIcon s={s.id} />, title: s.label }))} onChange={onChange} />
      <span className="muted">{C.STATUSES.find((s) => s.id === f.status)!.label}</span>
    </Prop>
  )
}

/** The art file: its path, Reload, and a ⋯ menu with everything else (the same menu as right-click). */
function FileProp({ f, busy, onReload, menu, title }: { f: Face; busy?: boolean; onReload: () => void; menu: () => MenuItem[]; title?: string }) {
  return (
    <Prop label="File" title={title}>
      <span className={'grow path' + (f.psd ? '' : ' muted')} title={f.psd ?? ''}>
        {busy ? 'reading…' : f.psd ?? 'none yet'}
      </span>
      <button className="btn ghost icon" title="Reload preview (R)" disabled={!f.psd} onClick={onReload}>↻</button>
      <button className="btn ghost icon" title="More: other file, VectorCraft, reveal…" onClick={(e) => showMenu(e, menu())}>⋯</button>
    </Prop>
  )
}

function DiscTab({ id }: { id: string }) {
  const project = useStore((s) => s.project)!
  const d = (project.discs ?? []).find((x) => x.id === id)
  const rt = useStore((s) => s.runtime[faceKey(id, 'front')])
  if (!d) return <div className="empty">Disc not found.</div>
  const ed = (fn: (x: Disc) => void, k?: string) => C.updateDisc(id, fn, k)
  const mm = (label: string, v: number, set: (x: Disc, v: number) => void, title?: string, min = 1, max = 200) => (
    <Prop label={label} title={title}>
      <NumberField value={v} unit="mm" min={min} max={max} onChange={(nv, k) => ed((x) => set(x, nv), k)} />
    </Prop>
  )
  return (
    <>
      <Section id="disc" title={<>Disc <span className="muted mono">{discLabel(project, id)}</span></>}>
        <Prop label="Name">
          <TextField value={d.name} onChange={(v) => ed((x) => void (x.name = v))} />
        </Prop>
        <Prop label="Holder" title="The leaf (pocket page) it sits on. It turns with that leaf in 3D.">
          <Select
            value={d.holder.leafId ?? ''}
            options={[{ value: '', label: 'Beside the booklet' }, ...project.leaves.map((l, i) => ({ value: l.id, label: `${String(i + 1).padStart(2, '0')} ${l.name}` }))]}
            onChange={(v) => ed((x) => void (x.holder.leafId = v || null))}
          />
        </Prop>
        {d.holder.leafId && (
          <>
            <Prop label="Lies on">
              <Seg value={d.holder.side} options={[{ value: 'front', label: 'Front' }, { value: 'back', label: 'Back' }]} onChange={(v) => ed((x) => void (x.holder.side = v))} />
            </Prop>
            <Prop label="X · Y" title="Centre: X from the binding edge, Y from the spine centre (+ = down)">
              <div className="prop2 grow">
                <NumberField value={d.holder.xMm} unit="mm" min={-400} max={800} onChange={(v, k) => ed((x) => void (x.holder.xMm = v), k)} />
                <NumberField value={d.holder.yMm} unit="mm" min={-400} max={400} onChange={(v, k) => ed((x) => void (x.holder.yMm = v), k)} />
              </div>
            </Prop>
          </>
        )}
        <Prop label="">
          <button onClick={() => C.togglePull(id)}>Slide out / in (3D)</button>
        </Prop>
      </Section>
      <Section id="disc-zones" title="Zones">
        {mm('Diameter', d.diameterMm, (x, v) => void (x.diameterMm = v), '120 CD · 80 mini CD', 20, 320)}
        {mm('Hole', d.holeMm, (x, v) => void (x.holeMm = v), 'Centre hole (15)')}
        {mm('Clear hub', d.hubMm, (x, v) => void (x.hubMm = v), 'Clear plastic around the hole: no metal, see-through (about 33)')}
        <Prop label="Print Ø" title="Printable ring, inner and outer diameter (usually 38 to 118; some plants print from 23)">
          <div className="prop2 grow">
            <NumberField value={d.printInnerMm} unit="mm" min={1} max={320} onChange={(v, k) => ed((x) => void (x.printInnerMm = v), k)} />
            <NumberField value={d.printOuterMm} unit="mm" min={1} max={320} onChange={(v, k) => ed((x) => void (x.printOuterMm = v), k)} />
          </div>
        </Prop>
        <Prop label="Finish" title="The metal layer: the data side, and wherever the label is unprinted">
          <Seg value={d.finish} options={[{ value: 'silver', label: 'Silver' }, { value: 'gold', label: 'Gold' }, { value: 'black', label: 'Black' }]} onChange={(v) => ed((x) => void (x.finish = v))} />
        </Prop>
        <Prop label="">
          <Check value={d.whiteBase} onChange={(v) => ed((x) => void (x.whiteBase = v))} label="White base under the art" />
        </Prop>
      </Section>
      <Section id="disc-label" title="Label art" onMenu={(e) => showMenu(e, discItems(id))}>
        <StatusProp f={d.face} onChange={(v) => C.setStatus(id, 'front', v)} />
        <FileProp f={d.face} busy={rt?.busy} onReload={() => void C.refreshFace(id, 'front')} menu={() => discItems(id)} />
        <div className="row">
          <button className="btn primary wide" onClick={() => void C.openFace(id, 'front')}>{openLabel(d.face, 'Create label PSD & open')}</button>
        </div>
      </Section>
      <div className="panel-foot">
        <button className="btn" onClick={() => C.deleteDisc(id)}>Delete disc</button>
      </div>
    </>
  )
}

function LeafTab() {
  const sel = useStore((s) => s.selection)
  if (sel.discId) return <DiscTab id={sel.discId} />
  if (sel.pocketId) return <PocketTab id={sel.pocketId} />
  return <LeafPanel />
}

function PocketTab({ id }: { id: string }) {
  const project = useStore((s) => s.project)!
  const rt = useStore((s) => s.runtime[faceKey(id, 'front')])
  const f = pocketById(project, id)
  if (!f) return <div className="empty">Pocket not found.</div>
  const { leaf, pocket: k } = f
  const ed = (fn: (x: Pocket) => void, key?: string) => C.updatePocket(id, fn, key)
  const inner = pocketInner(leaf, k)
  const discs = discsInPocket(project, k)
  const pm = project.materials.find((m) => m.id === k.materialId)
  return (
    <>
      <Section id="pocket" title={<>Pocket <span className="muted mono">{pocketLabel(project, id)}</span></>} right={<button className="btn ghost" onClick={() => S().select({ leafId: leaf.id, side: k.side, pocketId: null })}>Leaf ›</button>}>
        <Prop label="Name">
          <TextField value={k.name} onChange={(v) => ed((x) => void (x.name = v))} />
        </Prop>
        <Prop label="On">
          <span className="grow muted">{leaf.name}</span>
          <Seg value={k.side} options={[{ value: 'front', label: 'Front' }, { value: 'back', label: 'Back' }]} onChange={(v) => ed((x) => void (x.side = v))} />
        </Prop>
        <Prop label="Material">
          {pm && <MatDot m={pm} />}
          <Select value={k.materialId} options={project.materials.map((x) => ({ value: x.id, label: x.name }))} onChange={(v) => ed((x) => void (x.materialId = v))} />
        </Prop>
        <Prop label="W × H">
          <div className="prop2 grow">
            <NumberField value={k.widthMm} unit="mm" min={10} max={1000} onChange={(v, key) => ed((x) => void (x.widthMm = v), key)} />
            <NumberField value={k.heightMm} unit="mm" min={10} max={1000} onChange={(v, key) => ed((x) => void (x.heightMm = v), key)} />
          </div>
        </Prop>
        <Prop label="X · Y" title="Centre: X from the binding edge, Y from the spine centre (+ = down)">
          <div className="prop2 grow">
            <NumberField value={k.xMm} unit="mm" min={-400} max={1000} onChange={(v, key) => ed((x) => void (x.xMm = v), key)} />
            <NumberField value={k.yMm} unit="mm" min={-400} max={400} onChange={(v, key) => ed((x) => void (x.yMm = v), key)} />
          </div>
        </Prop>
        <Prop label="Opens at" title="The open edge. The other three are glued.">
          <Seg<PocketOpen>
            value={k.open}
            options={[
              { value: 'fore', label: 'Fore' },
              { value: 'top', label: 'Top' },
              { value: 'bottom', label: 'Bottom' },
              { value: 'binding', label: 'Spine' }
            ]}
            onChange={(v) => ed((x) => void (x.open = v))}
          />
        </Prop>
        <Prop label="Glue · Notch" title="Glue strip width on the closed edges · thumb notch Ø on the opening (0 = none)">
          <div className="prop2 grow">
            <NumberField value={k.glueMm} unit="mm" min={0} max={30} onChange={(v, key) => ed((x) => void (x.glueMm = v), key)} />
            <NumberField value={k.notchMm} unit="mm" min={0} max={80} onChange={(v, key) => ed((x) => void (x.notchMm = v), key)} />
          </div>
        </Prop>
        <div className="kv">
          <span>Inside</span>
          <span className="mono">{fmt(inner.w)} × {fmt(inner.h)} mm</span>
        </div>
      </Section>
      <Section id="pocket-contents" title={<>Contents <span className="muted">{discs.length + k.contents.length || 'empty'}</span></>}>
        {discs.map((d) => (
          <div key={d.id} className="row">
            <span className="grow">◎ {d.name}</span>
            <span className="muted mono">Ø{fmt(d.diameterMm)}</span>
            <button className="btn ghost" onClick={() => S().select({ discId: d.id })}>Select</button>
          </div>
        ))}
        {k.contents.map((c) => (
          <div key={c.id} className="item-block">
            <Prop label="Item">
              <TextField value={c.name} onChange={(v) => C.updatePocketItem(id, c.id, { name: v })} />
              <button className="btn ghost icon" title="Remove" onClick={() => C.deletePocketItem(id, c.id)}>×</button>
            </Prop>
            <Prop label="W × H · T">
              <div className="prop2 grow">
                <NumberField value={c.widthMm} unit="mm" min={1} max={1000} onChange={(v, key) => C.updatePocketItem(id, c.id, { widthMm: v }, key)} />
                <NumberField value={c.heightMm} unit="mm" min={1} max={1000} onChange={(v, key) => C.updatePocketItem(id, c.id, { heightMm: v }, key)} />
                <NumberField value={c.thicknessMm} unit="mm" min={0.02} max={20} step={0.05} decimals={2} onChange={(v, key) => C.updatePocketItem(id, c.id, { thicknessMm: v }, key)} />
              </div>
            </Prop>
          </div>
        ))}
        <div className="row" style={{ justifyContent: 'flex-end', flexWrap: 'wrap' }}>
          {(project.discs ?? []).length > 0 && (
            <Select
              value=""
              options={[{ value: '', label: 'Put disc inside…' }, ...(project.discs ?? []).map((d, i) => ({ value: d.id, label: `CD${i + 1} ${d.name}` }))]}
              onChange={(v) => v && C.discIntoPocket(v, id)}
            />
          )}
          <button className="btn" onClick={() => C.addPocketItem(id)}>+ Insert card</button>
        </div>
      </Section>
      <Section id="pocket-art" title="Pocket art" onMenu={(e) => showMenu(e, pocketItems(id))}>
        <StatusProp f={k.face} onChange={(v) => C.setStatus(id, 'front', v)} />
        <FileProp f={k.face} busy={rt?.busy} onReload={() => void C.refreshFace(id, 'front')} menu={() => pocketItems(id)} />
        <div className="row">
          <button className="btn primary wide" onClick={() => void C.openFace(id, 'front')}>{openLabel(k.face, 'Create pocket PSD & open')}</button>
        </div>
      </Section>
      <div className="panel-foot">
        <button className="btn" onClick={() => C.deletePocket(id)}>Delete pocket</button>
      </div>
    </>
  )
}

function LeafPanel() {
  const project = useStore((s) => s.project)!
  const sel = useStore((s) => s.selection)
  const unfold = useStore((s) => s.unfold)
  const leaf = project.leaves.find((l) => l.id === sel.leafId)
  if (!leaf) return <div className="empty">Select a leaf or face in the outliner or on the canvas.</div>
  const id = leaf.id
  const m = materialOf(project, leaf)
  const size = SIZE_PRESETS.find((s) => s.w === leaf.widthMm && s.h === leaf.heightMm)
  const ed = (fn: Parameters<typeof C.editLeaf>[1], k?: string) => C.editLeaf(id, fn, k)
  const side = sel.side ?? 'front'
  const index = project.leaves.indexOf(leaf)
  const next = project.leaves[index + 1]

  const has = {
    foldout: leaf.extraPanels.length > 0,
    cutouts: !!leaf.cutouts?.length,
    tabs: !!leaf.tabs?.length,
    diecut: !!(leaf.outline || leaf.shapes?.length),
    pockets: !!leaf.pockets?.length
  }
  const tabMenu = (): MenuItem[] => [
    { label: 'On the fore edge', action: () => C.addTab(id, { edge: 'fore' }) },
    { label: 'On the top edge', action: () => C.addTab(id, { edge: 'top', atMm: leaf.widthMm / 2 }) },
    { sep: true },
    { label: 'Stagger from here to the last leaf', action: () => void R('stagger_tabs', { from: id, to: String(project.leaves.length), edge: 'fore', replace: true }) }
  ]
  const dieMenu = (): MenuItem[] => [
    { label: 'Window from SVG…', action: () => void R('add_svg_cut', { leaf: id }).catch(() => {}) },
    { label: 'Outline from SVG…', action: () => void R('set_outline', { leaf: id }).catch(() => {}) }
  ]
  const pocketMenu = (): MenuItem[] => [
    { label: 'On the front', action: () => C.addPocket(id, { side: 'front' }) },
    { label: 'On the back', action: () => C.addPocket(id, { side: 'back' }) }
  ]
  const addCutout = () => C.addCutout([id], unfoldedWidth(leaf) / 2, -leaf.offsetYMm, [20])

  return (
    <>
      <Section
        id="leaf"
        title={<>Leaf <span className="muted mono">{String(index + 1).padStart(2, '0')}</span></>}
        right={<span className="muted mono" title="Page numbers of the front and back">p{pageNumber(project, id, 'front')} · p{pageNumber(project, id, 'back')}</span>}
        onMenu={(e) => showMenu(e, leafItems(id))}
      >
        <Prop label="Name">
          <TextField value={leaf.name} onChange={(v) => ed((l) => void (l.name = v))} />
        </Prop>
        <Prop label="Material" title={`${m.thicknessMm} mm · ${m.gsm} gsm`}>
          <MatDot m={m} />
          <Select value={leaf.materialId} options={project.materials.map((x) => ({ value: x.id, label: `${x.name} · ${x.gsm} gsm` }))} onChange={(v) => C.setMaterial(id, v)} />
        </Prop>
        <Prop label="Size">
          <Select
            value={size ? size.name : 'custom'}
            options={[...SIZE_PRESETS.map((s) => ({ value: s.name, label: `${s.name} ${s.w}×${s.h}` })), { value: 'custom', label: 'Custom' }]}
            onChange={(v) => {
              const p = SIZE_PRESETS.find((s) => s.name === v)
              if (p) C.setSize(id, p.w, p.h)
            }}
          />
        </Prop>
        <Prop label="W × H">
          <div className="prop2 grow">
            <NumberField value={leaf.widthMm} unit="mm" min={10} max={1000} onChange={(v, k) => ed((l) => void (l.widthMm = v), k)} />
            <NumberField value={leaf.heightMm} unit="mm" min={10} max={1000} onChange={(v, k) => ed((l) => void (l.heightMm = v), k)} />
          </div>
        </Prop>
        <Prop label="Offset Y" title="Vertical offset from the spine centre (+ = down)">
          <NumberField value={leaf.offsetYMm} unit="mm" min={-300} max={300} onChange={(v, k) => ed((l) => void (l.offsetYMm = v), k)} />
        </Prop>
        <Prop label="">
          <Check value={leaf.punched} onChange={(v) => ed((l) => void (l.punched = v))} label="Punched for rings" />
        </Prop>
        {!(has.foldout && has.cutouts && has.tabs && has.diecut && has.pockets) && (
          <div className="prop add-row">
            <label>Add</label>
            <div className="row">
            {!has.foldout && <button className="btn ghost" title="A panel that folds out from the fore edge" onClick={() => C.addPanel(id, 'front')}>+ Foldout</button>}
            {!has.cutouts && <button className="btn ghost" title="A round hole through the leaf" onClick={addCutout}>+ Cut-out</button>}
            {!has.tabs && <button className="btn ghost" title="An index tab" onClick={(e) => showMenu(e, tabMenu())}>+ Tab ▾</button>}
            {!has.diecut && <button className="btn ghost" title="A die-cut window or outline from an SVG" onClick={(e) => showMenu(e, dieMenu())}>+ Die-cut ▾</button>}
            {!has.pockets && <button className="btn ghost" title="A glued pocket" onClick={(e) => showMenu(e, pocketMenu())}>+ Pocket ▾</button>}
            </div>
          </div>
        )}
      </Section>

      {has.foldout && (
        <Section
          id="panels"
          title={<>Foldout <span className="muted">{leaf.extraPanels.length + 1} panels · {fmt(unfoldedWidth(leaf))} mm open</span></>}
          right={<button className="btn ghost" onClick={() => C.toggleUnfold(id)}>{unfold[id] ? 'Fold (3D)' : 'Unfold (3D)'}</button>}
        >
          <Prop label="Panel 1">
            <span className="muted mono">{fmt(leaf.widthMm)} mm · on the rings</span>
          </Prop>
          {leaf.extraPanels.map((p, i) => (
            <Prop key={i} label={`Panel ${i + 2}`}>
              <NumberField value={p.widthMm} unit="mm" min={10} max={1000} onChange={(v, k) => ed((l) => void (l.extraPanels[i].widthMm = v), k)} />
              <Seg<FoldDir>
                value={p.fold}
                options={[
                  { value: 'front', label: 'F', title: 'Folds toward the front' },
                  { value: 'back', label: 'B', title: 'Folds toward the back' }
                ]}
                onChange={(v) => ed((l) => void (l.extraPanels[i].fold = v))}
              />
              {i === leaf.extraPanels.length - 1 ? (
                <button className="btn ghost icon" title="Remove the last panel" onClick={() => C.removePanel(id)}>×</button>
              ) : (
                <span style={{ width: 22 }} />
              )}
            </Prop>
          ))}
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button className="btn" onClick={() => C.addPanel(id, 'front')}>+ Panel</button>
          </div>
        </Section>
      )}

      {has.cutouts && (
        <Section id="cutouts" title={<>Cut-outs <span className="muted">{leaf.cutouts!.length}</span></>} right={<button className="btn ghost" onClick={addCutout}>+ Cut-out</button>}>
          {leaf.cutouts!.map((c) => (
            <div key={c.id} className="item-block">
              <Prop label="Name">
                <TextField value={c.label ?? ''} placeholder="Cut-out" onChange={(v) => C.updateCutout(c.id, { label: v || undefined })} />
                <button className="btn ghost icon" title="Delete cut-out" onClick={() => C.deleteCutouts([c.id])}>×</button>
              </Prop>
              <Prop label="X · Y" title="Centre: X from the binding edge, Y from the spine centre (+ = down). The same numbers line up through every leaf.">
                <div className="prop2 grow">
                  <NumberField value={c.xMm} unit="mm" min={-50} max={1000} onChange={(v, k) => C.updateCutout(c.id, { xMm: v }, k)} />
                  <NumberField value={c.yMm} unit="mm" min={-500} max={500} onChange={(v, k) => C.updateCutout(c.id, { yMm: v }, k)} />
                </div>
              </Prop>
              <Prop label="Ø">
                <div className="prop2 grow">
                  <NumberField value={c.diameterMm} unit="mm" min={1} max={500} onChange={(v, k) => C.updateCutout(c.id, { diameterMm: v }, k)} />
                  <button
                    className="btn"
                    disabled={!next}
                    title={next ? `Cut the same circle through the next leaf (${next.name})` : 'This is the last leaf'}
                    onClick={() => next && C.addCutout([next.id], c.xMm, c.yMm, [c.diameterMm], c.label)}
                  >
                    Repeat on next leaf
                  </button>
                </div>
              </Prop>
            </div>
          ))}
        </Section>
      )}

      {has.tabs && (
        <Section id="tabs" title={<>Tabs <span className="muted">{leaf.tabs!.length}</span></>} right={<button className="btn ghost" onClick={(e) => showMenu(e, tabMenu())}>+ Tab ▾</button>}>
          {leaf.tabs!.map((t) => (
            <div key={t.id} className="item-block">
              <Prop label="Edge">
                <Seg<TabEdge> value={t.edge} options={[{ value: 'fore', label: 'Fore' }, { value: 'top', label: 'Top' }, { value: 'bottom', label: 'Bottom' }]} onChange={(v) => C.updateTab(t.id, { edge: v })} />
                <span className="spacer" />
                <button className="btn ghost icon" title="Delete tab" onClick={() => C.deleteTab(t.id)}>×</button>
              </Prop>
              <Prop label="At · Length" title="Fore: centre from the spine centre (+ = down). Top / bottom: centre from the binding edge">
                <div className="prop2 grow">
                  <NumberField value={t.atMm} unit="mm" min={-500} max={1000} onChange={(v, k) => C.updateTab(t.id, { atMm: v }, k)} />
                  <NumberField value={t.lengthMm} unit="mm" min={2} max={500} onChange={(v, k) => C.updateTab(t.id, { lengthMm: v }, k)} />
                </div>
              </Prop>
              <Prop label="Depth · R" title="How far it stands out (the body is cut back by this much) · corner radius">
                <div className="prop2 grow">
                  <NumberField value={t.depthMm} unit="mm" min={1} max={100} onChange={(v, k) => C.updateTab(t.id, { depthMm: v }, k)} />
                  <NumberField value={t.radiusMm ?? 0} unit="mm" min={0} max={20} onChange={(v, k) => C.updateTab(t.id, { radiusMm: v }, k)} />
                </div>
              </Prop>
            </div>
          ))}
        </Section>
      )}

      {has.diecut && (
        <Section
          id="diecut"
          title={<>Die-cut <span className="muted">{[leaf.outline && 'outline', leaf.shapes?.length && `${leaf.shapes.length} window${leaf.shapes.length > 1 ? 's' : ''}`].filter(Boolean).join(' + ')}</span></>}
          right={<button className="btn ghost" onClick={(e) => showMenu(e, dieMenu())}>+ Add ▾</button>}
        >
          {leaf.outline && (
            <div className="item-block">
              <Prop label="Outline">
                <span className="grow path muted" title={leaf.outline.source}>{leaf.outline.source ?? 'SVG'} · {leaf.outline.points.length} pts</span>
                <button className="btn ghost icon" title="Back to a rectangle" onClick={() => C.clearOutline(id)}>×</button>
              </Prop>
            </div>
          )}
          {(leaf.shapes ?? []).map((x) => (
            <div key={x.id} className="item-block">
              <Prop label="Window">
                <TextField value={x.label ?? ''} placeholder="Window" onChange={(v) => C.updateShape(x.id, { label: v || undefined })} />
                <button className="btn ghost icon" title="Delete window" onClick={() => C.deleteShape(x.id)}>×</button>
              </Prop>
              <Prop label="X · Y" title="Centre: X from the binding edge, Y from the spine centre (+ = down)">
                <div className="prop2 grow">
                  <NumberField value={x.xMm} unit="mm" min={-50} max={1000} onChange={(v, k) => C.updateShape(x.id, { xMm: v }, k)} />
                  <NumberField value={x.yMm} unit="mm" min={-500} max={500} onChange={(v, k) => C.updateShape(x.id, { yMm: v }, k)} />
                </div>
              </Prop>
              <Prop label="Scale · Rot">
                <div className="prop2 grow">
                  <NumberField value={x.scale} min={0.01} max={50} step={0.05} decimals={2} onChange={(v, k) => C.updateShape(x.id, { scale: v }, k)} />
                  <NumberField value={x.rotationDeg} unit="°" min={-360} max={360} step={5} decimals={0} onChange={(v, k) => C.updateShape(x.id, { rotationDeg: v }, k)} />
                </div>
              </Prop>
            </div>
          ))}
        </Section>
      )}

      {has.pockets && (
        <Section id="pockets" title={<>Pockets <span className="muted">{leaf.pockets!.length}</span></>} right={<button className="btn ghost" onClick={(e) => showMenu(e, pocketMenu())}>+ Pocket ▾</button>}>
          {leaf.pockets!.map((k) => (
            <div key={k.id} className="row" onContextMenu={(e) => showMenu(e, pocketItems(k.id))}>
              <span className="mono">{pocketLabel(project, k.id)}</span>
              <span className="grow">{k.name}</span>
              <span className="muted">{k.side} · opens {k.open}</span>
              <button className="btn ghost" onClick={() => S().select({ leafId: id, side: k.side, pocketId: k.id })}>Edit ›</button>
            </div>
          ))}
        </Section>
      )}

      <FaceSection leafId={id} side={side} />
      <NotesSection leafId={id} side={side} />
      <GuidesSection leafId={id} side={side} />
      <PageMoodSection leafId={id} side={side} />
    </>
  )
}

function FaceSection({ leafId, side }: { leafId: string; side: FaceSide }) {
  const project = useStore((s) => s.project)!
  const leaf = project.leaves.find((l) => l.id === leafId)!
  const f = leaf.faces[side]
  const rt = useStore((s) => s.runtime[faceKey(leafId, side)])
  const info = rt?.info
  const m = materialOf(project, leaf)
  const kind = f.psd ? faceFileKind(f.psd) : null
  const exp = expectedPx(project, leaf)
  return (
    <>
      <Section
        id="face"
        title={<>Face <span className="muted mono">{faceLabel(project, leafId, side)}</span></>}
        onMenu={(e) => showMenu(e, faceItems(leafId, side))}
        right={
          <Seg<FaceSide>
            value={side}
            options={[
              { value: 'front', label: 'Front' },
              { value: 'back', label: 'Back' }
            ]}
            onChange={(v) => S().select({ leafId, side: v })}
          />
        }
      >
        <StatusProp f={f} onChange={(v) => C.setStatus(leafId, side, v)} />
        <FileProp
          f={f}
          busy={rt?.busy}
          title="PSD, vector file (VectorCraft, Illustrator, SVG, PDF) or layout document (DesignCraft, InDesign)"
          onReload={() => void C.refreshFace(leafId, side)}
          menu={() => faceItems(leafId, side)}
        />
        {kind && kind !== 'psd' && (
          <Prop label={kind === 'vector' ? 'Artboard' : 'Page'} title={kind === 'vector' ? 'Which artboard of the file this face shows' : 'Which page of the layout document this face shows'}>
            <NumberField value={(f.page ?? 0) + 1} min={1} max={Math.max(1, info?.pages ?? 1)} step={1} decimals={0} onChange={(v) => void C.setFacePage(leafId, side, Math.round(v) - 1)} />
            <span className="muted" style={{ whiteSpace: 'nowrap' }}>of {info?.pages ?? '?'}</span>
          </Prop>
        )}
        <Prop label="">
          <button className="btn primary wide" onClick={() => void C.openFace(leafId, side)}>
            {kind === 'layout' ? 'Open in DesignCraft' : openLabel(f, 'Create PSD & open')}
          </button>
          {!f.psd && (
            <button className="btn" title="Use an existing PSD, vector file (AI, SVG, PDF) or layout document page (DesignCraft, IDML, InDesign)" onClick={() => void C.linkFaceFile(leafId, side)}>
              Use file…
            </button>
          )}
        </Prop>
        {info?.warnings.map((w, i) => (
          <div key={i} className="warn">⚠ {w}</div>
        ))}
        {rt?.error && <div className="warn">⚠ {rt.error}</div>}
      </Section>

      <Section id="face-preview" title={<>Preview <span className="muted">{info ? info.usedSource : 'not read'}</span></>} defaultOpen={false}>
        <Prop label="Source" title="Where the preview image comes from">
          <Select<FaceSource>
            value={f.source}
            options={[
              { value: 'auto', label: 'Auto' },
              { value: 'layers', label: 'Composite layers (in app)' },
              { value: 'composite', label: 'Embedded composite' },
              { value: 'png', label: 'Sidecar PNG' }
            ]}
            onChange={(v) => {
              C.editLeaf(leafId, (l) => void (l.faces[side].source = v))
              if (f.psd) void C.refreshFace(leafId, side)
            }}
          />
        </Prop>
        {info && (
          <div className="kv">
            {kind && kind !== 'psd' ? (
              <>
                <span>Format</span>
                <span className="mono">{kind === 'vector' ? 'vector (VectorCraft)' : 'layout (DesignCraft)'}</span>
              </>
            ) : (
              <>
                <span>Pixels</span>
                <span className="mono">{info.width} × {info.height}</span>
                <span>Expected</span>
                <span className="mono">{exp.w} × {exp.h} @{m.print.dpi}dpi</span>
              </>
            )}
            <span>Layers</span>
            <span className="mono">{info.layerCount}{info.styledLayers ? ` · ${info.styledLayers} styled` : ''}{info.adjustmentLayers ? ` · ${info.adjustmentLayers} adj` : ''}</span>
            <span>Composite</span>
            <span className="mono">{info.hasComposite ? (info.compositeBlank ? 'present, blank' : 'present') : 'none'}</span>
            <span>Finishes</span>
            <span className="mono" title="Layers tagged #foil #spotuv #emboss #white #diecut (#cut cuts through)">
              {[...(info.cutLayers ? ['cut'] : []), ...(info.finishes ?? [])].map((x) => '#' + x).join(' ') || '—'}
            </span>
            <span>Read</span>
            <span className="mono">{new Date(info.readAt).toLocaleTimeString()}</span>
          </div>
        )}
      </Section>
    </>
  )
}

function NotesSection({ leafId, side }: { leafId: string; side: FaceSide }) {
  const f = useStore((s) => s.project!.leaves.find((l) => l.id === leafId)!.faces[side])
  const open = f.notes.filter((n) => !n.resolved).length
  return (
    <Section id="face-notes" title={<>Notes <span className="muted">{f.notes.length ? `${open} open${f.notes.length > open ? ` · ${f.notes.length - open} done` : ''}` : 'none'}</span></>} defaultOpen={f.notes.length > 0}>
      {f.notes.length === 0 && <div className="muted">{MOD}+click on the artboard to pin a note.</div>}
      {f.notes.map((n, i) => (
        <div key={n.id} className="row" style={{ alignItems: 'flex-start', opacity: n.resolved ? 0.55 : 1 }}>
          <span className="mono" style={{ width: 16 }}>{n.resolved ? '✓' : i + 1}</span>
          <span className="grow" style={{ cursor: 'default', whiteSpace: 'pre-wrap', lineHeight: 1.4 }} onClick={() => S().set('editingNote', n.id)}>
            {n.text || <span className="muted">(empty)</span>}
          </span>
          <button className="btn ghost icon" title={n.resolved ? 'Reopen' : 'Resolve'} onClick={() => C.updateNote(leafId, side, n.id, { resolved: !n.resolved })}>
            ✓
          </button>
        </div>
      ))}
    </Section>
  )
}

function GuidesSection({ leafId, side }: { leafId: string; side: FaceSide }) {
  const leaf = useStore((s) => s.project!.leaves.find((l) => l.id === leafId)!)
  const guides = leaf.faces[side].guides ?? []
  return (
    <Section
      id="face-guides"
      title={<>Guides <span className="muted">{guides.length || 'none'}</span></>}
      defaultOpen={guides.length > 0}
      right={
        <>
          <button className="btn ghost" title="Add a vertical guide at the centre" onClick={() => C.addGuide(leafId, side, 'v', unfoldedWidth(leaf) / 2)}>+ X</button>
          <button className="btn ghost" title="Add a horizontal guide at the centre" onClick={() => C.addGuide(leafId, side, 'h', leaf.heightMm / 2)}>+ Y</button>
        </>
      }
    >
      {!guides.length && <div className="muted">Drag from a ruler ({MOD} R) to add one. Guides go into new PSD templates.</div>}
      {guides.map((g) => (
        <div key={g.id} className="row">
          <span className="mono" style={{ width: 16 }}>{g.axis === 'v' ? 'X' : 'Y'}</span>
          <div className="grow">
            <NumberField value={g.mm} unit="mm" step={1} onChange={(v, k) => C.moveGuide(leafId, side, g.id, v, k)} />
          </div>
          <button className="btn ghost icon" title="Mirror to the other side" onClick={() => C.mirrorGuide(leafId, side, g.id)}>⇋</button>
          <button className="btn ghost icon" title="Delete guide" onClick={() => C.deleteGuide(leafId, side, g.id)}>×</button>
        </div>
      ))}
    </Section>
  )
}

// ------------------------------------------------------------------ material

const KINDS: MaterialKind[] = ['paper', 'board', 'vellum', 'sticker', 'plastic', 'metal']

function MaterialTab() {
  const project = useStore((s) => s.project)!
  const mid = useStore((s) => s.materialId)
  const m = project.materials.find((x) => x.id === mid) ?? project.materials[0]
  const used = project.leaves.filter((l) => l.materialId === m.id).length
  const ed = (fn: (x: Material) => void, k?: string) =>
    C.edit((p) => {
      const x = p.materials.find((y) => y.id === m.id)
      if (x) fn(x)
    }, k)
  return (
    <>
      <Section id="mat" title="Material" right={<span className="muted">{used ? `on ${used} leaf${used > 1 ? 's' : ''}` : 'unused'}</span>}>
        <Prop label="Editing">
          <MatDot m={m} />
          <Select value={m.id} options={project.materials.map((x) => ({ value: x.id, label: x.name }))} onChange={(v) => S().set('materialId', v)} />
        </Prop>
        <Prop label="Name">
          <TextField value={m.name} onChange={(v) => ed((x) => void (x.name = v))} />
        </Prop>
        <Prop label="Kind">
          <Select value={m.kind} options={KINDS.map((k) => ({ value: k, label: k }))} onChange={(v) => ed((x) => void (x.kind = v))} />
        </Prop>
        <Prop label="Weight">
          <NumberField value={m.gsm} unit="gsm" min={20} max={5000} step={5} decimals={0} onChange={(v, k) => ed((x) => void (x.gsm = v), k)} />
        </Prop>
        <Prop label="Thickness">
          <NumberField value={m.thicknessMm} unit="mm" min={0.03} max={5} step={0.01} decimals={2} onChange={(v, k) => ed((x) => void (x.thicknessMm = v), k)} />
        </Prop>
      </Section>
      <Section id="mat-look" title="Surface (3D)">
        <Prop label="Colour">
          <ColorField value={m.color} onChange={(v, k) => ed((x) => void (x.color = v), k)} />
        </Prop>
        <Prop label="Roughness">
          <NumberField slider value={m.roughness} min={0} max={1} step={0.05} decimals={2} onChange={(v, k) => ed((x) => void (x.roughness = v), k)} />
        </Prop>
        <Prop label="Metalness">
          <NumberField slider value={m.metalness} min={0} max={1} step={0.05} decimals={2} onChange={(v, k) => ed((x) => void (x.metalness = v), k)} />
        </Prop>
        <Prop label="Opacity">
          <NumberField slider value={m.opacity} min={0.02} max={1} step={0.05} decimals={2} onChange={(v, k) => ed((x) => void (x.opacity = v), k)} />
        </Prop>
        {m.opacity < 1 && (
          <Prop label="Frost" title="How the other side's print and what lies behind read through: 0 clear and sharp, 1 milky and soft (vellum)">
            <NumberField slider value={frostOf(m)} min={0} max={1} step={0.05} decimals={2} onChange={(v, k) => ed((x) => void (x.frost = v), k)} />
          </Prop>
        )}
        <Prop label="Clearcoat">
          <NumberField slider value={m.clearcoat} min={0} max={1} step={0.05} decimals={2} onChange={(v, k) => ed((x) => void (x.clearcoat = v), k)} />
        </Prop>
      </Section>
      <Section id="mat-print" title="Print settings">
        <Prop label="Resolution">
          <NumberField value={m.print.dpi} unit="dpi" min={72} max={2400} step={50} decimals={0} onChange={(v, k) => ed((x) => void (x.print.dpi = v), k)} />
        </Prop>
        <Prop label="Bleed · Safe">
          <div className="prop2 grow">
            <NumberField value={m.print.bleedMm} unit="mm" min={0} max={20} step={0.5} onChange={(v, k) => ed((x) => void (x.print.bleedMm = v), k)} />
            <NumberField value={m.print.safeMm} unit="mm" min={0} max={30} step={0.5} onChange={(v, k) => ed((x) => void (x.print.safeMm = v), k)} />
          </div>
        </Prop>
        <Prop label="Profile">
          <TextField value={m.print.profile} onChange={(v) => ed((x) => void (x.print.profile = v))} />
        </Prop>
        <Prop label="">
          <Check value={m.print.whiteInk} onChange={(v) => ed((x) => void (x.print.whiteInk = v))} label="Needs white ink underprint" />
        </Prop>
        <Prop label="Notes">
          <TextField multiline rows={3} value={m.print.notes} onChange={(v) => ed((x) => void (x.print.notes = v))} />
        </Prop>
        <div className="muted hint">Resolution and bleed apply to PSD templates created after the change.</div>
      </Section>
      <div className="panel-foot">
        <button className="btn" onClick={() => C.addMaterial(m)}>Duplicate</button>
        <button className="btn" disabled={used > 0} title={used ? 'In use: move its leaves to another material first' : ''} onClick={() => C.deleteMaterial(m.id)}>Delete</button>
      </div>
    </>
  )
}

// ------------------------------------------------------------------ binding

function BindingSections() {
  const project = useStore((s) => s.project)!
  const b = project.binding
  const ed = (fn: (x: typeof b) => void, k?: string) => C.edit((p) => fn(p.binding), k)
  const t = stackThickness(project)
  const cap = b.innerDiameterMm * 0.85
  return (
    <>
      <Section id="rings" title={<>Binding <span className="muted">metal rings</span></>}>
        <Prop label="Preset">
          <Select
            value="—"
            options={[{ value: '—', label: 'Apply preset…' }, ...RING_PRESETS.map((r) => ({ value: r.name, label: r.name }))]}
            onChange={(v) => {
              const r = RING_PRESETS.find((x) => x.name === v)
              if (r) ed((x) => Object.assign(x, structuredClone(r.binding)))
            }}
          />
        </Prop>
        <Prop label="Inner Ø">
          <NumberField value={b.innerDiameterMm} unit="mm" min={5} max={100} step={1} onChange={(v, k) => ed((x) => void (x.innerDiameterMm = v), k)} />
        </Prop>
        <Prop label="Wire Ø">
          <NumberField value={b.wireMm} unit="mm" min={0.5} max={6} step={0.1} onChange={(v, k) => ed((x) => void (x.wireMm = v), k)} />
        </Prop>
        <Prop label="Hole Ø">
          <NumberField value={b.holeDiameterMm} unit="mm" min={2} max={20} step={0.5} onChange={(v, k) => ed((x) => void (x.holeDiameterMm = v), k)} />
        </Prop>
        <Prop label="Hole → edge" title="Binding edge to hole centre">
          <NumberField value={b.holeEdgeMm} unit="mm" min={3} max={40} step={0.5} onChange={(v, k) => ed((x) => void (x.holeEdgeMm = v), k)} />
        </Prop>
        <Prop label="Finish">
          <Seg
            value={b.finish}
            options={[
              { value: 'silver', label: 'Silver' },
              { value: 'black', label: 'Black' },
              { value: 'gold', label: 'Gold' }
            ]}
            onChange={(v) => ed((x) => void (x.finish = v))}
          />
        </Prop>
      </Section>
      <Section id="ring-pos" title={<>Ring positions <span className="muted">{b.positionsMm.length}</span></>}>
        <div className="muted hint">Millimetres from the spine centre, + is down.</div>
        {b.positionsMm.map((p, i) => (
          <Prop key={i} label={`Ring ${i + 1}`}>
            <NumberField value={p} unit="mm" min={-400} max={400} step={0.5} onChange={(v, k) => ed((x) => void (x.positionsMm[i] = v), k)} />
            <button className="btn ghost icon" title="Remove ring" disabled={b.positionsMm.length <= 1} onClick={() => ed((x) => void x.positionsMm.splice(i, 1))}>
              ×
            </button>
          </Prop>
        ))}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="btn" onClick={() => ed((x) => void x.positionsMm.push(Math.max(0, ...x.positionsMm) + 40))}>+ Ring</button>
          <button
            className="btn"
            title="Spread rings evenly with the current outer spacing"
            onClick={() =>
              ed((x) => {
                const n = x.positionsMm.length
                const lo = Math.min(...x.positionsMm)
                const hi = Math.max(...x.positionsMm)
                x.positionsMm = x.positionsMm.map((_, i) => (n === 1 ? 0 : Math.round((lo + ((hi - lo) * i) / (n - 1)) * 10) / 10))
              })
            }
          >
            Distribute
          </button>
          <button
            className="btn"
            title="Centre the ring group on the spine"
            onClick={() =>
              ed((x) => {
                const c = (Math.min(...x.positionsMm) + Math.max(...x.positionsMm)) / 2
                x.positionsMm = x.positionsMm.map((p) => Math.round((p - c) * 10) / 10)
              })
            }
          >
            Centre
          </button>
        </div>
      </Section>
      <Section id="capacity" title="Capacity">
        <div className="kv">
          <span>Stack</span>
          <span className="mono">{fmt(t, 2)} mm</span>
          <span>Ring holds ≈</span>
          <span className="mono">{fmt(cap, 1)} mm</span>
          <span>Fill</span>
          <span className="mono">{Math.round((t / cap) * 100)}%</span>
        </div>
        <div className="num" style={{ cursor: 'default', marginTop: 4 }}>
          <div className="fill" style={{ width: `${Math.min(100, (t / cap) * 100)}%`, background: t > cap ? 'var(--ink)' : undefined }} />
          <span style={{ position: 'relative', color: t > cap ? '#fff' : undefined }}>{t > cap ? 'Over capacity' : 'OK'}</span>
        </div>
      </Section>
    </>
  )
}

// ------------------------------------------------------------------ project

function BookletTab() {
  const project = useStore((s) => s.project)!
  const dir = useStore((s) => s.dir)!
  const counts = C.STATUSES.map((s) => ({ ...s, n: project.leaves.reduce((a, l) => a + (l.faces.front.status === s.id ? 1 : 0) + (l.faces.back.status === s.id ? 1 : 0), 0) }))
  return (
    <>
      <Section id="proj" title="Project">
        <Prop label="Name">
          <TextField value={project.name} onChange={(v) => C.edit((p) => void (p.name = v))} />
        </Prop>
        <Prop label="Folder">
          <span className="grow path" title={dir}>{dir}</span>
          <button className="btn ghost" onClick={() => void api.editor.reveal(dir, 'booklet.json')}>Reveal</button>
        </Prop>
        <Prop label="Faces" title={counts.map((c) => `${c.label}: ${c.n}`).join(' · ')}>
          <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
            {counts.map((c) => (
              <span key={c.id} title={c.label} className="row" style={{ gap: 3 }}>
                <StatusIcon s={c.id} size={10} />
                <span className="mono">{c.n}</span>
              </span>
            ))}
          </div>
        </Prop>
      </Section>
      <BindingSections />
      <Section id="proj-notes" title="Project notes" defaultOpen={!!project.notes}>
        <TextField multiline rows={8} value={project.notes} placeholder="Concept, references, deadlines, printer contacts…" onChange={(v) => C.edit((p) => void (p.notes = v))} />
      </Section>
      <div className="panel-foot">
        <button className="btn" title="Editor command, your name, MCP server (this machine)" onClick={() => S().set('modal', 'prefs')}>Preferences…</button>
      </div>
    </>
  )
}

// ------------------------------------------------------------------ checks

function ChecksTab({ issues }: { issues: ReturnType<typeof validate> }) {
  if (!issues.length) return <div className="empty">✓ No problems found.<br /><span className="muted">Holes, foldout clearance, ring capacity and statuses are checked on every edit.</span></div>
  return (
    <>
      {issues.map((it, i) => (
        <div
          key={i}
          className="issue"
          onClick={() => {
            if (it.leafId) S().select({ leafId: it.leafId, side: it.side ?? null })
            if (it.leafId) S().set('tab', 'item')
          }}
        >
          <span className="lv">{it.level === 'error' ? '✕' : it.level === 'warn' ? '!' : 'i'}</span>
          <span>{it.msg}</span>
        </div>
      ))}
    </>
  )
}
