import fs from 'node:fs';
import path from 'node:path';
import * as XLSX from 'xlsx';
import { classifyAndNormalizeAnyEmail } from '@/lib/email-extractor';

const SUPPRESSED_FILE_PATH = path.resolve(process.cwd(), 'backups', 'suppressed-emails.json');

interface SuppressedStorePayload {
  emails: string[];
  updatedAt: string;
  lastSourceNote?: string;
}

const globalForSuppression = globalThis as unknown as {
  __ducHoaSuppressedSet?: Set<string>;
  __ducHoaSuppressedMeta?: { updatedAt: string | null; lastSourceNote: string | null };
};

function ensureBackupsDir(): void {
  const dir = path.dirname(SUPPRESSED_FILE_PATH);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function normalizeEmailForSuppression(raw: string): string[] {
  const trimmed = String(raw || '').trim().toLowerCase();
  if (!trimmed || !trimmed.includes('@')) return [];
  const norm = classifyAndNormalizeAnyEmail(trimmed);
  if (!norm.valid || !norm.email) return [];
  const out = new Set<string>([norm.email.toLowerCase()]);
  if (norm.canonicalKey) out.add(norm.canonicalKey.toLowerCase());
  return Array.from(out);
}

function loadSuppressedFromDisk(): void {
  if (globalForSuppression.__ducHoaSuppressedSet) return;
  const set = new Set<string>();
  let updatedAt: string | null = null;
  let lastSourceNote: string | null = null;

  try {
    if (fs.existsSync(SUPPRESSED_FILE_PATH)) {
      const raw = fs.readFileSync(SUPPRESSED_FILE_PATH, 'utf8');
      const parsed = JSON.parse(raw) as Partial<SuppressedStorePayload>;
      if (Array.isArray(parsed.emails)) {
        for (const e of parsed.emails) {
          const clean = String(e || '').trim().toLowerCase();
          if (clean && clean.includes('@')) set.add(clean);
        }
      }
      if (typeof parsed.updatedAt === 'string') updatedAt = parsed.updatedAt;
      if (typeof parsed.lastSourceNote === 'string') lastSourceNote = parsed.lastSourceNote;
    }
  } catch {
    // Ignore malformed file and start clean in memory
  }

  globalForSuppression.__ducHoaSuppressedSet = set;
  globalForSuppression.__ducHoaSuppressedMeta = { updatedAt, lastSourceNote };
}

function saveSuppressedToDisk(set: Set<string>, sourceNote?: string): SuppressedStorePayload {
  ensureBackupsDir();
  const payload: SuppressedStorePayload = {
    emails: Array.from(set).sort(),
    updatedAt: new Date().toISOString(),
    lastSourceNote: sourceNote || globalForSuppression.__ducHoaSuppressedMeta?.lastSourceNote || undefined,
  };
  fs.writeFileSync(SUPPRESSED_FILE_PATH, JSON.stringify(payload, null, 2), 'utf8');
  globalForSuppression.__ducHoaSuppressedSet = set;
  globalForSuppression.__ducHoaSuppressedMeta = {
    updatedAt: payload.updatedAt,
    lastSourceNote: payload.lastSourceNote ?? null,
  };
  return payload;
}

export function getSuppressedEmailSet(): Set<string> {
  loadSuppressedFromDisk();
  return globalForSuppression.__ducHoaSuppressedSet!;
}

export function getSuppressedStats(): {
  totalCount: number;
  updatedAt: string | null;
  lastSourceNote: string | null;
  sample: string[];
} {
  const set = getSuppressedEmailSet();
  const meta = globalForSuppression.__ducHoaSuppressedMeta;
  return {
    totalCount: set.size,
    updatedAt: meta?.updatedAt ?? null,
    lastSourceNote: meta?.lastSourceNote ?? null,
    sample: Array.from(set).slice(0, 10),
  };
}

export function extractEmailsFromSuppressionInput(params: {
  rawText?: string;
  fileBuffers?: Array<{ fileName: string; buffer: Buffer }>;
}): string[] {
  const found = new Set<string>();
  const emailMatchRe = /[a-zA-Z0-9][a-zA-Z0-9._+-]{0,63}@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+/g;

  if (params.rawText) {
    for (const m of params.rawText.matchAll(emailMatchRe)) {
      for (const norm of normalizeEmailForSuppression(m[0])) {
        found.add(norm);
      }
    }
  }

  for (const file of params.fileBuffers || []) {
    const ext = file.fileName.toLowerCase();
    if (ext.endsWith('.csv') || ext.endsWith('.txt') || ext.endsWith('.tsv')) {
      const text = file.buffer.toString('utf8');
      for (const m of text.matchAll(emailMatchRe)) {
        for (const norm of normalizeEmailForSuppression(m[0])) {
          found.add(norm);
        }
      }
    } else {
      try {
        const wb = XLSX.read(file.buffer, { type: 'buffer' });
        for (const sheetName of wb.SheetNames) {
          const sheet = wb.Sheets[sheetName];
          if (!sheet) continue;
          const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '' });
          for (const row of rows) {
            if (!Array.isArray(row)) continue;
            for (const cell of row) {
              const str = String(cell ?? '');
              if (!str.includes('@')) continue;
              for (const m of str.matchAll(emailMatchRe)) {
                for (const norm of normalizeEmailForSuppression(m[0])) {
                  found.add(norm);
                }
              }
            }
          }
        }
      } catch {
        // Fallback to raw text scan if workbook parse fails
        const text = file.buffer.toString('utf8');
        for (const m of text.matchAll(emailMatchRe)) {
          for (const norm of normalizeEmailForSuppression(m[0])) {
            found.add(norm);
          }
        }
      }
    }
  }

  return Array.from(found);
}

export function addSuppressedEmails(
  emails: string[],
  sourceNote?: string
): { addedCount: number; totalCount: number; updatedAt: string } {
  const set = new Set<string>(getSuppressedEmailSet());
  const before = set.size;
  for (const raw of emails) {
    for (const norm of normalizeEmailForSuppression(raw)) {
      set.add(norm);
    }
  }
  const payload = saveSuppressedToDisk(set, sourceNote);
  return {
    addedCount: set.size - before,
    totalCount: set.size,
    updatedAt: payload.updatedAt,
  };
}

export function clearSuppressedEmails(): { totalCount: number } {
  saveSuppressedToDisk(new Set<string>(), 'Cleared');
  return { totalCount: 0 };
}
