// Team tab: host or join a live session, who is here and where, and the log of files people saved (pull on request).
import { useState } from 'react'
import { conflictText } from '@shared/defaults'
import { faceLabel } from '../model/geometry'
import * as T from '../store/collab'
import { api, S, useStore } from '../store/store'
import { Check, Prop, Section, TextField } from './controls'

const err = (e: unknown) => S().toast(e instanceof Error ? e.message : String(e), 'error')
const tryRun = (fn: () => Promise<unknown>) => void fn().catch(err)
const time = (t: number) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
const when = (t: number) => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
const size = (n: number) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n > 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`)
const copy = (text: string) => void navigator.clipboard.writeText(text).then(() => S().toast('Copied'))

export function Dot({ color, title }: { color: string; title?: string }) {
  return <span title={title} style={{ display: 'inline-block', width: 8, height: 8, borderRadius: 4, background: color, flex: '0 0 auto' }} />
}

/** Your name, as teammates see it (also the author of versions). */
function NameField() {
  const author = useStore((s) => s.settings.author)
  return (
    <Prop label="Your name">
      <TextField value={author === 'me' ? '' : author} placeholder="So people know who did what" onChange={(v) => void api.settings.set({ author: v.trim() || 'me' }).then((s) => S().set('settings', s))} />
    </Prop>
  )
}

/** Code + optional address + Join; used here and on the start screen. */
export function JoinForm({ compact }: { compact?: boolean }) {
  const busy = T.useCollab((s) => s.busy)
  const [code, setCode] = useState('')
  const [addr, setAddr] = useState('')
  const go = () => tryRun(async () => {
    const dir = await T.join(code, addr)
    if (dir) S().set('tab', 'team')
  })
  return (
    <>
      <div className="row">
        <input className="field mono grow" value={code} placeholder="Session code, like 7K2Q-M9XD-…" onChange={(e) => setCode(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && go()} style={{ minWidth: 0 }} />
        <button className="btn primary" disabled={!code.trim() || !!busy} onClick={go}>
          {busy || 'Join'}
        </button>
      </div>
      <div className="row" style={{ marginTop: 4 }}>
        <input
          className="field mono grow"
          value={addr}
          placeholder={compact ? 'Direct address (optional): 192.168.1.20:47800' : 'Direct address, optional (same network / Tailscale)'}
          title="Leave empty to find the host by code over the internet. Fill it in to connect straight to the host's address (same network or Tailscale), e.g. 100.101.2.3:47800"
          onChange={(e) => setAddr(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && code.trim() && go()}
          style={{ minWidth: 0 }}
        />
      </div>
    </>
  )
}

function where(p: import('@shared/types').CollabPresence | undefined) {
  const project = S().project
  if (!p || !project) return ''
  if (p.view === 'board') return p.mood?.length ? `moodboard · ${p.mood.length} selected` : 'moodboard'
  const leaf = project.leaves.find((l) => l.id === p.leafId)
  if (!leaf) return ''
  return p.side ? `${faceLabel(project, leaf.id, p.side)} · ${leaf.name}` : leaf.name
}

function fileText(l: T.LogEntry) {
  const f = l.file!
  if (f.resolved === 'took') return f.mine ? 'took the other copy of' : 'settled on the other copy of'
  if (f.resolved === 'kept') return f.mine ? 'kept your copy of' : 'kept their copy (over the other one) of'
  if (f.mine && f.initial) return f.hash ? 'offered your copy of' : 'offered your deletion of'
  if (f.mine) return f.hash ? 'saved' : 'deleted'
  if (f.initial) return f.hash ? 'has a different copy of' : 'has no copy of'
  return f.hash === null ? 'deleted' : 'saved'
}

/** Both copies have changes: say why, and let them choose. */
function ConflictRow({ l, live }: { l: T.LogEntry; live: boolean }) {
  const f = l.file!
  return (
    <div style={{ marginTop: 2 }}>
      <div style={{ color: 'var(--warn, #b7791f)' }}>
        Conflict: {l.error ?? conflictText(f.why)}.
        {f.why === 'unknown' && f.mineAt ? <span className="muted"> Yours was last changed {when(f.mineAt)}.</span> : null}
      </div>
      {live && (
        <div className="row" style={{ marginTop: 3, gap: 4 }}>
          <button
            className="btn"
            title={f.hash ? `Replace your copy with ${f.by}'s (yours is kept in .booklet/replaced/)` : 'Delete your copy (kept in .booklet/replaced/)'}
            onClick={() => tryRun(() => T.pull(l.id, 'theirs'))}
          >
            Take theirs
          </button>
          <button
            className="btn"
            title={`Keep your copy and offer it to everyone as the newer one (${f.by}'s copy is saved to .booklet/conflicts/)`}
            onClick={() => tryRun(() => T.pull(l.id, 'mine'))}
          >
            Keep mine
          </button>
        </div>
      )}
    </div>
  )
}

export function TeamTab() {
  const { status, presence, log, autoPullMood, busy } = T.useCollab()
  const hasProject = useStore((s) => !!s.project)
  useStore((s) => s.project?.leaves)
  const [direct, setDirect] = useState(localStorage.getItem('collabDirect') !== '0')
  const live = status.state === 'live' || status.state === 'reconnecting' || status.state === 'connecting'
  const pullable = T.pullable(log)

  return (
    <>
      {!live && (
        <>
          <Section id="team-start" title="Live session">
            <div className="muted" style={{ lineHeight: 1.5, marginBottom: 6 }}>
              Work on this booklet together, live: notes, the moodboard, page order and settings sync as you go. Saved PSDs and other files show up below for each person to pull when they want them.
            </div>
            <NameField />
            <div className="row" style={{ marginTop: 4 }}>
              <Check
                value={direct}
                onChange={(v) => (localStorage.setItem('collabDirect', v ? '1' : '0'), setDirect(v))}
                label="Also accept direct connections (same network / Tailscale)"
              />
            </div>
            <div className="row" style={{ marginTop: 6 }}>
              <button className="btn primary" disabled={!hasProject || !!busy} onClick={() => tryRun(() => T.start({ direct }))}>
                {busy || 'Start session'}
              </button>
            </div>
          </Section>
          <Section id="team-join" title="Join a session">
            <div className="muted" style={{ lineHeight: 1.5, marginBottom: 6 }}>
              Type the code the host gives you. With this booklet open it has to be the same booklet: your copy is saved as a version first, then it follows the host.
            </div>
            <JoinForm />
          </Section>
        </>
      )}

      {live && status.me && (
        <Section
          id="team-live"
          title={
            <>
              {status.role === 'host' ? 'Hosting' : 'In session'}{' '}
              <span className="muted">{status.state === 'live' ? '· live' : status.state === 'reconnecting' ? '· reconnecting…' : '· connecting…'}</span>
            </>
          }
        >
          {status.code && (
            <div className="row">
              <span className="mono grow" style={{ fontSize: 13, letterSpacing: '0.04em' }}>{status.code}</span>
              <button className="btn" onClick={() => copy(status.code!)}>Copy code</button>
            </div>
          )}
          {status.role === 'host' && status.addresses.length > 0 && (
            <div className="kv" style={{ gridTemplateColumns: 'auto 1fr', marginTop: 4 }}>
              {status.addresses.map((a) => [
                <span key={a + 'k'}>{/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(a) ? 'tailscale' : 'direct'}</span>,
                <span key={a} className="mono" style={{ textAlign: 'left', cursor: 'pointer' }} title="Copy" onClick={() => copy(a)}>{a}</span>
              ])}
            </div>
          )}
          {status.message && <div className="muted" style={{ marginTop: 4 }}>{status.message}</div>}
          {status.hint && (
            <div style={{ marginTop: 6, lineHeight: 1.45, color: 'var(--warn, #b7791f)' }}>
              {status.hint.replace(/: (sudo .*)$/, ':')}
              {/: (sudo .*)$/.test(status.hint) && (
                <div className="row" style={{ marginTop: 3 }}>
                  <span className="mono grow" style={{ wordBreak: 'break-all' }}>{status.hint.match(/: (sudo .*)$/)![1]}</span>
                  <button className="btn" onClick={() => copy(status.hint!.match(/: (sudo .*)$/)![1])}>Copy</button>
                </div>
              )}
            </div>
          )}
          <div className="caps muted" style={{ marginTop: 8 }}>Here</div>
          {status.peers.map((p) => {
            const pr = presence[p.id]
            const me = p.id === status.me!.id
            return (
              <div
                key={p.id}
                className="row"
                style={{ padding: '2px 0', cursor: pr?.leafId && !me ? 'pointer' : 'default' }}
                title={me ? undefined : 'Go to where they are'}
                onClick={() => {
                  if (me || !pr) return
                  if (pr.view === 'board') return S().set('view', 'board')
                  if (pr.leafId && S().project?.leaves.some((l) => l.id === pr.leafId)) S().select({ leafId: pr.leafId, side: pr.side })
                }}
              >
                <Dot color={p.color} />
                <span>{p.name}{me ? ' (you)' : ''}{p.host ? <span className="muted"> · host</span> : null}</span>
                <span className="grow muted" style={{ textAlign: 'right', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{me ? '' : where(pr)}</span>
              </div>
            )
          })}
          <div className="row" style={{ marginTop: 8 }}>
            <span className="grow" />
            <button className="btn" onClick={() => tryRun(() => T.leave(status.role === 'host' ? 'You ended the session' : undefined))}>
              {status.role === 'host' ? 'End session' : 'Leave'}
            </button>
          </div>
        </Section>
      )}

      {(live || log.length > 0) && (
        <Section
          id="team-log"
          title="Activity"
          right={
            pullable.length > 0 && live ? (
              <button className="btn" onClick={(e) => (e.stopPropagation(), tryRun(async () => {
                const r = await T.pullAll()
                const extra = [r.failed.length ? `${r.failed.length} failed` : '', r.conflicts ? `${r.conflicts} conflict${r.conflicts === 1 ? '' : 's'} to decide` : ''].filter(Boolean)
                S().toast(`Pulled ${r.pulled} file${r.pulled === 1 ? '' : 's'}${extra.length ? `, ${extra.join(', ')}` : ''}`, r.failed.length ? 'error' : 'info')
              }))}>
                Pull all ({pullable.length})
              </button>
            ) : undefined
          }
        >
          {live && (
            <div className="row" style={{ marginBottom: 4 }}>
              <Check value={autoPullMood} onChange={T.setAutoPullMood} label="Pull moodboard images automatically" />
            </div>
          )}
          {!log.length && <div className="muted">Nothing yet. When someone saves a PSD or adds an image, it shows up here.</div>}
          {log.map((l) => (
            <div key={l.id} className="row" style={{ alignItems: 'flex-start', padding: '3px 0', borderTop: '1px solid var(--line)', opacity: l.state === 'old' || l.state === 'same' ? 0.55 : 1 }}>
              <span className="muted mono" style={{ flex: '0 0 auto', fontSize: 10 }}>{time(l.at)}</span>
              <span className="grow" style={{ minWidth: 0, lineHeight: 1.4 }}>
                {l.file ? (
                  <>
                    <b>{l.by}</b> {fileText(l)} <span className="mono" style={{ wordBreak: 'break-all' }} title={l.file.path}>{l.file.path}</span>
                    {l.file.hash && <span className="muted"> · {size(l.file.size)}</span>}
                    {l.state === 'same' && !l.file.mine && <span className="muted"> · you have it</span>}
                    {l.file.unsent && <span className="muted"> · not sent (offline): offered when you reconnect</span>}
                    {l.state === 'older' && <span className="muted"> · older than yours</span>}
                    {l.state === 'old' && <span className="muted"> · newer below</span>}
                    {l.state === 'pulled' && <span className="muted"> · pulled</span>}
                    {l.state === 'pulling' && <span className="muted"> · {Math.round((l.progress ?? 0) * 100)}%</span>}
                    {l.state === 'failed' && <div style={{ color: 'var(--err, #c33)' }}>{l.error}</div>}
                    {l.state === 'conflict' && <ConflictRow l={l} live={live} />}
                  </>
                ) : (
                  <span className="muted">{l.text}</span>
                )}
              </span>
              {l.file && (l.state === 'new' || l.state === 'failed') && live && (
                <button className="btn" style={{ flex: '0 0 auto' }} title={l.file.hash ? 'Get their copy (yours is kept in .booklet/replaced/)' : 'Delete your copy too (kept in .booklet/replaced/)'} onClick={() => tryRun(() => T.pull(l.id))}>
                  {l.file.hash ? 'Pull' : 'Apply'}
                </button>
              )}
            </div>
          ))}
        </Section>
      )}
    </>
  )
}

/** Status-bar badge: live with N people. */
export function LiveBadge() {
  const status = T.useCollab((s) => s.status)
  const waiting = T.useCollab((s) => T.pullable(s.log).length + T.conflicts(s.log).length)
  if (status.state === 'off' || status.state === 'ended') return null
  return (
    <>
      <span style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 5 }} title="Live session: open the Team tab" onClick={() => S().set('tab', 'team')}>
        <Dot color={status.state === 'live' ? '#2fae62' : '#d99a2b'} />
        {status.state === 'live' ? `live · ${status.peers.length}` : status.state}
        {waiting > 0 && <span className="badge">{waiting}</span>}
      </span>
      <span className="sep" />
    </>
  )
}

/** Teammates on this leaf (Outliner). */
export function LeafPeers({ leafId }: { leafId: string }) {
  const presence = T.useCollab((s) => s.presence)
  const peers = T.useCollab((s) => s.status.peers)
  const here = peers.filter((p) => presence[p.id]?.leafId === leafId && presence[p.id]?.view !== 'board')
  if (!here.length) return null
  return (
    <span style={{ display: 'inline-flex', gap: 2, marginLeft: 4 }}>
      {here.map((p) => (
        <Dot key={p.id} color={p.color} title={`${p.name} is here`} />
      ))}
    </span>
  )
}
