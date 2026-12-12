// Parse as ES modules without resolving imports or executing any test.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as vm from 'node:vm';

if (typeof vm.SourceTextModule !== 'function') {
  console.error('Run with node --experimental-vm-modules tools/ci/check-test-syntax.mjs');
  process.exit(1);
}

const root = fileURLToPath(new URL('../../', import.meta.url));
const files = [];
const recursive = new Set(['tests/packages', 'tests/isolation', 'tests/permissions']);
const directories = new Set([
  'tests',
  'tests/manual',
  'tests/modules',
  'tests/modules/app',
  'tests/modules/app/src',
  'tests/modules/app/shared',
  ...recursive,
]);

function collect(directory, recurse = false) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;

    const path = join(directory, entry.name);
    const name = relative(root, path).split(sep).join('/');

    if (entry.isDirectory()) {
      if (recurse || directories.has(name)) {
        collect(path, recurse || recursive.has(name));
      }
      continue;
    }

    if (!entry.isFile()) continue;

    if (
      (recurse && name.endsWith('.js')) ||
      /^tests\/[^/]+\.js$/.test(name) ||
      /^tests\/manual\/[^/]+\.m?js$/.test(name) ||
      name === 'tests/modules/app/src/main.js' ||
      /^tests\/modules\/app\/shared\/[^/]+\.js$/.test(name)
    ) {
      files.push(name);
    }
  }
}

for (const entry of readdirSync(root, { withFileTypes: true })) {
  if (entry.name === 'tests' && entry.isDirectory()) {
    collect(join(root, entry.name));
  }
}

if (files.length === 0) {
  console.error('No JavaScript test files found.');
  process.exit(1);
}

let failed = 0;
for (const name of files.sort()) {
  try {
    const source = readFileSync(join(root, name), 'utf8');
    new vm.SourceTextModule(source, { identifier: name });
  } catch (error) {
    console.error(`${name}: ${error.name}: ${error.message}`);
    failed++;
  }
}

console.log(`Checked ${files.length} files: ${files.length - failed} passed, ${failed} failed.`);
if (failed > 0) process.exitCode = 1;
