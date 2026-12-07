const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const store = require('../../src/services/files/store');
const library = require('../../src/services/files/libraryList');
const File = require('../../src/models/managedFile');
const Chunk = require('../../src/models/fileChunk');
const Quota = require('../../src/models/fileQuota');
const Preparation = require('../../src/models/filePreparation');
const { testDatabaseConfig } = require('../../scripts/lib/documentJobsTestDatabase');

const uri = process.env.FILES_TEST_MONGO_URI;
const integration = (name, run) => test(name, { skip: !uri }, run);
const users = [];
const user = () => {
  const id = new mongoose.Types.ObjectId();
  users.push(id);
  return id;
};
const create = (user, name, text, extra = {}) => store.create({
  user, name, mimetype: 'text/plain', buffer: Buffer.from(text), ...extra,
});

test.before(async () => {
  if (!uri) return;
  testDatabaseConfig(uri);
  await mongoose.connect(uri);
  await Promise.all([File.init(), Chunk.init(), Quota.init(), Preparation.init()]);
});

test.after(async () => {
  if (!uri || !mongoose.connection.readyState) return;
  const ids = await File.find({ user: { $in: users } }).distinct('_id');
  await Chunk.deleteMany({ file: { $in: ids } });
  await File.deleteMany({ user: { $in: users } });
  await Quota.deleteMany({ _id: { $in: users } });
  await Preparation.deleteMany({ user: { $in: users } });
  await mongoose.disconnect();
});

integration('v2 and legacy lists paginate matching content groups rather than individual aliases', async () => {
  const owner = user(), foreign = user();
  const first = await create(owner, 'first.txt', 'same');
  const second = await create(owner, 'other.txt', 'else');
  const output = await create(owner, 'generated.txt', 'same', { source: 'generated', resultKey: 'page:output' });
  await create(owner, 'later.txt', 'same', { source: 'generated', resultKey: 'page:later' });
  await create(owner, 'pending.txt', 'same', { source: 'generated', resultKey: 'page:pending', retention: 'temporary' });
  const foreignFile = await create(foreign, 'first.txt', 'same');
  for (const sort of ['newest', 'oldest', 'name', 'size']) {
    const whole = await library.page(owner, { sort });
    assert.deepEqual(new Set(whole.files.map(f => f.fileId)), new Set([first.id, second.id]));
    const a = await library.page(owner, { sort, limit: '1' });
    const b = await library.page(owner, { sort, limit: '1', cursor: a.nextCursor });
    assert.deepEqual([...a.files, ...b.files], whole.files);
    assert.equal(b.nextCursor, null);
  }
  assert.deepEqual((await library.page(owner, { source: 'generated' })).files.map(f => f.fileId), [output.id]);
  assert.deepEqual((await library.page(owner, { q: 'LATER', category: 'Text & code' })).files.map(f => f.originalName), ['later.txt']);
  assert.equal((await library.page(owner, { q: 'pending.txt' })).files.length, 0);
  assert.deepEqual((await library.page(foreign, {})).files.map(f => f.fileId), [foreignFile.id]);
  const a = await library.legacyPage(owner, { limit: '1' });
  const b = await library.legacyPage(owner, { limit: '1', before: a.nextCursor });
  const end = await library.legacyPage(owner, { limit: '1', before: b.nextCursor });
  assert.deepEqual([...a.files, ...b.files].map(f => f.fileId), [second.id, first.id]);
  assert.equal(end.files.length, 0);
});

integration('explicit Files deletion affects published aliases and preserves a live temporary result and its quota', async () => {
  const owner = user();
  const source = await create(owner, 'source.txt', 'same');
  const issued = await create(owner, 'issued.txt', 'same', { source: 'generated', resultKey: 'delete:issued' });
  const pending = await create(owner, 'pending.txt', 'same', { source: 'generated', resultKey: 'delete:pending', retention: 'temporary' });
  // Simulate old independently-issued IDs sharing this migrated payload.
  const aliases = Array.from({ length: 260 }, () => ({
    user: owner, storageId: source._id, originalName: 'historical.txt', size: source.size,
    mimetype: source.mimetype, checksum: source.checksum, source: 'upload', retention: 'library',
  }));
  aliases.at(-1).derivedBytes = 9;
  const historical = await File.insertMany(aliases);
  await Quota.updateOne({ _id: owner }, { $inc: { bytes: 9 } });
  const preparation = await Preparation.create({ user: owner, file: historical.at(-1)._id, checksum: source.checksum,
    modelId: 'test', status: 'running', expiresAt: new Date(Date.now() + 3600000) });
  await store.removeLibraryFile(owner, issued.id);
  await store.removeLibraryFile(owner, issued.id);
  assert.equal((await library.page(owner, {})).files.length, 0);
  assert.equal((await Preparation.findById(preparation._id)).status, 'cancelled');
  for (const id of [source.id, issued.id]) await assert.rejects(store.read(owner, id), { fileError: 'FILE_NOT_FOUND' });
  assert.equal((await store.read(owner, pending.id)).buffer.toString(), 'same');
  assert.equal((await Quota.findById(owner)).bytes, 4);
  await store.removeTemporary(owner, pending.id);
  const quota = await Quota.findById(owner);
  assert.equal(quota.bytes, 0);
  assert.equal(quota.count, 0);
});
