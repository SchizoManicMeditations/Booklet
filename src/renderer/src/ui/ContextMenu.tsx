import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { create } from 'zustand'
import { keys } from './keys'

export type MenuItem =
  | { sep: true }
  | {
      label: string
      action?: () => void
      shortcut?: string
      checked?: boolean
      disabled?: boolean
      submenu?: MenuItem[]
      sep?: false
    }

interface MenuState {
  open: { x: number; y: number; items: MenuItem[]; title?: string } | null
  show(x: number, y: number, items: MenuItem[], title?: string): void
  hide(): void
}

export const useMenu = create<MenuState>((set) => ({
  open: null,
  show: (x, y, items, title) => set({ open: { x, y, items, title } }),
  hide: () => set({ open: null })
}))

export const showMenu = (e: { clientX: number; clientY: number; preventDefault(): void; stopPropagation(): void }, items: MenuItem[], title?: string) => {
  e.preventDefault()
  e.stopPropagation()
  useMenu.getState().show(e.clientX, e.clientY, items, title)
}

function MenuList(props: { items: MenuItem[]; x: number; y: number; title?: string; depth: number; onDone: () => void; parentRect?: DOMRect }) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ x: props.x, y: props.y })
  const [active, setActive] = useState<number>(-1)
  const [sub, setSub] = useState<{ i: number; rect: DOMRect } | null>(null)
  const timer = useRef<number>(0)

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const r = el.getBoundingClientRect()
    let x = props.x
    let y = props.y
    if (x + r.width > innerWidth - 4) x = props.parentRect ? props.parentRect.left - r.width + 2 : innerWidth - r.width - 4
    if (y + r.height > innerHeight - 4) y = Math.max(4, innerHeight - r.height - 4)
    setPos({ x, y })
  }, [props.x, props.y, props.parentRect])

  const enabled = (i: number) => {
    const it = props.items[i]
    return it && !it.sep && !it.disabled
  }

  useEffect(() => {
    if (props.depth !== 0 || sub) return
    const onKey = (e: KeyboardEvent) => {
      const n = props.items.length
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        const d = e.key === 'ArrowDown' ? 1 : -1
        let i = active
        for (let k = 0; k < n; k++) {
          i = (i + d + n) % n
          if (enabled(i)) break
        }
        setActive(i)
      } else if (e.key === 'Enter' || e.key === 'ArrowRight') {
        const it = props.items[active]
        if (!it || it.sep || it.disabled) return
        e.preventDefault()
        if (it.submenu) {
          const el = ref.current?.children[active + (props.title ? 1 : 0)] as HTMLElement | undefined
          if (el) setSub({ i: active, rect: el.getBoundingClientRect() })
        } else if (e.key === 'Enter') {
          props.onDone()
          it.action?.()
        }
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })

  return (
    <>
      <div ref={ref} className="ctx" style={{ left: pos.x, top: pos.y }} onContextMenu={(e) => e.preventDefault()}>
        {props.title && <div className="ctx-title">{props.title}</div>}
        {props.items.map((it, i) =>
          it.sep ? (
            <div key={i} className="ctx-sep" />
          ) : (
            <div
              key={i}
              className={'ctx-item' + (i === active || sub?.i === i ? ' active' : '') + (it.disabled ? ' disabled' : '')}
              onMouseEnter={(e) => {
                setActive(i)
                window.clearTimeout(timer.current)
                const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
                timer.current = window.setTimeout(() => setSub(it.submenu && !it.disabled ? { i, rect } : null), it.submenu ? 80 : 160)
              }}
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => {
                e.stopPropagation()
                if (it.disabled) return
                if (it.submenu) return setSub({ i, rect: (e.currentTarget as HTMLElement).getBoundingClientRect() })
                props.onDone()
                it.action?.()
              }}
            >
              <span className="chk">{it.checked ? '●' : ''}</span>
              <span>{it.label}</span>
              <span className="sc">{keys(it.shortcut ?? '')}</span>
              <span className="sub">{it.submenu ? '▶' : ''}</span>
            </div>
          )
        )}
      </div>
      {sub && (() => {
        const it = props.items[sub.i]
        if (it.sep || !it.submenu) return null
        return (
          <MenuList
            key={sub.i}
            items={it.submenu}
            x={sub.rect.right - 2}
            y={sub.rect.top - 5}
            depth={props.depth + 1}
            onDone={props.onDone}
            parentRect={sub.rect}
          />
        )
      })()}
    </>
  )
}

export function ContextMenuHost() {
  const open = useMenu((s) => s.open)
  const hide = useMenu((s) => s.hide)
  useEffect(() => {
    if (!open) return
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent && e.key !== 'Escape') return
      if (e instanceof MouseEvent && (e.target as HTMLElement).closest?.('.ctx')) return
      hide()
    }
    window.addEventListener('mousedown', close, true)
    window.addEventListener('keydown', close, true)
    window.addEventListener('blur', hide)
    window.addEventListener('wheel', hide, true)
    return () => {
      window.removeEventListener('mousedown', close, true)
      window.removeEventListener('keydown', close, true)
      window.removeEventListener('blur', hide)
      window.removeEventListener('wheel', hide, true)
    }
  }, [open, hide])
  if (!open) return null
  return <MenuList items={open.items} x={open.x} y={open.y} title={open.title} depth={0} onDone={hide} />
}
