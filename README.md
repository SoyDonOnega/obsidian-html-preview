# HTML Preview

Obsidian plugin that opens `.html` and `.htm` files from your vault in a **read-only preview leaf**, analogous to the built-in PDF viewer.

Clicking an HTML file renders it in a **sandboxed iframe**. The frame never gets `allow-same-origin`, so previewed pages cannot read Obsidian or the rest of the vault. Remote `http(s)` assets are blocked by a Content-Security-Policy injected into the preview.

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
