# GoodNotes editing model → HTML Preview annotation layer

This note records how GoodNotes' editing layer was analysed and how each piece
maps onto the annotation layer in this plugin.

## Method and limits

The analysis is **black-box**. It is based on the app's observable behavior,
its public help material and App Store notes, and community reports. No
GoodNotes binary was decompiled and no proprietary code or assets were reused.
GoodNotes does not publish its document format. Users on its own feedback forum
ask for an open format and describe the note payloads as opaque binary. This
plugin therefore does **not** read or write `.goodnotes` files. It copies the
*interaction and data model*, not the format.

## What GoodNotes does

### 1. Architecture: an immutable background with an ink layer on top

GoodNotes treats an imported document (PDF, image or template) as a fixed
**page background** and never changes it. Everything the user adds lives in a
separate layer of vector objects attached to the page:

- ink strokes: points with pressure, plus color, width and tool
- highlighter strokes
- shapes
- text boxes
- images

Three behaviors follow from this design:

- You can always remove annotations and get the original document back intact.
- The page has **fixed geometry**. Zooming scales the background and the ink
  together, so the ink never drifts relative to the content.
- Highlighter ink is drawn translucently *under* pen ink and *over* the
  background, so text stays readable.

### 2. Tools (observable behavior)

| Tool | Behavior |
|---|---|
| **Pen** (fountain / ball / brush) | Pressure-sensitive width. Three favorite colors and three sizes per tool. Tapping the active color edits it. |
| **Draw and hold** | Pausing at the end of a stroke snaps it to a clean line or shape. After a line snaps, you can keep dragging its end point. |
| **Highlighter** | Translucent. Overlapping passes do not build up. Has a *Draw in straight line* option, and the community reports that hold-to-straighten is always on. |
| **Eraser** | Two modes: *whole stroke* and *precision* (erases only part of a stroke). *Erase highlighter only* option. *Clear page* action. |
| **Shape** | Rough ellipses, rectangles, triangles, lines and polygons are corrected to clean shapes. |
| **Lasso** | A freeform loop selects objects. You can then move, resize (stroke widths scale too), recolor, duplicate or delete them. |
| **Text** | Tap to place a text box. Tap an existing box to edit it. |
| **Laser pointer** | A temporary glowing trail that fades out and is never saved. |
| **Read-only mode** | Annotations stay visible but input goes to the document (links, scrolling). |
| **Stylus mode / palm rejection** | Only the stylus draws and fingers scroll. Without it, two fingers scroll. |

### 3. Storage pattern

From the user's side, a GoodNotes document is a container that holds the
background separately from per-page annotation data. The annotation data is
stored as a log of objects rather than flattened into the PDF. PDF export
flattens the ink on demand. The exact encoding is undocumented and was not
needed for this work.

## How the plugin maps it

| GoodNotes concept | HTML Preview implementation | Source |
|---|---|---|
| Immutable background | The `.html` file is never modified. The sandboxed iframe stays as it was (no `allow-same-origin`). | `src/view.ts`, `src/sandbox.ts` |
| Separate ink layer | Sidecar file `page.html.annotations.json` (`html-preview-ink` v1). Validated on load; malformed items are dropped individually. | `src/ink/model.ts` |
| Ink drawn over the page | An SVG overlay in Obsidian's own DOM, **never inside the untrusted frame**. | `src/ink/layer.ts` |
| Ink follows the page | A tiny inline scroll bridge in the preview posts numeric scroll offsets. The parent checks the source window and every field. The same bridge runs the view's Find (`window.find`) and Export to PDF (`window.print`), so it is injected whenever scripts are allowed. | `src/ink/bridge.ts` |
| Fixed page geometry | Once a page has ink, its layout width is locked (`canvas.width`) and scaled to fit the leaf, so ink stays aligned at any window size. | `InkLayer.layout()` |
| Pressure pen | A variable-width filled outline (normal offsets × pressure, quadratic smoothing, round caps). | `strokeOutlinePath()` |
| Highlighter under ink | A separate group at 40 % opacity. Strokes inside it are opaque, so overlaps don't darken. Straight-line option and Shift. | `layer.ts`, `styles.css` |
| Line straightening | On release, a pen or highlighter stroke longer than 40 screen px whose points stay within max(3 px, 6 % of its length) of the start–end chord, and whose path is under 1.15× the chord, becomes a two-point line with the mean pressure, axis-snapped within ±10°. | `straightenStroke()` |
| Shape tool | Recognizes lines (axis snap ±10°), triangles, rectangles (snapped square to the axes), quadrilaterals, ellipses (bounding-ellipse fit error < 0.2) and polygons with 5–8 sides, on release. The kind is stored (`shape`), so the shape stays editable. | `src/ink/shapes.ts` |
| Editing shapes | Click a Shape-tool stroke to select it. Drag inside the frame to move. Rectangles, ellipses and unrecognized shapes resize per axis from 8 box handles (width unchanged); lines, triangles, quadrilaterals and polygons have one handle per vertex. Palette taps restyle the selection. Pen and highlighter ink is not editable. | `startEdit()`, `resizeStroke()`, `moveVertex()` |
| Eraser | Precision only: densify, cut the points under the eraser, keep the remaining runs. A cut closed shape becomes one open stroke and loses its shape kind. Text boxes are skipped. *Highlighter only*. *Clear all* with a second confirming tap. A stylus's eraser end always erases. | `eraseFromStroke()` |
| Text boxes | Sticky notes: a colored rounded card (optional `fill`, four pastel presets: lilac, red, yellow, green) with dark text, padded by half the font size; text without `fill` from older files stays plain. Click empty space to place one. Click a box to select it (move, font size from the corner handle, palette restyles it), click again to edit it in a framed textarea over the text. The committed text is rendered as SVG `<text>` through `textContent` only, never as HTML. | `openTextEditor()`, `scaleText()` |
| Laser pointer | A glowing overlay path that fades after 0.9 s and never reaches the document. | `finishDraw()` |
| Favorites | Three colors and three sizes per tool, persisted in plugin settings. Tapping the active swatch opens a color picker. | `src/ink/toolbar.ts`, `constants.ts` |
| Read-only vs. editing | Ink is always visible. Pointer events reach it only in Annotate mode (header ✏️ action or command). | `setEditing()` |
| Stylus mode | *Stylus only* setting: touch pans the page. Otherwise a second finger cancels the stroke and pans. | `onPointerDown()` |
| Undo / redo | Snapshot history (structural sharing, 200 steps). One step per eraser gesture. | `src/ink/history.ts` |

### Keyboard (while annotating)

`P` pen · `H` highlighter · `E` eraser · `S` shape · `T` text ·
`K` laser · `Ctrl/Cmd+Z` undo · `Ctrl/Cmd+Shift+Z` or `Ctrl/Cmd+Y` redo ·
`Delete` delete the selected shape or text box ·
`Esc` clear selection, then leave annotate mode.

## Deliberate differences and not implemented (yet)

- **Annotations need "Allow scripts".** The scroll bridge is a script. With
  scripts off the frame keeps its stricter sandbox, so the ink layer is off
  rather than misaligned.
- Ink anchors to the document's scroll. Content that scrolls inside a nested
  `overflow: auto` element is not tracked.
- Left out on purpose: the lasso (multi-object selection), draw and hold, and
  whole-stroke erasing. Only shapes and text boxes are editable objects.
- Not yet implemented: pinch zoom, rotating shapes, handwriting
  search/OCR, stickers/elements, flattened export (HTML/PDF with ink burned in),
  and Apple Pencil double-tap (not exposed to web content).
- The sidecar moves with its HTML file on rename or move. Deleting the page
  from the view's ⋯ menu (*Delete file*) deletes both after a confirmation that
  names the annotations. Deleting the HTML anywhere else (file explorer) leaves
  the sidecar in place, so annotations are never lost silently.
