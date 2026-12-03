// Fails when package.json declares any runtime dependency field.
// nitrocade ships with zero runtime dependencies; Playwright is a devDependency only.

const FORBIDDEN_FIELDS = [
  'dependencies',
  'peerDependencies',
  'optionalDependencies',
  'bundledDependencies',
  'bundleDependencies',
  'dependenciesMeta',
  'overrides',
];

// Nested fields: [parent, child]
const FORBIDDEN_NESTED = [
  ['pnpm', 'overrides'],
  ['pnpm', 'patchedDependencies'],
];

const isEmpty = (value) =>
  Array.isArray(value) ? value.length === 0 : value === null || typeof value !== 'object' ? !value : Object.keys(value).length === 0;

/**
 * @param {object} pkg parsed package.json
 * @returns {string[]} one message per forbidden non-empty field; [] when clean
 */
export function checkZeroDeps(pkg) {
  const problems = [];
  for (const field of FORBIDDEN_FIELDS) {
    const value = pkg[field];
    if (value === undefined) continue;
    if (!isEmpty(value)) {
      problems.push(`${field}: runtime dependencies are not allowed; move it to devDependencies or drop it`);
    }
  }
  for (const [parent, child] of FORBIDDEN_NESTED) {
    const value = pkg[parent]?.[child];
    if (value !== undefined && !isEmpty(value)) {
      problems.push(`${parent}.${child}: runtime dependencies are not allowed; drop it`);
    }
  }
  return problems;
}
