import { getSqlite } from '../database/index.js';
import { Repositories, type RepositoryKey } from '../database/repositories/repositories.js';
import { deleteRow, tableMap } from '../database/repositories/mappers.js';
import { assertPersistPayload, isRecord, isTextId } from '../utils/validate.js';
import { toAppError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';

// Atomic diff persistence. The renderer sends only affected entities;
// everything is written inside ONE SQLite transaction (all-or-nothing).
// Transactions stay short: pure DB writes only, no network/FS/user waits.
export function saveDiffTransaction(payload: Record<string, unknown[]>) {
  assertPersistPayload(payload);

  const db = getSqlite();
  const tx = db.transaction(() => {
    for (const [storeKey, entities] of Object.entries(payload)) {
      const repo = Repositories[storeKey as RepositoryKey];
      if (!repo) continue;
      for (const entity of entities) {
        repo.upsert(entity as Record<string, unknown>);
      }
    }
  });

  try {
    tx();
    return true;
  } catch (err) {
    logger.error('database.persist_failed', { keys: Object.keys(payload) });
    throw toAppError(err);
  }
}

/** One explicit row removal, addressed by its SQL table name. */
export interface ChangeSetDelete {
  table: string;
  id: string;
}

export interface ChangeSet {
  upserts?: Record<string, unknown[]>;
  deletes?: ChangeSetDelete[];
}

/**
 * Upserts AND deletes in one transaction — the channel edit/delete needs.
 *
 * Deletes run first, in the order the caller supplies them, so a parent row
 * is never removed while its FK children still point at it (invoice/child
 * tables have no ON DELETE CASCADE). Every table name is allow-listed against
 * the same schema map used by the repositories; the renderer cannot name an
 * arbitrary SQL table.
 */
export function applyChangesTransaction(payload: ChangeSet) {
  if (!isRecord(payload)) throw new Error('VALIDATION_FAILED:payload must be an object');
  const upserts = (payload.upserts ?? {}) as Record<string, unknown[]>;
  const deletes = (payload.deletes ?? []) as unknown[];
  if (!isRecord(upserts)) throw new Error('VALIDATION_FAILED:upserts must be an object');
  if (!Array.isArray(deletes) || deletes.length > 5000) {
    throw new Error('VALIDATION_FAILED:deletes must be an array (max 5000)');
  }
  if (Object.keys(upserts).length === 0 && deletes.length === 0) {
    throw new Error('VALIDATION_FAILED:nothing to persist');
  }
  if (Object.keys(upserts).length > 0) assertPersistPayload(upserts);

  const safeDeletes: ChangeSetDelete[] = deletes.map((d) => {
    if (!isRecord(d)) throw new Error('VALIDATION_FAILED:delete must be an object');
    if (typeof d.table !== 'string' || !Object.prototype.hasOwnProperty.call(tableMap, d.table)) {
      throw new Error('VALIDATION_FAILED:unknown table');
    }
    if (!isTextId(d.id)) throw new Error('VALIDATION_FAILED:delete id invalid');
    return { table: d.table, id: d.id };
  });

  const db = getSqlite();
  const tx = db.transaction(() => {
    for (const d of safeDeletes) deleteRow(d.table, d.id);
    for (const [storeKey, entities] of Object.entries(upserts)) {
      const repo = Repositories[storeKey as RepositoryKey];
      if (!repo) continue;
      for (const entity of entities) {
        repo.upsert(entity as Record<string, unknown>);
      }
    }
  });

  try {
    tx();
    return true;
  } catch (err) {
    logger.error('database.apply_changes_failed', {
      keys: Object.keys(upserts),
      deletes: safeDeletes.length,
    });
    throw toAppError(err);
  }
}

export function loadFullState(): Record<string, unknown> {
  const state: Record<string, unknown> = {};

  for (const [storeKey, repo] of Object.entries(Repositories)) {
    try {
      const rows = repo.findAll() as Record<string, unknown>[];

      if (storeKey === 'auditLogs') {
        state[storeKey] = rows;
      } else if (storeKey === 'businessSettings') {
        state[storeKey] = rows[0] ?? {};
      } else {
        const recordMap: Record<string, unknown> = {};
        for (const row of rows) {
          const id = row.id as string;
          if (id) recordMap[id] = row;
        }
        state[storeKey] = recordMap;
      }
    } catch (err) {
      logger.error('database.load_failed', { storeKey });
      throw toAppError(err);
    }
  }
  return state;
}
