import { useEffect, useRef, useState, type ReactNode } from 'react'
import * as C from '../store/commands'
import { useView, type OverlayKey, type Tool, type Units } from '../store/view'
import { Check, NumberField, Seg } from './controls'
import { MOD } from './keys'

// ---------------------------------------------------------------- icons (14px, stroke = currentColor)
const I = (d: ReactNode) => (
  <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" strokeLinecap="round">
    {d}
  </svg>
)
export const ICONS: Record<Tool | 'eye', ReactNode> = {
  select: I(<path d="M3 1.8v9.6l2.6-2.4 1.8 3.8 1.5-.7-1.8-3.7h3.4z" fill="currentColor" stroke="none" />),
  hand: I(<path d="M4.2 7.4V3.2a.9.9 0 0 1 1.8 0v3.4M6 6.4V2.2a.9.9 0 0 1 1.8 0v4.2M7.8 6.4V2.8a.9.9 0 0 1 1.8 0v4M9.6 6.6V4.4a.9.9 0 0 1 1.8 0v4.2c0 2.4-1.6 4-3.9 4-1.7 0-2.6-.8-3.5-2.1L2.4 8.2a.9.9 0 0 1 1.5-1z" />),
  measure: I(<><path d="M1.5 9.5 9.5 1.5l3 3-8 8z" /><path d="M4 7l1.2 1.2M5.8 5.2l.9.9M7.6 3.4l1.2 1.2" /></>),
  note: I(<path d="M7 12.6s-4-3.7-4-6.8a4 4 0 0 1 8 0c0 3.1-4 6.8-4 6.8z M7 7.2a1.4 1.4 0 1 0 0-2.8 1.4 1.4 0 0 0 0 2.8z" />),
  eye: I(<><path d="M1 7s2.2-4 6-4 6 4 6 4-2.2 4-6 4-6-4-6-4z" /><circle cx="7" cy="7" r="1.7" /></>)
}

const TOOLS: { id: Tool; label: string; key: string; hint: string }[] = [
  { id: 'select', label: 'Select / Move', key: 'V', hint: 'Click to select · drag to move or reorder · drag edges to resize' },
  { id: 'hand', label: 'Hand', key: 'H', hint: 'Drag to pan · hold Space for a quick hand' },
  { id: 'measure', label: 'Measure', key: 'M', hint: 'Drag to measure · Shift: 45° · snaps to corners, edges and holes' },
  { id: 'note', label: 'Note', key: 'T', hint: 'Click a page to pin a note' }
]

export function Toolbar({ top }: { top: number }) {
  const tool = useView((s) => s.tool)
  const spaceHand = useView((s) => s.spaceHand)
  const cur = spaceHand ? 'hand' : tool
  return (
    <div className="hud toolbar" style={{ top, left: 8 + (top > 40 ? 18 : 0) }} onPointerDown={(e) => e.stopPropagation()}>
      <div className="hud-box col">
        {TOOLS.map((t) => (
          <button
            key={t.id}
            className={'btn ghost icon tool' + (cur === t.id ? ' on' : '')}
            title={`${t.label} (${t.key})\n${t.hint}`}
            onClick={() => useView.getState().set('tool', t.id)}
          >
            {ICONS[t.id]}
          </button>
        ))}
      </div>
    </div>
  )
}

const GROUPS: { title: string; items: [OverlayKey, string, string?][] }[] = [
  {
    title: 'Page',
    items: [
      ['artwork', 'Artwork'],
      ['bleed', 'Bleed'],
      ['trim', 'Trim line'],
      ['safe', 'Safe area'],
      ['labels', 'Labels']
    ]
  },
  {
    title: 'Production',
    items: [
      ['holes', 'Ring holes'],
      ['ring', 'Ring zone'],
      ['folds', 'Folds'],
      ['spine', 'Spine & rings']
    ]
  },
  {
    title: 'Annotations',
    items: [
      ['notes', 'Notes'],
      ['guides', 'Guides', `${MOD} ;`]
    ]
  },
  {
    title: 'Workspace',
    items: [
      ['rulers', 'Rulers', `${MOD} R`],
      ['grid', 'Grid', `${MOD} '`]
    ]
  }
]

/** Blender-style overlays popover: master switch + grouped toggles, stays open while you click. */
export function OverlayButton() {
  const [open, setOpen] = useState(false)
  const v = useView()
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const off = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false)
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    window.addEventListener('pointerdown', off, true)
    window.addEventListener('keydown', esc)
    return () => {
      window.removeEventListener('pointerdown', off, true)
      window.removeEventListener('keydown', esc)
    }
  }, [open])

  return (
    <div ref={ref} className="hud tr" onPointerDown={(e) => e.stopPropagation()} onContextMenu={(e) => e.stopPropagation()}>
      <div className="hud-box">
        <button
          className={'btn ghost icon' + (v.overlays.extras ? ' on' : '')}
          title={`Show overlays (${MOD} H)`}
          onClick={() => v.toggle('extras')}
        >
          {ICONS.eye}
        </button>
        <button className={'btn ghost' + (open ? ' on' : '')} title="Overlay settings" onClick={() => setOpen(!open)}>
          Overlays ▾
        </button>
      </div>
      {open && (
        <div className="popover">
          <div className="pop-row">
            <Check value={v.overlays.extras} onChange={() => v.toggle('extras')} label={<b>Show overlays</b>} />
            <span className="spacer" />
            <kbd>{MOD} H</kbd>
          </div>
          <div className="pop-row">
            <span className="muted">Preset</span>
            <span className="spacer" />
            <button className="btn" title="Artwork and labels only: what the printed page looks like" onClick={() => v.preset('proof')}>Proof</button>
            <button className="btn" title="Every production mark, no notes or labels" onClick={() => v.preset('production')}>Marks</button>
            <button className="btn" onClick={() => v.preset('all')}>All</button>
          </div>
          <div className={'pop-groups' + (v.overlays.extras ? '' : ' dim')}>
            {GROUPS.map((g) => (
              <div key={g.title} className="pop-group">
                <div className="caps muted">{g.title}</div>
                {g.items.map(([k, label, hint]) => (
                  <div key={k} className="pop-row">
                    <Check value={v.overlays[k]} onChange={() => v.toggle(k)} label={label} />
                    <span className="spacer" />
                    {hint && <span className="muted mono small">{hint}</span>}
                  </div>
                ))}
              </div>
            ))}
          </div>
          <div className="pop-sep" />
          <div className="pop-row">
            <Check value={v.snap} onChange={(x) => v.set('snap', x)} label="Snap" />
            <span className="spacer" />
            <span className="muted small" title={`Hold ${MOD} while dragging to bypass`}>{MOD} Shift ;</span>
          </div>
          <div className="pop-row">
            <Check value={v.lockGuides} onChange={(x) => v.set('lockGuides', x)} label="Lock guides" />
            <span className="spacer" />
            <button className="btn ghost" onClick={() => C.clearAllGuides()}>Clear all guides</button>
          </div>
          <div className="pop-row">
            <span className="muted">Units</span>
            <span className="spacer" />
            <Seg<Units>
              value={v.units}
              onChange={(u) => v.set('units', u)}
              options={(['mm', 'cm', 'in', 'px'] as Units[]).map((u) => ({ value: u, label: u }))}
            />
          </div>
          <div className="pop-row" title="Physical pixels per inch of this screen. Set it so 100% shows a page at its real printed size; check against a ruler held to the screen.">
            <span className="muted">Screen PPI</span>
            <span className="spacer" />
            <div style={{ width: 92 }}>
              <NumberField value={v.screenPpi} min={40} max={600} step={1} decimals={0} onChange={(x) => v.set('screenPpi', x)} />
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
