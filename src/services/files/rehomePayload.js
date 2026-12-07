const File = require('../../models/managedFile');
const Chunk = require('../../models/fileChunk');
const Stage = require('../../models/fileUploadStage');
const Quota = require('../../models/fileQuota');
const { groupMembers } = require('./sharedContent');
const { inspectGeneratedXlsx, restoreXlsxTimes } = require('./xlsxStorageIdentity');

// Read the physical chunks (without any per-file restoration recipe).
async function physical(owner, id, size, session) {
  if (!await File.exists({ _id: id, user: owner }).session(session) ||
      await Stage.exists({ _id: id }).session(session)) throw Error('INVALID_PAYLOAD_OWNER_OR_STAGE: ' + id);
  if (!Number.isSafeInteger(size) || size <= 0 || size > require('./config').FILE_BYTES) throw Error('INVALID_PAYLOAD_SIZE');
  const bytes = Buffer.alloc(size);
  let offset = 0, index = 0;
  for await (const chunk of Chunk.find({ file: id }).sort({ index: 1 }).session(session).cursor()) {
    if (chunk.index !== index++ || !chunk.data.length || offset + chunk.data.length > size) throw Error('INVALID_CHUNKS: ' + id);
    chunk.data.copy(bytes, offset);
    offset += chunk.data.length;
  }
  if (offset !== size) throw Error('MISSING_CHUNKS: ' + id);
  return bytes;
}

// Callers first establish an exact-file or generated-workbook witness and use
// the owner lock for writes. The payload ID can belong to a deleted attachment.
async function rehomePayload({ owner, dest, src, size, session, apply }) {
  // Existing references can each have a different set of ZIP timestamps.
  // Once the two backing layouts agree, all existing recipes remain valid.
  const oldBytes = await physical(owner, src, size, session);
  const newBytes = await physical(owner, dest, size, session);
  let times;
  if (!oldBytes.equals(newBytes)) {
    const a = inspectGeneratedXlsx(oldBytes), b = inspectGeneratedXlsx(newBytes);
    if (!a || !b || !a.canonical.equals(b.canonical) || !restoreXlsxTimes(newBytes, a.times).equals(oldBytes)) {
      throw Error('INCOMPATIBLE_STORAGE: ' + src);
    }
    times = a.times;
  }
  if (await File.exists({ storageId: src, user: { $ne: owner }, status: 'ready' }).session(session)) {
    throw Error('FOREIGN_STORAGE_REFERENCE: ' + src);
  }
  if (!apply) return;
  const members = groupMembers(owner, src);
  const options = { session, timestamps: false };
  if (times) {
    await File.updateMany({ ...members, storageTimes: null },
      { $set: { storageId: dest, storageTimes: times } }, options);
  }
  await File.updateMany(members, { $set: { storageId: dest } }, options);
  // Only the duplicate physical payload is refunded. Cached previews, OCR
  // results and staged job chunks belong to separate documents/charges.
  const freed = await Quota.updateOne({ _id: owner, bytes: { $gte: size }, count: { $gte: 2 } },
    { $inc: { bytes: -size, count: -1 } }, { session });
  if (!freed.modifiedCount) throw Error('QUOTA_UNDERFLOW: ' + owner);
  const removed = await Chunk.deleteMany({ file: src }, { session });
  if (!removed.deletedCount) throw Error('MISSING_CHUNKS: ' + src);
}

module.exports = { rehomePayload };
