// The moodboard canvas: drop / paste / add reference images and notes, arrange them freely,
// link them to pages. Details (context, takeaways, comments) are edited in the inspector.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { FaceSide, MoodItem } from '@shared/types'
import { faceLabel } from '../model/geometry'
import * as M from '../store/moodboard'
import { run as R } from '../store/registry'
import { api, S, useStore } from '../store/store'
import { showMenu, type MenuItem } from './ContextMenu'
import { MOD } from './keys'

type Cam = { x: number; y: number; z: number }
const zoomAt = (v: Cam, k: number, cx: number, cy: number): Cam => {
  const z = Math.max(0.05, Math.min(8, v.z * k))
  const f = z / v.z
  return { z, x: cx - (cx - v.x) * f, y: cy - (cy - v.y) * f }
}

/** moodCamera.n last acted on (module level: survives the board unmounting when the view changes) */
let handledCam = 0

export function MoodBoard() {
  const project = useStore((s) => s.project)!
  const dir = useStore((s) => s.dir)!
  const sel = useStore((s) => s.moodSel)
  const camCmd = useStore((s) => s.moodCamera)
  const items = useMemo(() => [...(project.moodboard?.items ?? [])].sort((a, b) => a.z - b.z), [project.moodboard])
  const ref = useRef<HTMLDivElement>(null)
  const [cam, setCam] = useState<Cam>(() => JSON.parse(localStorage.getItem('moodCam') ?? 'null') ?? { x: 80, y: 80, z: 1 })
  const camRef = useRef(cam)
  camRef.current = cam
  const [marquee, setMarquee] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const [lightbox, setLightbox] = useState<MoodItem | null>(null)
  const [busy, setBusy] = useState(0)
  const [dropHover, setDropHover] = useState(false)
  useEffect(() => localStorage.setItem('moodCam', JSON.stringify(cam)), [cam])

  const toWorld = (cx: number, cy: number) => {
    const r = ref.current!.getBoundingClientRect()
    const v = camRef.current
    return { x: (cx - r.left - v.x) / v.z, y: (cy - r.top - v.y) / v.z }
  }
  const centre = () => {
    const r = ref.current!.getBoundingClientRect()
    return toWorld(r.left + r.width / 2, r.top + r.height / 2)
  }

  const frame = useCallback(
    (only?: string[]) => {
      const el = ref.current
      const list = items.filter((i) => !only || only.includes(i.id))
      if (!el || !list.length) return
      const x0 = Math.min(...list.map((i) => i.x))
      const y0 = Math.min(...list.map((i) => i.y))
      const x1 = Math.max(...list.map((i) => i.x + i.w))
      const y1 = Math.max(...list.map((i) => i.y + i.h + 28))
      const pad = 60
      const z = Math.max(0.05, Math.min(2, (el.clientWidth - pad * 2) / (x1 - x0), (el.clientHeight - pad * 2) / (y1 - y0)))
      setCam({ z, x: el.clientWidth / 2 - ((x0 + x1) / 2) * z, y: el.clientHeight / 2 - ((y0 + y1) / 2) * z })
    },
    [items]
  )
  useEffect(() => {
    // a command sent while the board was hidden runs when it mounts; one already handled is not replayed
    if (!camCmd.n || camCmd.n === handledCam) return
    handledCam = camCmd.n
    if (camCmd.kind === 'fit') frame()
    else if (camCmd.kind === 'selection') frame(S().moodSel)
    else if (camCmd.id) frame([camCmd.id])
    if (camCmd.edit && camCmd.id) setEditing(camCmd.id)
  }, [camCmd]) // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    if (!localStorage.getItem('moodCam')) frame()
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // ------------------------------------------------------------ importing
  const importFiles = async (files: File[], at: { x: number; y: number }) => {
    const imgs = files.filter((f) => /^image\/(png|jpeg|webp|gif|avif|bmp)$/.test(f.type))
    if (!imgs.length) return files.length && S().toast('Only png, jpg, webp, gif, avif or bmp images', 'error')
    setBusy((b) => b + imgs.length)
    const ids: string[] = []
    for (const [k, f] of imgs.entries()) {
      try {
        const name = f.name && f.name !== 'image.png' ? f.name : `pasted-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.${f.type.split('/')[1].replace('jpeg', 'jpg')}`
        ids.push(await M.addImage(name, await f.arrayBuffer(), { x: at.x + k * 40, y: at.y + k * 40 }))
      } catch (err) {
        S().toast(String(err instanceof Error ? err.message : err), 'error')
      } finally {
        setBusy((b) => b - 1)
      }
    }
    if (ids.length) S().set('moodSel', ids)
  }
  const importSrc = async (src: string, at?: { x: number; y: number }) => {
    setBusy((b) => b + 1)
    try {
      const id = await M.addImageFrom(src, at ?? {})
      S().set('moodSel', [id])
    } catch (err) {
      S().toast(`Could not add ${src.slice(0, 60)}: ${err instanceof Error ? err.message : err}`, 'error')
    } finally {
      setBusy((b) => b - 1)
    }
  }
  const pickFiles = async () => {
    const paths = await api.mood.pick()
    for (const p of paths) await importSrc(p)
  }

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if ((e.target as HTMLElement).closest('input,textarea,[contenteditable]')) return
      const files = [...(e.clipboardData?.files ?? [])]
      if (files.length) return e.preventDefault(), void importFiles(files, centre())
      const text = e.clipboardData?.getData('text/plain')?.trim() ?? ''
      if (/^https?:\/\/\S+$/i.test(text)) return e.preventDefault(), void importSrc(text, centre())
      if (text) {
        e.preventDefault()
        const c = centre()
        S().set('moodSel', [M.addNoteItem(text, { x: c.x, y: c.y })])
      }
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }) // eslint-disable-line react-hooks/exhaustive-deps

  // ------------------------------------------------------------ keys
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input,textarea,select,[contenteditable]')) return
      if (lightbox) return e.key === 'Escape' && setLightbox(null)
      const ctrl = e.ctrlKey || e.metaKey
      const ids = S().moodSel
      if (ctrl && (e.key === 'a' || e.key === 'A')) return e.preventDefault(), S().set('moodSel', items.map((i) => i.id))
      if (ctrl && (e.key === '0')) return e.preventDefault(), frame()
      if (ctrl) return
      if ((e.key === 'Delete' || e.key === 'Backspace') && ids.length) return e.preventDefault(), M.deleteItems(ids)
      if (e.key === 'Escape') return S().set('moodSel', [])
      if (e.key === 'f' || e.key === 'F') return e.shiftKey && ids.length ? frame(ids) : frame()
      if (e.key === ' ' && ids.length === 1) {
        const it = items.find((i) => i.id === ids[0])
        if (it?.kind === 'image') return e.preventDefault(), setLightbox(it)
      }
      if (e.key === 't' || e.key === 'T') {
        const c = centre()
        const id = M.addNoteItem('', { x: c.x, y: c.y })
        S().set('moodSel', [id])
        setEditing(id)
        return e.preventDefault()
      }
      if (e.key === 'i' || e.key === 'I') return void pickFiles()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }) // eslint-disable-line react-hooks/exhaustive-deps

  // ------------------------------------------------------------ wheel
  useEffect(() => {
    const el = ref.current!
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const r = el.getBoundingClientRect()
      const pinch = e.ctrlKey
      const pan = !pinch && e.deltaMode === 0 && Math.abs(e.deltaX) > 0
      setCam((v) =>
        e.shiftKey || pan ? { ...v, x: v.x - (e.shiftKey ? e.deltaY : e.deltaX), y: v.y - (e.shiftKey ? 0 : e.deltaY) } : zoomAt(v, Math.exp(-e.deltaY * (pinch ? 0.01 : 0.0015)), e.clientX - r.left, e.clientY - r.top)
      )
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  // ------------------------------------------------------------ pointer
  const gesture = (e: React.PointerEvent, move: (ev: PointerEvent) => void, up?: (ev: PointerEvent) => void) => {
    const onMove = (ev: PointerEvent) => move(ev)
    const onUp = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      up?.(ev)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    e.preventDefault()
  }

  const onBgDown = (e: React.PointerEvent) => {
    if (e.button === 2) return
    setEditing(null)
    const sx = e.clientX
    const sy = e.clientY
    if (e.button === 0 && e.shiftKey) {
      const a = toWorld(sx, sy)
      gesture(e, (ev) => {
        const b = toWorld(ev.clientX, ev.clientY)
        setMarquee({ x0: a.x, y0: a.y, x1: b.x, y1: b.y })
      }, (ev) => {
        const b = toWorld(ev.clientX, ev.clientY)
        const [x0, x1] = [Math.min(a.x, b.x), Math.max(a.x, b.x)]
        const [y0, y1] = [Math.min(a.y, b.y), Math.max(a.y, b.y)]
        const hit = items.filter((i) => i.x < x1 && i.x + i.w > x0 && i.y < y1 && i.y + i.h > y0).map((i) => i.id)
        S().set('moodSel', [...new Set([...S().moodSel, ...hit])])
        setMarquee(null)
      })
      return
    }
    const v0 = camRef.current
    let moved = false
    gesture(e, (ev) => {
      if (Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) > 3) moved = true
      setCam({ ...v0, x: v0.x + ev.clientX - sx, y: v0.y + ev.clientY - sy })
    }, () => {
      if (!moved) S().set('moodSel', [])
    })
  }

  const dragSeq = useRef(0)
  const onItemDown = (e: React.PointerEvent, it: MoodItem) => {
    if (e.button !== 0) return
    e.stopPropagation()
    if (editing === it.id) return
    const cur = S().moodSel
    let ids = cur
    if (e.shiftKey || e.ctrlKey) ids = cur.includes(it.id) ? cur.filter((x) => x !== it.id) : [...cur, it.id]
    else if (!cur.includes(it.id)) ids = [it.id]
    S().set('moodSel', ids)
    S().set('tab', 'item')
    if (!ids.includes(it.id)) return
    const from = Object.fromEntries(items.filter((i) => ids.includes(i.id)).map((i) => [i.id, { x: i.x, y: i.y }]))
    const sx = e.clientX
    const sy = e.clientY
    const key = `drag-mood-${++dragSeq.current}`
    gesture(e, (ev) => {
      const z = camRef.current.z
      const dx = (ev.clientX - sx) / z
      const dy = (ev.clientY - sy) / z
      if (Math.abs(dx) + Math.abs(dy) < 2 / z) return
      M.moveItems(ids, dx, dy, key, from)
    })
  }
  const onResizeDown = (e: React.PointerEvent, it: MoodItem) => {
    e.stopPropagation()
    const sx = e.clientX
    const sy = e.clientY
    const key = `drag-moodr-${++dragSeq.current}`
    gesture(e, (ev) => {
      const z = camRef.current.z
      const w = Math.max(60, Math.round(it.w + (ev.clientX - sx) / z))
      if (it.kind === 'image') M.updateItem(it.id, { w }, key)
      else M.updateItem(it.id, { w, h: Math.max(60, Math.round(it.h + (ev.clientY - sy) / z)) }, key)
    })
  }

  // ------------------------------------------------------------ menus
  const leafLinkMenu = (ids: string[]): MenuItem[] =>
    project.leaves.map((l, i) => ({
      label: `${String(i + 1).padStart(2, '0')}  ${l.name}`,
      submenu: ([undefined, 'front', 'back'] as (FaceSide | undefined)[]).map((side) => ({
        label: side ? `${faceLabel(project, l.id, side)} ${side}` : 'Whole leaf',
        checked: ids.length === 1 && !!items.find((x) => x.id === ids[0])?.links.some((k) => k.leafId === l.id && k.side === side),
        action: () => {
          for (const id of ids) M.link(id, l.id, side)
        }
      }))
    }))

  const itemMenu = (e: React.MouseEvent, it: MoodItem) => {
    if (!S().moodSel.includes(it.id)) S().set('moodSel', [it.id])
    const ids = S().moodSel
    const many = ids.length > 1
    showMenu(e, [
      ...(it.kind === 'image' && !many ? [{ label: 'View Full Size', shortcut: 'Space', action: () => setLightbox(it) } as MenuItem] : []),
      ...(it.kind === 'note' && !many ? [{ label: 'Edit Text', shortcut: 'Double-click', action: () => setEditing(it.id) } as MenuItem] : []),
      { label: many ? `Link ${ids.length} Items to Page` : 'Link to Page', submenu: leafLinkMenu(ids) },
      {
        label: 'Go to Page',
        disabled: many || !it.links.length,
        submenu: it.links.map((l) => ({
          label: l.side ? faceLabel(project, l.leafId, l.side) : faceLabel(project, l.leafId, 'front').slice(0, 2),
          action: () => {
            S().select({ leafId: l.leafId, side: l.side ?? 'front' })
            S().set('view', '2d')
          }
        }))
      },
      { label: 'Remove All Links', disabled: !items.some((x) => ids.includes(x.id) && x.links.length), action: () => ids.forEach((id) => M.unlink(id)) },
      { sep: true },
      { label: 'Add Takeaway…', disabled: many, action: () => focusInspector('takeaway') },
      { label: 'Add Comment…', disabled: many, action: () => focusInspector('comment') },
      ...(it.kind === 'image' && !many
        ? [
            { label: 'Describe Context…', action: () => focusInspector('context') } as MenuItem,
            ...(M.isStale(it) ? [{ label: 'Context Still Accurate', action: () => M.confirmContext(it.id) } as MenuItem] : [])
          ]
        : []),
      { sep: true },
      { label: 'Bring to Front', action: () => M.bringToFront(ids) },
      { label: 'Frame', shortcut: 'Shift F', action: () => frame(ids) },
      ...(it.kind === 'image' && !many
        ? [
            {
              label: 'Replace Image…',
              action: async () => {
                const [p] = await api.mood.pick()
                if (p) await R('replace_mood_image', { item: it.id, src: p })
              }
            } as MenuItem,
            { label: 'Reveal File', action: () => void api.editor.reveal(dir, it.file!) } as MenuItem
          ]
        : []),
      { sep: true },
      { label: many ? `Delete ${ids.length} Items` : 'Delete', shortcut: 'Del', action: () => M.deleteItems(ids) }
    ], many ? `${ids.length} items` : it.title || (it.kind === 'note' ? 'Note' : 'Image'))
  }

  const bgMenu = (e: React.MouseEvent) => {
    const at = toWorld(e.clientX, e.clientY)
    showMenu(e, [
      { label: 'Add Images…', shortcut: 'I', action: () => void pickFiles() },
      {
        label: 'Add Note Here',
        shortcut: 'T',
        action: () => {
          const id = M.addNoteItem('', at)
          S().set('moodSel', [id])
          setEditing(id)
        }
      },
      { label: 'Paste', shortcut: `${MOD} V`, action: () => void navigator.clipboard.read().then(async (cl) => {
          for (const c of cl) {
            const t = c.types.find((x) => x.startsWith('image/'))
            if (t) await importFiles([new File([await c.getType(t)], 'image.png', { type: t })], at)
          }
        }).catch(() => S().toast('Nothing to paste', 'error')) },
      { sep: true },
      { label: 'Select All', shortcut: `${MOD} A`, disabled: !items.length, action: () => S().set('moodSel', items.map((i) => i.id)) },
      { label: 'Frame All', shortcut: 'F', disabled: !items.length, action: () => frame() },
      { label: 'Needs Context Only', disabled: !items.some(M.needsLook), action: () => S().set('moodSel', items.filter(M.needsLook).map((i) => i.id)) }
    ], 'Moodboard')
  }

  const focusInspector = (what: 'takeaway' | 'comment' | 'context') => {
    S().set('tab', 'item')
    setTimeout(() => (document.querySelector(`[data-mood-input="${what}"]`) as HTMLElement | null)?.focus(), 30)
  }

  // ------------------------------------------------------------ render
  const needs = items.filter(M.needsLook).length
  return (
    <div
      ref={ref}
      className={'mood' + (dropHover ? ' drop' : '')}
      onPointerDown={onBgDown}
      onContextMenu={bgMenu}
      onDoubleClick={(e) => {
        if ((e.target as HTMLElement).closest('.mood-item')) return
        const id = M.addNoteItem('', toWorld(e.clientX, e.clientY))
        S().set('moodSel', [id])
        setEditing(id)
      }}
      onDragOver={(e) => {
        e.preventDefault()
        setDropHover(true)
      }}
      onDragLeave={() => setDropHover(false)}
      onDrop={(e) => {
        e.preventDefault()
        setDropHover(false)
        const at = toWorld(e.clientX, e.clientY)
        const files = [...e.dataTransfer.files]
        if (files.length) return void importFiles(files, at)
        const url = (e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain')).split('\n')[0]?.trim()
        if (url && /^https?:\/\//.test(url)) void importSrc(url, at)
      }}
      style={{ backgroundPosition: `${cam.x}px ${cam.y}px`, backgroundSize: `${24 * cam.z}px ${24 * cam.z}px` }}
    >
      <div className="world" style={{ transform: `translate(${cam.x}px, ${cam.y}px) scale(${cam.z})`, ['--inv' as string]: 1 / cam.z }}>
        {items.map((it) => (
          <Item
            key={it.id}
            it={it}
            dir={dir}
            on={sel.includes(it.id)}
            editing={editing === it.id}
            onDown={(e) => onItemDown(e, it)}
            onResize={(e) => onResizeDown(e, it)}
            onMenu={(e) => itemMenu(e, it)}
            onDouble={() => (it.kind === 'note' ? setEditing(it.id) : setLightbox(it))}
            onDoneEditing={() => setEditing(null)}
          />
        ))}
        {marquee && (
          <div
            className="marquee"
            style={{ left: Math.min(marquee.x0, marquee.x1), top: Math.min(marquee.y0, marquee.y1), width: Math.abs(marquee.x1 - marquee.x0), height: Math.abs(marquee.y1 - marquee.y0) }}
          />
        )}
      </div>

      <div className="mood-tools" onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
        <button className="btn" title="Add images from disk (I). You can also drop files or paste" onClick={() => void pickFiles()}>+ Images</button>
        <button
          className="btn ghost"
          title="New note (T or double-click the board)"
          onClick={() => {
            const c = centre()
            const id = M.addNoteItem('', c)
            S().set('moodSel', [id])
            setEditing(id)
          }}
        >
          + Note
        </button>
        <span className="sep" />
        <button className="btn ghost" title="Frame all (F)" onClick={() => frame()}>Fit</button>
        <span className="mono muted">{Math.round(cam.z * 100)}%</span>
        {needs > 0 && (
          <button className="btn ghost" title="Images without a written context (or replaced since). Select them" onClick={() => S().set('moodSel', items.filter(M.needsLook).map((i) => i.id))}>
            ◌ {needs} need context
          </button>
        )}
        {busy > 0 && <span className="muted">importing {busy}…</span>}
      </div>

      {!items.length && (
        <div className="mood-empty">
          <div className="caps muted">Moodboard</div>
          <div>Drop images here, paste them ({MOD} V), or use <b>+ Images</b>.</div>
          <div className="muted">
            Link each one to the pages it inspires, write what it shows and what to take from it. That context is saved in the booklet,
            so you and any agent can reuse it without looking again.
          </div>
        </div>
      )}

      {lightbox && (
        <div className="lightbox" onPointerDown={(e) => (e.stopPropagation(), setLightbox(null))}>
          <img src={M.moodUrl(dir, lightbox.file!)} alt={lightbox.title} />
          <div className="lb-cap">{lightbox.title} · {lightbox.px?.w}×{lightbox.px?.h} · Esc to close</div>
        </div>
      )}
    </div>
  )
}

function Item(props: {
  it: MoodItem
  dir: string
  on: boolean
  editing: boolean
  onDown: (e: React.PointerEvent) => void
  onResize: (e: React.PointerEvent) => void
  onMenu: (e: React.MouseEvent) => void
  onDouble: () => void
  onDoneEditing: () => void
}) {
  const { it, on } = props
  const project = useStore((s) => s.project)!
  const tk = it.entries.filter((e) => e.kind === 'takeaway' && e.status !== 'dropped')
  const cm = it.entries.filter((e) => e.kind === 'comment').length
  const ctx = it.kind === 'image' ? (M.isStale(it) ? 'stale' : it.context?.text ? 'ok' : 'none') : null
  return (
    <div
      className={'mood-item ' + it.kind + (on ? ' on' : '')}
      style={{ left: it.x, top: it.y, width: it.w, height: it.h, zIndex: it.z }}
      onPointerDown={props.onDown}
      onContextMenu={(e) => (e.stopPropagation(), props.onMenu(e))}
      onDoubleClick={(e) => (e.stopPropagation(), props.onDouble())}
    >
      {it.kind === 'image' ? (
        <img draggable={false} src={M.moodUrl(props.dir, M.thumbPath(it.id, it.hash))} alt={it.title} onError={(e) => ((e.target as HTMLImageElement).src = M.moodUrl(props.dir, it.file!))} />
      ) : props.editing ? (
        <textarea
          className="note-edit"
          autoFocus
          defaultValue={it.text}
          placeholder="Write a note…"
          onPointerDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            e.stopPropagation()
            if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) (e.target as HTMLTextAreaElement).blur()
          }}
          onBlur={(e) => {
            if (e.target.value !== it.text) M.updateItem(it.id, { text: e.target.value })
            props.onDoneEditing()
          }}
        />
      ) : (
        <div className="note-body">
          {it.title && <b>{it.title}</b>}
          {it.text || <span className="muted">Empty note. Double-click to write</span>}
        </div>
      )}
      <div className="mood-meta" onPointerDown={(e) => e.stopPropagation()}>
        {it.kind === 'image' && <span className="mood-title">{it.title}</span>}
        {it.links.map((l, i) => {
          const leaf = project.leaves.find((x) => x.id === l.leafId)
          if (!leaf) return null
          return (
            <span key={i} className="chip mono" title={`Linked to ${leaf.name}${l.side ? ' · ' + l.side : ''}`}>
              {l.side ? faceLabel(project, l.leafId, l.side) : faceLabel(project, l.leafId, 'front').slice(0, 2)}
            </span>
          )
        })}
        {ctx && <span className={'chip ' + ctx} title={ctx === 'ok' ? `Context by ${it.context!.by}` : ctx === 'stale' ? 'Image replaced since the context was written' : 'No context yet'}>{ctx === 'ok' ? '◆' : ctx === 'stale' ? '! ctx' : '◌'}</span>}
        {tk.length > 0 && <span className="chip" title={`${tk.length} takeaways`}>→ {tk.length}</span>}
        {cm > 0 && <span className="chip" title={`${cm} comments`}>✎ {cm}</span>}
      </div>
      {on && <div className="mood-resize" onPointerDown={props.onResize} />}
    </div>
  )
}
