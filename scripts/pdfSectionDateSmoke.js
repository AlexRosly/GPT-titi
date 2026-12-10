const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {mock} = require('node:test');
const pdf = require('../src/services/pdfCell');
const {sha} = require('../src/services/pdfCell/plan');
const store = require('../src/services/files/store');
const session = require('../src/services/computation/session');
const requests = require('../test/pdfCell/dateSectionRequests.json');

const cases = [
  {source: 'date_section_source.pdf', section: 'Умови оплати', output: 'date_section_result.pdf'},
  {source: 'date_section_rtl_source.pdf', section: 'شروط الدفع', output: 'date_section_rtl_result.pdf'},
];
const oldDate = '13.11.2026';
const newDate = '07.11.2026';

function execute(plan, file) {
  return pdf.run({
    turn: {user: 'smoke-owner', pdfCellPlan: plan, computeState: {executionMs: 0}},
    model: {}, available: [file], completionAllowed: true,
    call: {function: {name: pdf.toolFor(plan).function.name, arguments: '{}'}},
  });
}

function verifyPublishedCopy(plan, edit, source) {
  assert.equal(edit.result.ok, true, edit.result.text);
  assert.equal(edit.prepared.length, 1);
  const [copy] = edit.prepared;
  assert.equal(copy.name, 'QA_PDF_date_result.pdf');
  const evidence = edit.statePatch.pdfCellEvidence;
  assert.equal(evidence.pages, 2);
  assert.equal(evidence.changedTexts, 1);
  assert.equal(evidence.changedPages, 1);
  assert.deepEqual(evidence.targetPages, [2]);
  assert.equal(evidence.sourceChecksum, sha(source));
  assert.equal(evidence.outputChecksum, sha(copy.buffer));
  assert.notEqual(evidence.sourceChecksum, evidence.outputChecksum);

  const file = {_id: 'copy', originalName: copy.name, checksum: evidence.outputChecksum,
    mimetype: copy.mimetype, documentEdit: copy.documentEdit};
  const ref = {fileId: file._id, name: file.originalName};
  const turn = {pdfCellPlan: plan, computeState: {...edit.statePatch, pdfCellFileId: file._id,
    files: [ref], pending: false, usage: {promptTokens: 1, completionTokens: 1, totalTokens: 2}}};
  const saved = JSON.parse(JSON.stringify(turn));
  assert.ok(pdf.matchesFile(saved, file));
  const completed = pdf.completion(saved);
  assert.equal(completed.computation.status, 'completed');
  assert.deepEqual(completed.computation.files, [ref]);
  assert.deepEqual(completed, pdf.completion(turn));
  return copy.buffer;
}

async function checkRefusal(prompt, file) {
  const plan = pdf.plan(prompt, [file], {});
  assert.equal(plan?.textVerification, 2, 'A protected request must keep the date-edit route');
  let failure;
  try {
    const edit = await execute(plan, file);
    assert.deepEqual(edit.prepared, []);
    assert.equal(edit.result.ok, false);
    failure = edit.result.text;
  } catch (error) {
    if (!error.fileError) throw error;
    failure = error.fileError;
  }
  assert.match(failure, /^PDF_CELL_/u);
  const reply = pdf.publication({pdfCellPlan: plan, computeState: {lastActionError: failure}});
  assert.equal(reply.computation.status, 'partial');
  assert.deepEqual(reply.computation.files, []);
}

async function smoke(run = session.runPdfCell) {
  // This process uses the release editor and renderer, with a local file in place of MongoDB.
  Object.assign(process.env, {PDF_CELL_EDIT_ENABLED: 'true', PRIVATE_FILES_ENABLED: 'true', COMPUTE_V2_ENABLED: 'true'});
  assert.deepEqual(requests.map(r => r.lang).sort(), ['ar', 'de', 'en', 'mixed', 'pl', 'uk']);
  const english = requests.find(r => r.lang === 'en').message;
  for (const fixture of cases) {
    const source = await fs.readFile(path.join(__dirname, '../test/pdfCell', fixture.source));
    const file = {storage: 'private', fileId: '0123456789abcdef01234567', originalName: fixture.source,
      version: 1, mimetype: 'application/pdf', size: source.length, checksum: sha(source)};
    const owned = mock.method(store, 'owned', async () => file);
    const read = mock.method(store, 'read', async () => ({buffer: source, file}));
    const worker = mock.method(session, 'runPdfCell', run);
    try {
      let firstCopy;
      for (const {lang, message} of requests) {
        const plan = pdf.plan(message.replace('Умови оплати', fixture.section), [file], {});
        assert.equal(plan?.error, undefined, lang);
        assert.equal(plan?.textVerification, 2, lang);
        assert.equal(plan.responseLanguage, lang === 'mixed' ? 'uk' : lang);
        assert.deepEqual(plan.text.scope, {page: 2, section: fixture.section, party: null});
        assert.deepEqual(plan.text.changes, [{old: oldDate, new: newDate}]);
        const copy = verifyPublishedCopy(plan, await execute(plan, file), source);
        if (firstCopy) assert.deepEqual(sha(copy), sha(firstCopy), lang);
        else firstCopy = copy;
      }
      const target = english.replace('Умови оплати', fixture.section);
      const wrongPage = target.replace(/page 2/i, 'page 3');
      assert.notEqual(wrongPage, target);
      await checkRefusal(wrongPage, file);
      await checkRefusal(target.replace(oldDate, '12.11.2026'), file);
      const callsBefore = worker.mock.callCount();
      await checkRefusal(target + ' Also replace the date in every other section.', file);
      assert.equal(worker.mock.callCount(), callsBefore, 'extra edits must be rejected before writing');
      if (process.env.GPTITI_PDF_DATE_SMOKE_DIR) {
        const dir = process.env.GPTITI_PDF_DATE_SMOKE_DIR;
        await fs.mkdir(dir, {recursive: true});
        await fs.writeFile(path.join(dir, fixture.output), firstCopy, {flag: 'wx'});
      }
      console.log(fixture.source + ' — six requests, one date in the requested section, two pages compared.');
    } finally {
      worker.mock.restore();
      read.mock.restore();
      owned.mock.restore();
    }
  }
  console.log('PDF_DATE_SECTION_MULTILINGUAL_RENDER_OK');
}

if (require.main === module) smoke().catch(error => {console.error(error); process.exitCode = 1;});
module.exports = {smoke};
