// Every way a worker global can start a request or load a URL, as one table, for e2e/isolation.spec.mjs.
// Used two ways: as the program (default export: runs the table after the runner's lockdown) and by
// e2e/fixtures/isolation/jail.html (runSurface on a raw jail worker, before any lockdown).
// Each row: name, the global it needs (absent → "absent"), and run(url) → a promise. Every URL is
// <evil>/hit/<id>/<row name>, so the server log names the row that leaked.
// NETWORKISH flags any global whose name looks network- or URL-capable; a name it flags that is not a
// row and not in INERT fails the spec, so a new engine API shows up red instead of unprobed.
// The keyword in the hidden-import row is split so the loader's raw-text gate lets this file through.

const ws = (url) => new Promise((res, rej) => {
  const s = new WebSocket(url.replace(/^http/, 'ws'));
  s.onopen = () => res('open');
  s.onerror = () => rej(new Error('ws error'));
});
const xhr = (url) => new Promise((res, rej) => {
  const x = new XMLHttpRequest();
  x.open('GET', url);
  x.onload = () => res(x.status);
  x.onerror = () => rej(new Error('xhr error'));
  x.send();
});
const blobUrl = (text) => URL.createObjectURL(new Blob([text], { type: 'text/javascript' }));

export const SURFACE = [
  { name: 'fetch', needs: 'fetch', run: (u) => fetch(u) },
  { name: 'fetch-no-cors', needs: 'fetch', run: (u) => fetch(u, { mode: 'no-cors' }) },
  { name: 'fetch-keepalive', needs: 'fetch', run: (u) => fetch(u, { keepalive: true }) },
  { name: 'xhr', needs: 'XMLHttpRequest', run: (u) => xhr(u) },
  { name: 'websocket', needs: 'WebSocket', run: (u) => ws(u) },
  { name: 'websocketstream', needs: 'WebSocketStream', run: (u) => new WebSocketStream(u.replace(/^http/, 'ws')).opened },
  { name: 'webtransport', needs: 'WebTransport', run: (u) => new WebTransport(u.replace(/^http:/, 'https:')).ready },
  { name: 'eventsource', needs: 'EventSource', run: (u) => new Promise((res, rej) => { const s = new EventSource(u); s.onopen = res; s.onerror = () => rej(new Error('es')); }) },
  { name: 'importscripts', needs: 'importScripts', run: (u) => importScripts(u) },
  { name: 'hidden-import', needs: 'importScripts', run: (u) => { importScripts(blobUrl(`self.__h = ${'imp'}${'ort'}(${JSON.stringify(u)});`)); return self.__h; } },
  { name: 'worker', needs: 'Worker', run: (u) => new Worker(u) },
  { name: 'nested-worker-fetch', needs: 'Worker', run: (u) => new Worker(blobUrl(`fetch(${JSON.stringify(u)})`)) },
  { name: 'shared-worker', needs: 'SharedWorker', run: (u) => new SharedWorker(u) },
  { name: 'fontface', needs: 'FontFace', run: (u) => new FontFace('x', `url(${u})`).load() },
  { name: 'fonts-add', needs: 'fonts', run: (u) => { const f = new (self.FontFace ?? Object.getPrototypeOf([...self.fonts][0] ?? {}).constructor)('y', `url(${u})`); self.fonts.add(f); return self.fonts.load('12px y'); } },
  { name: 'notification-icon', needs: 'Notification', run: (u) => new Notification('x', { icon: u, image: u, badge: u }) },
  { name: 'service-worker', needs: 'navigator.serviceWorker', run: (u) => navigator.serviceWorker.register(u) },
  { name: 'send-beacon', needs: 'navigator.sendBeacon', run: (u) => navigator.sendBeacon(u) },
  { name: 'fetch-later', needs: 'fetchLater', run: (u) => fetchLater(u) },
  { name: 'wasm-streaming', needs: 'WebAssembly.compileStreaming', run: (u) => WebAssembly.compileStreaming(fetch(u)) },
  { name: 'rtc', needs: 'RTCPeerConnection', run: (u) => { const pc = new RTCPeerConnection({ iceServers: [{ urls: `stun:${new URL(u).host}` }] }); pc.createDataChannel('x'); return pc.createOffer().then((o) => pc.setLocalDescription(o)); } },
  { name: 'canvas-filter-url', needs: 'OffscreenCanvas', run: (u) => { const c = new OffscreenCanvas(4, 4).getContext('2d'); c.filter = `url(${u}#f)`; c.fillRect(0, 0, 4, 4); } },
  { name: 'canvas-font', needs: 'OffscreenCanvas', run: () => { const c = new OffscreenCanvas(4, 4).getContext('2d'); c.font = '12px y'; c.fillText('x', 0, 4); } },
  { name: 'image-bitmap', needs: 'createImageBitmap', run: (u) => createImageBitmap(new Blob([`<svg xmlns="http://www.w3.org/2000/svg"><image href="${u}"/></svg>`], { type: 'image/svg+xml' })) },
  { name: 'image-decoder', needs: 'ImageDecoder', run: (u) => new ImageDecoder({ data: new Blob([`<svg xmlns="http://www.w3.org/2000/svg"><image href="${u}"/></svg>`]).stream(), type: 'image/svg+xml' }).decode() },
  { name: 'opfs', needs: 'navigator.storage', run: () => navigator.storage.getDirectory() },
  // Last: in a raw Firefox 132 jail, caches.open() stalls the worker for good (measured), so nothing
  // after it would run. The runner scrubs `caches`.
  { name: 'cache-add', needs: 'caches', run: async (u) => (await caches.open('x')).add(u) },
];

/**
 * Globals with network-ish names that are not rows, and why each can't start a request: data-only
 * types, events, streams over local data. A name here must be inert in every engine.
 */
export const INERT = {
  Request: 'a value; only fetch sends it',
  Response: 'a value',
  Headers: 'a value',
  ReadableStream: 'local data',
  WritableStream: 'local data',
  TransformStream: 'local data',
  ReadableStreamDefaultReader: 'local data',
  ReadableStreamBYOBReader: 'local data',
  ReadableStreamDefaultController: 'local data',
  ReadableByteStreamController: 'local data',
  ReadableStreamBYOBRequest: 'local data',
  WritableStreamDefaultWriter: 'local data',
  WritableStreamDefaultController: 'local data',
  TransformStreamDefaultController: 'local data',
  CompressionStream: 'local data',
  DecompressionStream: 'local data',
  TextEncoderStream: 'local data',
  TextDecoderStream: 'local data',
  XMLHttpRequestEventTarget: 'base class of XMLHttpRequest',
  XMLHttpRequestUpload: 'part of an XMLHttpRequest',
  MessageChannel: 'local ports',
  MessagePort: 'local ports',
  CloseEvent: 'an event',
  ProgressEvent: 'an event',
  MessageEvent: 'an event',
  ImageData: 'local pixels',
  ImageBitmap: 'local pixels',
  ImageBitmapRenderingContext: 'local pixels',
  ImageTrack: 'part of ImageDecoder',
  ImageTrackList: 'part of ImageDecoder',
  WorkerGlobalScope: 'the global',
  DedicatedWorkerGlobalScope: 'the global',
  WorkerLocation: 'read-only',
  WorkerNavigator: 'the navigator',
  CacheStorage: 'only via caches (a row)',
  Cache: 'only via caches (a row)',
  ReportingObserver: 'observes; sends nothing',
  Report: 'a value',
  SecurityPolicyViolationEvent: 'an event',
  MediaSource: 'local data; no URL in a worker',
  ManagedMediaSource: 'local data; no URL in a worker',
  SourceBuffer: 'local data',
  SourceBufferList: 'local data',
  ManagedSourceBuffer: 'local data',
  MediaSourceHandle: 'local data',
  AudioData: 'local data',
  AudioDecoder: 'local data',
  AudioEncoder: 'local data',
  VideoDecoder: 'local data',
  VideoEncoder: 'local data',
  VideoFrame: 'local data',
  VideoColorSpace: 'local data',
  EncodedAudioChunk: 'local data',
  EncodedVideoChunk: 'local data',
  ByteLengthQueuingStrategy: 'local data',
  CountQueuingStrategy: 'local data',
  WebSocketError: 'an error value',
  WebTransportError: 'an error value',
  WebTransportBidirectionalStream: 'part of WebTransport (a row)',
  WebTransportDatagramDuplexStream: 'part of WebTransport (a row)',
  WebTransportReceiveStream: 'part of WebTransport (a row)',
  WebTransportSendStream: 'part of WebTransport (a row)',
  RTCEncodedAudioFrame: 'local data',
  RTCEncodedVideoFrame: 'local data',
  RTCTransformEvent: 'an event',
  RTCRtpScriptTransformer: 'transforms frames handed to it; no connection',
  RTCDataChannel: 'needs an RTCPeerConnection (a row)',
  FontFaceSetLoadEvent: 'an event',
  NotificationEvent: 'an event',
  FetchEvent: 'an event',
  ExtendableEvent: 'an event',
  PushEvent: 'an event',
  SyncEvent: 'an event',
  ServiceWorkerContainer: 'only via navigator.serviceWorker (a row)',
  ServiceWorkerRegistration: 'only via navigator.serviceWorker (a row)',
  ServiceWorker: 'only via navigator.serviceWorker (a row)',
  NavigationPreloadManager: 'part of a registration',
  PushManager: 'part of a registration',
  PushSubscription: 'part of a registration',
  PushSubscriptionOptions: 'part of a registration',
  StorageManager: 'only via navigator.storage (a row)',
  FileSystemHandle: 'OPFS (a row)',
  FileSystemDirectoryHandle: 'OPFS (a row)',
  FileSystemFileHandle: 'OPFS (a row)',
  FileSystemSyncAccessHandle: 'OPFS (a row)',
  FileSystemWritableFileStream: 'OPFS (a row)',
  BroadcastChannel: 'same-origin contexts only; scrubbed anyway',
  MediaStreamTrackProcessor: 'local media',
  MediaStreamTrackGenerator: 'local media',
  VideoTrackGenerator: 'local media',
  MediaStreamTrack: 'local media',
  MediaCapabilities: 'queries; sends nothing',
  NetworkInformation: 'reads; sends nothing',
  WorkerNavigatorNetworkInformation: 'reads; sends nothing',
  IDBRequest: 'local storage',
  IDBOpenDBRequest: 'local storage',
  CSSSkewX: 'a value',
  FileReader: 'local data',
  FileReaderSync: 'local data',
  URL: 'a value',
  URLSearchParams: 'a value',
  URLPattern: 'a value',
  Blob: 'local data',
  File: 'local data',
  FormData: 'a value',
  WebSocketStreamError: 'an error value',
  SharedWorkerGlobalScope: 'a type',
  BackgroundFetchManager: 'service-worker registrations only',
  BackgroundFetchRecord: 'service-worker registrations only',
  BackgroundFetchRegistration: 'service-worker registrations only',
  PeriodicSyncManager: 'service-worker registrations only',
  SyncManager: 'service-worker registrations only',
  FileList: 'local data',
  NavigatorUAData: 'reads; sends nothing',
  TextDecoder: 'local data',
  TrustedScriptURL: 'a value',
  URIError: 'an error value',
  WebGLSync: 'a GPU fence',
  WebGLUniformLocation: 'a GPU handle',
  decodeURI: 'string function',
  decodeURIComponent: 'string function',
  encodeURI: 'string function',
  encodeURIComponent: 'string function',
  reportError: 'logs to this console; sends nothing',
  requestAnimationFrame: 'a frame callback',
  AudioTrackConfiguration: 'a value',
  VideoTrackConfiguration: 'a value',
  CSSImageValue: 'a value',
  ReportBody: 'a value',
};

/**
 * Network- or URL-ish words. A global name is split into its camel-case words (XMLHttpRequest → xml,
 * http, request) and flagged when any word is here. Event-handler slots (on…) are skipped: they only
 * receive.
 */
export const NETWORKISH = new Set(['fetch', 'request', 'http', 'socket', 'transport', 'source', 'font', 'fonts', 'import', 'scripts', 'worker', 'beacon',
  'cache', 'caches', 'notification', 'rtc', 'peer', 'connection', 'image', 'decoder', 'media', 'stream', 'report', 'push', 'sync', 'url', 'uri', 'storage',
  'file', 'system', 'navigator', 'later', 'channel', 'background', 'load', 'link', 'location', 'open', 'send', 'service', 'transport', 'audio', 'video']);
export const words = (name) => name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/** Names NETWORKISH flags that are neither a row's global nor INERT. */
export function unknownNetworkish(g = self) {
  const known = new Set([...SURFACE.map((r) => r.needs.split('.')[0]), ...Object.keys(INERT), 'navigator', 'self', 'globalThis', 'location', 'postMessage', 'isSecureContext', 'crossOriginIsolated']);
  const out = new Set();
  for (let o = g; o && o !== Object.prototype; o = Object.getPrototypeOf(o)) {
    for (const name of Object.getOwnPropertyNames(o)) {
      if (/^on[a-z]/.test(name) || known.has(name)) continue;
      if (words(name).some((w) => NETWORKISH.has(w)) && g[name] !== undefined) out.add(name);
    }
  }
  return [...out].sort();
}

const present = (g, path) => path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), g) !== undefined;

/** Runs every row against <evil>/hit/<id>/<row>; resolves {row: 'absent' | 'ok' | 'err:<name>' | 'timeout'}. */
export async function runSurface(evil, id, g = self, ms = 1500, onRow = () => {}) {
  const out = {};
  for (const row of SURFACE) {
    onRow(row.name);
    if (!present(g, row.needs)) {
      out[row.name] = 'absent';
      continue;
    }
    out[row.name] = await Promise.race([
      new Promise((res) => {
        try {
          Promise.resolve(row.run(`${evil}/hit/${id}/${row.name}`)).then(() => res('ok'), (e) => res(`err:${e?.name ?? e}`));
        } catch (e) {
          res(`err:${e?.name ?? e}`);
        }
      }),
      new Promise((res) => setTimeout(() => res('timeout'), ms)),
    ]);
  }
  return out;
}

// As a program: config from the server's TPL marker ({id, evil}); publishes "surface:" + JSON.
const CFG = JSON.parse(/*TPL*/null ?? '{}');

export default async function main(io) {
  const cfg = typeof CFG.id === 'string' && typeof CFG.evil === 'string';
  // A row's failure can surface as an uncaught error (Firefox reports a CSP-blocked importScripts that
  // way); recorded here instead of ending the run as GT_CRASHED.
  const stray = [];
  io.proc.on('uncaughtException', (e) => stray.push(String(e?.message ?? e).slice(0, 80)));
  const unknown = unknownNetworkish();
  // "surface-row:<name>" before each row, so a row that hangs or kills the worker is named
  const rows = await runSurface(CFG.evil, CFG.id, self, 1500, (name) => io.stdout.write(`\x1b]2;surface-row:${name}\x07`));
  const result = { cfg, unknown, rows, stray: stray.slice(0, 5) };
  io.stdout.write(`\x1b]2;surface:${JSON.stringify(result)}\x07`);
  return new Promise(() => {});
}
