import { statSync, readdirSync } from 'node:fs';
import { resolve, relative, extname } from 'node:path';
import { execFileSync } from 'node:child_process';

const root = process.cwd();
const limit = 20000;
const excluded = new Set(['.git', '.tmp', '.vendor', 'node_modules', 'dist', 'release', 'data', 'coverage', '__pycache__', 'evidence']);
const extensions = new Set(['.py', '.ts', '.js', '.mjs', '.md', '.cpp', '.ps1', '.css', '.html']);
function eligible(path) {
  return !path.split(/[\\/]/).some(part => excluded.has(part) || part.startsWith('pip-')) && extensions.has(extname(path));
}
function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = relative(root, resolve(dir, entry.name));
    if (entry.isSymbolicLink() || excluded.has(entry.name) || entry.name.startsWith('pip-')) return [];
    return entry.isDirectory() ? walk(resolve(root, path)) : eligible(path) ? [path] : [];
  });
}
const args = process.argv.slice(2);
let files;
try {
  files = args.includes('--staged')
    ? execFileSync('git', ['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean)
    : args.length ? args : walk(root);
  let failures = 0;
  for (const path of files.filter(eligible)) {
    const size = args.includes('--staged') ? execFileSync('git', ['show', `:${path}`]).length : statSync(resolve(root, path)).size;
    if (size > limit) {
      console.error(`${path}: ${size} bytes > ${limit}; split by responsibility before committing.`);
      failures++;
    }
  }
  process.exitCode = failures ? 1 : 0;
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
