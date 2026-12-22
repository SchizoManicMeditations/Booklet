import type { FaceFileKind, Disc, Face, FinishChannel, Leaf, Material, Pocket, PrintSettings, Project, RingBinding } from './types'

export const uid = (): string =>
  (globalThis.crypto?.randomUUID?.() ?? Math.random().toString(16).slice(2) + Date.now().toString(16))
    .replace(/-/g, '')
    .slice(0, 10)

const print = (p: Partial<PrintSettings> = {}): PrintSettings => ({
  dpi: 300,
  bleedMm: 3,
  safeMm: 4,
  whiteInk: false,
  profile: 'FOGRA39',
  notes: '',
  ...p
})

/** Material presets. Thicknesses are typical values; replace them with your printer's real specs. */
export const MATERIAL_PRESETS: Omit<Material, 'id'>[] = [
  { name: 'Cardstock 300', kind: 'board', gsm: 300, thicknessMm: 0.35, color: '#f1efe9', roughness: 0.88, metalness: 0, opacity: 1, clearcoat: 0, print: print() },
  { name: 'Uncoated 120', kind: 'paper', gsm: 120, thicknessMm: 0.14, color: '#f5f4f0', roughness: 0.85, metalness: 0, opacity: 1, clearcoat: 0, print: print() },
  { name: 'Silk 170', kind: 'paper', gsm: 170, thicknessMm: 0.16, color: '#f7f7f5', roughness: 0.55, metalness: 0, opacity: 1, clearcoat: 0.15, print: print() },
  { name: 'Vellum 112', kind: 'vellum', gsm: 112, thicknessMm: 0.11, color: '#eef0f0', roughness: 0.6, metalness: 0, opacity: 0.55, clearcoat: 0.1, frost: 0.75, print: print({ whiteInk: true, notes: 'Toner or UV only; inkjet smears.' }) },
  { name: 'Sticker gloss', kind: 'sticker', gsm: 150, thicknessMm: 0.18, color: '#ffffff', roughness: 0.25, metalness: 0, opacity: 1, clearcoat: 0.9, print: print({ notes: 'Kiss-cut line on #diecut layer.' }) },
  { name: 'Pink cover 270', kind: 'board', gsm: 270, thicknessMm: 0.32, color: '#f1c9cd', roughness: 0.9, metalness: 0, opacity: 1, clearcoat: 0, print: print() },
  { name: 'Grey board 1mm', kind: 'board', gsm: 600, thicknessMm: 1.0, color: '#b9b3a7', roughness: 0.95, metalness: 0, opacity: 1, clearcoat: 0, print: print({ notes: 'Screen print or foil only.' }) },
  { name: 'Clear PVC 0.2', kind: 'plastic', gsm: 280, thicknessMm: 0.2, color: '#f4f7f8', roughness: 0.12, metalness: 0, opacity: 0.12, clearcoat: 1, frost: 0.05, print: print({ whiteInk: true }) },
  { name: 'Frosted PP 0.3', kind: 'plastic', gsm: 270, thicknessMm: 0.3, color: '#eef1f2', roughness: 0.55, metalness: 0, opacity: 0.5, clearcoat: 0.2, frost: 0.6, print: print({ whiteInk: true }) },
  { name: 'Aluminium 1mm', kind: 'metal', gsm: 2700, thicknessMm: 1.0, color: '#c9ccd0', roughness: 0.32, metalness: 1, opacity: 1, clearcoat: 0, print: print({ notes: 'UV print or laser etch.' }) }
]

export interface RingPreset {
  name: string
  binding: Omit<RingBinding, 'kind' | 'finish'>
}

/** Ring layout presets. ISO 838 (2-hole, 80 mm) and US 3-ring (108 mm) are standards; the rest are starting points. */
export const RING_PRESETS: RingPreset[] = [
  { name: '2-ring · 80 mm (ISO 838)', binding: { positionsMm: [-40, 40], innerDiameterMm: 25, wireMm: 2, holeDiameterMm: 6, holeEdgeMm: 12 } },
  { name: '3-ring · 108 mm (US)', binding: { positionsMm: [-108, 0, 108], innerDiameterMm: 25, wireMm: 2.2, holeDiameterMm: 7, holeEdgeMm: 10 } },
  { name: '4-ring · 80 mm', binding: { positionsMm: [-120, -40, 40, 120], innerDiameterMm: 25, wireMm: 2, holeDiameterMm: 6, holeEdgeMm: 12 } },
  { name: 'Book rings · 2 loose', binding: { positionsMm: [-50, 50], innerDiameterMm: 32, wireMm: 2.5, holeDiameterMm: 6, holeEdgeMm: 9 } },
  { name: 'Single ring · corner', binding: { positionsMm: [-90], innerDiameterMm: 30, wireMm: 2.5, holeDiameterMm: 6, holeEdgeMm: 9 } }
]

export const SIZE_PRESETS: { name: string; w: number; h: number }[] = [
  { name: 'A5', w: 148, h: 210 },
  { name: 'A6', w: 105, h: 148 },
  { name: 'B6', w: 125, h: 176 },
  { name: 'CD booklet 120', w: 120, h: 120 },
  { name: 'Half letter', w: 139.7, h: 215.9 },
  { name: 'Tag 55×90', w: 55, h: 90 },
  { name: 'Square 180', w: 180, h: 180 }
]

export const newFace = (): Face => ({ status: 'idea', psd: null, source: 'auto', notes: [] })

export function newLeaf(materialId: string, name = 'Leaf', w = 148, h = 210): Leaf {
  return {
    id: uid(),
    name,
    materialId,
    widthMm: w,
    heightMm: h,
    offsetYMm: 0,
    punched: true,
    extraPanels: [],
    faces: { front: newFace(), back: newFace() }
  }
}

export function newProject(name: string): Project {
  const materials: Material[] = MATERIAL_PRESETS.map((m) => ({ ...m, id: uid(), print: { ...m.print } }))
  const by = (n: string) => materials.find((m) => m.name === n)!.id
  const cover = by('Pink cover 270')
  const leaves: Leaf[] = [
    newLeaf(cover, 'Front cover'),
    newLeaf(by('Vellum 112'), 'Vellum overlay'),
    newLeaf(by('Uncoated 120'), 'Lyrics 1'),
    { ...newLeaf(by('Uncoated 120'), 'Foldout'), extraPanels: [{ widthMm: 128, fold: 'front' }] },
    newLeaf(by('Sticker gloss'), 'Sticker sheet', 120, 170),
    newLeaf(by('Cardstock 300'), 'Credits'),
    newLeaf(cover, 'Back cover')
  ]
  return {
    format: 1,
    name,
    createdAt: Date.now(),
    materials,
    binding: { kind: 'rings', finish: 'silver', ...RING_PRESETS[0].binding, positionsMm: [...RING_PRESETS[0].binding.positionsMm] },
    leaves,
    notes: ''
  }
}

/** Frost of a material (0 clear … 1 milky); older projects derive it from roughness. */
export const frostOf = (m: Pick<Material, 'frost' | 'roughness' | 'opacity'>) =>
  m.opacity >= 0.999 ? 0 : (m.frost ?? Math.max(0, Math.min(1, (m.roughness - 0.1) / 0.6)))

/** A standard 120 mm CD: 15 mm hole, clear hub to 33 mm, printable 38–118 mm. */
export function newDisc(name = 'Disc', holder: Disc['holder'] = { leafId: null, side: 'front', xMm: 74, yMm: 0 }): Disc {
  return {
    id: uid(),
    name,
    diameterMm: 120,
    holeMm: 15,
    hubMm: 33,
    printInnerMm: 38,
    printOuterMm: 118,
    finish: 'silver',
    whiteBase: true,
    holder,
    face: newFace()
  }
}

/** Disc print settings (on-disc screen / offset printing). */
export const DISC_PRINT: PrintSettings = print({ bleedMm: 2, safeMm: 2, notes: 'On-disc print. Art is clipped to the print ring.' })
export const DISC_THICKNESS_MM = 1.2
export const DISC_METAL: Record<string, string> = { silver: '#c9cdd2', gold: '#d6b56b', black: '#1c1c1e' }

/** Layer-name tags that become finish masks (the tag in a layer or group name, e.g. "logo #foil"). */
export const FINISH_CHANNELS: FinishChannel[] = ['foil', 'spotuv', 'emboss', 'white', 'diecut']
/** Channels that are not ink: left out of the colour preview (foil is printed in its own colour, so it stays). */
export const FINISH_UNPRINTED: FinishChannel[] = ['spotuv', 'emboss', 'white', 'diecut']

/** Pocket print settings (its outer sheet uses its material's print settings; these are fallbacks). */
export function newPocket(materialId: string, init: Partial<Pocket> = {}): Pocket {
  return {
    id: uid(),
    name: 'Pocket',
    side: 'back',
    xMm: 74,
    yMm: 0,
    widthMm: 126,
    heightMm: 126,
    open: 'fore',
    glueMm: 5,
    notchMm: 0,
    materialId,
    contents: [],
    face: newFace(),
    ...init
  }
}

/** Bump when the PSD compositor changes what it draws, so cached previews are rebuilt. 2: fill layers, shapes, layer styles. */
export const PSD_RENDERER = 2

/** Face files VectorCraft opens (one artboard per face; Illustrator .ai is PDF-compatible). */
export const VECTOR_EXT = /\.(vectorcraft|drawcraft|ai|ait|svg|svgz|pdf|eps|afdesign)$/i
/** Layout documents DesignCraft opens (one page per face). InDesign .indd is converted to a .designcraft copy on link. */
export const LAYOUT_EXT = /\.(designcraft|idml|indd|indt)$/i
export const PSD_EXT = /\.ps[db]$/i
export const faceFileKind = (rel: string): FaceFileKind | null =>
  PSD_EXT.test(rel) ? 'psd' : VECTOR_EXT.test(rel) ? 'vector' : LAYOUT_EXT.test(rel) ? 'layout' : null

/** Why a live-session file offer conflicts with your copy (main/sync.ts), as a phrase. */
export function conflictText(why: 'both' | 'away' | 'stale' | 'unknown' | undefined) {
  switch (why) {
    case 'away':
      return 'you changed this file while you were away, and the session moved on too'
    case 'stale':
      return "their save doesn't include your latest changes (you both changed it)"
    case 'unknown':
      return 'your copy and theirs differ, and there is no shared history to tell which is newer'
    default:
      return 'you both changed this file since you last had the same copy'
  }
}
