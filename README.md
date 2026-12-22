# Booklet Builder

A small desktop tool for designing physical booklets and CD packages. You lay out leaves, materials, metal rings and
foldouts. Each face opens as a PSD in Photocraft or Photoshop, and saves appear live in a 2D layout and a
flippable 3D model.

See [PLAN.md](PLAN.md) for the roadmap and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for how it works.

## Run

```sh
bin/booklet          # build + launch
bin/booklet --dev    # hot-reload dev mode
```
On this machine Node lives in `~/.local/opt/node` (installed without sudo). The script finds it automatically.
On Windows, install Node LTS and run `npm install` then `npm start`.

## The loop
1. **New booklet…** picks a parent folder and creates `<name>/booklet.json` + `faces/`.
2. Build the structure in the **Outliner**: add leaves (`N`, `Shift A`), drag to reorder, and right-click for material,
   size, foldout panels, punched/loose.
3. **Double-click a face** (or press `E`). This creates an exact-size PSD template (bleed, trim, safe, folds, ring holes)
   and opens it in your editor. Set the editor in **Project → Settings** (e.g. `photocraft`); leave it empty for the system default.
4. Paint in the `ART` group and **save**. The preview updates in 2D and 3D within about a second.
5. Flip through it in 3D (`←` `→`, click a page, double-click a foldout). Pin notes with `Ctrl+click` and track status with `S`.

### PSD conventions
- Layers and groups whose names **start with `_`** are ignored in previews. The template's `_PAPER` and `_GUIDES` use this.
- The app composites layers itself (normal and common blend modes, opacity, masks, clipping, groups), so it works even if
  your editor doesn't embed a flattened composite.
- **Adjustment layers** can't be applied that way. Either export a PNG with the same name next to the PSD
  (`faces/x-front.png`; the newest file wins), or set the face's **Source** to *Embedded composite* if your editor saves one.
  **Face → PSD info** shows what a file contains.
- **Tags in layer or group names** (anywhere in the name, hidden layers count too):
  - `#cut`: cut through the sheet (a hole in 3D), never printed.
  - `#foil`: printed in its own colour, rendered metallic. `#spotuv`: gloss varnish, not printed.
  - `#emboss`: raised (grey levels are heights, white = highest), debossed on the other side; not printed.
  - `#white`: white ink under the art; on clear stock, art without white under it stays see-through. Not printed as colour.
  - `#diecut`: kiss-cut lines (stickers); shown as grooves in 3D and as lines in 2D, not printed.

### Illustrator / InDesign (VectorCraft and DesignCraft)
A face's art can also be a vector file or a page of a layout document. The app renders them with the apps' command-line
tools (`vectorcraft-cli`, `designcraft-cli`), found on PATH, as a Flatpak (`ai.storyteller.*`) or in the usual install
folder. Set the commands in **Preferences → VectorCraft & DesignCraft** if they are somewhere else (e.g. on Windows).
- **Vector files, one artboard per face** (like a PSD): right-click a face → **New VectorCraft File & Open** makes an
  exact-size `.vectorcraft` (artboard = bleed box, paper and guides on locked `_PAPER` / `_GUIDES` layers). Illustrator
  `.ai`, `.svg`, `.pdf`, `.eps` work through **Use Art File…**. The PSD conventions above apply: `_` layers are left out,
  and `#cut`, `#foil`, `#spotuv`, `#emboss`, `#white`, `#diecut` layer names work. An artboard drawn at trim size gets
  an empty bleed. **Artboard** picks which artboard of a multi-artboard file a face shows.
- **One layout document for the whole booklet, one page per face**: **File → DesignCraft / InDesign → Lay Out Booklet in
  DesignCraft** makes `faces/<booklet>-layout.designcraft`. It has a page per face, in order (leaves front, back; then
  pockets; then disc labels), each at its own size. The face guides sit on a locked, non-printing `_Booklet guides` layer,
  and folds are ruler guides. It is the **final-draft view**: faces keep their own files, and faces without art stay
  that way (Create PSD & Open), so Photocraft and VectorCraft stay the editors.
- Each face's PSD (or `.ai` / `.pdf` / `.svg`) is **placed, linked, on its page**, on a locked
  `Face art (linked from Booklet)` layer under your own, so the document shows the whole booklet and Photocraft saves
  show up there. DesignCraft can't hide layers inside a placed PSD, so its `_PAPER` fill shows there. **Open Booklet
  Layout in DesignCraft** places the art of faces that got a file since (or use **Place Face PSDs in Layout
  Document…**; save and close the document in DesignCraft first).
- Booklets laid out with an older version linked their blank faces to the document's pages: **Edit Faces in Photocraft /
  VectorCraft Again** gives them back to Photocraft and VectorCraft.
- **Open Layout Document as Booklet…** links an existing `.designcraft`, `.idml` or InDesign `.indd` document's pages
  to the faces, in the same order. It reports pages of a different size. `.indd` is converted to a `.designcraft` copy,
  because DesignCraft can't save `.indd`.
- Files from outside the booklet are copied into `faces/`, so versions and packs carry them.

### Pockets, tabs and die-cuts
- **Leaf → Pocket** (or the Pockets section in the inspector) glues a pocket on a face: material, opening edge, glue strip,
  thumb notch. Put a disc in with **Put Disc Inside**, add insert cards with sizes; the Checks tab tells you whether they fit
  and can come out. The pocket sheet has its own PSD (its artboard sits in the row under the pages).
- **Leaf → Tabs**: index tabs on the fore, top or bottom edge. *Stagger Index Tabs* steps one tab per leaf down the edge.
  The edge is cut back around the tab, so keep art clear of the tab depth there.
- **Leaf → Die-cut**: a window from an SVG (any closed shapes) or the whole leaf outline from an SVG. Sizes come from the SVG's
  units (unitless = 96 px per inch).

### Viewport
- **Overlays ▾** (top right of the 2D view) or the **View** menu toggles every mark; the eye / Ctrl H hides them all.
- **Ctrl R** rulers, drag out of a ruler to make a guide on a page. **Ctrl ;** guides, **Ctrl '** grid, **Ctrl Shift ;** snap.
- **V** select, **H** hand (or hold Space), **M** measure, **T** note.
- Spreads / Leaves can flow as a **grid**, **one row** or **one column** (icons next to the layout switch).
- Drag a page to reorder it (Spreads / Leaves) or place it anywhere like an artboard (**Free** layout). In Free, page order lives in the Outliner and the labels (03F…) follow it; **Tidy ▾** lines everything up again.
- Drag the selected page's edges to resize; drag a fold line to move it. Shift = fine, hold Ctrl = no snap, Esc = cancel.
- 3D HUD: **Lighting ▾** (neutral is the one to judge colour under; light table shows what translucent stock does),
  **Exploded** (Shift E) and **X-ray** (X).
- **Ctrl 1** real size (set Screen PPI in Overlays so 100% matches a ruler held to the screen), **Ctrl 0** fit.

## Moodboard
Press **4** (or **Board** in the top bar). Drop images or image URLs onto the board, paste with Ctrl V, or use **+ Images**.
Double-click the board (or press T) for a text note. Images are copied into `moodboard/` in the project folder.

Select an item and the inspector shows:
- **Pages**: link it to a whole leaf or one face. Linked items appear in that page's inspector under *Moodboard*.
- **Context**: what the image shows (subject, type, colour, texture, technique). Write it once and nobody (person or agent)
  has to look at the image again. If you replace the image, the context is flagged **stale** until you rewrite it or press *Still accurate*.
- **Takeaways**: one line each, with an expandable *detail* (agents fill this in) and a status: ○ open, ✓ applied, – dropped.
- **Comments**, tags, and the extracted palette (click a swatch to copy its hex).

**From Pinterest**: the Firefox extension in [integrations/pinterest-to-booklet](integrations/pinterest-to-booklet/README.md)
adds a **+ Moodboard** button to pins. Images go into the moodboard of the booklet that's open, at full size, with the pin
page kept as their source. Images sent while no booklet is open wait and are added when you open one.

Everything is saved in `booklet.json`, and a readable digest is written to `moodboard/CONTEXT.md` on every save.
Agents use `get_moodboard` / `get_page_moodboard` (text only) and look at an image (`view_mood_image`) only when its
`needsLook` flag is set; whatever they write is marked ◆ agent.

## Versions and the team
Everything is in the **Versions** tab (right panel) and **File → Versions**.
- **Save version** (Ctrl Shift S) whenever a step is worth keeping. A version is the whole booklet: booklet.json, every PSD
  and the moodboard. History lives in `<booklet>/.versions/`; files that didn't change are stored once.
- **Variations** are separate lines of work ("alex: darker part II"). Start one, work, save versions; switch any time.
  Unsaved work is saved as a version before anything replaces files, so switching, restoring and taking never lose work.
- **Share with packs**: one `.bkpack` file, sent any way you like (chat, mail, USB, a shared drive).
  - A new teammate gets **Send whole booklet…**, then uses **Open pack…** on the start screen (or double-clicks the file).
  - After that, **Send “variation”…** only holds what's new since you last exchanged packs (often a few MB).
  - **Import pack…** adds their variations. Nothing in your folder changes until you switch to one or take from it.
- **Compare** (right-click a variation or version → Compare with Now): the pages that differ, side by side, as a wipe or as
  onion skin, plus structural changes. **Take** pulls a page, a leaf, a disc, a material, the binding or the page order
  into what you're working on.
- Put your name in **Versions → Your name** (or Preferences) so versions show who made them.

## Live sessions (Team tab)
Work on one booklet together, live, without a server. **File → Live Session** or the **Team** tab.
- **Host:** open the booklet, *Start session*, send people the code (like `7K2Q-M9XD-…`). People find you by code over
  the internet (peer-to-peer, end-to-end encrypted). With *Also accept direct connections* on, people on the same network
  or on Tailscale can also connect straight to an address the Team tab shows (`ip:47800`).
- **Join:** type the code on the start screen (a booklet folder is made for you), or in the Team tab with your copy of
  the same booklet open (it's saved as a version first, then follows the host). Add the direct address if the code alone
  can't get through (some phone hotspots and strict networks block peer-to-peer).
- **Live:** notes, the moodboard, page order, leaf sizes, materials, binding, statuses: everything in booklet.json.
  Edits to different things merge; the last edit to the same field wins. Undo takes back only your own edits.
- **Files are not pushed.** When someone saves a PSD or other face file, the activity log says
  "Mia saved faces/03-front.psd", with **Pull**. Pull when you want their copy (yours goes to `.booklet/replaced/`).
  Moodboard images pull automatically (switch it off in the Team tab).
- **Nothing of yours is overwritten by a plain Pull.** Every save says which copy it was made from, and each booklet
  folder remembers which copy it last shared (`.booklet/sync.json`). So the log can tell a safe update (they built on
  what you have) from a **conflict**: you both changed the file, they edited an older copy than yours, or you changed it
  while you were away. A conflict has **Take theirs** (yours goes to `.booklet/replaced/`) and **Keep mine** (theirs is
  saved to `.booklet/conflicts/`, and yours goes out to everyone as the newer copy). *Pull all* skips conflicts.
- **Away and back:** files you saved while disconnected (or before joining) are offered to everyone when you reconnect.
  Files saved while you were gone show up to pull, including ones the host hasn't pulled.
- **Save into the booklet's `faces/` folder.** The app only sees saves there. If an editor saves a face to your
  Desktop, Documents, Pictures or Downloads instead (PhotoCraft's Save As can start there), the app offers to move it in.
- **Host on Linux with a firewall** (ufw is on by default on CachyOS and some other distros): teammates stay on
  "connecting" until you open the session port once with `sudo ufw allow 47800` (the Team tab shows the command). The
  port covers both direct and code connections. Windows asks to allow the app the first time you host: allow it.
- Everyone needs the same release: 0.4.3 changed the session protocol (the app says so if versions differ).
- The host ending the session ends it for everyone; everybody keeps the booklet as it was.
- Put your name in the Team tab so people know who did what.

## Installers
`npm run dist` builds `dist/Booklet-Builder-<version>.AppImage`, `.tar.gz` (Linux), `-windows.zip` and
`-mac-arm64.zip` / `-mac-x64.zip` (`npm run dist:mac` for only the Mac ones).
- Linux: AppImages need FUSE (`fuse2`). Without it, run with `APPIMAGE_EXTRACT_AND_RUN=1` or use the tar.gz
  (extract, run `booklet-builder`).
- Windows: unzip anywhere, run `Booklet Builder.exe`. It's unsigned, so SmartScreen asks once (More info → Run anyway).
  A real installer (with the .bkpack association) needs Wine on the build machine: switch `build.win.target` to `nsis`.
- macOS: pick `mac-arm64` for Apple Silicon (M1 and later), `mac-x64` for Intel Macs. Unzip, drag
  **Booklet Builder.app** into Applications, then run this once in Terminal (the build is made on Linux, so it has no
  Apple signature and macOS would call it "damaged"):
  ```
  xattr -cr "/Applications/Booklet Builder.app" && codesign --force --deep --sign - "/Applications/Booklet Builder.app"
  ```
  Updates install themselves from then on (the updater re-signs each new version the same way), as long as the app is
  in a folder you can write to. VectorCraft / DesignCraft are found in /Applications.

## Menus and MCP
Every menu entry in **File / Edit / Add / Leaf / Face / View** runs a named command (see **File → Commands & MCP Tools…**).
The same commands are available to agents through a local MCP server:

1. **File → Preferences…** (Ctrl ,) → *MCP server* → tick **Enabled**. The port defaults to 3917; change it there and press Apply.
2. Register it once with Claude Code: `claude mcp add --transport http booklet http://127.0.0.1:3917/mcp`
   (the Preferences window has a Copy button for this line). Inside this repo, `.mcp.json` already points at the default port.
3. Ask things like "add a gatefold leaf of Vellum 112 after the cover, then show me a screenshot".

The server listens on 127.0.0.1 only and rejects browser origins. The app must be running with a window open.
`BOOKLET_MCP=1` (or `=<port>`, or `=0`) forces it on or off for one run without changing preferences.
Use `batch` to make several edits a single undo step.

## Dev notes
- `npm run typecheck`, `npm run build`
- Scripted smoke test: `BOOKLET_AUTOTEST=steps.json npm start`, where steps are `[{ "js": "...", "input": [{ "type": "mouseDown", "x": 10, "y": 20 }], "wait": ms, "shot": "out.png" }]` (input = real mouse/key events; a mouseMove with `steps` is interpolated as a drag)
  and `window.__booklet` exposes the store and commands.
