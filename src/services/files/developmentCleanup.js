// Maintenance for explicitly disposable development files. Never delete individual
// chunks independently: store.remove owns file status, caches, jobs and quota.
const File = require('../../models/managedFile');
const Chunk = require('../../models/fileChunk');
const Quota = require('../../models/fileQuota');
const Turn = require('../../models/chatTurn');
const DocumentJob = require('../../models/documentJob');
const store = require('./store');
const { storageIdOf, groupMembers } = require('./sharedContent');
const { expectedQuotas } = require('./quotaInventory');

function buildPlan(files, chunks, fraction = 0.5) {
  if (!Number.isFinite(fraction) || fraction <= 0 || fraction > 1) throw Error('Fraction must be greater than zero and at most one.');
  const metadata = new Map(files.map(file => [String(file._id), file]));
  const liveByStorage = new Map();
  for (const file of files) {
    if (file.status !== 'ready') continue;
    const storageId = String(storageIdOf(file));
    const group = liveByStorage.get(storageId) || [];
    group.push(file);
    liveByStorage.set(storageId, group);
  }
  const totalBytes = chunks.reduce((sum, row) => sum + row.bytes, 0);
  const targetBytes = Math.ceil(totalBytes * fraction);
  const candidates = [], unlinked = [];
  for (const row of chunks) {
    const storageId = String(row._id);
    const group = liveByStorage.get(storageId);
    if (!group) {
      unlinked.push({ fileId: storageId, bytes: row.bytes, chunks: row.count,
        reason: metadata.has(storageId) ? 'already-deleted-file' : 'missing-file-metadata' });
      continue;
    }
    const members = group.map(file => {
      if (!Number.isSafeInteger(file.size) || file.size < 1 ||
          !Number.isSafeInteger(file.derivedBytes || 0) || (file.derivedBytes || 0) < 0 ||
          String(file.user) !== String(group[0].user) || file.size !== group[0].size) {
        throw Error(`Invalid file metadata: ${file._id}`);
      }
      return { storageId, fileId: String(file._id), userId: String(file.user), name: file.originalName,
        size: file.size, derivedBytes: file.derivedBytes || 0, checksum: file.checksum };
    }).sort((a, b) => a.fileId.localeCompare(b.fileId));
    candidates.push({ storageId, members, chunkBytes: row.bytes, chunks: row.count });
  }
  // Free the requested amount by removing the fewest whole files. Equal-size
  // files have a deterministic order, so a saved plan can be reviewed/replayed.
  candidates.sort((a, b) => b.chunkBytes - a.chunkBytes || a.storageId.localeCompare(b.storageId));
  let selectedBytes = 0;
  const selected = [];
  for (const group of candidates) {
    if (selectedBytes >= targetBytes) break;
    for (const [i, member] of group.members.entries()) {
      selected.push({ ...member, chunkBytes: i === 0 ? group.chunkBytes : 0, chunks: i === 0 ? group.chunks : 0 });
    }
    selectedBytes += group.chunkBytes;
  }
  return { version: 1, fraction, totalBytes, targetBytes, selectedBytes,
    totalChunks: chunks.reduce((sum, row) => sum + row.count, 0),
    selectedChunks: selected.reduce((sum, file) => sum + file.chunks, 0),
    readyFiles: files.filter(file => file.status === 'ready').length,
    targetReached: selectedBytes >= targetBytes, files: selected, unlinked };
}

async function inventory(fraction) {
  const [files, chunks] = await Promise.all([
    File.find({}).select('_id user originalName size derivedBytes checksum status storageId').lean(),
    Chunk.aggregate([{ $group: { _id: '$file', bytes: { $sum: { $binarySize: '$data' } }, count: { $sum: 1 } } }]).option({ maxTimeMS: 60000 }),
  ]);
  return buildPlan(files, chunks, fraction);
}

async function assertIdle() {
  if (await Turn.exists({ status: { $in: ['queued', 'processing'] } }) ||
      await DocumentJob.exists({ status: { $in: ['queued', 'running'] } })) {
    throw Error('Active chat turns or document jobs found. Finish/stop them before development cleanup.');
  }
}

function assertSameFile(current, expected) {
  if (String(storageIdOf(current)) !== (expected.storageId || expected.fileId) ||
      String(current.user) !== expected.userId || current.size !== expected.size ||
      (current.derivedBytes || 0) !== expected.derivedBytes || current.checksum !== expected.checksum) {
    throw Error(`File changed since preview: ${expected.fileId}. Create a new plan.`);
  }
}

// New plans include every live reference to a selected payload. Version 1
// plans created before dedup remain valid if those references have not changed.
async function remainingMembers(group, session) {
  const { userId, storageId, fileId } = group[0];
  const id = storageId || fileId;
  const live = await File.find(groupMembers(userId, id)).session(session || null).lean();
  const expected = new Map(group.map(member => [member.fileId, member]));
  for (const file of live) {
    const member = expected.get(String(file._id));
    if (!member) throw Error(`File group changed since preview: ${id}. Create a new plan.`);
    assertSameFile(file, member);
  }
  // A migration could have moved a planned file to a different storage group.
  if (live.length < group.length) {
    const liveIds = new Set(live.map(file => String(file._id)));
    const missing = group.filter(member => !liveIds.has(member.fileId)).map(member => member.fileId);
    if (await File.exists({ _id: { $in: missing }, status: 'ready' }).session(session || null)) {
      throw Error(`File group changed since preview: ${id}. Create a new plan.`);
    }
  }
  return live;
}

async function apply(plan, onProgress = () => {}) {
  if (plan.version !== 1 || !Array.isArray(plan.files) || !plan.targetReached) throw Error('Invalid or incomplete cleanup plan.');
  const seen = new Set(), groups = new Map();
  for (const file of plan.files) {
    const storageId = file.storageId || file.fileId;
    if (!store.idOK(file.fileId) || !store.idOK(file.userId) || !store.idOK(storageId) || seen.has(file.fileId)) throw Error('Invalid or duplicate file ID in cleanup plan.');
    seen.add(file.fileId);
    const group = groups.get(storageId) || [];
    if (group.length && group[0].userId !== file.userId) throw Error('Invalid owner in cleanup plan.');
    group.push(file);
    groups.set(storageId, group);
  }
  await assertIdle();
  // Validate all remaining files and quota before deleting the first file.
  const owners = new Map();
  for (const group of groups.values()) {
    const live = await remainingMembers(group);
    if (!live.length) continue;
    const userId = group[0].userId;
    const owner = owners.get(userId) || { bytes: 0, count: 0 };
    owner.bytes += live[0].size + live.reduce((sum, file) => sum + (file.derivedBytes || 0), 0);
    owner.count++;
    owners.set(userId, owner);
  }
  for (const [userId, expected] of owners) {
    const quota = await Quota.findById(userId).lean();
    if (!quota || quota.bytes < expected.bytes || quota.count < expected.count) throw Error(`Quota is inconsistent for owner ${userId}; cleanup stopped before deletion.`);
  }
  let deletedFiles = 0, skippedFiles = 0, deletedChunkBytes = 0;
  for (const group of groups.values()) {
    await assertIdle();
    const deleted = await store.transaction(async session => {
      const live = await remainingMembers(group, session);
      for (const file of live) await store.remove(file.user, String(file._id), session);
      return new Set(live.map(file => String(file._id)));
    });
    if (deleted.size) deletedChunkBytes += group.reduce((sum, file) => sum + file.chunkBytes, 0);
    deletedFiles += deleted.size;
    skippedFiles += group.length - deleted.size;
    for (const file of group) {
      await onProgress({ fileId: file.fileId, deleted: deleted.has(file.fileId), deletedFiles, skippedFiles, deletedChunkBytes });
    }
  }
  return { deletedFiles, skippedFiles, deletedChunkBytes };
}

async function verify(plan) {
  const ids = plan.files.map(file => file.fileId);
  const storageIds = [...new Set(plan.files.map(file => file.storageId || file.fileId))];
  const [selected, selectedChunks, allChunks, readyFiles, expected, quotas] = await Promise.all([
    File.find({ _id: { $in: ids } }).select('status').lean(),
    Chunk.countDocuments({ file: { $in: storageIds } }),
    Chunk.aggregate([{ $group: { _id: null, bytes: { $sum: { $binarySize: '$data' } }, count: { $sum: 1 } } }]).option({ maxTimeMS: 60000 }),
    File.countDocuments({ status: 'ready' }),
    expectedQuotas(),
    Quota.find({}).lean(),
  ]);
  const actual = new Map(quotas.map(row => [String(row._id), row]));
  const quotaMismatches = [];
  for (const owner of new Set([...expected.keys(), ...actual.keys()])) {
    const a = actual.get(owner) || { bytes: 0, count: 0 }, e = expected.get(owner) || { bytes: 0, count: 0 };
    if (a.bytes !== e.bytes || a.count !== e.count) quotaMismatches.push({ userId: owner, actualBytes: a.bytes,
      expectedBytes: e.bytes, actualCount: a.count, expectedCount: e.count });
  }
  return { selectedFiles: ids.length, selectedTombstones: selected.filter(file => file.status === 'deleted').length,
    remainingSelectedChunks: selectedChunks, remainingChunks: allChunks[0]?.count || 0,
    remainingChunkBytes: allChunks[0]?.bytes || 0, readyFiles, quotaMismatches };
}

module.exports = { buildPlan, inventory, assertSameFile, apply, verify };
