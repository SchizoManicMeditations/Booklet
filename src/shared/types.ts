// Shared document model. All lengths are millimetres.

export type MaterialKind = 'paper' | 'board' | 'vellum' | 'sticker' | 'plastic' | 'metal'

export interface PrintSettings {
  dpi: number
  bleedMm: number
  safeMm: number
  whiteInk: boolean
  profile: string
  notes: string
}

export interface Material {
  id: string
  name: string
  kind: MaterialKind
  gsm: number
  thicknessMm: number
  color: string // paper colour, hex
  roughness: number // 0..1
  metalness: number // 0..1
  opacity: number // 1 = opaque, <1 translucent (vellum, PVC)
  clearcoat: number // 0..1 gloss layer (sticker, PVC)
  /** Translucent stock: 0 clear … 1 milky (vellum). Unset = derived from roughness. */
  frost?: number
  print: PrintSettings
}

export interface RingBinding {
  kind: 'rings'
  /** Ring centres along the spine, mm from spine centre (+ = down). */
  positionsMm: number[]
  innerDiameterMm: number
  wireMm: number
  holeDiameterMm: number
  /** Distance from the binding edge to the hole centre. */
  holeEdgeMm: number
  finish: 'silver' | 'black' | 'gold'
}

export type FaceSide = 'front' | 'back'
export type FaceStatus = 'idea' | 'sketch' | 'wip' | 'final' | 'approved'
export type FaceSource = 'auto' | 'layers' | 'composite' | 'png'
export type FoldDir = 'front' | 'back'

export interface Note {
  id: string
  /** Position on the face artboard in mm from the trim top-left (viewer orientation). */
  x: number
  y: number
  text: string
  author: string
  createdAt: number
  resolved: boolean
}

/** A ruler guide on one face, in mm from the trim top-left (viewer orientation). v = vertical line at x, h = horizontal at y. */
export interface Guide {
  id: string
  axis: 'v' | 'h'
  mm: number
}

export interface Face {
  status: FaceStatus
  /** Art file relative to the project folder, null until created: a PSD, a vector file (VectorCraft, Illustrator .ai,
   * SVG, PDF: one artboard per face) or a layout document (DesignCraft, IDML: one page per face). */
  psd: string | null
  /** 0-based artboard (vector file) or page (layout document) this face shows. Default 0. */
  page?: number
  source: FaceSource
  notes: Note[]
  guides?: Guide[]
}

export interface Panel {
  widthMm: number
  /** Which side this panel folds toward when closed. */
  fold: FoldDir
}

export interface Leaf {
  id: string
  name: string
  materialId: string
  /** Base panel (the one on the rings). */
  widthMm: number
  heightMm: number
  /** Vertical offset of the leaf centre from the spine centre. */
  offsetYMm: number
  punched: boolean
  /** Foldout panels chained off the fore edge. */
  extraPanels: Panel[]
  faces: Record<FaceSide, Face>
  /** Drilled or die-cut circles through this leaf. */
  cutouts?: Cutout[]
  /** Die-cut shapes from SVG: windows through the leaf. */
  shapes?: ShapeCut[]
  /** Die-cut outline from SVG (replaces the rectangle). Points in leaf coords: x from the binding edge, y from the leaf top. */
  outline?: Outline | null
  /** Index tabs: the edge is cut back by the tab depth everywhere except the tab. */
  tabs?: Tab[]
  /** Pockets glued onto a face of this leaf. */
  pockets?: Pocket[]
}

export type Pt = [number, number]

export interface Outline {
  /** Closed contours (the first is the outside; more = separate parts are ignored). */
  points: Pt[]
  source?: string
}

/** A vector die-cut window. Contours are mm around the shape centre (y down); placed like cut-outs. */
export interface ShapeCut {
  id: string
  label?: string
  /** Centre: x from the binding edge (unfolded), y from the spine centre (+ = down). */
  xMm: number
  yMm: number
  rotationDeg: number
  scale: number
  contours: Pt[][]
  /** SVG file it came from (project-relative or a name). */
  source?: string
}

export type TabEdge = 'fore' | 'top' | 'bottom'
export interface Tab {
  id: string
  edge: TabEdge
  /** Fore edge: tab centre in mm from the spine centre (+ = down). Top / bottom: centre in mm from the binding edge. */
  atMm: number
  lengthMm: number
  /** How far the tab stands out; the leaf body is cut back by this much along that edge. */
  depthMm: number
  /** Corner radius of the tab. */
  radiusMm?: number
  label?: string
}

export type PocketOpen = 'fore' | 'top' | 'bottom' | 'binding'

/** Something that lives in a pocket (besides discs, which are found by their holder). */
export interface PocketItem {
  id: string
  name: string
  widthMm: number
  heightMm: number
  thicknessMm: number
}

/**
 * A second sheet glued onto one face of a leaf, open along one edge. Rect centre like cut-outs:
 * x from the binding edge, y from the spine centre; the pocket sheet has its own material and printable outer face.
 */
export interface Pocket {
  id: string
  name: string
  side: FaceSide
  xMm: number
  yMm: number
  widthMm: number
  heightMm: number
  open: PocketOpen
  /** Width of the glue strip along each closed edge. */
  glueMm: number
  /** Thumb notch on the opening edge (Ø mm, 0 = none). */
  notchMm: number
  materialId: string
  contents: PocketItem[]
  /** The pocket sheet's outer face (printable). */
  face: Face
}

/**
 * A circle cut through a leaf (drilled hole, die-cut window).
 * x is mm from the binding edge (unfolded), y is mm from the spine centre (+ = down), like ring positions,
 * so the same x / y lines up through leaves of different heights and offsets.
 */
export interface Cutout {
  id: string
  xMm: number
  yMm: number
  diameterMm: number
  label?: string
}

export interface Project {
  format: 1
  name: string
  createdAt: number
  materials: Material[]
  binding: RingBinding
  leaves: Leaf[]
  notes: string
  /** 2D canvas state for the Free layout. */
  board?: Board
  /** Reference images, notes and the takeaways drawn from them. */
  moodboard?: Moodboard
  /** CDs: label print, physical zones, and the leaf (pocket page) that holds each one. */
  discs?: Disc[]
  /**
   * The booklet's DesignCraft document (project-relative): a final-draft view with every face's art placed in it.
   * Faces keep their own PSD / vector file; only link_layout makes faces show its pages.
   */
  layoutDoc?: string
}

export type DiscFinish = 'silver' | 'gold' | 'black'

/**
 * A disc (CD). Diameters are full Ø in mm. Zones from the centre out: hole, clear plastic hub,
 * mirror band, print area (printInner … printOuter), unprinted rim.
 */
export interface Disc {
  id: string
  name: string
  diameterMm: number
  holeMm: number
  /** Clear plastic hub (clamping area / stacking ring): no metal, see-through. */
  hubMm: number
  printInnerMm: number
  printOuterMm: number
  /** The metal layer: shows on the data side and wherever the label leaves it unprinted. */
  finish: DiscFinish
  /** Print a white flood under the art; off = unprinted areas show the metal. */
  whiteBase: boolean
  /**
   * Where it sits: on this leaf's front or back face, centre x from the binding edge and y from the spine centre
   * (like cut-outs). leafId null = lying beside the booklet.
   */
  holder: { leafId: string | null; side: FaceSide; xMm: number; yMm: number }
  /** Label art, printed on the top of the disc. */
  face: Face
}


// ---------------------------------------------------------------- moodboard

/** A pointer from a mood item to a page. No side = the whole leaf. */
export interface MoodLink {
  leafId: string
  side?: FaceSide
}

export type MoodBy = 'user' | 'agent'
export type TakeawayStatus = 'open' | 'applied' | 'dropped'

/** A takeaway (design direction drawn from the image) or a comment (discussion). */
export interface MoodEntry {
  id: string
  kind: 'takeaway' | 'comment'
  /** The point itself, usually short and written by a person. */
  text: string
  /** Longer expansion of a takeaway (typically by an agent): how it applies to this booklet. */
  detail?: string
  status?: TakeawayStatus
  by: MoodBy
  author: string
  createdAt: number
  updatedAt: number
  detailBy?: MoodBy
}

/** What an image shows, written once so nobody (human or agent) has to look again. */
export interface MoodContext {
  text: string
  by: MoodBy
  author: string
  updatedAt: number
  /** Hash of the image this was written for; a different hash means the image changed (stale). */
  forHash: string
}

export interface MoodItem {
  id: string
  kind: 'image' | 'note'
  /** Board position / size in board units (1 unit = 1 css px at 100%). */
  x: number
  y: number
  w: number
  h: number
  z: number
  title: string
  /** image: project-relative file in moodboard/ */
  file?: string
  hash?: string
  px?: { w: number; h: number }
  /** dominant colours, hex, most common first */
  palette?: string[]
  /** note: body text */
  text?: string
  context?: MoodContext | null
  /** Where an image came from (e.g. sent from Pinterest by the browser extension). */
  source?: MoodSource
  tags: string[]
  links: MoodLink[]
  entries: MoodEntry[]
  createdAt: number
}

export interface MoodSource {
  /** The image URL that was downloaded. */
  url: string
  /** The page it was on (for a pin: the pin's page). */
  page?: string
  /** Site name, e.g. "pinterest". */
  site?: string
  /** The site's own alt text. A hint only: not checked against the pixels like a context is. */
  alt?: string
}

/** An image the browser bridge dropped into the app's inbox, waiting to be imported. */
export interface MoodInboxEntry {
  id: string
  title: string
  source: MoodSource
  receivedAt: number
}

export interface Moodboard {
  items: MoodItem[]
}

/** Free-layout anchors per face key: x = binding edge, y = ring-axis centre (world mm). */
export interface Board {
  positions: Record<string, { x: number; y: number }>
}

export type FinishChannel = 'foil' | 'spotuv' | 'emboss' | 'white' | 'diecut'

/** Persisted alongside preview PNGs. */
export interface PsdInfo {
  width: number
  height: number
  layerCount: number
  hasComposite: boolean
  compositeBlank: boolean
  adjustmentLayers: number
  usedSource: 'layers' | 'composite' | 'png'
  /** What the face file is: psd (default), vector (VectorCraft / Illustrator / SVG / PDF, converted to PSD) or layout (DesignCraft / IDML page). */
  format?: FaceFileKind
  /** Artboard / page shown (0-based) and how many the file has. */
  page?: number
  pages?: number
  /** Layers tagged #cut: their union is saved as <key>--cut.png and cut through the leaf in 3D. */
  cutLayers?: number
  /** Finish channels found (#foil, #spotuv, #emboss, #white, #diecut): each saved as <key>--<channel>.png. */
  finishes?: FinishChannel[]
  /** Fill layers, shapes and layers with a layer style, drawn from their description. */
  styledLayers?: number
  /** Compositor version that made the preview (PSD_RENDERER); older previews are rebuilt on open. */
  renderer?: number
  warnings: string[]
  readAt: number
  fileMtime: number
}

export interface AppSettings {
  editorCommand: string
  /** Command for vectorcraft-cli / designcraft-cli; empty = found automatically (PATH, Flatpak, usual install folders). */
  vectorcraftCommand?: string
  designcraftCommand?: string
  author: string
  recent: string[]
  /** Local MCP server (http://127.0.0.1:<port>/mcp) so agents can drive the app. */
  mcpEnabled?: boolean
  mcpPort?: number
}

/** One app command, as listed to MCP clients and shown in the Commands list. */
export interface ToolSpec {
  name: string
  title: string
  description: string
  group: string
  inputSchema: { type: 'object'; properties: Record<string, unknown>; required?: string[] }
  readOnly?: boolean
}

/** What a command returns to an MCP client. `image` is a base64 PNG. */
export type ToolResult = { text?: string; json?: unknown; image?: string; mimeType?: string; isError?: boolean }

export interface McpStatus {
  enabled: boolean
  running: boolean
  port: number
  url: string
  error?: string
}

export interface ProjectOpenResult {
  dir: string
  project: Project
  previews: Record<string, { mtime: number; info: PsdInfo | null }>
}

export interface FileStat {
  rel: string
  exists: boolean
  mtime: number
}

// ---------------------------------------------------------------- versions

/** A saved version (a commit). The file tree stays in the main process; ask for it with versions.tree. */
export interface CommitInfo {
  id: string
  parents: string[]
  /** The variation it was saved on. */
  branch: string
  author: string
  message: string
  time: number
}

/** A variation (a branch): a line of versions someone is exploring. */
export interface BranchInfo {
  name: string
  head: string
  author: string
  createdAt: number
  /** The variation it was started from. */
  base: string | null
  note?: string
}

export interface VersionStatus {
  /** false until the first version is saved */
  initialized: boolean
  current: string
  head: string | null
  branches: BranchInfo[]
  /** Unsaved changes in the folder compared with the current version. */
  changed: { path: string; kind: 'added' | 'modified' | 'deleted' }[]
}

export interface PackSummary {
  path: string
  project: string
  variations: string[]
  versions: number
  files: number
  bytes: number
  full: boolean
}

export type FaceFileKind = 'psd' | 'vector' | 'layout'

/** One artboard of a vector file or page of a layout document, in mm (trim; layout pages: without the bleed). */
export interface CraftPage {
  index: number
  name: string
  wMm: number
  hMm: number
}

/** A face file rendered by VectorCraft / DesignCraft. vector → a layered PSD; layout → a PNG with the document bleed. */
export interface CraftRender {
  kind: 'vector' | 'layout'
  data: ArrayBuffer
  page: number
  pages: CraftPage[]
  /** layout: the bleed included around the page in the PNG, mm (top, right, bottom, left). */
  bleedMm?: [number, number, number, number]
  /** layout: absolute paths of the graphics placed on this page. */
  links?: string[]
  warnings: string[]
}

/** Whether the VectorCraft / DesignCraft command-line tools were found, and how. */
export interface CraftStatus {
  vectorcraft: { found: boolean; via: string }
  designcraft: { found: boolean; via: string }
}

// ---------------------------------------------------------------- live session (main/collab.ts, store/collab.ts)

export interface CollabPeer {
  id: string
  name: string
  color: string
  host?: boolean
}

/** Where a teammate is looking (sent whenever their selection or view changes). */
export interface CollabPresence {
  leafId: string | null
  side: FaceSide | null
  view: string
  /** moodboard items they have selected */
  mood?: string[]
}

export interface CollabStatus {
  state: 'off' | 'connecting' | 'live' | 'reconnecting' | 'ended'
  role: 'host' | 'guest' | null
  /** room code (share it to let people in) */
  code: string | null
  /** direct addresses the host listens on (same network / Tailscale), "ip:port" */
  addresses: string[]
  me: CollabPeer | null
  peers: CollabPeer[]
  message?: string
  /** host: why teammates may not reach you (a firewall), with the fix */
  hint?: string
}

/** A file someone saved, added or deleted during the session (or that differed when you joined). */
export interface CollabFile {
  path: string
  /** sha256 of the new content; null = deleted */
  hash: string | null
  size: number
  by: string
  from: string
  at: number
  /** the content the saver started from (null = a new file); absent = not known (a file list at join) */
  parent?: string | null
  /** how it relates to your copy (main/sync.ts): same, older than yours, a safe update, or a conflict */
  relation?: 'same' | 'older' | 'update' | 'conflict'
  /** conflict: both changed it / you changed it while away / they edited an older copy / no shared history yet */
  why?: 'both' | 'away' | 'stale' | 'unknown'
  /** your copy's modification time (ms), for conflicts */
  mineAt?: number
  /** your own save */
  mine?: boolean
  /** a conflict was settled: took = they took the other copy; kept = they kept theirs (and offer it as the newer) */
  resolved?: 'took' | 'kept'
  /** your save could not be sent (not connected); it is announced when you reconnect */
  unsent?: boolean
  /** found when joining: the host's copy differs from yours */
  initial?: boolean
}

/** How to take a file: safe = only if it is an update (else a conflict error); theirs = replace yours (kept in
 * .booklet/replaced/); mine = keep yours, theirs is saved to .booklet/conflicts/ and yours is offered to everyone. */
export type PullMode = 'safe' | 'theirs' | 'mine'
export interface PullResult {
  /** the file was opened in an editor from this app: its next save may overwrite what was pulled */
  openInEditor?: boolean
  /** mine: where their copy was put */
  asideAt?: string
}

export interface CollabWelcome {
  me: CollabPeer
  peers: CollabPeer[]
  project: Project
  presence: Record<string, CollabPresence>
}

/** main → renderer */
export type CollabEvent =
  | { t: 'status'; status: CollabStatus }
  | { t: 'op'; from: string; cseq: number; ops: import('./patch').Op[] }
  | { t: 'presence'; id: string; p: CollabPresence | null }
  | { t: 'file'; file: CollabFile }
  | { t: 'progress'; path: string; got: number; total: number }
  | { t: 'rewelcome'; welcome: CollabWelcome }
  | { t: 'log'; text: string; by?: string }
