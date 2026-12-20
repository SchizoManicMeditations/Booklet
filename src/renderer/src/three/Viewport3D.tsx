import { OrbitControls } from '@react-three/drei'
import { Canvas, useThree } from '@react-three/fiber'
import { useEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import type { OrbitControls as OrbitImpl } from 'three/examples/jsm/controls/OrbitControls.js'
import * as C from '../store/commands'
import { S, useStore, type Light3D } from '../store/store'
import { showMenu } from '../ui/ContextMenu'
import { Booklet3D } from './Booklet3D'
import { LIGHTS, type LightPreset } from './lights'

/** Cutting mat: green with a 10 mm grid and 50 mm major lines, in world mm. */
function useMatTexture(on: boolean) {
  return useMemo(() => {
    if (!on) return null
    const c = document.createElement('canvas')
    c.width = c.height = 500
    const x = c.getContext('2d')!
    x.fillStyle = '#2f5d4a'
    x.fillRect(0, 0, 500, 500)
    for (let i = 0; i <= 50; i++) {
      x.strokeStyle = i % 5 === 0 ? 'rgba(235,245,235,0.55)' : 'rgba(235,245,235,0.22)'
      x.lineWidth = i % 5 === 0 ? 1.6 : 0.8
      x.beginPath()
      x.moveTo(i * 10, 0)
      x.lineTo(i * 10, 500)
      x.moveTo(0, i * 10)
      x.lineTo(500, i * 10)
      x.stroke()
    }
    const t = new THREE.CanvasTexture(c)
    t.colorSpace = THREE.SRGBColorSpace
    t.wrapS = t.wrapT = THREE.RepeatWrapping
    t.repeat.set(6000 / 500, 6000 / 500)
    t.anisotropy = 8
    return t
  }, [on])
}

function Exposure({ v }: { v: number }) {
  const gl = useThree((s) => s.gl)
  useEffect(() => void (gl.toneMappingExposure = v), [gl, v])
  return null
}

function Lighting({ L }: { L: LightPreset }) {
  const spot = useRef<THREE.SpotLight>(null)
  useEffect(() => {
    if (spot.current) spot.current.target.position.set(40, 0, 0)
    spot.current?.target.updateMatrixWorld()
  }, [L])
  const shadow = {
    'shadow-mapSize': [2048, 2048] as [number, number],
    'shadow-bias': -0.0004,
    'shadow-normalBias': 0.4,
    'shadow-camera-left': -450,
    'shadow-camera-right': 450,
    'shadow-camera-top': 450,
    'shadow-camera-bottom': -450,
    'shadow-camera-near': 10,
    'shadow-camera-far': 2000
  }
  return (
    <>
      <Exposure v={L.exposure} />
      <hemisphereLight args={L.hemi} />
      <directionalLight position={L.key.pos} color={L.key.color} intensity={L.key.intensity} castShadow shadow-radius={L.key.radius} {...shadow} />
      {L.extra?.kind === 'spot' && (
        <spotLight ref={spot} position={L.extra.pos} color={L.extra.color} intensity={L.extra.intensity} angle={L.extra.angle} penumbra={0.65} decay={0} castShadow shadow-mapSize={[2048, 2048]} shadow-bias={-0.0004} shadow-normalBias={0.4} />
      )}
      {L.extra?.kind === 'dir' && <directionalLight position={L.extra.pos} color={L.extra.color} intensity={L.extra.intensity} />}
    </>
  )
}

/** Fits the open booklet into the pane (aspect-aware) on mount and whenever fitKey changes. */
function CameraRig({ fitKey, span }: { fitKey: number; span: { w: number; h: number } }) {
  const camera = useThree((s) => s.camera) as THREE.PerspectiveCamera
  const controls = useThree((s) => s.controls) as unknown as OrbitImpl | null
  const w = useThree((s) => s.size.width)
  const h = useThree((s) => s.size.height)
  useEffect(() => {
    if (!controls || !w || !h) return
    const vf = (camera.fov * Math.PI) / 180
    const hf = 2 * Math.atan(Math.tan(vf / 2) * (w / h))
    const el = 0.98 // camera elevation (rad) above the table
    const d = 1.08 * Math.max((span.h * Math.sin(el)) / 2 / Math.tan(vf / 2) + span.h * 0.25, span.w / 2 / Math.tan(hf / 2))
    camera.position.set(0, d * Math.sin(el), d * Math.cos(el))
    controls.target.set(0, 0, 0)
    controls.update()
  }, [fitKey, controls, camera, w > 0, h > 0]) // eslint-disable-line react-hooks/exhaustive-deps
  // smoke tests and screenshots: aim the camera from a script
  useEffect(() => {
    ;(window as unknown as Record<string, unknown>).__booklet3d = {
      look: (pos: [number, number, number], target: [number, number, number]) => {
        if (!controls) return
        camera.position.set(...pos)
        controls.target.set(...target)
        controls.update()
      }
    }
  }, [camera, controls])
  return null
}

function Env({ intensity }: { intensity: number }) {
  const { gl, scene } = useThree()
  useEffect(() => {
    const pm = new THREE.PMREMGenerator(gl)
    const env = pm.fromScene(new RoomEnvironment(), 0.04).texture
    scene.environment = env
    return () => {
      env.dispose()
      pm.dispose()
    }
  }, [gl, scene])
  useEffect(() => void (scene.environmentIntensity = intensity), [scene, intensity])
  return null
}

export function Viewport3D() {
  const project = useStore((s) => s.project)!
  const flip = useStore((s) => s.flip)
  const sel = useStore((s) => s.selection)
  const light = useStore((s) => s.light3d)
  const explode = useStore((s) => s.explode)
  const xray = useStore((s) => s.xray)
  const L = LIGHTS[light] ?? LIGHTS.neutral
  const matTex = useMatTexture(L.groundKind === 'mat')
  const [follow, setFollow] = useState(true)
  const [fitKey, setFitKey] = useState(0)
  const n = project.leaves.length
  const anyFold = project.leaves.some((l) => l.extraPanels.length)
  const unfold = useStore((s) => s.unfold)
  const allOpen = project.leaves.filter((l) => l.extraPanels.length).every((l) => unfold[l.id])

  // follow 2D selection: show the selected face
  const lastSel = useRef("")
  useEffect(() => {
    const key = `${sel.leafId}-${sel.side}`
    if (!follow || !sel.leafId || key === lastSel.current) return
    lastSel.current = key
    const i = project.leaves.findIndex((l) => l.id === sel.leafId)
    if (i >= 0) C.flipTo(sel.side === 'back' ? i + 1 : i)
  }, [sel, follow, project.leaves])

  // keyboard flip
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input,textarea,select')) return
      if (e.key === 'ArrowRight' && !e.altKey) C.flipTo(S().flip + 1)
      if (e.key === 'ArrowLeft' && !e.altKey) C.flipTo(S().flip - 1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const maxW = Math.max(...project.leaves.map((l) => l.widthMm), 100)
  const maxH = Math.max(...project.leaves.map((l) => l.heightMm), 100)
  const span = { w: maxW * 2 + 20, h: maxH + 10 }
  const dist = Math.max(maxW * 2, maxH) * 1.9
  const resetView = () => setFitKey((k) => k + 1)

  const spread = flip === 0 ? 'Cover' : flip === n ? 'Back' : `${flip * 2}–${flip * 2 + 1}`

  return (
    <div className="viewport3d" onContextMenu={(e) => e.preventDefault()}>
      <Canvas
        shadows
        dpr={[1, 2]}
        camera={{ fov: 32, near: 5, far: 20000, position: [0, dist * 0.82, dist * 0.62] }}
        gl={{ antialias: true, toneMapping: THREE.ACESFilmicToneMapping, toneMappingExposure: 1.0 }}
        onPointerMissed={() => (document.body.style.cursor = '')}
      >
        <color attach="background" args={[L.bg]} />
        <Env intensity={L.env} />
        <Lighting L={L} />
        <CameraRig fitKey={fitKey} span={span} />
        <Booklet3D />
        <mesh rotation-x={-Math.PI / 2} position={[0, -0.05, 0]} receiveShadow>
          <planeGeometry args={[6000, 6000]} />
          {L.groundKind === 'glow' ? (
            <meshBasicMaterial color="#ffffff" toneMapped={false} />
          ) : (
            <meshStandardMaterial key={L.groundKind ?? 'plain'} color={matTex ? '#ffffff' : L.ground} map={matTex} roughness={0.95} />
          )}
        </mesh>
        <OrbitControls
          makeDefault
          enableDamping
          dampingFactor={0.12}
          maxPolarAngle={Math.PI / 2 - 0.04}
          minDistance={60}
          maxDistance={4000}
          zoomSpeed={0.8}
          mouseButtons={{ LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN }}
        />
      </Canvas>

      <div className="hud bl">
        <div className="hud-box flipbar">
          <button className="btn ghost" title="Close (Home)" onClick={() => C.flipTo(0)}>⏮</button>
          <button className="btn ghost" title="Previous (←)" onClick={() => C.flipTo(flip - 1)}>◀</button>
          <span className="pos">{spread}</span>
          <button className="btn ghost" title="Next (→)" onClick={() => C.flipTo(flip + 1)}>▶</button>
          <button className="btn ghost" title="To back" onClick={() => C.flipTo(n)}>⏭</button>
        </div>
        {anyFold && (
          <div className="hud-box">
            <button
              className="btn ghost"
              onClick={() => {
                const u: Record<string, boolean> = {}
                for (const l of project.leaves) if (l.extraPanels.length) u[l.id] = !allOpen
                S().set('unfold', u)
              }}
            >
              {allOpen ? 'Fold all' : 'Unfold all'}
            </button>
          </div>
        )}
      </div>
      <div className="hud tr">
        <div className="hud-box">
          <button className={'btn ghost'} title="Turn pages when selecting faces in 2D" onClick={() => setFollow(!follow)}>
            {follow ? '● Follow' : '○ Follow'}
          </button>
          <button
            className="btn ghost"
            title="Lighting preset"
            onClick={(e) =>
              showMenu(
                e,
                (Object.keys(LIGHTS) as Light3D[]).map((k) => ({ label: `${k === light ? '● ' : '○ '}${LIGHTS[k].label}`, action: () => C.setLight3d(k) })),
                'Lighting'
              )
            }
          >
            <span style={{ width: 10, height: 10, borderRadius: 2, background: L.bg, border: '1px solid #555', display: 'inline-block', marginRight: 5 }} />
            {L.label} ▾
          </button>
          <button className="btn ghost" title="Exploded view: leaves spread apart in a tower (Shift E)" onClick={() => S().set('explode', !explode)} style={{ fontWeight: explode ? 700 : 400 }}>
            {explode ? '● Exploded' : '○ Exploded'}
          </button>
          <button className="btn ghost" title="X-ray: every sheet see-through with its edges drawn, to read the layering (X)" onClick={() => S().set('xray', !xray)} style={{ fontWeight: xray ? 700 : 400 }}>
            {xray ? '● X-ray' : '○ X-ray'}
          </button>
          <button className="btn ghost" title="Reset camera" onClick={resetView}>
            Reset
          </button>
        </div>
      </div>
    </div>
  )
}
