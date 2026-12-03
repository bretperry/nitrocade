# nitrocade

Play terminal games in a web page. No server, no install for the player. MIT licensed.

```html
<script type="module" src="https://unpkg.com/nitrocade@1/dist/game-term.js"></script>
<game-term src="snake.mjs" cols="80" rows="24"></game-term>
```

Start the download early with `<link rel="modulepreload" href="https://unpkg.com/nitrocade@1/dist/game-term.js">`.

The full guide, with examples for JavaScript (cli-kit) and WebAssembly (WASI) games, the settings, the budgets and the tests, is [README.html](README.html) (open it in a browser, or from the package: `node_modules/nitrocade/README.html`).

Two warnings first:

- **`trusted` gives a game full page powers, never on a user-supplied src.** It can only be set from script (`el.trusted = true`), never from HTML.
- **A `ws:` or `wss:` origin listed in `net` gets the visitor's cookies on the WebSocket handshake in Firefox and WebKit.** The page cannot omit them. List only servers you control.

With a bundler, copy `sandbox.html`, `term-worker.js`, `knobs.mjs` and the `runner/` folder from `dist/` beside the bundle.

Preview locally: `node scripts/preview.mjs`, then open http://127.0.0.1:4400/preview/.
