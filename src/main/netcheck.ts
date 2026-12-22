// Why teammates may not reach a host: a Linux firewall that drops incoming connections. ufw (CachyOS, Ubuntu, Mint)
// and firewalld (Fedora) are detected from their config files, without root. Windows asks once on first listen
// ("Allow access"), macOS likewise, so they get no hint.
import { existsSync, readFileSync } from 'node:fs'

const read = (f: string) => {
  try {
    return readFileSync(f, 'utf8')
  } catch {
    return null
  }
}

/** ufw allows `port` (any proto) in its user rules, as far as we can read them. null = can't tell. */
function ufwAllows(port: number): boolean | null {
  const rules = read('/etc/ufw/user.rules')
  if (rules == null) return null
  for (const line of rules.split('\n')) {
    if (!/-j ACCEPT/.test(line)) continue
    const one = line.match(/--dport (\d+)(?::(\d+))?/)
    if (one && port >= +one[1] && port <= +(one[2] ?? one[1])) return true
    const multi = line.match(/--dports ([\d,:]+)/)
    if (multi)
      for (const r of multi[1].split(',')) {
        const [a, b] = r.split(':').map(Number)
        if (port >= a && port <= (b ?? a)) return true
      }
  }
  return false
}

export function firewallHint(port: number): string | undefined {
  if (process.platform !== 'linux' || !port) return undefined
  const ufw = read('/etc/ufw/ufw.conf')
  if (ufw && /^\s*ENABLED\s*=\s*yes/m.test(ufw)) {
    const policy = read('/etc/default/ufw')?.match(/^\s*DEFAULT_INPUT_POLICY\s*=\s*"?(\w+)/m)?.[1] ?? 'DROP'
    if (policy !== 'ACCEPT') {
      const ok = ufwAllows(port)
      if (ok !== true)
        return `Your firewall (ufw) ${ok === false ? 'blocks' : 'may block'} teammates from connecting (they stay on "connecting"). Open the session port once, in a terminal: sudo ufw allow ${port}`
    }
  }
  if (existsSync('/run/firewalld') || existsSync('/var/run/firewalld/firewalld.pid'))
    return `firewalld may block teammates from connecting. Open the session port once: sudo firewall-cmd --permanent --add-port=${port}/tcp --add-port=${port}/udp && sudo firewall-cmd --reload`
  return undefined
}
