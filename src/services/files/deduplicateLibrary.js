const { DatabaseSync } = require('node:sqlite');
const { Types } = require('mongoose');
const File = require('../../models/managedFile');
const Quota = require('../../models/fileQuota');
const store = require('./store');
const { lockOwner, readPayload, storageIdOf } = require('./sharedContent');
const { rehomePayload } = require('./rehomePayload');
const { expectedQuotas } = require('./quotaInventory');
const { inspectGeneratedXlsx } = require('./xlsxStorageIdentity');

const visible = { status: 'ready', retention: { $ne: 'temporary' }, expiresAt: null };
const snapshot = { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } };
const fields = '_id user originalName source size checksum storageId storageTimes contentKey';
const wanted = file => file.source === 'generated' && /\.xlsx$/i.test(file.originalName);
const isSameId = (left, right) => String(left) === String(right);

async function workbookKey(owner, id, apply) {
  return store.transaction(async session => {
    const file = await File.findOne({ ...visible, user: owner, _id: id }).select(fields).session(session);
    if (!file || !wanted(file)) return { key: null, backfill: false };
    const identity = inspectGeneratedXlsx(await readPayload(file, session));
    const key = identity?.key || null;
    if (file.contentKey && file.contentKey !== key) throw Error('XLSX_IDENTITY_MISMATCH: ' + id);
    if (apply && key && !file.contentKey) {
      await lockOwner(owner, session);
      await File.updateOne({ _id: id, user: owner }, { $set: { contentKey: key } }, { session, timestamps: false });
    }
    return { key, backfill: Boolean(key && !file.contentKey) };
  }, snapshot);
}

// One transaction for one pair of physical owners, irrespective of how many
// chat IDs point to them. No chat, attachment, provenance or result key is rewritten.
async function merge(owner, keepId, moveId, kind, apply) {
  return store.transaction(async session => {
    if (apply) await lockOwner(owner, session);
    const refs = await File.find({ ...visible, user: owner, _id: { $in: [keepId, moveId] } }).select(fields).session(session);
    const keep = refs.find(f => isSameId(f._id, keepId)), move = refs.find(f => isSameId(f._id, moveId));
    if (!keep || !move) return { stale: true, keepAlive: Boolean(keep), moveAlive: Boolean(move) };
    const dest = storageIdOf(keep), src = storageIdOf(move);
    if (isSameId(dest, src)) return { alreadyShared: true };

    const keepBytes = await readPayload(keep, session), moveBytes = await readPayload(move, session);
    if (kind === 'raw') {
      if (!keepBytes.equals(moveBytes)) throw Error('RAW_CONTENT_MISMATCH: ' + moveId);
    } else {
      const a = wanted(keep) && inspectGeneratedXlsx(keepBytes);
      const b = wanted(move) && inspectGeneratedXlsx(moveBytes);
      if (!a || !b || !a.canonical.equals(b.canonical)) throw Error('XLSX_CONTENT_MISMATCH: ' + moveId);
    }

    await rehomePayload({ owner, dest, src, size: move.size, session, apply });
    const result = { keepFile: String(keepId), duplicateFile: String(moveId), size: move.size, kind };
    return result;
  }, snapshot);
}

async function checkQuota(owner) {
  // Take both the inventory and the counter from the same snapshot, even while
  // uploads, derived caches and queued document jobs are changing the account.
  return store.transaction(async session => {
    const inventory = await expectedQuotas({ owner, session });
    const expected = inventory.get(String(owner)) || { bytes: 0, count: 0 };
    const quota = await Quota.findById(owner).session(session).lean();
    const actual = { bytes: quota?.bytes ?? 0, count: quota?.count ?? 0 };
    if (actual.bytes !== expected.bytes || actual.count !== expected.count) {
      throw Error(`QUOTA_MISMATCH owner=${owner} actual=${actual.bytes}/${actual.count} expected=${expected.bytes}/${expected.count} (bytes/files)`);
    }
    return actual;
  }, snapshot);
}

async function oneOwner(owner, apply, onCandidate) {
  // Empty SQLite filename selects a private temporary database, deleted on close.
  // Only IDs and digests are spooled. Uploaded bytes, names and chat text stay out.
  const index = new DatabaseSync('');
  const report = { owner: String(owner), scanned: 0, workbookKeys: 0, duplicates: 0, bytes: 0, concurrentChanges: 0 };
  try {
    index.exec(`CREATE TABLE refs(id TEXT PRIMARY KEY, payload TEXT, size INTEGER, checksum TEXT, workbook TEXT);
      CREATE INDEX raw_match ON refs(size,checksum,id);
      CREATE INDEX workbook_match ON refs(workbook,id);
      CREATE TABLE groups(id TEXT PRIMARY KEY, root TEXT);
      CREATE INDEX roots ON groups(root);`);
    const insert = index.prepare('INSERT INTO refs VALUES(?,?,?,?,?)');
    const group = index.prepare('INSERT OR IGNORE INTO groups VALUES(?,?)');
    const root = index.prepare('SELECT root FROM groups WHERE id=?');
    const unify = index.prepare('UPDATE groups SET root=? WHERE root=?');
    report.quotaBefore = await checkQuota(owner);
    const files = File.find({ ...visible, user: owner }).select('_id storageId size source checksum originalName').sort({ _id: 1 }).lean();
    for await (const f of files.cursor({ batchSize: 100 })) {
      const storage = String(storageIdOf(f));
      let key = null;
      if (wanted(f)) {
        const identity = await workbookKey(owner, f._id, apply);
        key = identity.key;
        if (identity.backfill) report.workbookKeys++;
      }
      insert.run(String(f._id), storage, f.size, f.checksum, key);
      group.run(storage, storage);
      report.scanned++;
    }
    for (const [kind, query] of [
      ['raw', 'SELECT id,payload,size,checksum AS match FROM refs ORDER BY size,checksum,id'],
      ['xlsx', 'SELECT id,payload,size,workbook AS match FROM refs WHERE workbook IS NOT NULL ORDER BY workbook,id'],
    ]) {
      let anchor;
      for (const row of index.prepare(query).iterate()) {
        if (!anchor || row.match !== anchor.match || row.size !== anchor.size) { anchor = row; continue; }
        const keepGroup = root.get(anchor.payload).root, moveGroup = root.get(row.payload).root;
        if (keepGroup === moveGroup) continue;
        const result = await merge(owner, anchor.id, row.id, kind, apply);
        if (result.stale) {
          // The oldest representative can disappear while the scan is running.
          // Carry the next live representative forward for the rest of this key.
          if (!result.keepAlive) anchor = result.moveAlive ? row : undefined;
          report.concurrentChanges++;
          continue;
        }
        unify.run(keepGroup, moveGroup);
        if (result.alreadyShared) continue;
        report.duplicates++;
        report.bytes += result.size;
        if (onCandidate) onCandidate({ owner: String(owner), ...result });
      }
    }
    report.quotaAfter = await checkQuota(owner);
    return report;
  } finally { index.close(); }
}

async function migrateDuplicates({ owner, apply = false, onCandidate, onOwner } = {}) {
  const totals = { mode: apply ? 'apply' : 'dry-run', owners: 0, scanned: 0, workbookKeys: 0, duplicates: 0, bytes: 0, concurrentChanges: 0 };
  let user = owner;
  if (user && !/^[a-f\d]{24}$/i.test(String(user))) throw Error('Invalid owner ID');
  if (user) user = new Types.ObjectId(String(user));
  let last;
  for (;;) {
    if (!owner) {
      const next = await File.findOne(last ? { user: { $gt: last } } : {}).select('user').sort({ user: 1 }).lean();
      if (!next) break;
      user = next.user;
    }
    const result = await oneOwner(user, apply, onCandidate);
    if (onOwner) onOwner(result);
    totals.owners++;
    for (const k of ['scanned', 'workbookKeys', 'duplicates', 'bytes', 'concurrentChanges']) totals[k] += result[k];
    if (owner) { Object.assign(totals, { quotaBefore: result.quotaBefore, quotaAfter: result.quotaAfter }); break; }
    last = user;
  }
  return totals;
}
module.exports = { migrateDuplicates };
