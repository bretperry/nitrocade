// Imported with a literal import() and sharing shared.mjs with cases.mjs: one module instance each.
import { greeting } from './shared.mjs';

export const value = greeting === 'hello' ? 'lazy' : 'two copies';
