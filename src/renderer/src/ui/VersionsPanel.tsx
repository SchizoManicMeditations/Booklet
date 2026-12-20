// Versions tab (save, variations, history, packs) and the Compare window (see what a variation changed, take parts of it).
import { useEffect, useMemo, useState } from 'react'
import type { CommitInfo } from '@shared/types'
import { faceKey } from '../model/geometry'
import { previewUrl, S, useStore } from '../store/store'
import * as Vn from '../store/versions'
import { showMenu } from './ContextMenu'
import { Prop, Section, Select, TextField } from './controls'

const ago = (t: number) => {
  const s = (Date.now() - t) / 1000
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.round(s / 60)} min ago`
  if (s < 86400) return `${Math.round(s / 3600)} h ago`
  return new Date(t).toLocaleDateString()
}
const err = (e: unknown) => S().toast(e instanceof Error ? e.message : String(e), 'error')
const tryRun = (fn: () => Promise<unknown>) => void fn().catch(err)

export function VersionsTab() {
  const dir = useStore((s) => s.dir)
  const dirty = useStore((s) => s.dirty)
  const author = useStore((s) => s.settings.author)
  const { status, log, busy } = Vn.useVersions()
  const [msg, setMsg] = useState('')
  const [vname, setVname] = useState('')
  const [showChanges, setShowChanges] = useState(false)
  useEffect(() => void Vn.refresh(), [dir])
  // unsaved-change count follows edits (autosave writes booklet.json; PSD saves come through the watcher)
  useEffect(() => {
    const t = setTimeout(() => void Vn.refresh(), 1200)
    return () => clearTimeout(t)
  }, [dirty])
  useEffect(() => {
    const t = setInterval(() => void Vn.refresh(), 8000)
    return () => clearInterval(t)
  }, [])
  if (!status) return <div className="empty">Reading history…</div>
  const cur = status.current
  const byId = new Map(log.map((c) => [c.id, c]))
  // the current variation's line, newest first
  const line: CommitInfo[] = []
  for (let id = status.head; id && byId.get(id); id = byId.get(id)!.parents[0] ?? null) line.push(byId.get(id)!)
  const heads = new Map(status.branches.map((b) => [b.head, b.name]))
  const save = () =>
    tryRun(async () => {
      await Vn.saveVersion(msg || (status.initialized ? 'Saved' : 'First version'))
      setMsg('')
    })

  return (
    <>
      <Section id="v-now" title={<>Variation <span className="muted mono">{cur}</span></>} right={busy ? <span className="muted">{busy}</span> : undefined}>
        <Prop label="Working on">
          <Select
            value={cur}
            options={status.branches.length ? status.branches.map((b) => ({ value: b.name, label: `${b.name}${b.author ? ' · ' + b.author : ''}` })) : [{ value: cur, label: cur }]}
            onChange={(v) => tryRun(() => Vn.switchVariation(v))}
          />
        </Prop>
        <div className="row" style={{ marginTop: 2 }}>
          <span className={'grow ' + (status.changed.length ? '' : 'muted')} style={{ cursor: status.changed.length ? 'pointer' : 'default' }} onClick={() => setShowChanges(!showChanges)}>
            {!status.initialized ? 'No versions saved yet' : status.changed.length ? `${status.changed.length} unsaved change${status.changed.length > 1 ? 's' : ''} ${showChanges ? '▾' : '▸'}` : 'Everything saved'}
          </span>
          {status.initialized && status.changed.length > 0 && (
            <button className="btn ghost" onClick={() => tryRun(() => Vn.discardChanges())}>Discard</button>
          )}
        </div>
        {showChanges && (
          <div className="kv" style={{ gridTemplateColumns: 'auto 1fr' }}>
            {status.changed.slice(0, 40).map((c) => [
              <span key={c.path + 'k'} className="mono">{c.kind === 'added' ? '+' : c.kind === 'deleted' ? '−' : '~'}</span>,
              <span key={c.path} className="mono" style={{ textAlign: 'left', overflow: 'hidden', textOverflow: 'ellipsis' }} title={c.path}>{c.path}</span>
            ])}
          </div>
        )}
        <div className="row" style={{ marginTop: 6 }}>
          <div className="grow" onKeyDown={(e) => e.key === 'Enter' && save()}>
            <TextField value={msg} placeholder={status.initialized ? 'What changed?' : 'First version'} onChange={setMsg} />
          </div>
          <button className="btn primary" disabled={!!busy} onClick={save} title="Save a version of the booklet, its PSDs and moodboard">
            Save version
          </button>
        </div>
      </Section>

      <Section id="v-variations" title={<>Variations <span className="muted">{status.branches.length || ''}</span></>}>
        {status.branches.map((b) => (
          <div
            key={b.name}
            className={'ol-row' + (b.name === cur ? ' sel' : '')}
            onDoubleClick={() => tryRun(() => Vn.switchVariation(b.name))}
            onContextMenu={(e) => showMenu(e, variationItems(b.name, cur), b.name)}
            title={b.note || `Started by ${b.author}${b.base ? ' from ' + b.base : ''}`}
          >
            <span className="glyph">{b.name === cur ? '●' : '○'}</span>
            <span className="name grow">{b.name}</span>
            <span className="tag">{b.author}</span>
            <span className="tag">{byId.get(b.head) ? ago(byId.get(b.head)!.time) : ''}</span>
            <button className="btn ghost icon" title="Actions" onClick={(e) => showMenu(e, variationItems(b.name, cur), b.name)}>⋯</button>
          </div>
        ))}
        <div className="row" style={{ marginTop: 6 }}>
          <div className="grow" onKeyDown={(e) => e.key === 'Enter' && vname.trim() && tryRun(async () => (await Vn.newVariation(vname.trim()), setVname('')))}>
            <TextField value={vname} placeholder={`e.g. ${author || 'alex'}: darker part II`} onChange={setVname} />
          </div>
          <button className="btn" disabled={!vname.trim() || !!busy} onClick={() => tryRun(async () => (await Vn.newVariation(vname.trim()), setVname('')))}>
            + Variation
          </button>
        </div>
        <div className="muted" style={{ lineHeight: 1.45, marginTop: 4 }}>
          A variation is your own line of versions. Switch between them any time; Compare shows what one changed and lets you take pages from it.
        </div>
      </Section>

      <Section id="v-history" title={<>History <span className="muted">{line.length || ''}</span></>}>
        {!line.length && <div className="muted">Saved versions of “{cur}” appear here.</div>}
        {line.slice(0, 80).map((c) => (
          <div
            key={c.id}
            className="ol-row"
            style={{ height: 'auto', alignItems: 'flex-start', padding: '3px 6px' }}
            onContextMenu={(e) => showMenu(e, versionItems(c), c.message)}
            title={`${new Date(c.time).toLocaleString()} · ${c.id.slice(0, 8)}`}
          >
            <span className="glyph">{c.id === status.head ? '◉' : '·'}</span>
            <span className="grow" style={{ whiteSpace: 'normal', lineHeight: 1.35 }}>
              {c.message}
              {heads.get(c.id) && heads.get(c.id) !== cur && <span className="tag" style={{ marginLeft: 4 }}>{heads.get(c.id)}</span>}
              <br />
              <span className="muted">{c.author} · {ago(c.time)}{c.branch !== cur ? ` · on ${c.branch}` : ''}</span>
            </span>
            <button className="btn ghost icon" title="Actions" onClick={(e) => showMenu(e, versionItems(c), c.message)}>⋯</button>
          </div>
        ))}
      </Section>

      <Section id="v-share" title="Share with the team">
        <div className="muted" style={{ lineHeight: 1.45, marginBottom: 6 }}>
          A pack is one file with versions and the PSDs they use. Send it any way you like (chat, mail, USB, a shared drive).
        </div>
        <Prop label="Your name" title="Stamped on versions, variations and notes">
          <TextField value={author} onChange={(v) => void import('../store/store').then(({ api }) => api.settings.set({ author: v }).then((x) => S().set('settings', x)))} />
        </Prop>
        <div className="row" style={{ flexWrap: 'wrap', justifyContent: 'flex-end', marginTop: 4 }}>
          <button className="btn" disabled={!status.initialized} title="Only what's new on this variation since you last shared" onClick={() => tryRun(() => Vn.exportPack([cur]))}>
            Send “{cur}”…
          </button>
          <button className="btn" disabled={!status.initialized} title="Everything, every variation: for a teammate who doesn't have the booklet yet" onClick={() => tryRun(() => Vn.exportPack(status.branches.map((b) => b.name), true))}>
            Send whole booklet…
          </button>
          <button className="btn primary" onClick={() => tryRun(() => Vn.importPack())}>Import pack…</button>
        </div>
      </Section>
    </>
  )
}

function variationItems(name: string, cur: string) {
  return [
    { label: 'Switch to It', disabled: name === cur, action: () => tryRun(() => Vn.switchVariation(name)) },
    { label: 'Compare with Now…', disabled: name === cur, action: () => openCompare('work', name) },
    { label: 'Send Pack…', action: () => tryRun(() => Vn.exportPack([name])) },
    { sep: true as const },
    {
      label: 'Rename…',
      action: () => {
        void askText(`Rename "${name}"`, name).then((to) => {
          if (to && to !== name) tryRun(async () => (await import('../store/store').then(({ api }) => api.versions.meta(S().dir!, name, { rename: to })), Vn.refresh()))
        })
      }
    },
    {
      label: 'Delete Variation',
      disabled: name === cur,
      action: () =>
        tryRun(async () => {
          const { api } = await import('../store/store')
          if (await api.dialog.confirm(`Delete the variation "${name}"?`, 'Its versions stay in the history of any variation that includes them.', 'Delete')) {
            await api.versions.remove(S().dir!, name)
            await Vn.refresh()
          }
        })
    }
  ]
}

function versionItems(c: CommitInfo) {
  return [
    { label: 'Compare with Now…', action: () => openCompare('work', c.id) },
    { label: 'Restore This Version', action: () => tryRun(() => Vn.restoreVersion(c)) },
    {
      label: 'Start a Variation Here…',
      action: () => {
        void askText('Name of the new variation', `${S().settings.author || 'me'}: from "${c.message}"`).then((name) => {
          if (name) tryRun(() => Vn.newVariation(name, undefined, c.id))
        })
      }
    }
  ]
}

// ------------------------------------------------------------------ compare

export const useCompare = (() => {
  // tiny store in the versions module's style, kept here with the UI that uses it
  let state: { a: string; b: string } | null = null
  const subs = new Set<() => void>()
  return {
    get: () => state,
    set(v: { a: string; b: string } | null) {
      state = v
      subs.forEach((f) => f())
    },
    use() {
      const [, force] = useState(0)
      useEffect(() => {
        const f = () => force((n) => n + 1)
        subs.add(f)
        return () => void subs.delete(f)
      }, [])
      return state
    }
  }
})()
export function openCompare(a: string, b: string) {
  useCompare.set({ a, b })
  S().set('modal', 'compare')
}

export function CompareModal({ onClose }: { onClose: () => void }) {
  const ref = useCompare.use() ?? { a: 'work', b: '' }
  const { status, log } = Vn.useVersions()
  const [A, setA] = useState<Vn.Side | null>(null)
  const [B, setB] = useState<Vn.Side | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [rev, setRev] = useState(0)
  const project = useStore((s) => s.project)
  useEffect(() => {
    setError(null)
    if (!ref.b) return
    Promise.all([Vn.loadSide(ref.a), Vn.loadSide(ref.b)])
      .then(([a, b]) => (setA(a), setB(b)))
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
  }, [ref.a, ref.b, rev, project])
  const d = useMemo(() => (A && B ? Vn.diff(A, B) : null), [A, B])
  const options = [
    { value: 'work', label: `Now (${status?.current ?? ''}, with unsaved changes)` },
    ...(status?.branches ?? []).map((b) => ({ value: b.name, label: `Variation: ${b.name} · ${b.author}` })),
    ...log.slice(0, 60).map((c) => ({ value: c.id, label: `${new Date(c.time).toLocaleDateString()} ${c.message} · ${c.author}` }))
  ]
  const takeTo = ref.a === 'work'
  const take = (what: Parameters<typeof Vn.pick>[1]) => B && tryRun(async () => (await Vn.pick(B, what), setRev((n) => n + 1)))
  return (
    <div className="modal-bg" onPointerDown={onClose} onKeyDown={(e) => e.key === 'Escape' && onClose()}>
      <div className="modal compare" onPointerDown={(e) => e.stopPropagation()}>
        <div className="panel-head">
          <span className="title">Compare</span>
          <div style={{ width: 300 }}>
            <Select value={ref.a} options={options} onChange={(v) => useCompare.set({ ...ref, a: v })} />
          </div>
          <span className="muted">with</span>
          <div style={{ width: 300 }}>
            <Select value={ref.b} options={[{ value: '', label: 'Choose a variation or version…' }, ...options.filter((o) => o.value !== 'work')]} onChange={(v) => useCompare.set({ ...ref, b: v })} />
          </div>
          <span className="spacer" />
          {B && takeTo && B.id !== 'work' && (
            <button className="btn" title="Make the booklet exactly like the right-hand side (saved as a new version; nothing is lost)" onClick={() => tryRun(async () => {
              const c = log.find((x) => x.id === B.id) ?? ({ id: B.id, message: B.label, time: Date.now() } as CommitInfo)
              await Vn.restoreVersion(c)
              setRev((n) => n + 1)
            })}>
              Take everything
            </button>
          )}
          <button className="btn ghost icon" onClick={onClose}>×</button>
        </div>
        <div className="compare-body">
          {error && <div className="empty">{error}</div>}
          {!ref.b && <div className="empty">Choose what to compare with.</div>}
          {d && A && B && (
            <>
              <div className="compare-items">
                <div className="caps muted" style={{ marginBottom: 6 }}>Structure</div>
                {!d.items.length && <div className="muted">Same pages, materials and binding.</div>}
                {d.items.map((it) => (
                  <div key={it.kind + it.id} className="compare-item">
                    <div className="row">
                      <span className="mono">{it.change === 'added' ? '+' : it.change === 'removed' ? '−' : '~'}</span>
                      <span className="grow">{it.kind === 'order' || it.kind === 'binding' ? it.title : `${it.kind} “${it.title}”`}</span>
                      {takeTo && (
                        <button className="btn" onClick={() => take({ kind: it.kind, id: it.id })}>
                          {it.change === 'removed' ? 'Remove' : 'Take'}
                        </button>
                      )}
                    </div>
                    {it.details.map((x, i) => (
                      <div key={i} className="muted" style={{ paddingLeft: 18 }}>{x}</div>
                    ))}
                  </div>
                ))}
              </div>
              <div className="compare-faces">
                <div className="caps muted" style={{ marginBottom: 6 }}>
                  Pages that differ <span className="mono">{d.faces.length}</span> · left: {A.label} · right: {B.label}
                </div>
                {!d.faces.length && <div className="muted">The art is the same.</div>}
                <div className="compare-grid">
                  {d.faces.map((f) => (
                    <FaceCompare key={f.leafId + f.side} f={f} A={A} B={B} onTake={takeTo ? () => take({ kind: 'face', id: f.leafId, side: f.side }) : undefined} />
                  ))}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

/** One page, both sides: side by side, or as a wipe (drag across) / onion (blend) to see small changes. */
function FaceCompare({ f, A, B, onTake }: { f: Vn.FaceDiff; A: Vn.Side; B: Vn.Side; onTake?: () => void }) {
  const ua = useSideImage(A, f.leafId, f.side, f.a)
  const ub = useSideImage(B, f.leafId, f.side, f.b)
  const [mode, setMode] = useState<'side' | 'wipe' | 'onion'>('side')
  const [k, setK] = useState(0.5)
  const img = (u: string | null, style?: React.CSSProperties) => (u ? <img src={u} alt="" draggable={false} style={style} /> : <div className="compare-none">no art</div>)
  return (
    <div className="compare-card">
      <div className="row">
        <span className="grow" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={f.label}>{f.label}</span>
        {f.status[0] !== f.status[1] && <span className="tag">{f.status[0]} → {f.status[1]}</span>}
        <button className="btn ghost" title="Side by side · wipe · onion" onClick={() => setMode(mode === 'side' ? 'wipe' : mode === 'wipe' ? 'onion' : 'side')}>
          {mode === 'side' ? '◫' : mode === 'wipe' ? '⇹' : '◐'}
        </button>
        {onTake && <button className="btn" onClick={onTake}>Take</button>}
      </div>
      {mode === 'side' ? (
        <div className="compare-pair">
          {img(ua)}
          {img(ub)}
        </div>
      ) : (
        <div
          className="compare-stack"
          onPointerMove={(e) => {
            if (mode !== 'wipe') return
            const r = e.currentTarget.getBoundingClientRect()
            setK(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)))
          }}
        >
          {img(ua)}
          {mode === 'wipe' ? img(ub, { position: 'absolute', inset: 0, clipPath: `inset(0 0 0 ${k * 100}%)` }) : img(ub, { position: 'absolute', inset: 0, opacity: k })}
          {mode === 'wipe' && <div className="compare-wipe" style={{ left: `${k * 100}%` }} />}
          {mode === 'onion' && (
            <input type="range" min={0} max={1} step={0.01} value={k} onChange={(e) => setK(Number(e.target.value))} className="compare-slider" />
          )}
        </div>
      )}
    </div>
  )
}

/** Preview of a face on one side: the live preview for "now", else rendered from the history. */
function useSideImage(s: Vn.Side, id: string, side: 'front' | 'back', hash: string | null) {
  const dir = useStore((x) => x.dir)!
  const rt = useStore((x) => x.runtime[faceKey(id, side)])
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    if (!hash) return setUrl(null)
    if (hash.startsWith('work:') || s.id === 'work') {
      setUrl(rt && rt.rev > 0 ? previewUrl(dir, faceKey(id, side), rt.rev) : null)
      return
    }
    void Vn.versionPreview(hash).then((u) => alive && setUrl(u))
    return () => void (alive = false)
  }, [hash, s.id, rt?.rev, dir, id, side]) // eslint-disable-line react-hooks/exhaustive-deps
  return url
}

// ------------------------------------------------------------------ text prompt (Electron has no window.prompt)

let ask: { title: string; value: string; done: (v: string | null) => void } | null = null
const askSubs = new Set<() => void>()
/** Ask for one line of text; null when cancelled. */
export function askText(title: string, value = ''): Promise<string | null> {
  return new Promise((done) => {
    ask = { title, value, done }
    askSubs.forEach((f) => f())
  })
}
export function PromptHost() {
  const [, force] = useState(0)
  const [v, setV] = useState('')
  useEffect(() => {
    const f = () => {
      setV(ask?.value ?? '')
      force((n) => n + 1)
    }
    askSubs.add(f)
    return () => void askSubs.delete(f)
  }, [])
  if (!ask) return null
  const finish = (r: string | null) => {
    const a = ask
    ask = null
    force((n) => n + 1)
    a?.done(r && r.trim() ? r.trim() : null)
  }
  return (
    <div className="modal-bg" onPointerDown={() => finish(null)}>
      <div className="modal" style={{ width: 420 }} onPointerDown={(e) => e.stopPropagation()}>
        <div className="panel-head">
          <span className="title">{ask.title}</span>
        </div>
        <div style={{ padding: 12 }}>
          <input
            className="field"
            autoFocus
            style={{ width: '100%' }}
            value={v}
            onFocus={(e) => e.target.select()}
            onChange={(e) => setV(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation()
              if (e.key === 'Enter') finish(v)
              if (e.key === 'Escape') finish(null)
            }}
          />
          <div className="row" style={{ justifyContent: 'flex-end', marginTop: 10 }}>
            <button className="btn ghost" onClick={() => finish(null)}>Cancel</button>
            <button className="btn primary" onClick={() => finish(v)}>OK</button>
          </div>
        </div>
      </div>
    </div>
  )
}
