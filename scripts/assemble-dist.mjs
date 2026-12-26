import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(process.cwd());
const siteDir = join(root, 'site');
const viewerDistDir = join(root, 'viewer', 'dist');
const outDir = join(root, 'dist');

const requiredFiles = [
  'index.html',
  'privacy/index.html',
  'terms/index.html',
  'support/index.html',
  'en/index.html',
  'en/privacy/index.html',
  'en/terms/index.html',
  'en/support/index.html',
  'viewer/index.html',
  'assets/styles.css',
  'assets/favicon.svg',
  '.nojekyll',
];

if (!existsSync(siteDir)) {
  throw new Error(`Missing site directory: ${siteDir}`);
}
if (!existsSync(viewerDistDir)) {
  throw new Error(`Missing viewer build directory: ${viewerDistDir}. Run "npm run build" in viewer/ first.`);
}

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

cpSync(siteDir, outDir, { recursive: true });
cpSync(viewerDistDir, join(outDir, 'viewer'), { recursive: true });
writeFileSync(join(outDir, '.nojekyll'), '');

const missing = requiredFiles.filter((rel) => !existsSync(join(outDir, rel)));
if (missing.length > 0) {
  throw new Error(`Assembled dist is missing required files:\n- ${missing.join('\n- ')}`);
}

console.log(`Successfully assembled dist/ (${requiredFiles.length} required files verified).`);
