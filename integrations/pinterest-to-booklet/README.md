# Pinterest → Booklet moodboard

Sends any Pinterest image, at the largest size available, to the moodboard of the booklet open in
Booklet Builder. It's the sibling of `pinterest-to-photocraft`, and both can be installed together:
this button sits just below the PhotoCraft one.

- **extension/**: the Firefox extension. Point at a pin and click **+ Moodboard**, or right-click
  an image and pick **Add image to Booklet moodboard**.
- **bridge/**: the native-messaging host Firefox starts for each image.

## How it gets there

1. The bridge downloads the image. It tries `i.pinimg.com/originals/…` first, then 1200x and 736x
   (same candidates as the PhotoCraft extension, `extension/pinimg.js`).
2. It writes the image into the app's inbox, `~/.config/booklet-builder/inbox/`, then `<id>.json`
   with the pin's title, page and alt text. The `.json` is written last and marks the entry complete.
3. Booklet Builder watches the inbox. The open window claims each entry by renaming it, so only
   one window takes it even with two open. It imports the entry into the moodboard and removes it.
   It then writes a result file, and the bridge passes that to the button: **✓ Added**,
   **✓ Already on board** (same pixels already there), or the error.
4. With no booklet open, entries wait and are imported when you open one.
   **Add › Moodboard › From Browser Inbox** imports anything left over.
   If the app isn't running, the bridge starts it with `bin/booklet`.

Imported images keep their source: the pin page shows as **Source** in the inspector, and in
`get_moodboard` and `moodboard/CONTEXT.md`. Pinterest's alt text is kept too, marked unverified.
It is often an automatic caption ("This may contain: …"), so it is a hint for whoever writes the
image's context, not the context itself.

## Install

```sh
integrations/pinterest-to-booklet/bridge/install.sh
```

This copies the bridge to `~/.local/share/booklet-bridge`, records where `bin/booklet` is, and
registers the `booklet_bridge` host with Firefox. Restart Firefox after the first install.

Then load the extension. For a quick try, open `about:debugging#/runtime/this-firefox`, choose
*Load Temporary Add-on…* and pick `extension/manifest.json`. Firefox removes it on restart.
To keep it installed, sign it as an unlisted add-on
(`npx web-ext sign --channel=unlisted --source-dir extension`) and install the `.xpi`.

Restart Booklet Builder once after updating, so it starts watching the inbox.

## Test without the browser

```sh
~/.local/share/booklet-bridge/booklet_bridge.py --send https://i.pinimg.com/736x/…/….jpg "Optional title"
```

The Firefox *flatpak* can't start native hosts without extra portal setup. Use the system Firefox.
