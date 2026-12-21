# Booklet Builder — Plan

A small desktop tool for designing **physical** booklets and CD packages: mixed page sizes, mixed
materials, ring binding, foldouts, pockets. You lay out the object, assign materials, take notes,
open each face as a PSD in Photocraft/Photoshop, and see the result assembled in a flippable 3D model,
so that most design iteration happens without printing.

Built for one project (a 2×CD release in a ring-bound booklet) and a few friends. Not a product.
It should be fast and clear, and it should open up new design possibilities.

---

## Principles

1. **Physical first.** Everything is in millimetres. A leaf is a piece of real material with a
   thickness, a grain and a cost. The 2D view and the 3D view are both projections of that one model.
2. **Panels + hinges.** A leaf is a strip of panels joined by folds. The leaf hangs on the rings.
   Pockets and discs (v1) use the same idea, so the 3D model needs only one mechanism.
3. **The PSD editor makes the pixels.** We never paint. We generate exact-size templates, watch
   them, and show whatever comes back.
4. **Midtone, monochrome UI.** The interface is light grey and neutral so it doesn't bias colour
   judgement. Status uses glyphs, not colours. The layout is dense like Blender or Ableton, and a
   right-click menu works everywhere.
5. **Plain files.** A project is a folder: `booklet.json` + `faces/*.psd` + a `.booklet/` cache.
   It's easy to sync with Syncthing or git, and easy to script.

---

## Decisions already made

| Topic | Decision |
|---|---|
| Binding | Standard metal rings (count, positions, inner Ø, hole Ø, edge distance) |
| CDs | 2 discs, each in a **pocket page** inside the booklet (v1) |
| PSD composite | Unknown whether Photocraft embeds one, so **we composite layers ourselves** with fallbacks (see ARCHITECTURE.md) |
| Platform | Linux first (Electron, from npm). Windows builds from the same code |
| UI | Light grey midtone window, sleek, monochrome, Blender/Ableton-style panels |
| Fun extras | Deferred (listening mode, generators, wear, etc.) |

---

## Roadmap

### v0 — the core loop (this build)
- [x] Project folder: new / open / autosave `booklet.json`, recent projects
- [x] Data model: project → materials, binding, leaves → panels (foldouts) → faces (front/back), notes
- [x] Material library with presets (cardstock, text, vellum, sticker, kraft, PVC, aluminium) + editor,
      including physical (gsm, thickness) and print settings (dpi, bleed, white ink, profile)
- [x] Ring binding presets + custom positions, with holes drawn on every punched leaf
- [x] 2D workspace: pan/zoom canvas, real-size artboards with bleed/trim/safe/fold/hole overlays;
      layouts **Leaves** (front | back per row) and **Spreads** (reading order)
- [x] Outliner (reorder by drag), Properties inspector (Leaf / Face / Material / Binding / Project tabs)
- [x] Right-click menus on artboards, empty canvas, outliner rows, 3D leaves
- [x] Status per face (idea ○ / sketch ◔ / wip ◑ / final ● / approved ✓) and notes pinned to points
- [x] PSD template generation (exact px at the material's dpi, bleed, guides, ART group)
- [x] File watcher → composite → preview cache → live update of the 2D and 3D views
- [x] "Open in editor" (configurable command, falls back to the system default)
- [x] 3D view: leaves on rings, click / arrow keys to flip, foldouts with an unfold control,
      basic PBR per material (translucent vellum, gloss sticker, metal), soft shadows, offline env light
- [x] Undo / redo (snapshot history, slider drags merged into one step)
- [x] Checks: holes outside a leaf, foldout clearance, ring capacity, art missing
- [x] Split view (2D + 3D), keyboard shortcuts

### v0.1 — viewport tools (done)
- [x] Overlays popover (Blender-style) + View menu: artwork, bleed, trim, safe, holes, ring zone, folds,
      spine, labels, notes, guides, grid, rulers; master switch (Ctrl H); Proof / Marks / All presets
- [x] Rulers (Ctrl R): zero at the selected page's trim corner, mm / cm / in / px-at-dpi
- [x] Guides per face: drag from a ruler, drag to move, drag off to delete, snap to trim / centre / safe /
      bleed / folds / holes, mirror to other side, copy to every page; written into new PSD templates
- [x] Tools: Select (V), Hand (H, or hold Space), Measure (M), Note (T)
- [x] Drag pages: Spreads / Leaves = reorder; new Free layout = place anywhere with edge snapping
- [x] Resize from edges (binding edge stays on the rings), drag folds to rebalance panels;
      snaps to other leaves' sizes, presets and "max that folds in"; Shift fine, Ctrl no snap, Esc cancels
- [x] Grid / one row / one column flow for the auto layouts; Tidy ▾ for Free
- [x] Real-size zoom from a Screen PPI setting, cursor position readout in the status bar

### v0.2 — menus + MCP (done)
- [x] Command registry (`store/registry.ts`): 60 named commands with descriptions and JSON-schema parameters.
      The top-bar menus and the MCP server both run them
- [x] Top bar: **File / Edit / Add / Leaf / Face / View**, all filled in (hover to switch between open menus)
- [x] In-app MCP server (Streamable HTTP on `127.0.0.1:3917/mcp`, Host/Origin checked, off by default):
      queries (`get_booklet`, `list_faces`, `validate`, `get_render`, `screenshot`…), edits (`add_leaf`, `set_leaf`,
      `add_fold`, `set_material`, `set_binding`, `add_note`, `set_status`…), PSD round trip, view control,
      `undo`/`redo`, and `batch` (many edits = one undo step)
- [x] **File → Preferences…** (Ctrl ,): editor command, your name, MCP on/off + port, copyable `claude mcp add` line
- [x] **File → Commands & MCP Tools…**: searchable list of every command

### v0.3 — moodboard (done)
- [x] **Board** view (4): free canvas of reference images + notes. Drop files or image URLs, paste (Ctrl V), **+ Images**,
      double-click / T for a note; drag, resize, Shift-drag to select, Space / double-click for full size
- [x] Images are copied into `moodboard/` (hash, 1024 px thumbnail, 6-colour palette extracted on import)
- [x] Link items to a leaf or one face; pages list their references (and open takeaways) in the inspector
- [x] Per item: **context** (what the image shows, by user or agent, tied to the image hash → *stale* when replaced),
      **takeaways** (short point + expandable detail, status open / applied / dropped), comments, tags
- [x] Agent-efficient: `get_moodboard` / `get_page_moodboard` return everything as text with a `needsLook` flag;
      `view_mood_image` only when needed, then `set_mood_context`; agent writes are marked ◆ agent.
      Digest written to `moodboard/CONTEXT.md` on every save
- Later: board frames / sections, a moodboard badge on 2D page labels, drag a board image onto a page to link it

### v0.4 — cut-outs + agent efficiency (done)
- [x] **Cut-outs** per leaf (drilled holes / die-cut windows): x from the binding edge, y from the spine centre, so one
      position lines up through leaves of any size. Shown in 2D (dashed), cut into the 3D panels, drawn in PSD templates
      (`_holes`), checked (off the leaf, touching a ring hole, across a fold). Inspector → Cut-outs, right-click → Add Cut-out
      Here, MCP `add_cutout` (one leaf or a run, per-leaf diameters), `set_cutout`, `delete_cutout`
- [x] `batch` takes `quiet: true` to return only the step count (big batches no longer echo every result)

### v0.5 — discs, masks, translucency (done)
- [x] **Discs (CDs)**: `project.discs`, each with zones (hole, clear hub, print ring, Ø), metal finish, white base,
      a holder leaf + side + position, and its own label PSD (template draws the print ring / hub / hole).
      2D: a Discs row under the pages, outlines on the holder leaf. 3D: label, metal, clear hub, iridescent data side,
      rides on its leaf when turned, double-click to slide it out. Inspector (Disc), Outliner, Add → Disc, right-click
      menu, checks (zones in order, hangs off the leaf, covers a ring hole, label PSD size).
      MCP `add_disc`, `set_disc`, `delete_disc`, `disc_psd`, `slide_disc`
- [x] **`#cut` masks**: any layer or group with `#cut` in its name (hidden or not) is cut through the leaf in 3D (any
      shape, both faces), shown tinted in 2D, and never printed in the preview
- [x] **Translucent stock**: the near face carries the material's full opacity (it was about half), the far side's
      print shows through mirrored, blurred and paled by the new per-material **Frost** (0 clear … 1 vellum)
- [x] MCP: required parameters are enforced and misspelt parameters are errors; `camera_3d` aims the 3D camera

### v1 — the real object (done)
- [x] **Pocket pages**: a second sheet glued onto a leaf face (`leaf.pockets`): own material (default clear PVC) and its own
      printable PSD, opening edge (fore / top / bottom / spine), glue strip, thumb notch, contents (discs found by their holder,
      plus insert cards with size and thickness). 2D: outline, glue shading and opening on the face, plus a pocket artboard in
      the row under the pages. 3D: the sheet over its contents, discs slide out through the opening. Checks: fits with 1 mm play,
      fits through the opening, glue overlap, covers a ring hole, crosses a fold, opens toward the rings, bulges past 3 mm.
      MCP `add_pocket`, `set_pocket` (`put_disc`), `delete_pocket`, `add_pocket_item`, `set_pocket_item`, `pocket_psd`
- [x] CD/disc objects (hub, clear ring, print area) — v0.5
- [x] Pull a disc out of its pocket in 3D — v0.5 (slide out / in), through the pocket opening since v1
- [x] **Better PBR**: paper fibre and PVC crinkle relief (procedural, tiled at real mm scale), radial CD anisotropy on the
      metal and data side; layer-name **finish channels** `#foil` (metallic, printed in its own colour), `#spotuv` (gloss +
      clearcoat), `#emboss` (raised; debossed on the other side; grey = height), `#white` (white ink under the art; on clear
      stock the art elsewhere stays see-through), `#diecut` (kiss-cut grooves, also shown in 2D). Saved as
      `.booklet/previews/<key>--<channel>.png`; Face → PSD info lists them
- [x] Vellum show-through, CD iridescence — v0.5
- [x] **Die-cut shapes from SVG**: windows (`add_svg_cut`, any closed shapes, placed like cut-outs, scale / rotate) and the
      whole leaf outline (`set_outline`, resize or stretch). Units from the SVG; inner islands are not cut (they'd fall out).
      Drawn in 2D, cut in 3D, written into the PSD template's `_holes` as die lines, checked against rings / folds / edges.
      `#cut` raster masks (v0.5) still work alongside
- [x] **Lighting presets**: neutral, desk lamp, daylight, light table, cutting mat, black studio (3D HUD, View → 3D, MCP `set_3d`)
- [x] **Exploded view** (Shift E) and **x-ray** (X): leaves in a tower / every sheet see-through with its edges drawn
- [x] Leaf offsets (shorter or taller leaves: Offset Y, Alt-resize) — v0; **index tabs** (`add_tab`, `stagger_tabs`): the edge is
      cut back around the tab so sizes and PSDs stay the same; fore / top / bottom, rounded corners

### v2 — team + output
Decided 2026-12-19: no server for now (no VPS). The team works like a git repository without the hosting: everyone keeps
the history in their booklet folder, explores **variations**, and passes them around as single-file **packs**; you compare
and take the parts you like.

- [x] **Versions**: Save version (Ctrl Shift S) with a message; history in `<booklet>/.versions/` (content-addressed: an
      unchanged PSD is stored once). Restore any version (saved as a new version, nothing is lost), discard unsaved changes
- [x] **Variations** (branches): start one from now or from any old version, switch (unsaved work is saved first),
      rename, delete. Author names on versions and variations (Preferences / Versions → Your name)
- [x] **Packs** (`.bkpack`): *Send variation* = only what's new since the last exchange; *Send whole booklet* = everything,
      for a new teammate (*Open pack…* on the start screen, or double-click the file). Import fast-forwards a variation, or
      keeps both as "name (who)" when both sides changed. Integrity-checked, refuses packs of other booklets
- [x] **Compare**: any two of now / a variation / a version: pages whose art or status differs (side by side, wipe, onion)
      and structural changes; **Take** a page, a leaf, a disc, a material, the binding or the page order, or *Take everything*
- [x] MCP: `version_status`, `list_versions`, `save_version`, `new_variation`, `switch_variation`, `restore_version`,
      `compare_versions`, `take_from`, `send_pack`, `import_pack`, `open_pack`
- [x] **Installers**: `npm run dist` → Linux AppImage + tar.gz, Windows zip (`dist/`). `.bkpack` file association
      (AppImage / installer). Windows installer (NSIS) needs Wine on the build machine; the zip doesn't
- [x] **Live sessions** (v0.4, no server): one person hosts, others join by code (Hyperswarm peer-to-peer) or at a
      direct address (LAN / Tailscale). booklet.json syncs live as path ops keyed by id (notes, moodboard, page order,
      settings); undo stays per person. PSDs and other files are only announced in the Team tab's activity log
      ("X saved faces/…psd") and pulled on request; moodboard images auto-pull. Presence: who is on which page.
      MCP: `session_status`, `start_session`, `join_session`, `leave_session`, `pull_file`
- Live sessions later: host hand-off when the host leaves; per-character merging for long text fields
- Clipboard history and reusable components (master faces, booklet templates)
- MCP: `export_print` once print export exists; MCP resources for booklet.json / previews
- Print export per material: group faces by material, impose onto sheets, crop marks,
      die/fold lines as a separate vector layer, folding-dummy printout
- Weight / thickness / cost-per-unit estimates

### Later (fun extras, parked)
Listening mode (flip pages with the tracks), waveform/spectrogram/pattern generators, pacing strip,
ephemera tray (tags, chains, wristbands), wear slider, paper-scan materials, unboxing recorder.

---

## Open questions
- Does Photocraft save a composite into its PSDs? Use **Face → PSD info** after the first save to find out.
  If not, our layer compositing covers it; adjustment layers need a PNG export alongside the PSD (`<face>.png`).
- Ring spec for the real binder (count, spacing, inner Ø). Set it in **Binding** once you know it.
- Exact paper stocks and their thickness from the printer, to make the capacity checks meaningful.
