// Inspector panels for the moodboard: the selected item (context, takeaways, comments, page links),
// a board overview, and the "references" section shown on a page.
import { useState } from 'react'
import type { FaceSide, MoodEntry, MoodItem, TakeawayStatus } from '@shared/types'
import { faceLabel } from '../model/geometry'
import * as M from '../store/moodboard'
import { S, useStore } from '../store/store'
import { Prop, Section, Select, TextField } from './controls'

const ago = (t: number) => {
  const s = (Date.now() - t) / 1000
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.round(s / 60)} min ago`
  if (s < 86400) return `${Math.round(s / 3600)} h ago`
  return new Date(t).toLocaleDateString()
}
const ByMark = ({ by, who }: { by: string; who?: string }) => (
  <span className={'by ' + by} title={by === 'agent' ? 'Written by an agent' : `Written by ${who ?? 'you'}`}>{by === 'agent' ? '◆ agent' : `● ${who ?? 'you'}`}</span>
)

export function focusMoodItem(id: string) {
  S().set('view', 'board')
  S().set('moodSel', [id])
  S().set('tab', 'item')
  S().set('moodCamera', { n: S().moodCamera.n + 1, kind: 'item', id })
}

/** Inspector "Item" tab while the moodboard is showing. */
export function MoodTab() {
  const project = useStore((s) => s.project)!
  const sel = useStore((s) => s.moodSel)
  const items = project.moodboard?.items ?? []
  const picked = items.filter((i) => sel.includes(i.id))
  if (picked.length === 1) return <MoodItemPanel it={picked[0]} />
  if (picked.length > 1) return <MultiPanel ids={picked.map((i) => i.id)} />
  return <Overview items={items} />
}

function LinkPicker({ onPick, label = 'Link to page…' }: { onPick: (leafId: string, side?: FaceSide) => void; label?: string }) {
  const project = useStore((s) => s.project)!
  const opts = [
    { value: '', label },
    ...project.leaves.flatMap((l, i) => {
      const n = String(i + 1).padStart(2, '0')
      return [
        { value: `${l.id}|`, label: `${n}  ${l.name} (whole leaf)` },
        { value: `${l.id}|front`, label: `${n}F  front` },
        { value: `${l.id}|back`, label: `${n}B  back` }
      ]
    })
  ]
  return (
    <Select
      value=""
      options={opts}
      onChange={(v) => {
        if (!v) return
        const [id, side] = v.split('|')
        onPick(id, (side || undefined) as FaceSide | undefined)
      }}
    />
  )
}

function MoodItemPanel({ it }: { it: MoodItem }) {
  const project = useStore((s) => s.project)!
  const dir = useStore((s) => s.dir)!
  const takeaways = it.entries.filter((e) => e.kind === 'takeaway')
  const comments = it.entries.filter((e) => e.kind === 'comment')
  const stale = M.isStale(it)
  return (
    <>
      <Section id="mood-item" title={<>{it.kind === 'image' ? 'Image' : 'Note'} <span className="muted mono">{it.id.slice(0, 6)}</span></>}>
        {it.kind === 'image' && (
          <div className="mood-preview" title="Double-click on the board (or Space) for full size">
            <img src={M.moodUrl(dir, M.thumbPath(it.id, it.hash))} alt="" onError={(e) => ((e.target as HTMLImageElement).src = M.moodUrl(dir, it.file!))} />
          </div>
        )}
        <Prop label="Title">
          <TextField value={it.title} placeholder={it.kind === 'note' ? 'optional heading' : ''} onChange={(v) => M.updateItem(it.id, { title: v })} />
        </Prop>
        {it.kind === 'note' && <TextField multiline rows={4} value={it.text ?? ''} placeholder="Note text" onChange={(v) => M.updateItem(it.id, { text: v })} />}
        <Prop label="Tags" title="Comma separated, e.g. type, texture, cover">
          <TextField value={it.tags.join(', ')} placeholder="type, texture, cover…" onChange={(v) => M.updateItem(it.id, { tags: v.split(',').map((t) => t.trim()).filter(Boolean) })} />
        </Prop>
        {it.kind === 'image' && (
          <>
            <Prop label="Palette" title="Extracted on import. Click a swatch to copy its hex">
              <div className="palette">
                {it.palette?.map((c) => (
                  <span key={c} style={{ background: c }} title={c} onClick={() => void navigator.clipboard.writeText(c).then(() => S().toast(`Copied ${c}`))} />
                ))}
              </div>
            </Prop>
            <div className="kv">
              <span>File</span>
              <span className="mono" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }} title={it.file}>{it.file?.split('/').pop()}</span>
              <span>Pixels</span>
              <span className="mono">{it.px?.w} × {it.px?.h}</span>
              {it.source && (
                <>
                  <span>Source</span>
                  <a className="mono" href={it.source.page || it.source.url} target="_blank" rel="noreferrer" title={it.source.alt || it.source.page || it.source.url}
                    style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'inherit' }}>
                    {it.source.site || new URL(it.source.page || it.source.url).hostname}
                  </a>
                </>
              )}
            </div>
          </>
        )}
      </Section>

      <Section id="mood-links" title={<>Pages <span className="muted">{it.links.length || 'none'}</span></>}>
        <div className="chips">
          {it.links.map((l, i) => {
            const leaf = project.leaves.find((x) => x.id === l.leafId)
            if (!leaf) return null
            const lab = l.side ? faceLabel(project, l.leafId, l.side) : faceLabel(project, l.leafId, 'front').slice(0, 2)
            return (
              <span key={i} className="chip link">
                <span
                  className="mono"
                  title="Show this page in 2D"
                  onClick={() => {
                    S().select({ leafId: l.leafId, side: l.side ?? 'front' })
                    S().set('view', '2d')
                  }}
                >
                  {lab}
                </span>{' '}
                {leaf.name}
                <button className="x" title="Unlink" onClick={() => M.unlink(it.id, l.leafId, l.side)}>×</button>
              </span>
            )
          })}
        </div>
        <LinkPicker onPick={(leafId, side) => M.link(it.id, leafId, side)} />
      </Section>

      {it.kind === 'image' && (
        <Section
          id="mood-ctx"
          title={<>Context {it.context ? (stale ? <span className="warn">! stale</span> : <span className="muted">◆ saved</span>) : <span className="muted">◌ not described</span>}</>}
        >
          <div className="muted hint">
            What the image shows: subject, layout, type, colour, texture, materials, print technique. Written once, it's saved in the booklet
            and in <span className="mono">{M.DIGEST}</span>, so agents don't have to view the image again.
          </div>
          <ContextField it={it} />
          {it.context && (
            <div className="row muted" style={{ gap: 6 }}>
              <ByMark by={it.context.by} who={it.context.author} />
              <span>{ago(it.context.updatedAt)}</span>
              {stale && (
                <>
                  <span className="warn">image replaced since</span>
                  <span className="spacer" />
                  <button className="btn ghost" onClick={() => M.confirmContext(it.id)}>Still accurate</button>
                </>
              )}
            </div>
          )}
        </Section>
      )}

      <Section id="mood-tk" title={<>Takeaways <span className="muted">{takeaways.filter((t) => t.status === 'open').length} open</span></>}>
        {takeaways.map((e) => <TakeawayRow key={e.id} e={e} />)}
        <AddEntry kind="takeaway" itemId={it.id} placeholder="What to take from this, one line. Enter to add" />
      </Section>

      <Section id="mood-cm" title={<>Comments <span className="muted">{comments.length || ''}</span></>} defaultOpen={comments.length > 0}>
        {comments.map((e) => (
          <div key={e.id} className="mood-comment">
            <div className="row muted">
              <ByMark by={e.by} who={e.author} />
              <span>{ago(e.createdAt)}</span>
              <span className="spacer" />
              <button className="x" title="Delete" onClick={() => M.deleteEntry(e.id)}>×</button>
            </div>
            <TextField multiline rows={2} value={e.text} onChange={(v) => M.updateEntry(e.id, { text: v })} />
          </div>
        ))}
        <AddEntry kind="comment" itemId={it.id} placeholder="Comment. Enter to add" />
      </Section>
    </>
  )
}

function ContextField({ it }: { it: MoodItem }) {
  const [v, setV] = useState<string | null>(null)
  const val = v ?? it.context?.text ?? ''
  return (
    <textarea
      className="field"
      data-mood-input="context"
      rows={6}
      value={val}
      placeholder="e.g. Two-colour risograph poster, fluoro pink + blue, heavy misregistration. Condensed grotesk all caps, tight leading, huge margins. Uncoated stock, visible grain."
      onChange={(e) => setV(e.target.value)}
      onKeyDown={(e) => e.stopPropagation()}
      onBlur={() => {
        if (v !== null && v !== (it.context?.text ?? '')) M.setContext(it.id, v)
        setV(null)
      }}
    />
  )
}

const STATUS: { v: TakeawayStatus; glyph: string; title: string }[] = [
  { v: 'open', glyph: '○', title: 'Open: still to bring into the design' },
  { v: 'applied', glyph: '✓', title: 'Applied in the design' },
  { v: 'dropped', glyph: '–', title: 'Dropped: no longer wanted' }
]

function TakeawayRow({ e }: { e: MoodEntry }) {
  const [forced, setOpen] = useState<boolean | null>(null)
  const open = forced ?? !!e.detail
  return (
    <div className={'takeaway ' + (e.status ?? 'open')}>
      <div className="row">
        <span className="seg mini">
          {STATUS.map((s) => (
            <button key={s.v} className={(e.status ?? 'open') === s.v ? 'on' : ''} title={s.title} onClick={() => M.updateEntry(e.id, { status: s.v })}>
              {s.glyph}
            </button>
          ))}
        </span>
        <span className="grow">
          <TextField value={e.text} onChange={(v) => M.updateEntry(e.id, { text: v })} />
        </span>
        <button className="x" title={open ? 'Hide detail' : 'Show / write detail'} onClick={() => setOpen(!open)}>{open ? '▾' : '▸'}</button>
        <button className="x" title="Delete" onClick={() => M.deleteEntry(e.id)}>×</button>
      </div>
      {open && (
        <div className="tk-detail">
          <TextField multiline rows={3} value={e.detail ?? ''} placeholder="Expand: how it applies here (pages, stock, type, colour, technique). An agent can fill this in." onChange={(v) => M.updateEntry(e.id, { detail: v })} />
        </div>
      )}
      <div className="row muted tk-meta">
        <ByMark by={e.by} who={e.author} />
        {e.detail && e.detailBy && e.detailBy !== e.by && <span>· detail <ByMark by={e.detailBy} /></span>}
        <span>· {ago(e.updatedAt)}</span>
      </div>
    </div>
  )
}

function AddEntry({ kind, itemId, placeholder }: { kind: MoodEntry['kind']; itemId: string; placeholder: string }) {
  const [v, setV] = useState('')
  return (
    <input
      className="field"
      data-mood-input={kind}
      value={v}
      placeholder={placeholder}
      onChange={(e) => setV(e.target.value)}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Enter' && v.trim()) {
          M.addEntry(itemId, kind, v.trim())
          setV('')
        }
        if (e.key === 'Escape') (e.target as HTMLInputElement).blur()
      }}
    />
  )
}

function MultiPanel({ ids }: { ids: string[] }) {
  return (
    <Section id="mood-multi" title={`${ids.length} items selected`}>
      <LinkPicker label="Link all to page…" onPick={(leafId, side) => ids.forEach((id) => M.link(id, leafId, side))} />
      <div className="row">
        <button className="btn" onClick={() => M.bringToFront(ids)}>Bring to front</button>
        <button className="btn" onClick={() => ids.forEach((id) => M.unlink(id))}>Remove links</button>
        <button className="btn" onClick={() => M.deleteItems(ids)}>Delete</button>
      </div>
    </Section>
  )
}

function Overview({ items }: { items: MoodItem[] }) {
  const project = useStore((s) => s.project)!
  const needs = items.filter(M.needsLook)
  const open = items.flatMap((i) => i.entries.filter((e) => e.kind === 'takeaway' && e.status === 'open').map((e) => ({ i, e })))
  const unlinked = items.filter((i) => !i.links.length)
  return (
    <>
      <Section id="mood-over" title="Moodboard">
        <div className="kv">
          <span>Images</span>
          <span className="mono">{items.filter((i) => i.kind === 'image').length}</span>
          <span>Notes</span>
          <span className="mono">{items.filter((i) => i.kind === 'note').length}</span>
          <span>Need context</span>
          <span className="mono">{needs.length}</span>
          <span>Not linked to a page</span>
          <span className="mono">{unlinked.length}</span>
        </div>
        <div className="muted hint">
          Drop or paste images, double-click for a note, Shift-drag to select several. Everything is saved to the booklet, and a readable digest
          goes to <span className="mono">{M.DIGEST}</span> for agents.
        </div>
      </Section>
      {open.length > 0 && (
        <Section id="mood-open" title={<>Open takeaways <span className="muted">{open.length}</span></>}>
          {open.map(({ i, e }) => (
            <div key={e.id} className="ov-row" onClick={() => focusMoodItem(i.id)}>
              <span>○ {e.text}</span>
              <span className="muted">
                {i.title || 'note'}
                {i.links.length ? ' · ' + i.links.map((l) => (l.side ? faceLabel(project, l.leafId, l.side) : faceLabel(project, l.leafId, 'front').slice(0, 2))).join(' ') : ''}
              </span>
            </div>
          ))}
        </Section>
      )}
      {needs.length > 0 && (
        <Section id="mood-needs" title={<>Need context <span className="muted">{needs.length}</span></>}>
          {needs.map((i) => (
            <div key={i.id} className="ov-row" onClick={() => focusMoodItem(i.id)}>
              <span>{M.isStale(i) ? '!' : '◌'} {i.title}</span>
              <span className="muted">{M.isStale(i) ? 'image replaced' : 'not described'}</span>
            </div>
          ))}
        </Section>
      )}
    </>
  )
}

/** Section on a leaf / face in the Item tab: the moodboard items linked to it. */
export function PageMoodSection({ leafId, side }: { leafId: string; side: FaceSide }) {
  const project = useStore((s) => s.project)!
  const dir = useStore((s) => s.dir)!
  const list = (project.moodboard?.items ?? []).filter((it) => M.linksTo(it, leafId, side))
  const open = list.flatMap((it) => it.entries.filter((e) => e.kind === 'takeaway' && e.status === 'open').map((e) => ({ it, e })))
  return (
    <Section id="page-mood" title={<>Moodboard <span className="muted">{list.length || 'none'}</span></>} defaultOpen={list.length > 0}>
      {!list.length && <div className="muted hint">No references yet. On the moodboard, right-click an image → Link to Page.</div>}
      <div className="mood-thumbs">
        {list.map((it) => (
          <div key={it.id} className="mood-thumb" title={(it.context?.text ?? it.text ?? it.title).slice(0, 300)} onClick={() => focusMoodItem(it.id)}>
            {it.kind === 'image' ? <img src={M.moodUrl(dir, M.thumbPath(it.id, it.hash))} alt="" onError={(e) => ((e.target as HTMLImageElement).src = M.moodUrl(dir, it.file!))} /> : <div className="note-mini">{it.text}</div>}
            <span>{it.title || 'Note'}</span>
          </div>
        ))}
      </div>
      {open.map(({ it, e }) => (
        <div key={e.id} className="ov-row" onClick={() => focusMoodItem(it.id)} title={e.detail}>
          <span>○ {e.text}</span>
        </div>
      ))}
    </Section>
  )
}
