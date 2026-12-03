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

/** UTF-16 units kept in one cell's grapheme cluster; further joiners are dropped. */
export const CLUSTER_MAX = 32;
