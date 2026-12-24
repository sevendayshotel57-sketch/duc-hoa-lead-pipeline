import fs from 'node:fs';
import path from 'node:path';

const ROOT_DIR = process.cwd();
const OUTPUT_FILENAME = 'gemini-project-context.txt';
const OUTPUT_PATH = path.resolve(ROOT_DIR, OUTPUT_FILENAME);
const MAX_FILE_SIZE_BYTES = 500 * 1024;
const MAX_CONFIG_JSON_BYTES = 20 * 1024;

const SKIP_DIR_NAMES = new Set([
  'node_modules',
  '.git',
  '.next',
  'dist',
  'build',
  'out',
  'coverage',
  '.vercel',
  '.turbo',
  '.cache',
  '__pycache__',
  '.venv',
  'venv',
  '.vscode',
]);

const BROWSER_PROFILE_DIR_RE =
  /chrome|chromium|puppeteer|playwright|browser[-_]?data|user[-_]?data|profile/i;

const SENSITIVE_FILE_RE =
  /cookie|secret|credential|token|session|\.pem$|\.key$/i;

const EXCLUDED_EXACT_FILES = new Set([
  OUTPUT_FILENAME.toLowerCase(),
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
]);

const EXCLUDED_SUFFIXES = [
  '.min.js',
  '.min.css',
  '.map',
  '.tsbuildinfo',
  '.xlsx',
  '.xls',
  '.csv',
  '.sqlite',
  '.sqlite3',
  '.sqlite-wal',
  '.sqlite-shm',
  '.sqlite-journal',
  '.db',
  '.db-wal',
  '.db-shm',
  '.db-journal',
  '.bak',
  '.log',
  '.zip',
  '.tar',
  '.gz',
  '.7z',
  '.rar',
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.ico',
  '.svg',
  '.bmp',
  '.mp4',
  '.mp3',
  '.wav',
  '.pdf',
  '.woff',
  '.woff2',
  '.ttf',
  '.eot',
  '.otf',
];

const ALLOWED_JSON_EXACT = new Set([
  'package.json',
  'tsconfig.json',
  'vercel.json',
  'nodemon.json',
]);

const ALLOWED_SOURCE_EXTS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.py',
  '.html',
  '.css',
  '.scss',
  '.prisma',
  '.sql',
  '.md',
  '.bat',
  '.ps1',
  '.sh',
  '.yaml',
  '.yml',
]);

const ALLOWED_EXACT_DOTFILES = new Set(['.env.example', '.gitignore']);

const SECRET_PATTERNS = [
  /AIza[0-9A-Za-z_-]{35}/g,
  /AQ\.[0-9A-Za-z._-]{30,}/g,
  /AKIA[0-9A-Z]{16}/g,
  /gh[pousr]_[0-9A-Za-z]{36,}/g,
  /sk-[0-9A-Za-z_-]{20,}/g,
];

function safeExists(targetPath) {
  try {
    return fs.existsSync(targetPath);
  } catch {
    return false;
  }
}

function safeReaddir(dirPath) {
  try {
    return fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return null;
  }
}

function safeStat(filePath) {
  try {
    return fs.statSync(filePath);
  } catch {
    return null;
  }
}

function safeReadUtf8(filePath) {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
}

function toPosixRel(absPath) {
  return path.relative(ROOT_DIR, absPath).split(path.sep).join('/');
}

function formatKb(bytes) {
  return (bytes / 1024).toFixed(1);
}

function isSkippedDirectory(name, absPath) {
  const lower = name.toLowerCase();
  if (SKIP_DIR_NAMES.has(lower)) {
    return true;
  }
  if (BROWSER_PROFILE_DIR_RE.test(name)) {
    return true;
  }
  if (safeExists(path.join(absPath, 'Local State'))) {
    return true;
  }
  if (safeExists(path.join(absPath, 'Default', 'Preferences'))) {
    return true;
  }
  return false;
}

function shouldExcludeFile(name, sizeBytes) {
  const lower = name.toLowerCase();
  if (EXCLUDED_EXACT_FILES.has(lower)) {
    return true;
  }
  if ((lower === '.env' || lower.startsWith('.env.')) && lower !== '.env.example') {
    return true;
  }
  if (SENSITIVE_FILE_RE.test(name)) {
    return true;
  }
  for (const suffix of EXCLUDED_SUFFIXES) {
    if (lower.endsWith(suffix)) {
      return true;
    }
  }
  if (lower.endsWith('.sqlite') || lower.includes('.sqlite-')) {
    return true;
  }
  if (ALLOWED_EXACT_DOTFILES.has(lower)) {
    return false;
  }
  if (lower.endsWith('.json')) {
    if (ALLOWED_JSON_EXACT.has(lower)) {
      return false;
    }
    if (/^tsconfig\..+\.json$/i.test(name)) {
      return false;
    }
    if (/config/i.test(name) && sizeBytes < MAX_CONFIG_JSON_BYTES) {
      return false;
    }
    return true;
  }
  const ext = path.extname(lower);
  if (ALLOWED_SOURCE_EXTS.has(ext)) {
    return false;
  }
  return true;
}

function redactSecrets(text) {
  let count = 0;
  let result = text;
  for (const pattern of SECRET_PATTERNS) {
    pattern.lastIndex = 0;
    result = result.replace(pattern, () => {
      count += 1;
      return '[REDACTED_SECRET]';
    });
  }
  return { text: result, count };
}

function readPackageSummary() {
  const pkgPath = path.join(ROOT_DIR, 'package.json');
  const raw = safeReadUtf8(pkgPath);
  if (!raw) {
    return {
      name: path.basename(ROOT_DIR),
      version: 'unknown',
      scripts: {},
      dependencies: {},
      devDependencies: {},
    };
  }
  try {
    const parsed = JSON.parse(raw);
    return {
      name: parsed.name || path.basename(ROOT_DIR),
      version: parsed.version || 'unknown',
      scripts: parsed.scripts || {},
      dependencies: parsed.dependencies || {},
      devDependencies: parsed.devDependencies || {},
    };
  } catch {
    return {
      name: path.basename(ROOT_DIR),
      version: 'unknown',
      scripts: {},
      dependencies: {},
      devDependencies: {},
    };
  }
}

const treeLines = [];
const collectedFiles = [];
let totalOmittedFiles = 0;
let totalSkippedDirs = 0;

function walkDirectory(dirPath, prefix) {
  const entries = safeReaddir(dirPath);
  if (!entries) {
    treeLines.push(`${prefix}[unreadable directory]`);
    return;
  }

  const dirs = [];
  const files = [];

  for (const entry of entries) {
    if (entry.isDirectory()) {
      dirs.push(entry.name);
    } else if (entry.isFile()) {
      files.push(entry.name);
    }
  }

  dirs.sort((a, b) => a.localeCompare(b, 'en'));
  files.sort((a, b) => a.localeCompare(b, 'en'));

  const visibleItems = [];
  let omittedHere = 0;

  for (const dirName of dirs) {
    const absDir = path.join(dirPath, dirName);
    const skipped = isSkippedDirectory(dirName, absDir);
    visibleItems.push({ kind: 'dir', name: dirName, absPath: absDir, skipped });
  }

  for (const fileName of files) {
    const absFile = path.join(dirPath, fileName);
    const stat = safeStat(absFile);
    if (!stat) {
      omittedHere += 1;
      totalOmittedFiles += 1;
      continue;
    }
    if (shouldExcludeFile(fileName, stat.size)) {
      omittedHere += 1;
      totalOmittedFiles += 1;
      continue;
    }
    visibleItems.push({
      kind: 'file',
      name: fileName,
      absPath: absFile,
      sizeBytes: stat.size,
    });
  }

  const hasOmittedSummary = omittedHere > 0;
  const totalLinesHere = visibleItems.length + (hasOmittedSummary ? 1 : 0);

  for (let i = 0; i < visibleItems.length; i += 1) {
    const item = visibleItems[i];
    const isLast = i === totalLinesHere - 1;
    const connector = isLast ? '`-- ' : '|-- ';
    const childPrefix = prefix + (isLast ? '    ' : '|   ');

    if (item.kind === 'dir') {
      if (item.skipped) {
        totalSkippedDirs += 1;
        treeLines.push(`${prefix}${connector}${item.name}/ [skipped]`);
      } else {
        treeLines.push(`${prefix}${connector}${item.name}/`);
        walkDirectory(item.absPath, childPrefix);
      }
    } else {
      const oversizeTag =
        item.sizeBytes > MAX_FILE_SIZE_BYTES ? ' [skipped > 500 KB]' : '';
      treeLines.push(
        `${prefix}${connector}${item.name} (${formatKb(item.sizeBytes)} KB)${oversizeTag}`
      );
      collectedFiles.push({
        absPath: item.absPath,
        relPath: toPosixRel(item.absPath),
        sizeBytes: item.sizeBytes,
      });
    }
  }

  if (hasOmittedSummary) {
    treeLines.push(
      `${prefix}\`-- [omitted ${omittedHere} excluded/data files]`
    );
  }
}

function formatKeyValueMap(mapObj) {
  const keys = Object.keys(mapObj || {}).sort((a, b) => a.localeCompare(b, 'en'));
  if (keys.length === 0) {
    return ['  (none)'];
  }
  return keys.map((k) => `  - ${k}: ${mapObj[k]}`);
}

function main() {
  const pkg = readPackageSummary();
  treeLines.push(`${path.basename(ROOT_DIR)}/`);
  walkDirectory(ROOT_DIR, '');

  collectedFiles.sort((a, b) => a.relPath.localeCompare(b.relPath, 'en'));

  let totalRedactions = 0;
  let packedFileCount = 0;
  let skippedOversizeCount = 0;
  const sourceSections = [];

  for (const file of collectedFiles) {
    if (file.sizeBytes > MAX_FILE_SIZE_BYTES) {
      skippedOversizeCount += 1;
      sourceSections.push(
        `=== FILE: ${file.relPath} (SKIPPED: ${formatKb(file.sizeBytes)} KB > 500 KB limit) ===`
      );
      continue;
    }

    const raw = safeReadUtf8(file.absPath);
    if (raw === null) {
      skippedOversizeCount += 1;
      sourceSections.push(
        `=== FILE: ${file.relPath} (SKIPPED: unreadable file) ===`
      );
      continue;
    }

    const { text: safeText, count } = redactSecrets(raw);
    totalRedactions += count;
    packedFileCount += 1;

    const lineCount = safeText.length === 0 ? 0 : safeText.split(/\r?\n/).length;
    sourceSections.push(
      `=== FILE: ${file.relPath} (${lineCount} lines | ${formatKb(file.sizeBytes)} KB) ===\n${safeText}`
    );
  }

  const headerLines = [
    '# PROJECT SNAPSHOT',
    `Project: ${pkg.name}`,
    `Version: ${pkg.version}`,
    `Generated At: ${new Date().toISOString()}`,
    `Node Version: ${process.version}`,
    `Packed Source Files: ${packedFileCount}`,
    `Skipped Oversize/Unreadable Files: ${skippedOversizeCount}`,
    `Skipped Directories: ${totalSkippedDirs}`,
    `Omitted Excluded/Data Files: ${totalOmittedFiles}`,
    `Secret Redactions Applied: ${totalRedactions}`,
    '',
    'Scripts:',
    ...formatKeyValueMap(pkg.scripts),
    '',
    'Dependencies:',
    ...formatKeyValueMap(pkg.dependencies),
    '',
    'DevDependencies:',
    ...formatKeyValueMap(pkg.devDependencies),
    '',
    '## 1. DIRECTORY TREE',
    ...treeLines,
    '',
    '## 2. SOURCE CODE',
    '',
  ];

  const finalOutput = headerLines.join('\n') + sourceSections.join('\n\n') + '\n';

  try {
    fs.writeFileSync(OUTPUT_PATH, finalOutput, 'utf8');
  } catch (err) {
    console.error('Failed to write snapshot file:', err?.message || err);
    process.exit(1);
  }

  const writtenStat = safeStat(OUTPUT_PATH);
  const finalSizeKb = writtenStat
    ? formatKb(writtenStat.size)
    : formatKb(Buffer.byteLength(finalOutput, 'utf8'));

  console.log(`SNAPSHOT_PATH=${OUTPUT_PATH}`);
  console.log(`SNAPSHOT_SIZE_KB=${finalSizeKb}`);
  console.log(`PACKED_FILES=${packedFileCount}`);
  console.log(`SKIPPED_OVERSIZE=${skippedOversizeCount}`);
  console.log(`OMITTED_FILES=${totalOmittedFiles}`);
  console.log(`SKIPPED_DIRS=${totalSkippedDirs}`);
  console.log(`REDACTIONS=${totalRedactions}`);
}

main();
