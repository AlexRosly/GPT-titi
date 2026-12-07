const crypto = require('node:crypto');
const File = require('../../models/managedFile');
const Chunk = require('../../models/fileChunk');
const Quota = require('../../models/fileQuota');
const { restoreXlsxTimes } = require('./xlsxStorageIdentity');
const { fail } = require('./validation');

const storageIdOf = file => file.storageId || file._id;
const groupMembers = (user, storageId) => ({
  user, status: 'ready', $or: [{ storageId }, { _id: storageId, storageId: null }],
});

// Every writer of a payload reference serializes on the same owner. This also
// covers zero-byte alias operations racing the removal of the last reference.
async function lockOwner(user, session) {
  if (!session?.inTransaction()) throw new Error('Content changes require a transaction');
  try {
    await Quota.updateOne({ _id: user }, { $inc: { storageEpoch: 1 } }, { upsert: true, session });
  } catch (error) {
    // Two first-ever transactions for this owner can both try to insert the
    // quota row. Retry from a fresh snapshot just like a normal write conflict.
    if (error.code === 11000 && error.keyPattern?._id) error.addErrorLabel?.('TransientTransactionError');
    throw error;
  }
}

async function readPayload(file, session) {
  const chunks = await Chunk.find({ file: storageIdOf(file) }).session(session || null).sort({ index: 1 });
  if (chunks.some((chunk, index) => chunk.index !== index)) throw fail('FILE_UNAVAILABLE', 503);
  let buffer = Buffer.concat(chunks.map(chunk => chunk.data));
  if (file.storageTimes) {
    // Mongoose returns Buffers for documents, BSON Binary for lean queries.
    const times = Buffer.isBuffer(file.storageTimes) ? file.storageTimes : file.storageTimes.value(true);
    try { buffer = restoreXlsxTimes(buffer, times); }
    catch { throw fail('FILE_UNAVAILABLE', 503); }
  }
  if (buffer.length !== file.size || crypto.createHash('sha256').update(buffer).digest('hex') !== file.checksum) {
    throw fail('FILE_UNAVAILABLE', 503);
  }
  return buffer;
}

module.exports = { storageIdOf, groupMembers, lockOwner, readPayload };
