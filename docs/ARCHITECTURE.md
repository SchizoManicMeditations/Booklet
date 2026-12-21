# Architecture (v0)

## Stack
- **Electron 45** (Chromium + Node). Linux first; the same code builds on Windows.
- **electron-vite**: three bundles. `src/main` (Node), `src/preload` (bridge), `src/renderer` (React).
- **React 19 + zustand** for UI state, **three.js + @react-three/fiber + drei** for 3D.
- **ag-psd** reads and writes PSDs inside a Web Worker using `OffscreenCanvas`.
- **chokidar** watches `faces/` for saves from the editor.

## Project folder
```
MyBooklet/
  booklet.json            ← the document (pretty JSON, git-friendly)
  faces/<slug>-<id>-front.psd
  faces/<slug>-<id>-front.png   ← optional sidecar export, used if newer than the PSD
  .booklet/previews/<leafId>-<side>.png   ← composite preview cache (≤ 2400px)
  .booklet/previews/<leafId>-<side>.json  ← PSD info (size, layers, composite source, finishes, warnings)
  .booklet/previews/<key>--<channel>.png  ← masks from tagged layers: cut, foil, spotuv, emboss, white, diecut
  moodboard/<slug>-<id>-<hash>.<ext>      ← moodboard images (copied in on import)
  moodboard/CONTEXT.md                    ← generated digest of the moodboard for agents / readers
  .booklet/mood/<id>-<hash>.jpg           ← moodboard thumbnails (≤ 1024 px), rebuilt on open if missing
  .versions/objects/ab/<sha256>           ← file contents of every saved version (content-addressed)
  .versions/commits/<id>.json             ← a version: parents, variation, author, message, time, tree {path: hash}
  .versions/refs.json                     ← variations (head, author, base), the current one, heads already shared
  .versions/index.json                    ← hash cache by path + size + mtime
  .versions/previews/<sha256>.png         ← previews of PSDs from the history (Compare)
```
Per-user settings (editor command, recent projects) live in Electron `userData/settings.json`,
not in the project, so collaborators don't overwrite each other's settings.

## Data model (`src/shared/types.ts`)
```
Project
 ├─ materials[]      physical (gsm, thickness, colour, roughness, metalness, opacity, clearcoat)
 │                   + print (dpi, bleed, safe, white ink, profile, notes)
 ├─ binding          rings: positions (mm from spine centre), inner Ø, wire Ø, hole Ø, hole edge distance
 └─ leaves[]         ordered front → back of the booklet
     ├─ width/height (of the base panel), offsetY, materialId, punched
     ├─ extraPanels[] foldout panels chained off the fore edge: { widthMm, fold: 'front' | 'back' }
     ├─ cutouts[]     circles; shapes[] SVG windows (contours in mm around their centre); outline (SVG die line)
     ├─ tabs[]        { edge, atMm, lengthMm, depthMm, radiusMm }: the edge is cut back except at the tab
     ├─ pockets[]     { side, x/y centre, w/h, open, glueMm, notchMm, materialId, contents[], face }
     └─ faces.front / faces.back  { status, psd, source, notes[] }
```
- A **face** covers the full unfolded width of a leaf (all panels). That's the sheet you print.
- **Back faces are stored as the viewer sees them**: the binding edge is on the right and holes are mirrored.
- Positions on a leaf (cut-outs, shapes, discs, pockets) use x from the binding edge (unfolded) and y from the
  spine centre, so the same numbers line up through leaves of any size.
- `leafOutline()` (model/geometry.ts) is the one outline everything uses: the SVG outline, else the rectangle cut back
  around the tabs. 3D clips it per panel; 2D, PSD templates and checks use it as is.
- Discs and pockets have their own face records (`faceOf(id, 'front')`) and PSDs, keyed like leaf faces.
- Ring positions are measured from the spine centre (0 = middle, + = down). A leaf with
  `offsetY = 0` is centred on the spine.

## PSD pipeline (`src/renderer/src/psd/`)
1. **Template**: px = (unfolded width + 2·bleed) × (height + 2·bleed) at the material's dpi.
   - Layers, bottom → top: `_PAPER` (paper colour), `ART` group → `Artwork`, then a `_GUIDES` group with
     `_trim`, `_safe`, `_folds`, `_holes`.
   - Photoshop guides are also written for trim, safe and folds.
2. **Read** (worker): the image source is picked per face (`source`):
   - `png`: the sidecar `<face>.png` (use this if the editor can't embed a composite and you use adjustment layers)
   - `layers`: composite the layers ourselves. Visibility, opacity, blend modes (mapped to canvas
     `globalCompositeOperation`), groups, layer masks and clipping are supported (approximately).
     **Layers and groups whose names start with `_` are skipped**, so guides never show in previews.
   - `composite`: the PSD's embedded flattened image
   - `auto` (default): the sidecar PNG if it's newer, else layers if none are adjustment layers,
     else the embedded composite if it isn't blank, else layers anyway (with a warning).
3. The worker returns a preview PNG (long side ≤ 2400px) and an info record. Main writes them to `.booklet/previews`.
   The renderer bumps a revision number, and `bkt://` URLs plus 3D textures reload.

## 3D (`src/renderer/src/three/`)
- Units are mm. The spine axis runs along Y and the rings are tori in the XZ plane.
- **Ring track** (`ringTrack.ts`): a leaf is a rigid plate whose hole centre always lies on the ring's wire
  circle. A pose is two angles: β, where the hole sits on the circle, and θ, the leaf's direction. At rest,
  the holes of each stack are placed by stack height on that side of the ring. They start just low enough
  that the binding strips stay on their own side of the spine centre, so the left and right stacks never
  overlap. Each leaf droops from its hole onto the table or onto the leaves beneath it. Turning interpolates
  (β, θ) from the right-stack pose to the left-stack pose: the hole goes over the top of the ring and the
  leaf stands upright at t = 0.5. Holes keep their order along the arc, so leaves can't pass through each
  other. Rest poses depend only on the leaves below, so they are computed once per project, not per spread.
- **Foldouts**: each extra panel is a child group hinged at the previous panel's edge. The hinge axis sits
  one thickness off the surface, so a panel folded 180° lies on top of its neighbour without z-fighting.
- Leaf panels are `ShapeGeometry` with real circular holes. Front and back are separate meshes; UVs map
  into the trimmed region of the face preview (mirrored for the back).
- Textures are baked per face: paper colour (alpha = material opacity) under the preview image, white ink (`#white`) between.
- `surface.ts`: one bump map per face (tiled fibre / crinkle noise at real mm scale + `#emboss` + `#diecut` grooves),
  a roughness / metalness map for `#foil` / `#spotuv` and a clearcoat map; the radial anisotropy map for discs.
- Pockets render in the panel they sit on, as an outer and inner sheet with the contents between.
- Exploded view and x-ray are view state (`store.explode`, `store.xray`); the exploded pose blends from the ring pose.
- Lighting: presets in `lights.ts` (environment intensity, hemisphere, key light, an extra spot / rim / under light,
  ground kind, exposure). `RoomEnvironment` is procedural and offline.

## 2D viewport (`src/renderer/src/ui/Canvas2D.tsx`)
- World space is mm; `.world` is CSS-transformed by the view (x, y, px-per-mm) and exposes `--inv` so
  handles and lines keep a constant screen size.
- Layouts (`model/layout2d.ts`): spreads and leaves flow automatically; **free** reads `project.board.positions`,
  one anchor per face = binding-edge x + ring-axis y, so size changes never move the binding edge.
- While resizing, the layout is frozen (`reflowFrozen`) so auto layouts don't reshuffle under the pointer.
- Gestures run on window listeners with a `drag-*` merge key (one undo step); Esc restores the snapshot.
- View preferences (overlays, tool, units, snap, screen PPI) live in `store/view.ts` → localStorage, not the
  project. The pointer position is a separate tiny store (`useCursor`) read only by rulers and the status bar.
- Guides are stored on the face (`Face.guides`, mm from the trim corner) and added to the template's
  Photoshop guides.

## Undo
The document is small JSON, so history is a stack of snapshots (max 200). Continuous edits
(number-field scrubs, colour drags) are merged into one step by passing a `mergeKey`.

## IPC surface (`src/preload/index.ts`)
`project.new/open/save/recent`, `fs.readFaceFile/writeFaceFile/exists/stat`, `preview.write/list`,
`editor.open/reveal`, `settings.get/set`, `dialog.confirm`, `mcp.status/setEnabled/register/onCall`, and the event `onFaceFileChanged`.

## Commands and MCP
- `src/renderer/src/store/registry.ts` is the single list of user-level commands: name (snake_case), title, group,
  description, JSON-schema params, `run(args)`. Leaves are referenced by id, 1-based position or exact name; omitted
  leaf / side means the current selection. Commands call into `store/commands.ts`, so undo, autosave and
  the UI behave exactly as for a click.
- `ui/menus.ts` builds the top-bar menus from these commands (`run(name, args)`; errors become toasts).
- `src/main/mcp.ts` is a small stateless MCP server (Streamable HTTP, JSON responses; `initialize`, `tools/list`,
  `tools/call`, `ping`). The renderer publishes its tool specs over IPC (`mcp:tools`); calls are forwarded with
  `mcp:call` and answered with `mcp:reply`. `screenshot` runs in main (`capturePage`).
- `batch` runs steps in order and collapses the history to one undo entry.
- Settings `mcpEnabled` / `mcpPort` live in the per-user settings file; the Preferences modal edits them.

## Moodboard (`store/moodboard.ts`, `ui/MoodBoard.tsx`, `ui/MoodInspector.tsx`)
- `Project.moodboard.items[]`: images and notes with board position, title, tags, `links` (leafId + optional side),
  `entries` (takeaways with `detail` + `status`, comments) and `context` (description + `forHash`).
- Import (drop, paste, dialog, or `mood:fetch` in main for paths / URLs): bytes are hashed (SHA-256, 16 hex),
  decoded with `createImageBitmap`, thumbnailed to JPEG and reduced to a 6-colour palette in the renderer.
- `context.forHash !== item.hash` means the image was replaced after it was described: *stale*, `needsLook = true`.
- Edits made while an MCP call runs are attributed to the agent (`asAgent`), so the UI can show ◆ agent.
- After each autosave the digest `moodboard/CONTEXT.md` is rewritten if the moodboard part changed.
- `bkt://file/<dir>/<rel>` serves only `moodboard/*` and `.booklet/mood/*` images of open projects.
- Browser inbox (`integrations/pinterest-to-booklet`): the native-messaging bridge writes `<image>` then `<id>.json`
  into `userData/inbox/`. Main watches it (chokidar) and pings the renderer (`mood-inbox`). `drainInbox()` claims each
  entry (`mood:inbox-read` renames the `.json` to `.<id>.claimed-<pid>.json`, so only one window takes it), skips
  duplicate hashes and imports with `source` (url, page, site, alt). `mood:inbox-done` removes the entry and writes
  `.<id>.result.json`, which the bridge reports back to the button. `userData/inbox/.app.json` (pid, exe, open project)
  tells the bridge whether the app is running and where images go. The renderer sets it with `mood:target`.

## Live sessions (`src/main/collab.ts`, `store/collab.ts`, `ui/TeamPanel.tsx`, `shared/patch.ts`)
- Star topology, no server: the host's app orders every edit. Guests connect through Hyperswarm (topic = sha256 of the
  code; hole-punched, Noise-encrypted) or plain TCP to `ip:port` (`DIRECT_PORT` 47800). One JSON message per line.
  Handshake: challenge (nonce) → hello (HMAC of the code over the nonce, protocol version, the guest's booklet
  `createdAt` or null) → welcome (booklet, peers, presence, the host's file manifest).
- booklet.json: the renderer diffs every change of `project` (`shared/patch.ts`: arrays of objects with unique `id`s are
  keyed by id; others are replaced whole) and sends the ops with a counter. Host main applies them to its copy, then
  sends them to everyone, back to the author too as the ack. Each renderer keeps `confirmed` + `pending`; others' ops
  give confirmed + theirs + pending, and are applied to the undo stacks as well, so undo only reverts your own edits.
  Ops whose target is gone are skipped; `ord` keeps elements it didn't know about next to their old neighbour.
- Files (`faces/**`, `moodboard/**` except CONTEXT.md) are watched while in a session: saves are announced with their
  sha256, never pushed. A pull asks the host, which sends its copy (or a matching object from `.versions`) or forwards to
  whoever announced that hash. Chunks are 256 KB base64. The whole file is hash-checked, the old copy goes to
  `.booklet/replaced/<stamp>/`, and the write is remembered so the watcher doesn't announce it back.
- Presence (selection, view, moodboard selection) is relayed by the host and never stored.
- Guests reconnect by themselves (DHT lookups every 4 s / TCP retry every 3 s). The host re-welcomes them, and they
  re-send pending ops (all ops are idempotent).

## Versions (`src/main/versions.ts`, `store/versions.ts`, `ui/VersionsPanel.tsx`)
- Tracked: `booklet.json`, `faces/**`, `moodboard/**`. Caches (`.booklet/`) are rebuilt, never versioned.
- A version stores a tree of content hashes; saving hashes the folder (cached by size + mtime) and stores new contents.
- Variations are named heads. Switching writes only files whose hash differs and removes tracked files not in the target.
  Every history operation runs one at a time per booklet in main (`locked`), so a status scan can't interleave with a switch.
- Packs: `BKPACK1\n`, u32 header length, JSON header (root version, variations, versions, object list), then the raw
  objects. A non-full pack stops at versions already exchanged (`refs.shared`) and at the variation it started from;
  import checks every object's sha256 and that the pack's oldest versions build on versions it has.
- The renderer never edits history directly: it saves booklet.json, calls main, and reopens the booklet when files
  were swapped. Compare reads other versions' booklet.json and renders their PSDs through the same worker.
