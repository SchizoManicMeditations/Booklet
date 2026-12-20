// 3D lighting presets (shared by the viewport, the menus and MCP).
import type { Light3D } from '../store/store'

export interface LightPreset {
  label: string
  bg: string
  ground: string
  /** 'mat' draws a cutting-mat grid; 'glow' is an emissive light-table top */
  groundKind?: 'mat' | 'glow'
  env: number
  exposure: number
  hemi: [string, string, number]
  key: { pos: [number, number, number]; color: string; intensity: number; radius: number }
  /** an extra light: a warm lamp cone, a rim light from behind, or a backlight from under the table */
  extra?: { kind: 'spot' | 'dir'; pos: [number, number, number]; color: string; intensity: number; angle?: number }
}

/** Lighting presets. Neutral matches the midtone UI and is the one to judge colour under. */
export const LIGHTS: Record<Light3D, LightPreset> = {
  neutral: { label: 'Neutral', bg: '#8f8f8f', ground: '#8a8a8a', env: 0.4, exposure: 1, hemi: ['#ffffff', '#6d6d6d', 0.35], key: { pos: [-180, 520, 260], color: '#ffffff', intensity: 2.1, radius: 6 } },
  desk: {
    label: 'Desk lamp', bg: '#2b2724', ground: '#4a3f35', env: 0.12, exposure: 1.05, hemi: ['#ffe2bf', '#2a2018', 0.12],
    key: { pos: [-260, 380, -120], color: '#ffd9a8', intensity: 0.5, radius: 4 },
    extra: { kind: 'spot', pos: [-120, 420, 60], color: '#ffcf8f', intensity: 9, angle: 0.62 }
  },
  daylight: { label: 'Daylight', bg: '#c9d3dc', ground: '#cfd2d4', env: 0.85, exposure: 1, hemi: ['#dfeaff', '#9a9488', 0.6], key: { pos: [320, 900, 420], color: '#fff6e8', intensity: 2.6, radius: 14 } },
  lighttable: {
    label: 'Light table', bg: '#3a3a3c', ground: '#ffffff', groundKind: 'glow', env: 0.2, exposure: 0.9, hemi: ['#ffffff', '#ffffff', 0.25],
    key: { pos: [-120, 600, 200], color: '#ffffff', intensity: 0.6, radius: 10 },
    extra: { kind: 'dir', pos: [0, -400, 0], color: '#ffffff', intensity: 2.2 }
  },
  mat: { label: 'Cutting mat', bg: '#7d837f', ground: '#2f5d4a', groundKind: 'mat', env: 0.45, exposure: 1, hemi: ['#ffffff', '#4b5a52', 0.35], key: { pos: [-200, 560, 240], color: '#ffffff', intensity: 2.0, radius: 6 } },
  black: {
    label: 'Black studio', bg: '#050505', ground: '#0b0b0b', env: 0.08, exposure: 1.1, hemi: ['#ffffff', '#000000', 0.05],
    key: { pos: [-300, 420, 300], color: '#ffffff', intensity: 2.4, radius: 3 },
    extra: { kind: 'dir', pos: [260, 160, -420], color: '#dfe8ff', intensity: 2.2 }
  }
}

