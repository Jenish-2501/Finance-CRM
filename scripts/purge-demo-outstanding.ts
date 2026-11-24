// ---------------------------------------------------------------------------
// Demo data purge — removes every row planted by the (now deleted) demo seed
// for the "Shiv Fashion" outstanding demo, and rewinds the number counters it
// burned so the GST series stays gapless.
//
// Deletes (ids LIKE 'demo-%' or 'im-demo-%'):
//   invoice_payments, invoice_allocations, invoice_items, invoices,
//   stock_receipt_items, stock_receipts, inventory_movements,
//   customer_inventory_movements, dispatch_documents
// Counter rewind (only when no real bill/challan occupies the numbers):
//   business_settings.document_next_number -= demo challan count
//   invoice_series.next_number (the demo FY) -= demo invoice count
//
// Runs against the DEV database (dev.sqlite) of every known userData folder
// (the package was renamed react-example -> maruti-infotech; the app adopts
// the old folder's DB on next launch, so either or both may exist).
//
// Usage:
//   npx tsx scripts/purge-demo-outstanding.ts --dry   # plan only, no writes
//   npx tsx scripts/purge-demo-outstanding.ts         # purge + verify
//   npx tsx scripts/purge-demo-outstanding.ts C:\path\to\userData  # explicit
// ---------------------------------------------------------------------------
process.env.VITE_DEV_SERVER_URL ||= '1'; // resolveDatabaseFile: dev.sqlite, NEVER app.sqlite

import path from 'node:path';
import fs from 'node:fs';
import { closeDatabase, getSqlite, initDatabase } from '../electron/database/index.js';

const dry = process.argv.includes('--dry');
const argUser = process.argv.slice(2).find((a) => !a.startsWith('--'));
const appData = process.env.APPDATA || '';

// New name first, legacy folder second — both are purged when present.
const candidates = argUser
  ? [argUser]
  : ['maruti-infotech', 'react-example'].map((n) => path.join(appData, n));

interface PurgeResult { folder: string; dbFile: string; deleted: Record<string, number>; rewinds: string[] }

function purgeFolder(folder: string): PurgeResult | null {
  const dbFile = path.join(folder, 'database', 'dev.sqlite');
  if (!fs.existsSync(dbFile)) return null;

  initDatabase(folder);
  const db = getSqlite();

  // Children before parents (foreign_keys=ON).
  const tables = [
    'invoice_payments',
    'invoice_allocations',
    'invoice_items',
    'invoices',
    'stock_receipt_items',
    'stock_receipts',
    'inventory_movements',
    'customer_inventory_movements',
    'dispatch_documents'
  ];
  const like = "id LIKE 'demo-%' OR id LIKE 'im-demo-%'";

  const count = (table: string) =>
    (db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${like}`).get() as { n: number }).n;

  const before: Record<string, number> = {};
  for (const tb of tables) before[tb] = count(tb);
  const totalBefore = Object.values(before).reduce((s, n) => s + n, 0);

  const rewinds: string[] = [];
  const apply = () => {
    if (totalBefore === 0) return;

    // -- Counter rewind (inside the same transaction) ------------------------
    // The demo invoices/challans burned real series numbers; rewind them so
    // the GST numbering stays gapless — but only when no real bill or challan
    // occupies a number at or above the rewind point.
    const demoInvoices = db
      .prepare(`SELECT id, fy FROM invoices WHERE id LIKE 'demo-%'`)
      .all() as Array<{ id: string; fy: string }>;
    const demoChallans = db
      .prepare(`SELECT document_number FROM dispatch_documents WHERE id LIKE 'demo-%'`)
      .all() as Array<{ document_number: string }>;

    const fys = [...new Set(demoInvoices.map((i) => i.fy))];
    for (const fy of fys) {
      const series = db
        .prepare(`SELECT id, next_number FROM invoice_series WHERE fy = ?`)
        .get(fy) as { id: string; next_number: number } | undefined;
      if (!series) continue;
      const burn = demoInvoices.filter((i) => i.fy === fy).length;
      const rewindTo = series.next_number - burn;
      if (rewindTo < 1 || burn === 0) continue;
      const maxReal = db
        .prepare(
          `SELECT MAX(CAST(invoice_number AS INTEGER)) AS m FROM invoices
           WHERE fy = ? AND id NOT LIKE 'demo-%'`
        )
        .get(fy) as { m: number | null };
      if ((maxReal.m ?? 0) >= rewindTo) {
        rewinds.push(`invoice_series ${fy}: KEPT at ${series.next_number} (real bills occupy the burned numbers)`);
        continue;
      }
      if (!dry) {
        db.prepare(`UPDATE invoice_series SET next_number = ? WHERE id = ?`).run(rewindTo, series.id);
      }
      rewinds.push(`invoice_series ${fy}: ${series.next_number} -> ${rewindTo}`);
    }

    if (demoChallans.length > 0) {
      const settings = db
        .prepare(`SELECT document_next_number FROM business_settings LIMIT 1`)
        .get() as { document_next_number: number } | undefined;
      const burn = demoChallans.length;
      if (settings && Number.isInteger(settings.document_next_number)) {
        const rewindTo = settings.document_next_number - burn;
        if (rewindTo >= 1) {
          const maxReal = db
            .prepare(
              `SELECT MAX(CAST(document_number AS INTEGER)) AS m FROM dispatch_documents
               WHERE id NOT LIKE 'demo-%'`
            )
            .get() as { m: number | null };
          if ((maxReal.m ?? 0) >= rewindTo) {
            rewinds.push(`document_next_number: KEPT at ${settings.document_next_number} (real challans occupy the burned numbers)`);
          } else {
            if (!dry) {
              db.prepare(`UPDATE business_settings SET document_next_number = ?`).run(rewindTo);
            }
            rewinds.push(`document_next_number: ${settings.document_next_number} -> ${rewindTo}`);
          }
        }
      }
    }

    // -- Dependent real rows first --------------------------------------------
    // Rows created through the app while TESTING against the demo bills (e.g.
    // real payments posted on demo invoices, allocations onto demo challans)
    // FK-reference demo rows and must go before their parents. Only rows whose
    // own id is NOT demo-tagged are counted here — demo-tagged ones fall to the
    // pattern sweep below.
    const depLike = `(invoice_id IN (SELECT id FROM invoices WHERE ${like}))
      OR (customer_inventory_movement_id IN (SELECT id FROM customer_inventory_movements WHERE ${like}))`;
    const depCount = (tb: string, where: string) =>
      (db.prepare(`SELECT COUNT(*) AS n FROM ${tb} WHERE ${where}`).get() as { n: number }).n;
    const dependent = {
      invoice_payments: depCount(
        'invoice_payments',
        `invoice_id IN (SELECT id FROM invoices WHERE ${like}) AND NOT (${like})`
      ),
      invoice_allocations: depCount('invoice_allocations', `${depLike} AND NOT (${like})`),
      invoice_items: depCount(
        'invoice_items',
        `invoice_id IN (SELECT id FROM invoices WHERE ${like}) AND NOT (${like})`
      )
    };
    const depTotal = Object.values(dependent).reduce((s, n) => s + n, 0);
    if (depTotal > 0) {
      rewinds.push(
        `also deleting ${depTotal} app-created row(s) that reference demo bills: ` +
          Object.entries(dependent)
            .filter(([, n]) => n > 0)
            .map(([tb, n]) => `${tb}×${n}`)
            .join(', ')
      );
    }
    if (!dry) {
      db.prepare(`DELETE FROM invoice_payments WHERE invoice_id IN (SELECT id FROM invoices WHERE ${like})`).run();
      db.prepare(`DELETE FROM invoice_allocations WHERE ${depLike}`).run();
      db.prepare(`DELETE FROM invoice_items WHERE invoice_id IN (SELECT id FROM invoices WHERE ${like})`).run();
    }

    // -- Row deletion (writes happen only in a real run) -----------------------
    if (dry) return;
    for (const tb of tables) {
      db.prepare(`DELETE FROM ${tb} WHERE ${like}`).run();
    }
  };

  if (dry) {
    console.log(`\n[DRY] ${dbFile}`);
    for (const tb of tables) if (before[tb] > 0) console.log(`  would delete ${before[tb]} × ${tb}`);
    if (totalBefore === 0) console.log('  nothing to delete');
    apply(); // reads only — every write inside apply is dry-guarded
  } else {
    console.log(`\nPurging ${dbFile}`);
    db.transaction(apply)();
    // Verify nothing demo-tagged remains anywhere.
    let leftovers = 0;
    const deleted: Record<string, number> = {};
    for (const tb of tables) {
      deleted[tb] = before[tb];
      leftovers += count(tb);
    }
    if (leftovers > 0) throw new Error(`${leftovers} demo rows survived the purge — aborting.`);
    console.log(
      `Deleted: ${Object.entries(deleted)
        .filter(([, n]) => n > 0)
        .map(([tb, n]) => `${tb}×${n}`)
        .join(', ') || 'nothing (no demo rows found)'}`
    );
  }
  for (const r of rewinds) console.log(`  rewind: ${r}`);

  closeDatabase();
  return { folder, dbFile, deleted: before, rewinds };
}

console.log(`Demo data purge${dry ? ' (DRY RUN — no writes)' : ''}`);
const results = candidates.map(purgeFolder).filter((r): r is PurgeResult => r !== null);
if (results.length === 0) {
  console.log('No dev.sqlite found in any known userData folder — nothing to purge.');
}
if (!dry) {
  console.log('\nDone. Reload the Maruti Infotech desktop window (Ctrl+R) to see the cleaned data.');
}
