const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const File = require('../../src/models/managedFile');
const Chunk = require('../../src/models/fileChunk');
const Quota = require('../../src/models/fileQuota');
const Job = require('../../src/models/documentJob');
const { User } = require('../../src/models');
const store = require('../../src/services/files/store');
const cleanup = require('../../src/services/files/developmentCleanup');
const migration = require('../../src/services/files/libraryMigration');

const uri = process.env.FILES_TEST_MONGO_URI;
test('legacy repair and cleanup count shared bytes once and retain cached and staged quota', { skip: !uri }, async t => {
  const database = uri.match(/\/(gptiti_files_test_[a-zA-Z0-9_-]+)(?:\?|$)/)?.[1];
  assert.ok(database, 'Dedicated files test database required');
  await mongoose.connect(uri, { dbName: database + '_maint' });
  t.after(async () => { await mongoose.connection.dropDatabase(); await mongoose.disconnect(); });
  const user = await User.create({ email: 'maintenance@example.test', name: 'Maintenance' });
  const buffer = Buffer.from('one physical copy');
  const file = { user: user._id, mimetype: 'text/plain', source: 'generated', name: 'shared.txt', buffer };
  const original = await store.create({ ...file, resultKey: 'first' });
  const alias = await store.create({ ...file, resultKey: 'second' });
  assert.notEqual(original.id, alias.id);
  assert.equal(String(original.storageId), String(alias.storageId));

  // Two separately billed alias caches plus a paused job's committed checkpoint.
  await File.updateOne({ _id: original._id }, { $set: { derivedBytes: 3 } });
  await File.updateOne({ _id: alias._id }, { $set: { derivedBytes: 7 } });
  const job = await Job.collection.insertOne({ user: user._id, status: 'queued', stagedBytes: 25 });
  await Quota.updateOne({ _id: user._id }, { $inc: { bytes: 3 + 7 + 25 } });
  const otherUser = await User.create({ email: 'maintenance-other@example.test', name: 'Other' });
  const other = await store.create({ ...file, user: otherUser._id, resultKey: 'foreign' });
  await store.transaction(async session => {
    const totals = await require('../../src/services/files/quotaInventory').expectedQuotas({ owner: user._id, session });
    assert.deepEqual([...totals.keys()], [user.id]);
    assert.equal(totals.get(user.id).bytes, buffer.length + 3 + 7 + 25);
    assert.equal(totals.get(user.id).count, 1);
  });
  await store.remove(otherUser._id, other.id);
  assert.deepEqual((await migration.migrate()).problems, []);
  await Quota.updateOne({ _id: user._id }, { $inc: { bytes: -4, count: 1 } });
  const repair = await migration.migrate({ apply: true, repairQuota: true });
  assert.deepEqual(repair.problems, []);
  assert.equal(repair.quotaRepairs, 1);
  const quota = await Quota.findById(user._id);
  assert.equal(quota.bytes, buffer.length + 3 + 7 + 25);
  assert.equal(quota.count, 1);

  await Job.deleteOne({ _id: job.insertedId });
  await Quota.updateOne({ _id: user._id }, { $inc: { bytes: -25 } });
  await store.remove(user._id, original.id);
  assert.deepEqual((await store.read(user._id, alias.id)).buffer, buffer);
  const plan = await cleanup.inventory(1);
  assert.deepEqual(plan.files.map(f => f.fileId), [alias.id]);
  assert.equal(plan.selectedBytes, buffer.length);
  assert.equal(plan.files[0].storageId, original.id);
  assert.deepEqual((await cleanup.verify(plan)).quotaMismatches, []);
  const first = await cleanup.apply(plan);
  assert.deepEqual(first, { deletedFiles: 1, skippedFiles: 0, deletedChunkBytes: buffer.length });
  assert.equal((await cleanup.apply(plan)).deletedChunkBytes, 0);
  const verified = await cleanup.verify(plan);
  assert.equal(verified.remainingSelectedChunks, 0);
  assert.deepEqual(verified.quotaMismatches, []);
  assert.equal(await Chunk.countDocuments({ file: original._id }), 0);
});
