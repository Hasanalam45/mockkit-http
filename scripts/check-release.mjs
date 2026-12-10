#!/usr/bin/env node
/**
 * Release guard, run first by `prepublishOnly`. Refuses to publish while
 * placeholders are still in place:
 *   - always: repository / bugs / homepage / author in package.json;
 *   - only once PRO_LAUNCHED is true (src/launch.ts): the Gumroad product id,
 *     since every Pro license would fail without it.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(root, rel), 'utf8');
const problems = [];

const pkg = JSON.parse(read('package.json'));
const pkgText = JSON.stringify({ author: pkg.author, repository: pkg.repository, bugs: pkg.bugs, homepage: pkg.homepage });
if (/PLACEHOLDER/.test(pkgText)) problems.push('package.json: replace the PLACEHOLDER values in author / repository / bugs / homepage');
if (/<YOUR NAME OR BRAND>/.test(read('LICENSE'))) problems.push('LICENSE: fill in the copyright holder');

const proLaunched = /PRO_LAUNCHED\s*=\s*true/.test(read('src/launch.ts'));
if (proLaunched) {
  const match = /GUMROAD_PRODUCT_ID\s*=\s*['"`]([^'"`]*)['"`]/.exec(read('src/license.ts'));
  if (!match || match[1].startsWith('REPLACE_WITH') || match[1].trim() === '') {
    problems.push('src/license.ts: GUMROAD_PRODUCT_ID is still a placeholder (required because PRO_LAUNCHED is true)');
  }
}

if (problems.length) {
  console.error(`check-release: not ready to publish (placeholder values found):\n${problems.map((p) => `  - ${p}`).join('\n')}`);
  process.exit(1);
}
console.log('check-release: OK');
