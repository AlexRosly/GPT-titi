const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const mongoose = require('mongoose');
const File = require('../../src/models/managedFile');
const Quota = require('../../src/models/fileQuota');
const Chunk = require('../../src/models/fileChunk');
const Stage = require('../../src/models/fileUploadStage');
const store = require('../../src/services/files/store');
const { migrateDuplicates } = require('../../src/services/files/deduplicateLibrary');
const { readDirectory } = require('../../src/services/files/officeInputZip');
const { fixture } = require('../xlsx/fixtures');
const uri = process.env.FILES_TEST_MONGO_URI;

test.before(async () => {
  if (!uri) return;
  if (!/\/gptiti_files_test_[a-zA-Z0-9_-]+(?:\?|$)/.test(uri)) throw Error('Dedicated files test database required');
  await mongoose.connect(uri);
  await Promise.all([File.init(), Chunk.init(), Quota.init(), Stage.init()]);
});
test.after(async () => {
  if (uri) { await mongoose.connection.dropDatabase(); await mongoose.disconnect(); }
});

const id = () => new mongoose.Types.ObjectId();
async function legacy(user, bytes, props = {}) {
  const f = await File.create({ user, originalName: 'sample.zip', mimetype: 'application/zip',
    size: bytes.length, checksum: crypto.createHash('sha256').update(bytes).digest('hex'), source: 'upload',
    retention: 'library', ...props });
  await Chunk.create({ file: f._id, index: 0, data: bytes });
  await Quota.updateOne({ _id: user }, { $inc: { bytes: f.size + (f.derivedBytes || 0), count: 1 } }, { upsert: true });
  return f;
}

test('migration dry-run, concurrent apply and rerun preserve all old IDs and charge each physical payload once', { skip: !uri }, async () => {
  const owner = id(), foreign = id(), bytes = Buffer.from('binary sample');
  const upload = await legacy(owner, bytes, { derivedBytes: 91 });
  const copy = await legacy(owner, bytes, { originalName: 'renamed.zip', derivedBytes: 7, zipCache: { file: 'mine' } });
  const future = await legacy(owner, bytes, { source: 'generated', retention: 'temporary', expiresAt: new Date(Date.now() + 600000) });
  const other = await legacy(foreign, bytes);
  const before = await Quota.findById(owner).lean();
  const preview = await migrateDuplicates({ owner });
  assert.equal(preview.mode, 'dry-run'); assert.equal(preview.bytes, bytes.length); assert.equal(preview.duplicates, 1);
  assert.deepEqual(await Quota.findById(owner).lean(), before);
  assert.equal(await Chunk.countDocuments({ file: { $in: [upload._id, copy._id] } }), 2);
  const jobs = await Promise.all([migrateDuplicates({ owner, apply: true }), migrateDuplicates({ owner, apply: true })]);
  assert.equal(jobs.reduce((n,j) => n+j.bytes, 0), bytes.length);
  assert.equal((await Quota.findById(owner)).bytes, before.bytes - bytes.length);
  assert.equal((await Quota.findById(owner)).count, 2);
  assert.equal((await File.findById(copy._id)).originalName, 'renamed.zip');
  assert.deepEqual((await File.findById(copy._id)).zipCache, { file: 'mine' });
  assert.equal((await migrateDuplicates({ owner, apply: true })).duplicates, 0);
  assert.equal(await Chunk.countDocuments({ file: future._id }), 1);
  for (const f of [upload, copy, future]) assert.deepEqual((await store.read(owner,String(f._id))).buffer, bytes);
  assert.equal((await Quota.findById(foreign)).bytes, bytes.length);
  assert.deepEqual((await store.read(foreign,String(other._id))).buffer, bytes);
});

test('timestamp variants and exact uploads remain byte-exact in old links, unrelated uploaded variants retain their own payload', { skip: !uri }, async () => {
  const owner = id(), a = await fixture(2);
  function variant(n) {
    const b = Buffer.from(a);
    for (const { local, central } of readDirectory(a).values()) {
      b.writeUInt32LE(0x5d210000+n,local+10); b.writeUInt32LE(0x5d220000+n,central+12);
    }
    return b;
  }
  const b = variant(1), c = variant(2);
  const workbook = { source:'generated', originalName:'dates.xlsx', mimetype:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
  // The lower-ID uploads anchor both exact groups; only generated witnesses authorize the time-only merge.
  const upA = await legacy(owner, a, { ...workbook, source:'upload' });
  const upB = await legacy(owner, b, { ...workbook, source:'upload' });
  const genA = await legacy(owner, a, { ...workbook, resultKey:'first', documentEdit:{ formulaTargets:8 } });
  const genB = await legacy(owner, b, { ...workbook, resultKey:'second' });
  const upC = await legacy(owner, c, { ...workbook, source:'upload' });
  const before = (await Quota.findById(owner)).bytes;
  const dry = await migrateDuplicates({ owner });
  assert.equal(dry.duplicates,3);
  assert.equal(dry.bytes,3*a.length);
  assert.equal((await File.findById(genB._id)).contentKey,undefined);
  const applied = await migrateDuplicates({ owner, apply:true });
  assert.equal(applied.bytes,dry.bytes);
  assert.equal((await Quota.findById(owner)).bytes,before-applied.bytes);
  for (const [file,bytes] of [[upA,a],[upB,b],[genA,a],[genB,b],[upC,c]]) {
    assert.deepEqual((await store.read(owner,String(file._id))).buffer,bytes);
  }
  assert.deepEqual((await File.findById(genA._id)).documentEdit,{formulaTargets:8});
  assert.equal((await File.findById(genB._id)).resultKey,'second');
  assert.equal((await migrateDuplicates({owner})).duplicates,0);
});

test('a damaged legacy candidate cannot release quota or delete either previous payload', {skip:!uri}, async () => {
  const owner = id(), bytes = Buffer.from('unchanged!');
  const keep = await legacy(owner,bytes), copy = await legacy(owner,bytes);
  await Chunk.updateOne({file:copy._id},{$set:{data:Buffer.from('corrupted!')}});
  const before = (await Quota.findById(owner)).bytes;
  await assert.rejects(migrateDuplicates({owner,apply:true}),{fileError:'FILE_UNAVAILABLE'});
  assert.equal((await Quota.findById(owner)).bytes,before);
  assert.equal(await Chunk.countDocuments({ file: { $in: [keep._id,copy._id] } }),2);
  assert.equal((await File.findById(copy._id)).storageId,undefined);
});

test('mismatched owner accounting blocks even harmless-looking refunds before any metadata or quota changes', { skip: !uri }, async () => {
  const owner = id(), book = await fixture(2), docs = [];
  const bytes = Buffer.from('raw content');
  await legacy(owner, book, { originalName: 'dates.xlsx', source: 'generated' });
  for (let i = 0; i < 3; i++) docs.push(await legacy(owner, bytes));
  await Quota.updateOne({ _id: owner }, { $inc: { bytes: -1 } });
  const before = await Quota.findById(owner).lean();
  for (const apply of [false,true]) {
    await assert.rejects(migrateDuplicates({owner,apply}),/QUOTA_MISMATCH.*actual=.*expected=/);
    assert.deepEqual(await Quota.findById(owner).lean(),before);
    assert.equal(await File.countDocuments({ user: owner, contentKey: { $exists: true } }),0);
    assert.equal(await Chunk.countDocuments({ file: { $in: docs.map(f => f._id) } }),3);
  }
  await Quota.updateOne({ _id: owner }, { $inc: { bytes: 1 } });
  const recovered = await migrateDuplicates({ owner, apply: true });
  assert.equal(recovered.duplicates, 2); assert.equal(recovered.workbookKeys, 1);
});

test('checkpoint quota survives merging; concurrently deleted oldest witness yields the next live representative', { skip: !uri }, async t => {
  const owner = id(), docs = [], bytes = Buffer.from('same body');
  for (let i = 0; i < 3; i++) docs.push(await legacy(owner,bytes));
  const checkpoint = 717;
  await require('../../src/models/documentJob').collection.insertOne({
    turnId: crypto.randomUUID(), attempt: 1, user: owner, stagedBytes: checkpoint,
  });
  await Quota.updateOne({ _id: owner }, { $inc: { bytes: checkpoint } });
  const txn = store.transaction;
  let calls = 0;
  t.mock.method(store,'transaction',async (fn,opts) => {
    // The owner snapshot has completed, all three rows are in the read-only index,
    // but the live account deletes the oldest link before the first merge begins.
    if (++calls === 2) await store.remove(owner,docs[0].id);
    return txn(fn,opts);
  });
  const report = await migrateDuplicates({ owner, apply: true });
  assert.equal(report.duplicates,1); assert.ok(report.concurrentChanges >= 1);
  assert.equal(report.quotaAfter.bytes,checkpoint+bytes.length);
  assert.equal(report.quotaAfter.count,1);
  for (const f of docs.slice(1)) assert.deepEqual((await store.read(owner,f.id)).buffer,bytes);
});
