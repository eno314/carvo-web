import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const siteDir = join(root, 'site');
const viewerDistDir = join(root, 'viewer', 'dist');
const outDir = join(root, 'dist');

const rawViewerBase = process.env.VITE_BASE_PATH ?? '/carvo-web/viewer/';
const normalizedViewerBase = `${rawViewerBase.startsWith('/') ? '' : '/'}${rawViewerBase}${rawViewerBase.endsWith('/') ? '' : '/'}`;
const siteBasePath = normalizedViewerBase.endsWith('/viewer/')
  ? normalizedViewerBase.slice(0, -'viewer/'.length)
  : '/';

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
  'assets/favicon-32.png',
  'assets/app-icon-192.png',
  'assets/apple-touch-icon.png',
  'assets/og-image.png',
  'assets/screenshots/01-record-standby.webp',
  'assets/screenshots/02-session-detail.webp',
  'assets/screenshots/03-recording-live.webp',
  'assets/screenshots/04-history-list.webp',
  'assets/screenshots/05-quick-review.webp',
  '.nojekyll',
];

function collectHtmlFiles(dir) {
  const results = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectHtmlFiles(fullPath));
    } else if (entry.isFile() && entry.name.endsWith('.html')) {
      results.push(fullPath);
    }
  }
  return results;
}

function verifyZeroJsInStaticSite(staticDir) {
  const violations = [];
  for (const htmlFile of collectHtmlFiles(staticDir)) {
    const html = readFileSync(htmlFile, 'utf8');
    if (/<script\b/i.test(html)) {
      violations.push(relative(root, htmlFile));
    }
  }
  if (violations.length > 0) {
    throw new Error(`Static site pages must remain zero-JS (<script> found in):\n- ${violations.join('\n- ')}`);
  }
}

function verifyNoPlaceholders(staticDir) {
  const violations = [];
  for (const htmlFile of collectHtmlFiles(staticDir)) {
    const html = readFileSync(htmlFile, 'utf8');
    if (/data-placeholder=/i.test(html)) {
      violations.push(relative(root, htmlFile));
    }
  }
  if (violations.length > 0) {
    throw new Error(`Unresolved data-placeholder attributes found in:\n- ${violations.join('\n- ')}`);
  }
}

function verifyInternalLinks(distRoot) {
  const broken = [];
  const attrPattern = /\b(?:href|src)="([^"]+)"/g;
  const htmlFiles = collectHtmlFiles(distRoot);

  for (const htmlFile of htmlFiles) {
    const html = readFileSync(htmlFile, 'utf8');
    let match;
    while ((match = attrPattern.exec(html)) !== null) {
      const rawRef = match[1].trim();
      if (
        rawRef === '' ||
        rawRef.startsWith('#') ||
        rawRef.startsWith('//') ||
        /^(?:https?:|mailto:|tel:|data:)/i.test(rawRef)
      ) {
        continue;
      }

      const cleanRef = rawRef.split('#')[0].split('?')[0];
      if (!cleanRef) continue;

      let targetPath;
      if (cleanRef.startsWith('/')) {
        if (!cleanRef.startsWith(siteBasePath)) {
          broken.push(`${relative(distRoot, htmlFile)} -> ${rawRef} (outside base path ${siteBasePath})`);
          continue;
        }
        targetPath = resolve(distRoot, cleanRef.slice(siteBasePath.length));
      } else {
        targetPath = resolve(dirname(htmlFile), cleanRef);
      }

      const relToDist = relative(distRoot, targetPath);
      if (relToDist.startsWith('..')) {
        broken.push(`${relative(distRoot, htmlFile)} -> ${rawRef} (escapes dist/)`);
        continue;
      }

      let candidate = targetPath;
      if (cleanRef.endsWith('/') || (existsSync(candidate) && statSync(candidate).isDirectory())) {
        candidate = join(candidate, 'index.html');
      }

      if (!existsSync(candidate)) {
        broken.push(`${relative(distRoot, htmlFile)} -> ${rawRef}`);
      }
    }
  }

  if (broken.length > 0) {
    throw new Error(`Broken internal links/assets detected in dist/:\n- ${broken.join('\n- ')}`);
  }
  return htmlFiles.length;
}

if (!existsSync(siteDir)) {
  throw new Error(`Missing site directory: ${siteDir}`);
}
if (!existsSync(viewerDistDir)) {
  throw new Error(`Missing viewer build directory: ${viewerDistDir}. Run "npm run build" in viewer/ first.`);
}

verifyZeroJsInStaticSite(siteDir);
verifyNoPlaceholders(siteDir);

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

cpSync(siteDir, outDir, { recursive: true });
cpSync(viewerDistDir, join(outDir, 'viewer'), { recursive: true });
writeFileSync(join(outDir, '.nojekyll'), '');

const missing = requiredFiles.filter((rel) => !existsSync(join(outDir, rel)));
if (missing.length > 0) {
  throw new Error(`Assembled dist is missing required files:\n- ${missing.join('\n- ')}`);
}

const verifiedHtmlCount = verifyInternalLinks(outDir);

console.log(
  `Successfully assembled dist/ (${requiredFiles.length} required files, ${verifiedHtmlCount} HTML files, 0 broken links, 0 placeholders, static site zero-JS verified).`,
);
