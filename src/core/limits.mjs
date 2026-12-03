// Bounds that keep the core's memory fixed whatever bytes arrive. Protocol limits, not product
// tuning, so they live beside the domain (core may import only within src/core/); product knobs
// such as SCROLLBACK_LINES stay in src/knobs.mjs and are passed in by the host.

/** CSI parameters kept per sequence; later ones are dropped. */
export const MAX_PARAMS = 32;

/** Largest value one CSI parameter holds; bigger numbers clamp to it. */
export const PARAM_MAX = 65535;

/** Codepoints kept in one OSC string; a longer OSC is dropped whole. */
export const OSC_MAX = 4096;

/** Entries on each screen's kitty keyboard flag stack; a push past it evicts the oldest. */
export const KITTY_STACK_MAX = 16;

/** Live OSC 8 links at once; unused ids are reclaimed when the table fills. */
export const LINKS_MAX = 4096;

/**
 * New-link requests between two reclaim scans of a full link table. A scan visits every cell,
 * so spacing them keeps the cost per OSC 8 amortized; requests in between get no link.
 */
export const LINK_GC_EVERY = 2048;

/** Largest grid the constructor and resize accept (the plan budgets 500x200). */
export const MAX_COLS = 1000;
export const MAX_ROWS = 500;

/** Largest raw CSI parameter kept for echoing (DECRQM); it saturates here. */
export const RAW_PARAM_MAX = 0x7fffffff;

/** UTF-16 units kept in one cell's grapheme cluster; further joiners are dropped. */
export const CLUSTER_MAX = 32;
