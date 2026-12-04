// E2E_DIST=1 runs every spec against the built dist/ instead of src/ (e2e/serve.mjs redirects the entry to
// dist/; playwright.config.mjs builds it first). The paths below differ between the two.

export const DIST = !!process.env.E2E_DIST;
export const PLAY_PATH = DIST ? '/dist/play.html' : '/play.html';
export const SANDBOX_PATH = DIST ? '/dist/sandbox.html' : '/src/host/sandbox.html';
