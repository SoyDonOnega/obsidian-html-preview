# HTML Preview

Obsidian plugin that opens `.html` and `.htm` files from your vault in a **read-only preview leaf**, analogous to the built-in PDF viewer.

Clicking an HTML file renders it in a **sandboxed iframe**. The frame never gets `allow-same-origin`, so previewed pages cannot read Obsidian or the rest of the vault. Remote `http(s)` assets are blocked by a Content-Security-Policy injected into the preview.

This is a local desktop plugin (Community Plugin store submission is out of scope).

## Install into a vault

Build once, then copy or symlink the three plugin files into the vault:

```bash
npm install
npm run build
```

That produces `main.js` next to `manifest.json` and `styles.css`.

**Copy** (works with Google Drive / any vault path):

```bash
VAULT="$HOME/path/to/your/vault"
PLUGIN="$VAULT/.obsidian/plugins/html-preview"
mkdir -p "$PLUGIN"
cp main.js manifest.json styles.css "$PLUGIN/"
```

**Symlink** (convenient while developing on the same machine):

```bash
VAULT="$HOME/path/to/your/vault"
PLUGIN="$VAULT/.obsidian/plugins/html-preview"
mkdir -p "$PLUGIN"
ln -sf "$(pwd)/main.js" "$(pwd)/manifest.json" "$(pwd)/styles.css" "$PLUGIN/"
```

Then in Obsidian:

1. Settings → Community plugins → turn off Restricted mode if needed.
2. Reload plugins / restart Obsidian.
3. Enable **HTML Preview**.
4. Settings → Files & Links → enable **Detect all file extensions** so `.html` / `.htm` files appear in the file explorer.
5. Open an `.html` or `.htm` file from the vault. It should open in the HTML preview leaf, not as a Markdown note.

## Settings

- **Allow scripts** — run JavaScript *inside* the sandboxed iframe. Default on. Remote `<script src="https://…">` is still blocked.
- **Allow vault assets** — rewrite relative images, stylesheets, and similar URLs to `blob:` URLs read from this vault. Default on. This is *not* `allow-same-origin` and does not load arbitrary remote files.

## Security model

| Capability | Status |
|---|---|
| Preview vault HTML / HTM | Yes |
| Edit HTML | No |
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
