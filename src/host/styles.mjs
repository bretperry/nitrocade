// The element's shadow-DOM styles, from the approved mockups (docs/mockups/game-term/index.html in
// the plan repo): poster, loading, running, blurred, exited, errors, CRT, fullscreen, too small,
// expand, screen reader mode. Overlays and chrome follow the mockups' tokens.

export const CSS = `
:host { display: block; position: relative; width: 100%; contain: layout; aspect-ratio: var(--gt-aspect, 48 / 30); --gt-bg: #0d0f14; --gt-fg: #e6e8ee; --gt-dim: #8a90a0;
  --gt-accent: #4fd1a5; --gt-err: #ff6b6b; --gt-focus: #6aa8ff; --gt-overlay: rgba(13,15,20,.82); --gt-chrome: #f3f4f8;
  --gt-mono: ui-monospace, "SF Mono", "Cascadia Mono", "JetBrains Mono", Menlo, Consolas, monospace; }
:host([hidden]) { display: none; }
* { box-sizing: border-box; }
.box { position: absolute; inset: 0; overflow: hidden; background: var(--gt-bg); color: var(--gt-fg); border-radius: 8px;
  font: 13px/1.25 var(--gt-mono); outline: none; }
:host([theme="crt"]) .box { border-radius: 18px; }
.box.focused { box-shadow: 0 0 0 2px var(--gt-focus); }
canvas { position: absolute; inset: 0; margin: auto; display: block; visibility: hidden; }
.box.has-frame canvas { visibility: visible; }
.box.blurred.has-frame canvas { opacity: .8; }
.box.too-small canvas { visibility: hidden; }
.cap { position: absolute; left: 0; top: 0; width: 1px; height: 1px; padding: 0; margin: 0; border: 0; opacity: 0; resize: none;
  overflow: hidden; background: transparent; color: transparent; caret-color: transparent; pointer-events: none; font-size: 16px; }
.gate, .overlay { position: absolute; inset: 0; display: grid; place-content: center; gap: 6px; text-align: center; padding: 16px; }
.gate { cursor: pointer; background: var(--gt-bg); }
.gate:focus-visible { outline: 2px solid var(--gt-focus); outline-offset: -2px; }
.title { font-size: 18px; font-weight: 600; letter-spacing: .02em; overflow-wrap: anywhere; }
.play { color: var(--gt-accent); }
.sub { color: var(--gt-dim); font-size: 12px; overflow-wrap: anywhere; }
.bar { width: min(320px, 70vw); height: 6px; background: #252a36; border-radius: 3px; overflow: hidden; margin: 4px auto; position: relative; }
.bar i { display: block; height: 100%; width: 0; background: var(--gt-accent); }
.bar.unknown i { width: 30%; position: absolute; animation: sweep 1.2s ease-in-out infinite alternate; }
@keyframes sweep { from { left: 0; } to { left: 70%; } }
.panel { position: absolute; inset: 0; display: grid; place-content: center; padding: 16px; background: var(--gt-bg); overflow: auto; }
.panel.over { background: rgba(13,15,20,.7); }
.panel .card { max-width: 460px; font: 13px/1.5 system-ui, sans-serif; color: var(--gt-chrome); }
.panel strong { display: block; font-size: 15px; margin-bottom: 4px; overflow-wrap: anywhere; }
.panel .why, .panel .fix { color: #c7cad4; overflow-wrap: anywhere; }
.panel code { font-family: var(--gt-mono); font-size: 12px; overflow-wrap: anywhere; }
.d { color: var(--gt-dim); }
.btns { display: flex; gap: 8px; margin-top: 10px; flex-wrap: wrap; }
.center .btns, .gate .btns { justify-content: center; }
button { font: 13px system-ui, sans-serif; padding: 4px 12px; border-radius: 6px; border: 1px solid rgba(255,255,255,.2);
  background: rgba(255,255,255,.08); color: var(--gt-chrome); cursor: pointer; }
button:focus-visible { outline: 2px solid var(--gt-focus); outline-offset: 1px; }
button.primary { background: var(--gt-accent); color: #0d0f14; border-color: var(--gt-accent); font-weight: 600; }
.toolbar { position: absolute; top: 6px; right: 6px; display: flex; gap: 4px; opacity: 0; transition: opacity .15s; }
.box:hover .toolbar, .toolbar:focus-within, .box.focused .toolbar, .toolbar.show { opacity: 1; }
.toolbar button { font: 13px var(--gt-mono); padding: 2px 7px; border-radius: 5px; border-color: rgba(255,255,255,.14); }
.toolbar button[aria-pressed="true"] { background: var(--gt-focus); color: #0d0f14; }
.toolbar.idle:not(:focus-within) { opacity: 0; }
.strip { position: absolute; left: 0; right: 0; bottom: 0; padding: 6px 12px; background: var(--gt-overlay); color: var(--gt-chrome);
  font: 12px system-ui, sans-serif; display: flex; justify-content: space-between; gap: 8px; pointer-events: none; }
.hint { position: absolute; left: 50%; bottom: 8px; transform: translateX(-50%); background: rgba(255,255,255,.12); color: #fff;
  font: 12px system-ui, sans-serif; padding: 4px 10px; border-radius: 999px; max-width: 92%; overflow: hidden; text-overflow: ellipsis;
  white-space: nowrap; pointer-events: none; transition: opacity .3s; }
.hint.top { bottom: auto; top: 8px; }
.hint.wrap { white-space: normal; text-align: center; width: max-content; }
[hidden] { display: none !important; }
.sr { position: absolute; left: 0; right: 0; bottom: 0; max-height: 40%; overflow: auto; margin: 0; font: 12px/1.4 var(--gt-mono);
  background: #fff; color: #111; border: 2px solid var(--gt-focus); border-radius: 6px; padding: 6px 8px; white-space: pre; }
.live { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
:host([data-expanded]) { position: fixed !important; inset: 0; width: 100vw !important; height: 100vh !important; height: 100dvh !important;
  z-index: 2147483647; aspect-ratio: auto !important; background: #000; }
:host([data-expanded]) .box { border-radius: 0; }
:host(:fullscreen) { background: #000; aspect-ratio: auto !important; }
:host(:fullscreen) .box { border-radius: 0; }
:host([data-state="running"]) .gate { display: none; }
.crt-glass { display: none; }
@media (prefers-reduced-motion: reduce) { .bar.unknown i { animation: none; left: 35%; } .toolbar, .hint { transition: none; } }
`;
