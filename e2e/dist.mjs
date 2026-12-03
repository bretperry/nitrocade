// E2E_DIST=1 runs every spec against the built dist/ instead of src/ (e2e/serve.mjs maps the entry and
// play.html to dist/; playwright.config.mjs builds it first). The paths below differ between the two.

export const DIST = !!process.env.E2E_DIST;
export const SANDBOX_PATH = DIST ? '/dist/sandbox.html' : '/src/host/sandbox.html';
