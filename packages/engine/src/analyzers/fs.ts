import fs from 'node:fs';
import path from 'node:path';

export const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'out',
  '.next',
  '.nuxt',
  'coverage',
  'vendor',
  'target',
  '__pycache__',
  '.venv',
  'venv',
  '.idea',
  '.vscode',
  '.turbo',
  '.cache',
  'tmp',
  '.voyage',
  'bin',
  'obj',
]);

export const CODE_EXT = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs',
  '.py', '.go', '.java', '.kt', '.rb', '.php', '.cs', '.rs', '.scala',
]);

export interface FileEntry {
  abs: string;
  rel: string; // relative to repo root, posix
  ext: string;
  size: number;
}

export function toPosix(p: string): string {
  return p.split(path.sep).join('/');
}

export function walk(root: string, opts: { maxFiles?: number; maxFileSize?: number } = {}): FileEntry[] {
  const maxFiles = opts.maxFiles ?? 20000;
  const maxFileSize = opts.maxFileSize ?? 1_500_000;
  const out: FileEntry[] = [];
  const stack: string[] = [root];
  while (stack.length && out.length < maxFiles) {
    const dir = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (e.name.startsWith('.') && e.name !== '.env.example' && e.name !== '.env.sample') continue;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (IGNORED_DIRS.has(e.name)) continue;
        stack.push(abs);
      } else if (e.isFile()) {
        let size = 0;
        try {
          size = fs.statSync(abs).size;
        } catch {
          continue;
        }
        if (size > maxFileSize) continue;
        out.push({ abs, rel: toPosix(path.relative(root, abs)), ext: path.extname(e.name).toLowerCase(), size });
      }
    }
  }
  return out.sort((a, b) => a.rel.localeCompare(b.rel));
}

export function readText(abs: string): string {
  try {
    return fs.readFileSync(abs, 'utf8');
  } catch {
    return '';
  }
}

export function exists(p: string): boolean {
  try {
    fs.accessSync(p);
    return true;
  } catch {
    return false;
  }
}

export function countLines(text: string): number {
  if (!text) return 0;
  let n = 1;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) n++;
  return n;
}

export function readJson<T = any>(abs: string): T | undefined {
  try {
    return JSON.parse(fs.readFileSync(abs, 'utf8')) as T;
  } catch {
    return undefined;
  }
}
