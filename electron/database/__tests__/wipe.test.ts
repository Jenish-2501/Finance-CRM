// Reset-to-blank cycle tests: automatic backup, business rows wiped, passcode
// and schema history preserved, boot defaults re-seeded.
// Run: npm run test:wipe (tsx, isolated temp userData — never the real DB).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initDatabase, closeDatabase, getSqlite } from '../index.js';
import { Repositories } from '../repositories/repositories.js';
import { wipeAllData, WIPE_TABLES, validateBackupFile } from '../../services/backupService.js';
import { changePasscode, verifyPasscode, resetAuthThrottle } from '../../services/authService.js';

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

const now = () => new Date().toISOString();

const marker = (name: string) => ({
  id: 'cust-wipe-1',
  customer_name: name,
  customer_number: 'C-W1',
  pan: 'ABCDE1234F',
  gst_number: '24ABCDE1234F1Z5',
  mobile: '9999999999',
  address: 'Addr',
  city: 'Surat',
  state: 'Gujarat',
  country: 'India',
  postal_code: '395001',
  bank_details: null,
  credit_limit: null,
  is_active: true,
  created_at: now(),
  updated_at: now(),
});

function count(table: string): number {
  const row = getSqlite().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number };
  return row.n;
}

function customerNames(): string[] {
  return (Repositories.customers.findAll() as Array<Record<string, unknown>>).map(
    (c) => c.customer_name as string
  );
}

// 1. Wipe: business data gone, passcode + migrations intact, defaults re-seeded.
{
  const dir = tempDir('maruti-wipe-');
  const downloads = tempDir('maruti-wipe-downloads-');
  initDatabase(dir);

  Repositories.customers.upsert(marker('Wipe Marker'));
  assert.deepEqual(customerNames(), ['Wipe Marker']);
  getSqlite().prepare("UPDATE business_settings SET business_name = 'Changed Before Wipe'").run();

  // The owner passcode must survive the wipe.
  resetAuthThrottle();
  assert.equal(changePasscode('1234', '5678').ok, true);
  assert.equal(verifyPasscode('5678').ok, true);

  const result = wipeAllData(dir, downloads, new Date('2026-11-24T10:15:00'));
  assert.equal(result.ok, true);
  assert.ok(result.file, 'download copy path returned');
  assert.ok(fs.existsSync(result.file!), 'download copy exists');
  assert.match(
    path.basename(result.file!),
    /^maruti-backup-before-reset-2026-11-24-1015\.sqlite$/
  );
  assert.deepEqual(validateBackupFile(result.file!), { ok: true }, 'backup copy is restorable');

  // The automatic backup is a real, restorable snapshot taken BEFORE the wipe.
  assert.ok(fs.existsSync(path.join(dir, 'backups')), 'retained backup folder exists');

  // Every transactional table is empty.
  const transactional = WIPE_TABLES.filter((t) => t !== 'business_settings' && t !== 'uoms');
  for (const table of transactional) {
    assert.equal(count(table), 0, `${table} empty after wipe`);
  }

  // Passcode row + schema history survive; boot defaults are re-seeded.
  assert.ok(count('auth_settings') >= 1, 'auth_settings kept');
  assert.ok(count('_migrations') >= 26, '_migrations kept');
  assert.equal(count('business_settings'), 1, 'business defaults re-seeded once');
  assert.equal(count('uoms'), 4, 'standard UOMs re-seeded');

  resetAuthThrottle();
  assert.equal(verifyPasscode('5678').ok, true, 'owner passcode still works');
  assert.equal(verifyPasscode('1234').ok, false, 'old passcode not restored');
  closeDatabase();
  console.log('W-1 wipe cycle with automatic backup: OK');
}

// 2. No downloads dir supplied: the retained backup alone gates the wipe.
{
  const dir = tempDir('maruti-wipe-nodl-');
  initDatabase(dir);
  Repositories.customers.upsert(marker('Second Marker'));

  const result = wipeAllData(dir);
  assert.equal(result.ok, true);
  assert.ok(result.file && result.file.includes(`${path.sep}backups${path.sep}`));
  assert.equal(count('customers'), 0);
  closeDatabase();
  console.log('W-2 wipe without downloads copy: OK');
}

console.log('wipe.test: all assertions passed');
