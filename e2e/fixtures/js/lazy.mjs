// Loaded by a literal dynamic import in cases.mjs, sharing shared.mjs with it: one module instance each.
import { greeting } from './shared.mjs';

export const value = greeting === 'hello' ? 'lazy' : 'two copies';
