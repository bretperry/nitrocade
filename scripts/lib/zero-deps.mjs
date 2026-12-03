// Fails when package.json declares any runtime dependency field.
// nitrocade ships with zero runtime dependencies; Playwright is a devDependency only.

const FORBIDDEN_FIELDS = [
  'dependencies',
  'peerDependencies',
  'optionalDependencies',
  'bundledDependencies',
];

/**
 * @param {object} pkg parsed package.json
 * @returns {string[]} one message per forbidden non-empty field; [] when clean
 */
export function checkZeroDeps(pkg) {
  const problems = [];
  for (const field of FORBIDDEN_FIELDS) {
    const value = pkg[field];
    if (value === undefined) continue;
    const empty = Array.isArray(value) ? value.length === 0 : Object.keys(value).length === 0;
    if (!empty) {
      problems.push(`${field}: runtime dependencies are not allowed; move it to devDependencies or drop it`);
    }
  }
  return problems;
}
