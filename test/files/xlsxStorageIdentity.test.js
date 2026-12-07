const test = require('node:test');
const assert = require('node:assert/strict');
const JSZip = require('jszip');
const { readDirectory } = require('../../src/services/files/officeInputZip');
const { inspectGeneratedXlsx, restoreXlsxTimes } = require('../../src/services/files/xlsxStorageIdentity');
const engine = require('../../src/services/xlsx/engine');
const generate = require('../../src/services/xlsx/generate');
const { fixture, creationManifest } = require('../xlsx/fixtures');

const pack = zip => zip.generateAsync({type:'nodebuffer', compression:'DEFLATE'});

test('generated workbook ZIP times are reversible, including different times for the two headers of an entry', async () => {
  const original = await fixture(2);
  const later = Buffer.from(original);
  let n = 0;
  for (const {local, central} of readDirectory(original).values()) {
    later.writeUInt32LE(0x5d220000 + (++n), local + 10);
    later.writeUInt32LE(0x5d230000 + n, central + 12);
  }
  const first = inspectGeneratedXlsx(original);
  const second = inspectGeneratedXlsx(later);
  assert.notDeepEqual(original, later);
  assert.equal(first.key, second.key);
  assert.deepEqual(first.canonical, second.canonical);
  assert.notDeepEqual(first.times, second.times);
  assert.deepEqual(restoreXlsxTimes(original, second.times), later);
  assert.deepEqual(restoreXlsxTimes(second.canonical, first.times), original);
  assert.throws(() => restoreXlsxTimes(original, Buffer.alloc(2)), {fileError:'FILE_UNAVAILABLE'});
});

test('changed workbook parts get distinct identities and signed or ambiguous layouts use raw identity', async () => {
  const original = await fixture(2);
  const changed = await JSZip.loadAsync(original);
  changed.file('xl/styles.xml', (await changed.file('xl/styles.xml').async('string')).replace('</styleSheet>', '<!--new formatting metadata--></styleSheet>'));
  const output = await pack(changed);
  assert.notEqual(inspectGeneratedXlsx(output).key, inspectGeneratedXlsx(original).key);

  changed.file('_xmlsignatures/sig1.xml', '<sig/>');
  assert.equal(inspectGeneratedXlsx(await pack(changed)), null);
  const signed = await JSZip.loadAsync(original);
  signed.file('_rels/.rels', (await signed.file('_rels/.rels').async('string')).replace('</Relationships>',
    '<Relationship Id="s" Type="http://schemas.openxmlformats.org/package/2006/relationships/digital-signature/origin" Target="custom.sigs"/></Relationships>'));
  assert.equal(inspectGeneratedXlsx(await pack(signed)), null);
  assert.equal(inspectGeneratedXlsx(original.subarray(0, original.length - 1)), null);
  assert.equal(inspectGeneratedXlsx(Buffer.from('not an office package')), null);
  const overlap = Buffer.from(original);
  const [first, second] = readDirectory(overlap).values();
  overlap.writeUInt32LE(first.local, second.central + 42);
  assert.equal(inspectGeneratedXlsx(overlap), null);
});

test('both generated and edited workbooks emit fixed ZIP dates while XML document metadata is retained', async () => {
  const generated = await generate(creationManifest(), 2 * 1024 ** 2);
  const saved = engine.load(generated.buffer);
  const {buffer:edited} = await engine.writeVerified(saved.parts);
  for (const buffer of [generated.buffer, edited]) {
    for (const {local, central} of readDirectory(buffer).values()) {
      assert.equal(buffer.readUInt32LE(local + 10), 0x00210000);
      assert.equal(buffer.readUInt32LE(central + 12), 0x00210000);
    }
  }
  assert.deepEqual(engine.load(edited).parts.get('docProps/core.xml'), saved.parts.get('docProps/core.xml'));
  assert.deepEqual((await engine.writeVerified(saved.parts)).buffer, edited);
});
