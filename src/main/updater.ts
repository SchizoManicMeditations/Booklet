import { app, dialog, net, shell, type BrowserWindow } from 'electron'
import { existsSync } from 'node:fs'
import * as path from 'node:path'
import electronUpdater from 'electron-updater'

// Updates come from the GitHub releases of this repo (package.json build.publish says the same).
const OWNER = 'SchizoManicMeditations'
const REPO = 'Booklet'
const RELEASES = `https://github.com/${OWNER}/${REPO}/releases/latest`

/**
 * Builds that can replace themselves: the Linux AppImage and the Windows installer.
 * The tar.gz, the Windows zip and runs from source only get told where to download.
 */
function canSelfUpdate(): boolean {
  if (!app.isPackaged) return false
  if (process.platform === 'linux') return !!process.env.APPIMAGE
  if (process.platform === 'win32') return existsSync(path.join(path.dirname(process.execPath), `Uninstall ${app.getName()}.exe`))
  return false
}

/** -1 / 0 / 1 for dotted versions like 0.2.0 (a leading v and any -suffix ignored). */
function cmp(a: string, b: string) {
  const p = (v: string) => v.replace(/^v/, '').split('-')[0].split('.').map((n) => parseInt(n, 10) || 0)
  const x = p(a)
  const y = p(b)
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0)
    if (d) return Math.sign(d)
  }
  return 0
}

let busy = false

/**
 * Look for a newer release. quiet = the check at startup: say nothing unless there is one,
 * and don't ask again for a version the user already put off this session.
 */
export async function checkForUpdates(win: BrowserWindow | null, quiet: boolean) {
  if (busy) return
  busy = true
  try {
    if (canSelfUpdate()) await selfUpdate(win, quiet)
    else await notifyOnly(win, quiet)
  } catch (err) {
    if (!quiet) await show(win, { type: 'warning', message: 'Could not check for updates.', detail: err instanceof Error ? err.message : String(err) })
  } finally {
    busy = false
  }
}

const skipped = new Set<string>()

async function show(win: BrowserWindow | null, o: Electron.MessageBoxOptions) {
  return win && !win.isDestroyed() ? dialog.showMessageBox(win, o) : dialog.showMessageBox(o)
}

async function selfUpdate(win: BrowserWindow | null, quiet: boolean) {
  const { autoUpdater } = electronUpdater
  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = true
  autoUpdater.removeAllListeners()

  const r = await autoUpdater.checkForUpdates()
  const latest = r?.updateInfo.version
  if (!r || !latest || cmp(latest, app.getVersion()) <= 0) {
    if (!quiet) await show(win, { type: 'info', message: 'Booklet Builder is up to date.', detail: `Version ${app.getVersion()}` })
    return
  }
  if (quiet && skipped.has(latest)) return

  const ask = await show(win, {
    type: 'info',
    message: `Booklet Builder ${latest} is available.`,
    detail: `You have ${app.getVersion()}. Download it now? You can keep working while it downloads.`,
    buttons: ['Download', 'Release Notes', 'Later'],
    defaultId: 0,
    cancelId: 2
  })
  if (ask.response === 1) void shell.openExternal(`https://github.com/${OWNER}/${REPO}/releases/tag/v${latest}`)
  if (ask.response !== 0) return void skipped.add(latest)

  autoUpdater.on('download-progress', (p) => win?.setProgressBar(p.percent / 100))
  await autoUpdater.downloadUpdate()
  win?.setProgressBar(-1)

  const done = await show(win, {
    type: 'info',
    message: `Booklet Builder ${latest} is ready.`,
    detail: 'Restart now to use it, or it will be installed when you quit.',
    buttons: ['Restart Now', 'Later'],
    defaultId: 0,
    cancelId: 1
  })
  if (done.response === 0) setImmediate(() => autoUpdater.quitAndInstall())
}

async function notifyOnly(win: BrowserWindow | null, quiet: boolean) {
  const res = await net.fetch(`https://api.github.com/repos/${OWNER}/${REPO}/releases/latest`, { headers: { Accept: 'application/vnd.github+json' } })
  if (res.status === 404) {
    if (!quiet) await show(win, { type: 'info', message: 'No releases published yet.' })
    return
  }
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`)
  const rel = (await res.json()) as { tag_name: string; html_url: string }
  const latest = rel.tag_name.replace(/^v/, '')
  if (cmp(latest, app.getVersion()) <= 0) {
    if (!quiet) await show(win, { type: 'info', message: 'Booklet Builder is up to date.', detail: `Version ${app.getVersion()}` })
    return
  }
  if (quiet && skipped.has(latest)) return
  const how = !app.isPackaged
    ? 'You are running from the source folder: pull the new code with git and rebuild.'
    : 'This copy can’t update itself (only the AppImage and the Windows installer can). Download the new version from GitHub.'
  const ask = await show(win, {
    type: 'info',
    message: `Booklet Builder ${latest} is available.`,
    detail: `You have ${app.getVersion()}. ${how}`,
    buttons: ['Open Download Page', 'Later'],
    defaultId: 0,
    cancelId: 1
  })
  if (ask.response === 0) void shell.openExternal(rel.html_url || RELEASES)
  else skipped.add(latest)
}
