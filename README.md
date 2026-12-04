# nitrocade

Play terminal games in a web page. No server, no install for the player.

nitrocade adds one HTML tag, `<game-term>`. Point its `src` at a JavaScript or WebAssembly program and it runs that program in a small terminal built for games: key presses and releases, a gamepad, 60 frames a second, and a sandbox so the game cannot touch your page. Programs written with [cli-kit](https://github.com/bretperry/cli-kit) run as they are, and so do programs compiled to WASI (the standard WebAssembly system interface). You host static files and nothing else.

## Try it in three lines

```html
<script type="module" src="https://unpkg.com/nitrocade@1/dist/game-term.js"></script>
<game-term src="snake.mjs" cols="80" rows="24"></game-term>
```

You see a poster with a play button. Click it and the game starts. Inside the game every key goes to the game; hold Esc for 0.8 seconds to leave it.

To start the download early, add this to your page's `<head>`:

```html
<link rel="modulepreload" href="https://unpkg.com/nitrocade@1/dist/game-term.js">
```

A game written with cli-kit needs a three-line entry file, and `src` points at that file:

```js
// snake.web.mjs
import { main } from "./snake.mjs";
export default (io, args) => main(io, args);
```

A WebAssembly game is one file: `<game-term src="plasma.wasm">`.

## Two warnings, in plain words

- **`trusted` gives a game full page powers, never on a user-supplied src.** Games run in a sandbox. Setting `el.trusted = true` from your own script lifts it for a game on your own site, so that game can use your page's cookies and storage. You can only set it from script, never from HTML, so markup injected into your page cannot turn it on.
- **A `ws:` or `wss:` origin listed in `net` gets the visitor's cookies on the WebSocket handshake in Firefox and WebKit.** A game has no network access unless you list servers in `net`. If you list a WebSocket server, those two browsers send the visitor's cookies for it, and the page cannot stop that. List only servers you control.

## Using a bundler

With Vite, esbuild, webpack or similar, `npm install nitrocade`, then copy `sandbox.html`, `term-worker.js`, `knobs.mjs` and the `runner/` folder from `node_modules/nitrocade/dist/` beside the bundle. The element looks for them beside the script it came from.

## More

- The full guide, with every example, the settings, the budgets, the tests and the lab notes, is [README.html](README.html). It is a web page: open the file in a browser (GitHub shows its source, not the page).
- Try it locally: `node scripts/preview.mjs`, then open http://127.0.0.1:4400/preview/.
- MIT licensed. See [LICENSE](LICENSE). Report security problems [privately on GitHub](https://github.com/bretperry/nitrocade/security/advisories/new).
