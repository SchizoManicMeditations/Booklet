import { app, dialog, net, shell, type BrowserWindow } from 'electron'
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { accessSync, constants, createWriteStream, existsSync, promises as fsp, rmSync } from 'node:fs'
import * as path from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import electronUpdater from 'electron-updater'

// Updates come from the GitHub releases of this repo (package.json build.publish says the same).
const OWNER = 'SchizoManicMeditations'
const REPO = 'Booklet'
const RELEASES = `https://github.com/${OWNER}/${REPO}/releases/latest`

/**
 * Builds electron-updater can replace: the Linux AppImage and the Windows installer.
 * The tar.gz, the Windows zip, the macOS zip and runs from source go through archiveUpdate / sourceUpdate below.
 * (electron-updater's macOS path needs a Developer ID signature, which these builds don't have.)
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
    else await otherUpdate(win, quiet)
  } catch (err) {
    if (!quiet) await show(win, { type: 'warning', message: 'Could not check for updates.', detail: err instanceof Error ? err.message : String(err) })
  } finally {
    busy = false
  }
}

const skipped = new Set<string>()

/**
 * Test hook: BOOKLET_UPDATE_TEST=<version> pretends this copy is that version and answers every
 * update dialog with its default button, printing it instead (dialogs can't be clicked in a smoke test).
 */
const TEST = process.env.BOOKLET_UPDATE_TEST
const current = () => TEST || app.getVersion()

async function show(win: BrowserWindow | null, o: Electron.MessageBoxOptions) {
  if (TEST) {
    console.log(`[update-test] ${o.message} | ${o.detail ?? ''} -> ${o.buttons?.[o.defaultId ?? 0] ?? 'OK'}`)
    return { response: o.defaultId ?? 0, checkboxChecked: false }
  }
  return win && !win.isDestroyed() ? dialog.showMessageBox(win, o) : dialog.showMessageBox(o)
}

async function selfUpdate(win: BrowserWindow | null, quiet: boolean) {
  const { autoUpdater } = electronUpdater
  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = true
  autoUpdater.removeAllListeners()

  const r = await autoUpdater.checkForUpdates()
  const latest = r?.updateInfo.version
  if (!r || !latest || cmp(latest, current()) <= 0) {
    if (!quiet) await show(win, { type: 'info', message: 'Booklet Builder is up to date.', detail: `Version ${current()}` })
    return
  }
  if (quiet && skipped.has(latest)) return

  const ask = await show(win, {
    type: 'info',
    message: `Booklet Builder ${latest} is available.`,
    detail: `You have ${current()}. Download it now? You can keep working while it downloads.`,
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

type Asset = { name: string; size: number; browser_download_url: string; digest?: string | null }
type Release = { tag_name: string; html_url: string; assets: Asset[] }

/** How this copy is installed, when it isn't one electron-updater handles. */
type Kind =
  | { kind: 'tar'; dir: string; asset: string } // unpacked Linux tar.gz: replace the folder, relaunch
  | { kind: 'zip'; dir: string; asset: string } // unpacked Windows zip: a script copies over it after we exit
  | { kind: 'mac'; dir: string; asset: string } // macOS zip: dir is the .app bundle; replace it, re-sign, relaunch
  | { kind: 'source'; dir: string } // git checkout: pull, install, build, relaunch
  | { kind: 'none'; why: string }

function writable(dir: string) {
  try {
    accessSync(dir, constants.W_OK)
    return true
  } catch {
    return false
  }
}

/** The folder that is swapped on update: the .app bundle on macOS, the exe's folder elsewhere. */
function installDir() {
  return process.platform === 'darwin' ? path.resolve(path.dirname(process.execPath), '..', '..') : path.dirname(process.execPath)
}

function installKind(version: string): Kind {
  if (!app.isPackaged) {
    const dir = app.getAppPath()
    return existsSync(path.join(dir, '.git'))
      ? { kind: 'source', dir }
      : { kind: 'none', why: 'You are running from a source folder that isn’t a git checkout: get the new code and rebuild.' }
  }
  const dir = installDir()
  const blocked = 'This copy is in a folder Booklet Builder can’t write to, so it can’t update itself. Download the new version from GitHub.'
  if (process.platform === 'linux') {
    // the tar.gz is replaced by renaming its folder, so the folder above it must be writable too
    if (!writable(dir) || !writable(path.dirname(dir))) return { kind: 'none', why: blocked }
    return { kind: 'tar', dir, asset: `Booklet-Builder-${version}.tar.gz` }
  }
  if (process.platform === 'win32') {
    if (!writable(dir)) return { kind: 'none', why: blocked }
    return { kind: 'zip', dir, asset: `Booklet-Builder-${version}-windows.zip` }
  }
  if (process.platform === 'darwin') {
    if (!dir.endsWith('.app')) return { kind: 'none', why: 'Download the new version from GitHub.' }
    // run from the zip's quarantined copy (App Translocation) or a read-only disk image
    if (dir.includes('/AppTranslocation/') || !writable(dir) || !writable(path.dirname(dir)))
      return { kind: 'none', why: 'Move Booklet Builder to your Applications folder so it can update itself, or download the new version from GitHub.' }
    return { kind: 'mac', dir, asset: `Booklet-Builder-${version}-mac-${process.arch}.zip` }
  }
  return { kind: 'none', why: 'Download the new version from GitHub.' }
}

function run(cmd: string, args: string[], cwd?: string, extraEnv?: Record<string, string>) {
  return new Promise<string>((resolve, reject) => {
    execFile(cmd, args, { cwd, env: { ...process.env, ...extraEnv }, maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (err) reject(new Error(`${cmd} ${args.join(' ')} failed:\n${(stderr || stdout || err.message).trim().slice(-2000)}`))
      else resolve(stdout)
    })
  })
}

/** Download an asset into dir, showing progress on the taskbar, and check it against GitHub's SHA-256. */
async function download(win: BrowserWindow | null, a: Asset, dir: string) {
  const file = path.join(dir, a.name)
  const res = await net.fetch(a.browser_download_url)
  if (!res.ok || !res.body) throw new Error(`Download failed: GitHub answered ${res.status}`)
  const hash = createHash('sha256')
  let got = 0
  const count = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      got += chunk.length
      hash.update(chunk)
      win?.setProgressBar(a.size ? got / a.size : 2)
      cb(null, chunk)
    }
  })
  try {
    await pipeline(Readable.fromWeb(res.body as import('node:stream/web').ReadableStream), count, createWriteStream(file))
  } finally {
    win?.setProgressBar(-1)
  }
  if (a.size && got !== a.size) throw new Error(`Download incomplete (${got} of ${a.size} bytes).`)
  const want = a.digest?.startsWith('sha256:') ? a.digest.slice(7) : null
  if (want && hash.digest('hex') !== want) throw new Error('The download is damaged (checksum mismatch). Try again later.')
  return file
}

/**
 * Delete a folder for real. Electron's fs treats .asar files as folders and can't remove them, and so does
 * original-fs's recursive rm (Node's rimraf goes back through the patched fs). Turning asar support off is
 * only safe while nothing else reads the app's own asar, so do it synchronously.
 */
async function rmTree(p: string) {
  const prev = process.noAsar
  process.noAsar = true
  try {
    rmSync(p, { recursive: true, force: true })
  } finally {
    process.noAsar = prev
  }
}

/** Leftovers of an earlier update: the old tar.gz folder and the staging folders. */
export async function cleanUpdateLeftovers() {
  if (!app.isPackaged) return
  const dir = installDir()
  const tidy = async (parent: string, match: (n: string) => boolean) => {
    try {
      for (const n of await fsp.readdir(parent)) {
        if (match(n)) await rmTree(path.join(parent, n)).catch(() => undefined)
      }
    } catch {
      /* nothing to tidy */
    }
  }
  const base = path.basename(dir)
  await tidy(path.dirname(dir), (n) => n.startsWith(`${base}.old-`) || n.startsWith(`.${base}.update-`))
  await tidy(app.getPath('temp'), (n) => n.startsWith('booklet-update-'))
}

async function archiveUpdate(win: BrowserWindow | null, k: Extract<Kind, { kind: 'tar' | 'zip' | 'mac' }>, rel: Release, latest: string) {
  const a = rel.assets.find((x) => x.name === k.asset)
  if (!a) throw new Error(`The ${latest} release has no ${k.asset}.`)
  // tar: stage next to the install so the folder swap is a rename on one disk; zip: robocopy doesn't care, use temp
  const stage =
    k.kind !== 'zip'
      ? path.join(path.dirname(k.dir), `.${path.basename(k.dir)}.update-${latest}`)
      : path.join(app.getPath('temp'), `booklet-update-${latest}`)
  await rmTree(stage)
  await fsp.mkdir(stage, { recursive: true })
  try {
    const file = await download(win, a, stage)
    const out = path.join(stage, 'unpacked')
    await fsp.mkdir(out)
    if (k.kind === 'tar') await run('tar', ['-xzf', file, '-C', out])
    else if (k.kind === 'mac') await run('/usr/bin/ditto', ['-x', '-k', file, out]) // ditto keeps the framework symlinks
    else await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `Expand-Archive -LiteralPath ${psq(file)} -DestinationPath ${psq(out)} -Force`])
    await fsp.rm(file, { force: true })

    // the tar.gz has one top folder, the Windows zip has the files at its root, the macOS zip holds the .app
    const exe = path.basename(process.execPath)
    let root = out
    if (k.kind === 'mac') {
      const bundle = (await fsp.readdir(out)).find((n) => n.endsWith('.app'))
      if (!bundle || !existsSync(path.join(out, bundle, 'Contents', 'MacOS', exe))) throw new Error(`The downloaded archive has no ${path.basename(k.dir)}.`)
      root = path.join(out, bundle)
      // the release is built on Linux without a signature; Apple Silicon only runs signed code, so sign it here (ad hoc)
      await run('/usr/bin/xattr', ['-cr', root]).catch(() => undefined)
      await run('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', root])
    } else if (!existsSync(path.join(root, exe))) {
      const subs = (await fsp.readdir(out, { withFileTypes: true })).filter((d) => d.isDirectory())
      root = subs.length === 1 ? path.join(out, subs[0].name) : root
    }
    if (k.kind !== 'mac' && !existsSync(path.join(root, exe))) throw new Error(`The downloaded archive has no ${exe}.`)

    const go = await show(win, {
      type: 'info',
      message: `Booklet Builder ${latest} is ready.`,
      detail: 'Restart now to switch to it. Your booklet is already saved.',
      buttons: ['Restart Now', 'Later'],
      defaultId: 0,
      cancelId: 1
    })
    if (go.response !== 0) return // the staged copy is tidied up on the next start

    if (k.kind === 'mac') {
      // macOS lets a running app's bundle be renamed too: swap the bundles, start the new one
      const old = `${k.dir}.old-${Date.now()}` // cleanUpdateLeftovers removes it on the next start
      await fsp.rename(k.dir, old)
      try {
        await fsp.rename(root, k.dir)
      } catch (err) {
        await fsp.rename(old, k.dir)
        throw err
      }
      app.relaunch({ execPath: path.join(k.dir, 'Contents', 'MacOS', exe), args: process.argv.slice(1) })
      app.exit(0)
    } else if (k.kind === 'tar') {
      // Linux lets a running program's folder be renamed: swap the folders, then start the new one in the same place
      const old = `${k.dir}.old-${Date.now()}`
      await fsp.rename(k.dir, old)
      try {
        await fsp.rename(root, k.dir)
      } catch (err) {
        await fsp.rename(old, k.dir)
        throw err
      }
      // name the exe: a bare relaunch() resolves /proc/self/exe, which followed the rename to the old folder
      app.relaunch({ execPath: path.join(k.dir, exe), args: process.argv.slice(1) })
      app.exit(0)
    } else {
      // Windows keeps the running exe locked: a script waits for us to exit, mirrors the new files in and starts it
      const log = path.join(stage, 'update.log')
      const script = path.join(stage, 'update.ps1')
      await fsp.writeFile(
        script,
        [
          `$ErrorActionPreference = 'Continue'`,
          `Start-Transcript -LiteralPath ${psq(log)} | Out-Null`,
          `Wait-Process -Id ${process.pid} -ErrorAction SilentlyContinue`,
          `Start-Sleep -Milliseconds 800`,
          `robocopy ${psq(root)} ${psq(k.dir)} /MIR /R:20 /W:1 /NFL /NDL /NP`,
          `$code = $LASTEXITCODE`,
          `Start-Process -FilePath ${psq(path.join(k.dir, exe))}`,
          `Stop-Transcript | Out-Null`,
          `if ($code -lt 8) { Remove-Item -LiteralPath ${psq(root)} -Recurse -Force -ErrorAction SilentlyContinue }`,
          ''
        ].join('\r\n'),
        'utf8'
      )
      spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', script], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      }).unref()
      app.quit()
    }
  } catch (err) {
    await rmTree(stage).catch(() => undefined)
    throw err
  }
}

/** A PowerShell single-quoted literal. */
function psq(s: string) {
  return `'${s.replace(/'/g, "''")}'`
}

async function sourceUpdate(win: BrowserWindow | null, dir: string, latest: string) {
  const dirty = (await run('git', ['status', '--porcelain', '--untracked-files=no'], dir)).trim()
  if (dirty) {
    await show(win, {
      type: 'info',
      message: `Booklet Builder ${latest} is available.`,
      detail: 'This source folder has uncommitted changes, so it won’t pull by itself. Commit or stash them, then check again (or pull by hand).'
    })
    return
  }
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
  // bin/booklet adds the user-space Node; do the same in case the app was started another way
  const nodeBin = path.join(app.getPath('home'), '.local', 'opt', 'node', 'bin')
  const env = existsSync(nodeBin) ? { PATH: `${nodeBin}${path.delimiter}${process.env.PATH ?? ''}` } : undefined
  const before = await run('git', ['rev-parse', 'HEAD'], dir)
  await run('git', ['pull', '--ff-only'], dir)
  const changed = await run('git', ['diff', '--name-only', before.trim(), 'HEAD'], dir)
  if (/(^|\n)package(-lock)?\.json(\n|$)/.test(changed)) await run(npm, ['install'], dir, env)
  await run(npm, ['run', 'build'], dir, env)
  const go = await show(win, {
    type: 'info',
    message: `Booklet Builder ${latest} is built.`,
    detail: 'Restart now to use it. Your booklet is already saved.',
    buttons: ['Restart Now', 'Later'],
    defaultId: 0,
    cancelId: 1
  })
  if (go.response === 0) {
    app.relaunch()
    app.exit(0)
  }
}

async function otherUpdate(win: BrowserWindow | null, quiet: boolean) {
  const res = await net.fetch(`https://api.github.com/repos/${OWNER}/${REPO}/releases/latest`, { headers: { Accept: 'application/vnd.github+json' } })
  if (res.status === 404) {
    if (!quiet) await show(win, { type: 'info', message: 'No releases published yet.' })
    return
  }
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`)
  const rel = (await res.json()) as Release
  const latest = rel.tag_name.replace(/^v/, '')
  if (cmp(latest, current()) <= 0) {
    if (!quiet) await show(win, { type: 'info', message: 'Booklet Builder is up to date.', detail: `Version ${current()}` })
    return
  }
  if (quiet && skipped.has(latest)) return

  const k = installKind(latest)
  if (k.kind !== 'none' && k.kind !== 'source' && !rel.assets.some((a) => a.name === k.asset)) {
    Object.assign(k, { kind: 'none', why: `The ${latest} release has no ${k.asset}. Download it from GitHub.` })
  }
  const can = k.kind !== 'none'
  const ask = await show(win, {
    type: 'info',
    message: `Booklet Builder ${latest} is available.`,
    detail: `You have ${current()}. ${
      k.kind === 'none'
        ? k.why
        : k.kind === 'source'
          ? 'Pull it with git and rebuild now? This takes a minute.'
          : 'Download and install it now? You can keep working while it downloads.'
    }`,
    buttons: can ? ['Update', 'Release Notes', 'Later'] : ['Open Download Page', 'Later'],
    defaultId: 0,
    cancelId: can ? 2 : 1
  })
  if (!can) {
    if (ask.response === 0) void shell.openExternal(rel.html_url || RELEASES)
    else skipped.add(latest)
    return
  }
  if (ask.response === 1) void shell.openExternal(rel.html_url || `https://github.com/${OWNER}/${REPO}/releases/tag/v${latest}`)
  if (ask.response !== 0) return void skipped.add(latest)

  if (k.kind === 'source') await sourceUpdate(win, k.dir, latest)
  else await archiveUpdate(win, k as Extract<Kind, { kind: 'tar' | 'zip' | 'mac' }>, rel, latest)
}
