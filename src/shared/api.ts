import type { AppSettings, BranchInfo, CollabEvent, CollabPresence, CollabStatus, CollabWelcome, CraftRender, CraftStatus, CommitInfo, FileStat, McpStatus, MoodInboxEntry, PackSummary, Project, ProjectOpenResult, PsdInfo, ToolResult, ToolSpec, VersionStatus } from './types'

/** The API exposed on window.api by the preload script. */
export interface BookletApi {
  platform: string
  project: {
    /** parentDir skips the folder dialog (used by scripts / MCP). */
    create(name: string, parentDir?: string): Promise<ProjectOpenResult | null>
    open(dir?: string): Promise<ProjectOpenResult | null>
    save(dir: string, project: Project): Promise<void>
    watch(dir: string): Promise<void>
  }
  fs: {
    /** Move a face file saved outside the booklet into faces/rel (the copy there is kept in .booklet/replaced/). */
    adoptFace(dir: string, abs: string, rel: string): Promise<void>
    read(dir: string, rel: string): Promise<ArrayBuffer>
    write(dir: string, rel: string, data: ArrayBuffer): Promise<void>
    stat(dir: string, rels: string[]): Promise<FileStat[]>
  }
  preview: {
    write(dir: string, key: string, png: ArrayBuffer, info: PsdInfo, masks?: Record<string, ArrayBuffer> | null): Promise<void>
  }
  /** VectorCraft / DesignCraft face files, through their command-line tools (main/crafts.ts). */
  craft: {
    status(): Promise<CraftStatus>
    /** Render artboard / page `page` (0-based) of a vector file or layout document. */
    render(dir: string, rel: string, page: number): Promise<CraftRender>
    /** Write a VectorCraft file (by rel's extension) from SVG markup. */
    createVector(dir: string, rel: string, svg: string): Promise<void>
    /** Write a DesignCraft document with one page per spec, guides on a non-printing layer. */
    createLayout(
      dir: string,
      rel: string,
      pages: { wMm: number; hMm: number; guides?: ArrayBuffer; folds?: number[] }[],
      bleedMm: number,
      safeMm: number,
      title: string
    ): Promise<void>
    /** Place face art (project-relative) linked on pages of a layout document, then save it. */
    placeArt(dir: string, rel: string, items: { page: number; rel: string; bleedMm: number }[]): Promise<{ placed: number; skipped: number; warnings: string[] }>
    /** Bring a face file into faces/ (dialog when src is empty; InDesign files become .designcraft). null = cancelled. */
    importFile(dir: string, src?: string, kind?: 'any' | 'layout'): Promise<{ rel: string; warnings: string[] } | null>
  }
  editor: {
    open(dir: string, rel: string): Promise<string | null>
    reveal(dir: string, rel: string): Promise<void>
  }
  settings: {
    get(): Promise<AppSettings>
    set(patch: Partial<AppSettings>): Promise<AppSettings>
  }
  /** Version history in <booklet>/.versions (main/versions.ts). */
  versions: {
    status(dir: string): Promise<VersionStatus>
    /** Versions reachable from these variations (default all), newest first. */
    log(dir: string, names?: string[]): Promise<CommitInfo[]>
    /** Save a version of the folder on the current variation; null when nothing changed. */
    save(dir: string, message: string, allowEmpty?: boolean): Promise<CommitInfo | null>
    /** Start a variation (at the current version, or at `from`) and switch to it. */
    branch(dir: string, name: string, from?: string, note?: string): Promise<BranchInfo>
    switchTo(dir: string, name: string): Promise<void>
    /** Put an old version's files back (as unsaved changes on the current variation). */
    restore(dir: string, id: string): Promise<void>
    discard(dir: string): Promise<void>
    meta(dir: string, name: string, patch: { note?: string; rename?: string }): Promise<void>
    remove(dir: string, name: string): Promise<void>
    /** path → content hash of a version. */
    tree(dir: string, id: string): Promise<Record<string, string>>
    blob(dir: string, hash: string): Promise<ArrayBuffer>
    /** Write a pack (dialog when out is omitted). full = the whole history, to start a teammate. */
    exportPack(dir: string, names: string[], full: boolean, out?: string): Promise<PackSummary | null>
    peek(file?: string): Promise<{ file: string; project: string; by: string; at: number; full: boolean; variations: string[]; versions: number; files: number } | null>
    importPack(dir: string, file?: string): Promise<{ variations: { name: string; as: string; status: string }[]; versions: number; files: number } | null>
    /** Make a new booklet folder from a full pack and open it. */
    openPack(file?: string, parentDir?: string): Promise<ProjectOpenResult | null>
  }
  /** Look for a newer GitHub release; main shows the dialogs and installs it. */
  checkForUpdates(): Promise<void>
  dialog: {
    confirm(message: string, detail?: string, ok?: string): Promise<boolean>
    /** Read an SVG: no src = file dialog; src absolute, or relative to dir. null when cancelled. */
    readSvg(src?: string, dir?: string): Promise<{ name: string; text: string } | null>
  }
  mood: {
    /** Open-file dialog for images; returns absolute paths. */
    pick(): Promise<string[]>
    /** Read an image from an absolute path or http(s) URL. */
    fetch(src: string): Promise<{ name: string; data: ArrayBuffer }>
    /** Images waiting in the browser inbox (sent from the Pinterest extension). */
    inbox(): Promise<MoodInboxEntry[]>
    /** Read one inbox image. */
    inboxRead(id: string): Promise<{ name: string; data: ArrayBuffer }>
    /** Remove an entry from the inbox (after import, or to discard it). The result goes back to the bridge. */
    inboxDone(id: string, result?: { status: 'added' | 'duplicate' | 'failed'; message: string }): Promise<void>
    /** The open project changed; main tells the browser bridge where images will land. */
    setTarget(dir: string | null, name?: string): void
    /** New images arrived in the inbox. */
    onInbox(cb: () => void): () => void
  }
  mcp: {
    status(): Promise<McpStatus>
    setEnabled(on: boolean, port?: number): Promise<McpStatus>
    /** Publish the renderer's command list (sent again whenever it changes). */
    register(tools: ToolSpec[]): void
    /** Handle tool calls coming from the MCP server. */
    onCall(cb: (name: string, args: Record<string, unknown>) => Promise<ToolResult>): () => void
  }
  /** Live session (main/collab.ts). */
  collab: {
    status(): Promise<CollabStatus>
    /** Start a session for the open booklet; direct = also listen on a port for same-network / Tailscale joins. */
    host(dir: string, project: Project, opts?: { direct?: boolean; port?: number }): Promise<CollabStatus>
    /** Join by code (found through the DHT), or at address "ip[:port]". bookletId = createdAt of the open booklet. */
    join(code: string, opts?: { address?: string; bookletId?: number | null }): Promise<CollabWelcome>
    /** Make a booklet folder for the host's booklet (dialog unless parentDir). null = cancelled. */
    place(project: Project, parentDir?: string): Promise<ProjectOpenResult | null>
    /** The session's booklet is open in this folder: watch it, list files that differ from the host's. */
    attach(dir: string): Promise<void>
    op(cseq: number, ops: import('./patch').Op[]): void
    presence(p: CollabPresence): void
    /** Fetch a file someone announced (hash null = they deleted it). See PullMode. */
    pull(rel: string, hash: string | null, size?: number, mode?: import('./types').PullMode): Promise<import('./types').PullResult>
    leave(): Promise<void>
    onEvent(cb: (e: CollabEvent) => void): () => void
  }
  onFaceFileChanged(cb: (rel: string) => void): () => void
  /** A face file was saved outside the booklet (Desktop, Documents, …) under the name of one in faces/. */
  onFaceSavedElsewhere(cb: (abs: string, rel: string) => void): () => void
  /** A .bkpack was double-clicked (or passed on the command line). */
  onOpenPack(cb: (file: string) => void): () => void
  onMenu(cb: (cmd: string) => void): () => void
}
