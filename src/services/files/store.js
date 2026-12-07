const mongoose = require('mongoose');
const crypto = require('node:crypto');
const path = require('node:path');
const File = require('../../models/managedFile');
const Quota = require('../../models/fileQuota');
const Chunk = require('../../models/fileChunk');
const Stage = require('../../models/fileUploadStage');
const config = require('./config');
const { storageIdOf, groupMembers, lockOwner, readPayload } = require('./sharedContent');
const { inspectGeneratedXlsx } = require('./xlsxStorageIdentity');
const { rehomePayload } = require('./rehomePayload');
const { fail } = require('./validation');
const CHUNK_BYTES = 256 * 1024;
const idOK = (id) => typeof id === 'string' && /^[a-f\d]{24}$/i.test(id);
const dto = (f) => {
  const status = f.status === 'ready' && f.expiresAt && f.expiresAt <= new Date() ? 'expired' : f.status;
  const available = status === 'ready';
  return { fileId: String(f._id), id: String(f._id), originalName: f.originalName,
    mimetype: f.mimetype, size: f.size, source: f.source, status,
    version: f.version, createdAt: f.createdAt, retention: f.retention, expiresAt: f.expiresAt || null,
    url: available ? `/gpt-titi/api/files/${f._id}/download` : null,
    downloadUrl: available ? `/gpt-titi/api/files/${f._id}/download` : null,
    previewUrl: available ? `/gpt-titi/api/files/${f._id}/preview` : null };
};
const transaction = async (fn, options) => {
  const session = await mongoose.startSession();
  try { return await session.withTransaction(() => fn(session), options); }
  finally { await session.endSession(); }
};
async function reservePayload(user, size, session) {
  const reserved = await Quota.updateOne({ _id: user, bytes: { $lte: config.quotaBytes() - size } },
    { $inc: { bytes: size, count: 1 } }, { session });
  if (!reserved.modifiedCount) throw fail('FILE_QUOTA_EXCEEDED', 413);
}

async function findPayload(user, size, checksum, identity, session) {
  const active = { user, status: 'ready', size };
  const fields = 'user storageId storageTimes size checksum';
  const exact = await File.findOne({ ...active, checksum }).select(fields).session(session);
  const generated = identity && await File.findOne({ ...active, source: 'generated', contentKey: identity.key })
    .select(fields).session(session);
  if (exact && generated && !storageIdOf(exact).equals(storageIdOf(generated))) {
    // A new generated version can prove the link between a prior raw upload
    // and a separately issued workbook. Keep both histories, release one body.
    for (const witness of [exact, generated]) {
      const workbook = inspectGeneratedXlsx(await readPayload(witness, session));
      if (!workbook || !workbook.canonical.equals(identity.canonical)) throw fail('FILE_UNAVAILABLE', 503);
    }
    await rehomePayload({ owner: user, dest: storageIdOf(exact), src: storageIdOf(generated),
      size, session, apply: true });
  }
  if (exact) return { storageId: storageIdOf(exact), storageTimes: exact.storageTimes };
  return generated ? { storageId: storageIdOf(generated), storageTimes: identity.times } : null;
}

const create = async ({ user, name, mimetype, buffer, generatedPreview = null, documentEdit = null, source = 'upload', resultKey, retention = 'library', session }) => {
  if (!Buffer.isBuffer(buffer) || !buffer.length || buffer.length > (source === 'generated' ? config.generatedMaxBytes() : config.maxBytes())) throw fail('FILE_TOO_LARGE', 413);
  if (!session) return transaction((s) => create({ user, name, mimetype, buffer, generatedPreview, documentEdit, source, resultKey, retention, session: s }));
  if (!['library', 'temporary'].includes(retention) || (retention === 'temporary' && source !== 'generated')) throw fail('INVALID_FILE_RETENTION');
  if (generatedPreview && (source !== 'generated' || Buffer.byteLength(JSON.stringify(generatedPreview)) > 65536)) throw fail('INVALID_FILE_PREVIEW');
  if (documentEdit && (source !== 'generated' || Buffer.byteLength(JSON.stringify(documentEdit)) > 40000)) throw fail('INVALID_DOCUMENT_PROVENANCE');
  await lockOwner(user, session);
  if (resultKey) {
    const existing = await File.findOne({ user, resultKey }).session(session);
    if (existing) return existing; // Tombstones prevent recreating a deleted result on replay.
  }
  const checksum = crypto.createHash('sha256').update(buffer).digest('hex');
  const identity = source === 'generated' && path.extname(name).toLowerCase() === '.xlsx'
    ? inspectGeneratedXlsx(buffer) : null;
  const shared = await findPayload(user, buffer.length, checksum, identity, session);
  if (!shared) await reservePayload(user, buffer.length, session);
  const id = new mongoose.Types.ObjectId();
  const [file] = await File.create([{ _id: id, user, originalName: name, mimetype, size: buffer.length,
    storageId: id, ...shared, contentKey: identity?.key, generatedPreview, documentEdit, checksum,
    source, resultKey, retention, expiresAt: retention === 'temporary' ? new Date(Date.now() + 3600000) : null }], { session });
  if (shared) return file;
  const chunks = [];
  for (let offset = 0; offset < buffer.length; offset += CHUNK_BYTES) chunks.push({ file: file._id, index: chunks.length, data: buffer.subarray(offset, offset + CHUNK_BYTES) });
  await Chunk.insertMany(chunks, { session });
  return file;
};
// The descriptor is private and remains open across transaction retries. Always read
// with explicit offsets; a retried transaction must restart at byte zero.
const STAGED_UPLOAD_THRESHOLD = 8 * 1024 ** 2;
const CHUNKS_PER_BATCH = 8;
const stageDeadline = () => new Date(Date.now() + 15 * 60_000);

async function* uploadChunks(upload, file, signal) {
  const hash = crypto.createHash('sha256');
  for (let offset = 0, index = 0; offset < upload.size; index++) {
    signal?.throwIfAborted();
    const data = Buffer.alloc(Math.min(CHUNK_BYTES, upload.size - offset));
    let filled = 0;
    while (filled < data.length) {
      const { bytesRead } = await upload.handle.read(data, filled, data.length - filled, offset + filled);
      if (!bytesRead) throw fail('FILE_UNAVAILABLE', 503);
      filled += bytesRead;
    }
    hash.update(data);
    yield { file, index, data };
    offset += data.length;
  }
  if (hash.digest('hex') !== upload.checksum) throw fail('FILE_UNAVAILABLE', 503);
}

async function stageUpload(args, stageId) {
  let batch = [];
  async function flush() {
    await transaction(async session => {
      args.signal?.throwIfAborted();
      const lease = await Stage.updateOne({ _id: stageId, cleaning: false },
        { $set: { expiresAt: stageDeadline() } }, { session });
      if (!lease.matchedCount) throw fail('FILE_UNAVAILABLE', 503);
      await Chunk.insertMany(batch, { session });
    });
    batch = [];
  }
  for await (const chunk of uploadChunks(args.upload, stageId, args.signal)) {
    batch.push(chunk);
    if (batch.length === CHUNKS_PER_BATCH) await flush();
  }
  if (batch.length) await flush();
}

async function discardStage(filter) {
  // A committed file has no stage marker. Competing writers and publication
  // both write this same marker in their transaction, fencing cleanup.
  const stage = await Stage.findOneAndUpdate(filter,
    { $set: { cleaning: true, expiresAt: new Date(0) } }, { new: true }).select('_id').lean();
  if (!stage) return;
  await Chunk.deleteMany({ file: stage._id });
  await Stage.deleteOne({ _id: stage._id, cleaning: true });
}

// An explicit upload can reuse a compatible original name; direct chat
// uploads keep their own historical names and attachment metadata.
function compatibleSuffix(name) {
  const extension = path.extname(name).slice(1).toLowerCase();
  return ['jpg', 'jpeg'].includes(extension) ? /\.jpe?g$/i : new RegExp('\\.' + extension + '$', 'i');
}

function libraryDuplicate(user, upload, session) {
  return File.findOne({ user, checksum: upload.checksum, size: upload.size, source: 'upload',
    status: 'ready', retention: { $ne: 'temporary' }, expiresAt: null, originalName: compatibleSuffix(upload.name) }).sort({ _id: 1 })
    .select('_id originalName mimetype size source status version createdAt retention expiresAt').session(session).lean();
}

async function saveUpload(args, reuse) {
  const { user, upload, signal } = args;
  const { name, mimetype, size, checksum } = upload;
  // uploadLimit validates the extension before libraryDuplicate builds its suffix.
  if (!Number.isSafeInteger(size) || size < 1 || size > require('./limits').uploadLimit(name)) throw fail('FILE_TOO_LARGE', 413);
  signal?.throwIfAborted();
  const large = size > STAGED_UPLOAD_THRESHOLD;
  const id = new mongoose.Types.ObjectId();
  const metadata = { _id: id, user, originalName: name, mimetype, size, checksum,
    source: 'upload', retention: 'library', expiresAt: null };

  async function match(session) {
    await lockOwner(user, session);
    signal?.throwIfAborted();
    if (reuse) {
      const existing = await libraryDuplicate(user, upload, session);
      if (existing) return { outcome: 'existing', file: existing };
    }
    const shared = await findPayload(user, size, checksum, null, session);
    if (!shared) return null;
    const visible = reuse && await File.exists({ ...groupMembers(user, shared.storageId),
      retention: { $ne: 'temporary' }, expiresAt: null, originalName: compatibleSuffix(name) }).session(session);
    const [file] = await File.create([{ ...metadata, ...shared }], { session });
    return { outcome: visible ? 'existing' : 'added', file };
  }

  if (large) {
    // A duplicate at full quota must succeed without a second staging buffer.
    const immediate = await transaction(async session => {
      const found = await match(session);
      if (found) return found;
      if (!await Quota.exists({ _id: user, bytes: { $lte: config.quotaBytes() - size } }).session(session)) {
        throw fail('FILE_QUOTA_EXCEEDED', 413);
      }
      return null;
    });
    if (immediate) return immediate;
    await Stage.create({ _id: id, expiresAt: stageDeadline() });
  }
  let adopted = false;
  try {
    if (large) await stageUpload(args, id);
    const saved = await transaction(async session => {
      const found = await match(session);
      if (found) return found;
      await reservePayload(user, size, session);
      if (large) {
        const claim = await Stage.deleteOne({ _id: id, cleaning: false }, { session });
        if (!claim.deletedCount) throw fail('FILE_UNAVAILABLE', 503);
      } else {
        for await (const chunk of uploadChunks(upload, id, signal)) await Chunk.create([chunk], { session });
      }
      signal?.throwIfAborted();
      const [file] = await File.create([{ ...metadata, storageId: id }], { session });
      return { outcome: 'added', file };
    });
    // The staging marker is deleted transactionally only when its chunks
    // became the payload. Aliases may also be 'added' but own no chunks.
    adopted = String(saved.file.storageId) === String(id);
    return saved;
  } finally {
    if (large && !adopted) await discardStage({ _id: id }).catch(() => {}); // Scheduled cleanup retries.
  }
}

const createUpload = async args => (await saveUpload(args, false)).file;
const uploadToLibrary = args => saveUpload(args, true);

const owned = async (user, id, { session, includeDeleted = false } = {}) => {
  if (!idOK(String(id))) throw fail('FILE_NOT_FOUND', 404);
  const f = await File.findOne({ _id: id, user }).session(session || null);
  if (!f || (!includeDeleted && (f.status !== 'ready' || (f.expiresAt && f.expiresAt <= new Date())))) throw fail('FILE_NOT_FOUND', 404);
  return includeDeleted ? f : require('./sharedCache').withCompletedCache(f, session);
};
const read = async (user, id, { session } = {}) => {
  if (!session) {
    // Migration may rehome old chunks between the metadata and payload reads.
    return transaction(s => read(user, id, { session: s }), { readConcern: { level: 'snapshot' } });
  }
  const file = await owned(user, id, { session });
  return { file, buffer: await readPayload(file, session) };
};
const REMOVAL_BATCH = 256;

async function removeSelection(user, id, session, entireLibraryItem) {
  await lockOwner(user, session);
  const file = await owned(user, id, { session, includeDeleted: true });
  if (file.status === 'deleted') return;
  const storageId = storageIdOf(file);
  const group = groupMembers(user, storageId);
  // An explicit Files request retires every published alias of its visible
  // row. Chat/project deletion and temporary cleanup address individual IDs.
  const publishedGroup = entireLibraryItem && file.retention !== 'temporary' && !file.expiresAt;
  const published = { ...group, retention: { $ne: 'temporary' }, expiresAt: null };
  const batch = () => File.find(published).select('_id derivedBytes').limit(REMOVAL_BATCH).session(session).lean();
  const tombstone = { status: 'deleted', deletedAt: new Date(), generatedPreview: null, ocrCache: null,
    ocrProgress: null, zipCache: null, derivedBytes: 0 };
  let refunds = 0;
  let selected = publishedGroup ? await batch() : [file];
  while (selected.length) {
    const ids = selected.map(f => f._id);
    refunds += selected.reduce((sum, f) => sum + (f.derivedBytes || 0), 0);
    await File.updateMany({ user, _id: { $in: ids }, status: 'ready' }, { $set: tombstone }, { session });
    await require('../../models/filePreparation').updateMany({ user, file: { $in: ids } },
      { $set: { status: 'cancelled', errorCode: 'FILE_NOT_FOUND' }, $unset: { leaseToken: 1, leaseUntil: 1 } }, { session });
    if (!publishedGroup || selected.length < REMOVAL_BATCH) break;
    selected = await batch();
  }
  const last = !await File.exists(group).session(session);
  if (last) {
    await Chunk.deleteMany({ file: storageId }).session(session);
    refunds += file.size;
  }
  if (refunds) await Quota.updateOne({ _id: user }, { $inc: { bytes: -refunds, count: last ? -1 : 0 } }, { session });
}

const remove = (user, id, session) => session
  ? removeSelection(user, id, session, false) : transaction(s => removeSelection(user, id, s, false));
const removeLibraryFile = (user, id) => transaction(s => removeSelection(user, id, s, true));
// Replacement inside a computation must never delete a file already published to the library.
const removeTemporary = async (user, id, session) => {
  if (!session) return transaction(s => removeTemporary(user, id, s));
  const file = await owned(user, id, { session, includeDeleted: true });
  if (file.retention === 'temporary' || (!file.retention && file.source === 'generated' && file.expiresAt)) await remove(user, id, session);
};
const cleanup = async () => {
  const expired = await Stage.find({ expiresAt: { $lte: new Date() } }).select('_id').limit(100).lean();
  for (const stage of expired) await discardStage({ _id: stage._id, expiresAt: { $lte: new Date() } });

  const files = await File.find({ status: 'ready', retention: { $ne: 'library' }, expiresAt: { $ne: null, $lte: new Date() } }).limit(100);
  for (const f of files) await transaction(async session => {
    const current = await owned(f.user, String(f._id), { session, includeDeleted: true });
    if (current.status === 'ready' && current.retention !== 'library' && current.expiresAt && current.expiresAt <= new Date()) await remove(f.user, String(f._id), session);
  });
};
module.exports = { createUpload, uploadToLibrary, create, owned, read, remove, removeLibraryFile, removeTemporary, cleanup, transaction, dto, idOK };
