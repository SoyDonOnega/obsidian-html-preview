# HTML Preview

Obsidian plugin that opens `.html` and `.htm` files from your vault in a **read-only preview leaf**, analogous to the built-in PDF viewer.

Clicking an HTML file renders it in a **sandboxed iframe**. The frame never gets `allow-same-origin`, so previewed pages cannot read Obsidian or the rest of the vault. Remote `http(s)` assets are blocked by a Content-Security-Policy injected into the preview.

On top of the preview there is a **GoodNotes-style annotation layer**: pressure pen, highlighter, eraser, editable shapes and text boxes, and a laser pointer. Ink is stored next to the page and the HTML file is never modified (see [Annotate](#annotate)).

This is a local desktop plugin (Community Plugin store submission is out of scope).

## Install into a vault

### 1. Clone and build

```bash
git clone https://github.com/SoyDonOnega/obsidian-html-preview.git
cd obsidian-html-preview
npm install
npm run build
```

That produces `main.js`, `manifest.json`, and `styles.css` in the repo root.

### 2. Copy into the vault

```bash
VAULT="$HOME/path/to/your/vault"
PLUGIN="$VAULT/.obsidian/plugins/html-preview"
mkdir -p "$PLUGIN"
cp main.js manifest.json styles.css "$PLUGIN/"
```

**Several vaults** (same three files into each):

```bash
ROOT="$HOME/path/to/Obsidian"   # folder that contains your vaults
for v in Academic Developer Personal Professional; do
  PLUGIN="$ROOT/$v/.obsidian/plugins/html-preview"
  mkdir -p "$PLUGIN"
  cp main.js manifest.json styles.css "$PLUGIN/"
done
```

**Symlink** (convenient while developing on the same machine):

```bash
VAULT="$HOME/path/to/your/vault"
PLUGIN="$VAULT/.obsidian/plugins/html-preview"
mkdir -p "$PLUGIN"
ln -sf "$(pwd)/main.js" "$(pwd)/manifest.json" "$(pwd)/styles.css" "$PLUGIN/"
```

### 3. Activate in Obsidian

1. Settings → Community plugins → turn off Restricted mode **only if** it is on (skip if other community plugins already work).
2. Reload plugins / restart Obsidian.
3. Enable **HTML Preview** (or add `"html-preview"` to `.obsidian/community-plugins.json`).
4. Settings → Files & Links → enable **Detect all file extensions** (or set `"detectAllFileExtensions": true` in `.obsidian/app.json`).
5. Open an `.html` or `.htm` file from the vault. It should open in the HTML preview leaf, not as a Markdown note.

### Alternative: prebuilt zip

If you have `html-preview-plugin.zip` with the three build artifacts:

```bash
VAULT="$HOME/path/to/your/vault"
PLUGIN="$VAULT/.obsidian/plugins/html-preview"
mkdir -p "$PLUGIN"
unzip -o html-preview-plugin.zip -d "$PLUGIN"
```

Then the same Obsidian steps above.

## Annotate

Click the ✏️ **Annotate** action in the view header (or run *HTML Preview: Toggle annotation mode*) to open the toolbar. Click ✓ or press `Esc` to go back to read-only; your ink stays visible.

| Tool | Key | Notes |
|---|---|---|
| Pen | `P` | Pressure-sensitive with a stylus. A nearly straight stroke longer than 40 px becomes a straight line (snapped to horizontal/vertical within ±10°); handwriting is left alone. |
| Highlighter | `H` | Translucent and drawn under the ink. Nearly straight passes are straightened like the pen. Hold Shift (or turn on *Straight highlighter*) to always draw straight. |
| Eraser | `E` | Erases only the ink it touches; the rest of the stroke stays. *Highlighter only* and *clear all* (tap twice). Text boxes are not erased. A stylus's eraser end always erases. |
| Shape | `S` | Rough lines, triangles, rectangles, ellipses and polygons become clean shapes. Click a shape to edit it: drag to move; rectangles and ellipses resize from the corner and side handles; lines, triangles and polygons have a handle on each vertex. Colors and sizes apply to the selected shape. `Delete` removes it. |
| Text | `T` | Text boxes are sticky notes in four colors (lilac, red, yellow, green). Click to add one. Click a box to select it (drag to move, corner handle for the font size, colors and sizes apply to it, `Delete` removes it); click it again to edit the text. `Ctrl/Cmd+Enter` or `Esc` finishes. |
| Laser | `K` | A temporary pointer trail that is never saved. |

Each tool keeps three favorite colors and three sizes; click the active color to change it. Undo/redo with `Ctrl/Cmd+Z` / `Ctrl/Cmd+Shift+Z`. While annotating, the mouse wheel or two fingers scroll the page.

Ink is saved to `page.html.annotations.json` next to `page.html` and moves with it when you rename or move the page. **Delete file** in the view's ⋯ menu asks for confirmation, then deletes the page and its annotations together (to wherever Obsidian sends deleted files). Once a page has ink, its layout width is fixed and scaled to fit the pane, so ink stays aligned at any window size.

How the tools were modelled on GoodNotes is written up in [docs/goodnotes-editing-model.md](docs/goodnotes-editing-model.md).

## The ⋯ menu

The view's ⋯ menu matches a Markdown note's where it makes sense for HTML:

- **From Obsidian** (core plugins, through the `file-menu` event): split right/down, open in new window, move file to, bookmark, copy path, open in default app, reveal in Finder / file explorer, version history when available.
- **Source mode** — opens the HTML source in the Code Editor plugin (when installed); its ⋯ menu then has **Preview** to come back (also the *Open as HTML preview* command).
- **Rename...** and **Delete file** (with the annotations, see above).
- **Find...** — search the page (Enter next, Shift+Enter previous, Esc closes). Also the *Find in page* command, which you can bind to `Cmd+F`.
- **Export to PDF...** — opens the print dialog of the page; choose *Save as PDF*. Ink is not included (it is drawn outside the page).

Find and Export need *Allow scripts*. Markdown-only items (backlinks in document, properties, merge, linked views) and *Replace* (it would modify the HTML) are left out.

## Settings

- **Allow scripts** — run JavaScript *inside* the sandboxed iframe. Default on. Remote `<script src="https://…">` is still blocked.
- **Allow vault assets** — rewrite relative images, stylesheets, and similar URLs to `blob:` URLs read from this vault. Default on. This is *not* `allow-same-origin` and does not load arbitrary remote files.
- **Enable annotations** — show saved ink and the Annotate action. Default on. Needs *Allow scripts*, because a small inline script reports the page's scroll position so ink can follow it.
- **Stylus only** — only a pen draws; fingers scroll. Default off.
- **Straight highlighter** — the highlighter always draws straight lines. Default off.

## Security model

| Capability | Status |
|---|---|
| Preview vault HTML / HTM | Yes |
| Edit HTML | No — annotations live in a separate sidecar file |
| Annotation ink inside the preview frame | Never — ink is drawn in Obsidian's own DOM over the frame |
| Data from the frame to Obsidian | Only numeric scroll offsets and a find result flag from the bridge, checked against the frame's window |
| `sandbox` tokens | `allow-scripts allow-modals` with *Allow scripts* (modals so Export to PDF can open the print dialog; pages may also show alert/confirm); none without |
| `sandbox="allow-same-origin"` | Never |
| Full Chrome / Electron browser | No |
| Remote network (`connect-src`, `http(s)` assets) | Blocked |
| Nested iframes / plugins | Blocked |

## Develop

```bash
npm install
npm test
npm run build
```

`npm run dev` starts an esbuild watch build (same layout as the [official sample plugin](https://github.com/obsidianmd/obsidian-sample-plugin)).

## License

MIT
