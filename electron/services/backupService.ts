import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import { getSqlite, initDatabase, closeDatabase } from '../database/index.js';
import { getDatabaseFilePath } from '../database/client.js';
import { ensureSystemDefaults } from './systemSeed.js';
import { nextBackupPath, pruneBackups } from '../utils/backupPaths.js';
import { getUserDataDir } from '../utils/appPaths.js';
import { logger } from '../utils/logger.js';

export { nextBackupPath, pruneBackups };

// SQLite-safe backup using VACUUM INTO (transaction-aware snapshot,
// unlike naive file copy of a live DB under WAL). Backups live outside
// the active database file: <userData>/backups/app-YYYY-MM-DD-HHmm.sqlite
// The directory is injectable so the reset flow can snapshot a caller-supplied
// userData dir in plain-Node tests (same pattern as restoreDatabaseFromFile).
export function createBackup(backupsDirArg?: string): { ok: boolean; file?: string } {
  const backupsDir = backupsDirArg ?? path.join(getUserDataDir(), 'backups');
  fs.mkdirSync(backupsDir, { recursive: true });

  const file = nextBackupPath(backupsDir);

  try {
    const sqlite = getSqlite();
    // VACUUM INTO is atomic and safe against concurrent readers.
    // The target is guaranteed fresh (nextBackupPath), since VACUUM INTO
    // refuses to overwrite an existing file.
    sqlite.prepare('VACUUM INTO ?').run(file);
    pruneBackups(backupsDir);
    logger.info('database.backup_created', { count: fs.readdirSync(backupsDir).length });
    return { ok: true, file };
  } catch (err) {
    logger.error('database.backup_failed', {});
    return { ok: false };
  }
}

export function getActiveDatabasePath(): string | null {
  return getDatabaseFilePath();
}

// A backup is restorable only if it is an intact SQLite file holding the core
// Maruti Infotech tables. Older versions are fine — initDatabase migrates forward
// after the replace. Checked on a read-only probe; the live DB is untouched.
const CORE_RESTORE_TABLES = [
  'business_settings',
  'uoms',
  'customers',
  'products',
  'invoices',
  'audit_logs',
];

export function validateBackupFile(filePath: string): { ok: boolean; error?: string } {
  let probe: Database.Database | null = null;
  try {
    probe = new Database(filePath, { readonly: true });
    const check = probe.prepare('PRAGMA integrity_check').all() as Array<{ integrity_check: string }>;
    if (check.map((r) => r.integrity_check).join('; ').toLowerCase() !== 'ok') {
      return { ok: false, error: 'INVALID_BACKUP' };
    }
    const names = new Set(
      (probe.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>).map(
        (r) => r.name
      )
    );
    for (const t of CORE_RESTORE_TABLES) {
      if (!names.has(t)) return { ok: false, error: 'INVALID_BACKUP' };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: 'INVALID_BACKUP' };
  } finally {
    try {
      probe?.close();
    } catch {
      // ignore close errors on a probe handle
    }
  }
}

export interface RestoreResult {
  ok: boolean;
  error?: string;
  safetyFile?: string;
}

// Replace the live database with a validated backup file, overriding current
// data. Safety first: the current file is copied aside BEFORE the replace, and
// if reopening fails the safety copy is rolled back. userDataDir is explicit
// (not read from app state) so this stays unit-testable without Electron.
export function restoreDatabaseFromFile(sourceFile: string, userDataDir: string): RestoreResult {
  const activeFile = getDatabaseFilePath();
  if (!activeFile) return { ok: false, error: 'NO_ACTIVE_DB' };
  try {
    if (fs.realpathSync(sourceFile) === fs.realpathSync(activeFile)) return { ok: true };
  } catch {
    // Either path is unreadable — validation below reports it.
  }
  if (!validateBackupFile(sourceFile).ok) return { ok: false, error: 'INVALID_BACKUP' };

  try {
    getSqlite().prepare('PRAGMA wal_checkpoint(TRUNCATE)').run();
  } catch {
    // best effort — closeDatabase below still releases the handle
  }
  closeDatabase();

  const backupsDir = path.join(userDataDir, 'backups');
  fs.mkdirSync(backupsDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const safetyFile = path.join(backupsDir, `pre-restore-${stamp}.sqlite`);
  try {
    fs.copyFileSync(activeFile, safetyFile);
    for (const suffix of ['-wal', '-shm', '-journal']) {
      try {
        fs.rmSync(`${activeFile}${suffix}`, { force: true });
      } catch {
        // ignore sidecar cleanup failures
      }
    }
    fs.copyFileSync(sourceFile, activeFile);
  } catch {
    logger.error('backup.restore_replace_failed', {});
    return { ok: false, error: 'RESTORE_FAILED' };
  }

  try {
    initDatabase(userDataDir);
    pruneBackups(backupsDir);
    return { ok: true, safetyFile };
  } catch {
    logger.error('backup.restore_reopen_failed', {});
    try {
      closeDatabase();
      fs.copyFileSync(safetyFile, activeFile);
      initDatabase(userDataDir);
    } catch {
      // rollback itself failed — operator attention required
    }
    return { ok: false, error: 'RESTORE_FAILED' };
  }
}

// ---------------------------------------------------------------------------
// Reset-to-blank. The owner passcode gate lives in the IPC handler; this is
// the storage half: automatic backup first, then every BUSINESS row is
// deleted. `auth_settings` (the passcodes) and `_migrations` (schema history)
// survive, and the system defaults (business settings + the 4 standard UOMs)
// are re-seeded so the app still boots into a usable blank state.
// ---------------------------------------------------------------------------
export const WIPE_TABLES = [
  'audit_logs',
  'invoices',
  'invoice_items',
  'invoice_allocations',
  'invoice_payments',
  'invoice_series',
  'business_settings',
  'uoms',
  'customer_product_prices',
  'customer_price_history',
  'customers',
  'stock_receipts',
  'stock_receipt_items',
  'inventory_movements',
  'customer_inventory_movements',
  'dispatch_documents',
  'language_overrides',
  'products',
  'product_units',
  'product_prices'
] as const;

export interface WipeResult {
  ok: boolean;
  /** Path of the backup copy handed to the user (Downloads when available). */
  file?: string;
  error?: string;
}

/** `maruti-backup-before-reset-YYYY-MM-DD-HHmm.sqlite`, uniquified. */
function resetBackupPath(downloadsDir: string, now: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
  let file = path.join(downloadsDir, `maruti-backup-before-reset-${stamp}.sqlite`);
  let n = 1;
  while (fs.existsSync(file)) {
    file = path.join(downloadsDir, `maruti-backup-before-reset-${stamp}-${n}.sqlite`);
    n += 1;
  }
  return file;
}

/**
 * Back up, then wipe all business data. Nothing is deleted unless the backup
 * (retained under <userDataDir>/backups) and — when a downloads directory is
 * supplied — the user-facing copy both succeed. `ensureSystemDefaults()`
 * re-seeds the boot rows (never demo/transactional data).
 */
export function wipeAllData(userDataDir: string, downloadsDir?: string, now: Date = new Date()): WipeResult {
  const backup = createBackup(path.join(userDataDir, 'backups'));
  if (!backup.ok || !backup.file) {
    logger.error('database.wipe_backup_failed', {});
    return { ok: false, error: 'BACKUP_FAILED' };
  }

  let file = backup.file;
  if (downloadsDir) {
    try {
      fs.mkdirSync(downloadsDir, { recursive: true });
      file = resetBackupPath(downloadsDir, now);
      fs.copyFileSync(backup.file, file);
      logger.info('database.wipe_backup_copied', { file });
    } catch {
      logger.error('database.wipe_backup_copy_failed', {});
      return { ok: false, error: 'BACKUP_COPY_FAILED', file: backup.file };
    }
  }

  const sqlite = getSqlite();
  try {
    // FK enforcement off so delete order cannot matter; delete order below is
    // already child-first, but old/partial schemas must never block a reset.
    sqlite.pragma('foreign_keys = OFF');
    const wipe = sqlite.transaction(() => {
      for (const table of WIPE_TABLES) {
        const exists = sqlite
          .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
          .get(table);
        if (exists) sqlite.prepare(`DELETE FROM ${table}`).run();
      }
    });
    wipe();
    logger.info('database.wiped', { userDataDir });
  } catch {
    logger.error('database.wipe_failed', {});
    return { ok: false, error: 'WIPE_FAILED', file };
  } finally {
    try {
      sqlite.pragma('foreign_keys = ON');
    } catch {
      // already closed/failed handle — nothing more to restore
    }
  }

  try {
    ensureSystemDefaults();
  } catch {
    logger.error('database.wipe_seed_failed', {});
    return { ok: false, error: 'SEED_FAILED', file };
  }

  return { ok: true, file };
}
