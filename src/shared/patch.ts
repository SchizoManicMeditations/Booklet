// Small path diffs of JSON documents, for the live session (main/collab.ts + renderer store/collab.ts).
//
// Arrays whose elements all carry a unique string `id` (leaves, notes, moodboard items, entries…) are keyed by id,
// so two people editing different notes, or moving different pages, never overwrite each other: a path goes through
// { i: id } instead of an index. Every other array is replaced whole. Ops that point at something removed in the
// meantime are skipped, and `ord` keeps elements it doesn't know about (added by someone else at the same time).

export type Seg = string | { i: string }
export type Op =
  /** set the value at the path (adds the key if it is missing) */
  | { o: 'set'; p: Seg[]; v: unknown }
  /** delete the key / the element at the path */
  | { o: 'del'; p: Seg[] }
  /** keyed array at p: drop element `id` */
  | { o: 'rm'; p: Seg[]; id: string }
  /** keyed array at p: put the elements in this order, adding the new ones */
  | { o: 'ord'; p: Seg[]; ids: string[]; add?: Record<string, unknown> }

type Obj = Record<string, unknown>
const isObj = (x: unknown): x is Obj => x !== null && typeof x === 'object' && !Array.isArray(x)
const idOf = (x: unknown): string | null => (isObj(x) && typeof x.id === 'string' ? x.id : null)

function idList(a: unknown[]): string[] | null {
  const ids: string[] = []
  const seen = new Set<string>()
  for (const x of a) {
    const id = idOf(x)
    if (id === null || seen.has(id)) return null
    seen.add(id)
    ids.push(id)
  }
  return ids
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) if (!deepEqual(a[i], b[i])) return false
    return true
  }
  if (isObj(a) && isObj(b)) {
    const ka = Object.keys(a).filter((k) => a[k] !== undefined)
    const kb = Object.keys(b).filter((k) => b[k] !== undefined)
    if (ka.length !== kb.length) return false
    for (const k of ka) if (!deepEqual(a[k], b[k])) return false
    return true
  }
  return false
}

/** The ops that turn a into b. */
export function diff(a: unknown, b: unknown, path: Seg[] = [], out: Op[] = []): Op[] {
  if (a === b) return out
  if (Array.isArray(a) && Array.isArray(b)) {
    const ia = idList(a)
    const ib = idList(b)
    if (ia && ib) {
      const amap = new Map(ia.map((id, i) => [id, a[i]]))
      const bset = new Set(ib)
      for (const id of ia) if (!bset.has(id)) out.push({ o: 'rm', p: path, id })
      const commonA = ia.filter((id) => bset.has(id))
      const commonB = ib.filter((id) => amap.has(id))
      const added = ib.filter((id) => !amap.has(id))
      if (added.length || commonA.some((id, i) => id !== commonB[i])) {
        const op: Op = { o: 'ord', p: path, ids: ib }
        if (added.length) op.add = Object.fromEntries(added.map((id) => [id, b[ib.indexOf(id)]]))
        out.push(op)
      }
      ib.forEach((id, i) => amap.has(id) && diff(amap.get(id), b[i], [...path, { i: id }], out))
    } else if (!deepEqual(a, b)) out.push({ o: 'set', p: path, v: b })
    return out
  }
  if (isObj(a) && isObj(b)) {
    for (const k of Object.keys(a)) if (a[k] !== undefined && b[k] === undefined) out.push({ o: 'del', p: [...path, k] })
    for (const k of Object.keys(b)) {
      if (b[k] === undefined) continue
      if (a[k] === undefined) out.push({ o: 'set', p: [...path, k], v: b[k] })
      else diff(a[k], b[k], [...path, k], out)
    }
    return out
  }
  if (!deepEqual(a, b)) out.push({ o: 'set', p: path, v: b })
  return out
}

// ---------------------------------------------------------------- apply (copies along the path, shares the rest)
const SKIP = Symbol('skip')
type R = unknown | typeof SKIP

function get(node: unknown, seg: Seg): unknown {
  if (typeof seg === 'string') return isObj(node) ? node[seg] : undefined
  return Array.isArray(node) ? node.find((x) => idOf(x) === seg.i) : undefined
}
function put(node: unknown, seg: Seg, v: unknown): R {
  if (typeof seg === 'string') return isObj(node) ? { ...node, [seg]: v } : SKIP
  if (!Array.isArray(node) || !node.some((x) => idOf(x) === seg.i)) return SKIP
  return node.map((x) => (idOf(x) === seg.i ? v : x))
}
/** Run leaf(container, last) on the parent of path's last segment, copying the way down. */
function at(node: unknown, path: Seg[], i: number, leaf: (c: unknown, last: Seg) => R): R {
  if (i === path.length - 1) return leaf(node, path[i])
  const child = get(node, path[i])
  if (child === undefined) return SKIP
  const nc = at(child, path, i + 1, leaf)
  return nc === SKIP ? SKIP : put(node, path[i], nc)
}
/** Replace the value at path with fn(value). */
function modify(root: unknown, path: Seg[], fn: (v: unknown) => R): R {
  if (!path.length) return fn(root)
  return at(root, path, 0, (c, last) => {
    const nv = fn(get(c, last))
    return nv === SKIP ? SKIP : put(c, last, nv)
  })
}

function reorder(arr: unknown, ids: string[], add: Record<string, unknown> = {}): R {
  if (arr === undefined) return ids.map((id) => add[id]).filter((x) => x !== undefined)
  if (!Array.isArray(arr)) return SKIP
  const have = new Map<string, unknown>()
  for (const x of arr) {
    const id = idOf(x)
    if (id !== null) have.set(id, x)
  }
  const res: unknown[] = []
  const placed = new Set<string>()
  for (const id of ids) {
    const el = have.get(id) ?? add[id]
    if (el === undefined || placed.has(id)) continue
    res.push(el)
    placed.add(id)
  }
  // elements this op didn't know about stay, right after their old neighbour
  let after = -1
  for (const x of arr) {
    const id = idOf(x)
    if (id !== null && placed.has(id)) after = res.indexOf(have.get(id))
    else res.splice(++after, 0, x)
  }
  return res
}

function applyOne(root: unknown, op: Op): unknown {
  let r: R
  switch (op.o) {
    case 'set':
      r = op.p.length ? at(root, op.p, 0, (c, last) => (typeof last === 'string' ? (isObj(c) ? { ...c, [last]: op.v } : SKIP) : put(c, last, op.v))) : op.v
      break
    case 'del':
      r = at(root, op.p, 0, (c, last) => {
        if (typeof last === 'string') {
          if (!isObj(c) || !(last in c)) return SKIP
          const { [last]: _gone, ...rest } = c
          return rest
        }
        return Array.isArray(c) ? c.filter((x) => idOf(x) !== last.i) : SKIP
      })
      break
    case 'rm':
      r = modify(root, op.p, (arr) => (Array.isArray(arr) ? arr.filter((x) => idOf(x) !== op.id) : SKIP))
      break
    case 'ord':
      r = modify(root, op.p, (arr) => reorder(arr, op.ids, op.add))
      break
    default:
      r = SKIP
  }
  return r === SKIP ? root : r
}

/** A new document with the ops applied (the input is not changed). */
export function apply<T>(root: T, ops: Op[]): T {
  let r: unknown = root
  for (const op of ops) r = applyOne(r, op)
  return r as T
}
