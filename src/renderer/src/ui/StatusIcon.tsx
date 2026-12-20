import type { FaceStatus } from '@shared/types'

/** Monochrome status pie: idea ○, sketch ¼, wip ½, final ●, approved ● with a check mark. */
export function StatusIcon({ s, size = 11 }: { s: FaceStatus; size?: number }) {
  const c = 6
  const r = 4.6
  const pie = (frac: number) => {
    const a = -Math.PI / 2 + frac * Math.PI * 2
    const x = c + r * Math.cos(a)
    const y = c + r * Math.sin(a)
    return `M${c} ${c} L${c} ${c - r} A${r} ${r} 0 ${frac > 0.5 ? 1 : 0} 1 ${x} ${y} Z`
  }
  return (
    <svg width={size} height={size} viewBox="0 0 12 12" style={{ flex: 'none', display: 'inline-block', verticalAlign: '-1px' }}>
      <circle cx={c} cy={c} r={r} fill={s === 'final' || s === 'approved' ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth={1.2} />
      {s === 'sketch' && <path d={pie(0.25)} fill="currentColor" />}
      {s === 'wip' && <path d={pie(0.5)} fill="currentColor" />}
      {s === 'approved' && <path d="M3.6 6.2 L5.3 7.8 L8.5 4.4" fill="none" stroke="var(--icon-knock, #e8e8e8)" strokeWidth={1.4} strokeLinecap="round" strokeLinejoin="round" />}
    </svg>
  )
}
