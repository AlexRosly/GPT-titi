const test = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const pdf = require('../../src/services/pdfCell');
const {covers, key} = require('../../src/services/pdfCell/plan');
const session = require('../../src/services/computation/session');
const store = require('../../src/services/files/store');
const prompts = require('./dateSectionRequests.json');

Object.assign(process.env, {PDF_CELL_EDIT_ENABLED:'true', COMPUTE_V2_ENABLED:'true', PRIVATE_FILES_ENABLED:'true'});
const file = {fileId:'0123456789abcdef01234567', originalName:'source.pdf', storage:'private', version:3};
const usage = {promptTokens:2, completionTokens:1, totalTokens:3};
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const expectedScope = {page:2, section:'Умови оплати', party:null};
const expectedChange = {old:'13.11.2026', new:'07.11.2026'};
const sample = lang => prompts.find(prompt => prompt.lang === lang).message;
const dateWord = {uk:/заміну дати/u, en:/date replacement/u, pl:/zmianę daty/u, de:/Datumsänderung/u, ar:/تاريخ واحد/u};

function run(turn, args = '{}') {
  return pdf.run({turn, model:{}, available:[file], completionAllowed:true,
    call:{function:{name:'edit_pdf_text', arguments:args}}});
}

// The sandbox is the unit boundary here. Rendering and document integrity run in the worker suite.
function workerResponse(source, output) {
  const report = {
    pages:2, changedPages:1, changedTexts:1, targetPages:[2],
    verifiedTexts:[hash(JSON.stringify([expectedChange.old, expectedChange.new, 2, expectedScope.section]))],
    sourceChecksum:hash(source), outputChecksum:hash(output), box:[105, 108, 172, 122],
  };
  return {ok:true, text:JSON.stringify(report), exports:[output.toString('base64')]};
}

function sourceStore(t, content) {
  const metadata = {...file, size:content.length, mimetype:'application/pdf', checksum:hash(content)};
  t.mock.method(store, 'owned', async () => metadata);
  t.mock.method(store, 'read', async () => ({buffer:content, file:metadata}));
  return metadata;
}

test('the six date prompts publish one copy, preserve the selected language on recovery and bind the actual output', async t => {
  const source = readFileSync(path.join(__dirname, 'date_section_source.pdf'));
  const output = Buffer.concat([source, Buffer.from('\n% simulated worker output\n')]);
  sourceStore(t, source);
  t.mock.method(session, 'runPdfCell', async request => {
    assert.equal(request.textVerification, 2);
    assert.equal(request.cellVerification, undefined);
    assert.deepEqual(request.text, {scope:expectedScope, changes:[expectedChange]});
    assert.ok(Buffer.from(request.source, 'base64').equals(source));
    return workerResponse(source, output);
  });
  const cases = prompts.map(({lang, message}) => ({lang:lang === 'mixed' ? 'uk' : lang, message}));
  cases.push({lang:'en', message:sample('uk')+' Відповідай англійською.'});
  const referencePlan = pdf.plan(sample('uk'), [file], {});
  for (const {lang, message} of cases) {
    const plan = pdf.plan(message, [file], {});
    assert.equal(plan.textVerification, 2, lang);
    assert.equal(plan.filename, 'QA_PDF_date_result.pdf', lang);
    assert.equal(plan.responseLanguage, lang);
    assert.equal(plan.sourceVersion, file.version);
    assert.equal(key(plan), key(referencePlan));
    const turn = {user:'owner', pdfCellPlan:plan, computeState:{executionMs:0, runs:1, usage}};
    const {prepared, statePatch} = await run(turn);
    assert.equal(prepared.length, 1);
    const [artifact] = prepared;
    assert.equal(artifact.name, plan.filename);
    assert.deepEqual(artifact.buffer, output);
    const ref = {fileId:'published-copy', name:artifact.name};
    const stored = {_id:ref.fileId, originalName:artifact.name, mimetype:artifact.mimetype,
      checksum:hash(artifact.buffer), documentEdit:artifact.documentEdit};
    Object.assign(turn.computeState, statePatch, {pdfCellFileId:ref.fileId, files:[ref], pending:false});
    const recovered = JSON.parse(JSON.stringify(turn));
    recovered.message = 'A later message in another language.';
    assert.equal(pdf.matchesFile(recovered, stored), true);
    const response = pdf.completion(recovered);
    assert.deepEqual(response, pdf.completion(turn));
    assert.equal(response.computation.status, 'completed');
    assert.deepEqual(response.computation.files, [ref]);
    assert.match(response.assistantText, dateWord[lang]);
    assert.match(response.assistantText, /2/u);
    assert.deepEqual(response.usage, usage);
    assert.equal(pdf.matchesFile(recovered, {...stored, checksum:hash('different bytes')}), false);
    const changedRegion = {...stored.documentEdit.pdfCell, box:[1, 1, 10, 10]};
    assert.equal(pdf.matchesFile(recovered, {...stored, documentEdit:{...stored.documentEdit, pdfCell:changedRegion}}), false);
    recovered.cancelRequestedAt = new Date();
    assert.equal(pdf.completion(recovered), null);
  }
});

test('wrong page, section, count, or output bytes cannot support date verification', async t => {
  const source = readFileSync(path.join(__dirname, 'date_section_source.pdf'));
  const otherOutput = Buffer.from('%PDF-1.6\n% simulated output\n');
  sourceStore(t, source);
  const plan = pdf.plan(sample('en'), [file], {});
  const turn = {user:'owner', pdfCellPlan:plan, computeState:{executionMs:0}};
  const response = workerResponse(source, otherOutput);
  const valid = JSON.parse(response.text);
  assert.equal(covers(plan, valid), true);
  const stub = t.mock.method(session, 'runPdfCell', () => assert.fail('unexpected worker call'));
  const oldScopeReceipt = hash(JSON.stringify([expectedChange.old, expectedChange.new, 2]));
  const otherSection = hash(JSON.stringify([expectedChange.old, expectedChange.new, 2, 'Архів']));
  for (const mutation of [
    {targetPages:[1]}, {verifiedTexts:[otherSection]}, {verifiedTexts:[oldScopeReceipt]},
    {changedTexts:2}, {changedPages:2}, {box:[5,10,5,20]}, {sourceChecksum:undefined}, {outputChecksum:valid.sourceChecksum},
  ]) {
    const corrupt = {...valid, ...mutation};
    assert.equal(covers(plan, corrupt), false, JSON.stringify(mutation));
    stub.mock.mockImplementation(async () => ({...response, text:JSON.stringify(corrupt)}));
    await assert.rejects(run(turn), {fileError:'PDF_CELL_UNVERIFIED'});
  }
  for (const field of ['sourceChecksum', 'outputChecksum']) {
    const corrupt = {...valid, [field]:hash('unrelated bytes')};
    stub.mock.mockImplementation(async () => ({...response, text:JSON.stringify(corrupt)}));
    await assert.rejects(run(turn), {fileError:'PDF_CELL_UNVERIFIED'});
  }
});

test('date source and filename binding and preflight refusals never reach a writer', async t => {
  const request = sample('en');
  const source = readFileSync(path.join(__dirname, 'date_section_source.pdf'));
  const meta = sourceStore(t, source);
  const writer = t.mock.method(session, 'runPdfCell', () => assert.fail('writer was reached'));
  const p = pdf.plan(request, [file], {});
  assert.equal(pdf.plan(request, [file, file], {}).error, 'PDF_CELL_SOURCE');
  assert.equal(pdf.plan(request, [file], {}, [], {filename:'different.pdf'}).error, 'PDF_CELL_NEW_FILENAME_REQUIRED');
  const turn = {user:'owner', pdfCellPlan:p, computeState:{executionMs:0}};
  await assert.rejects(run(turn, '{"text":{"scope":{}}}'), {fileError:'PDF_CELL_INVALID_ACTION'});
  meta.version++;
  await assert.rejects(run(turn), {fileError:'PDF_CELL_SOURCE_MISMATCH'});
  assert.equal(writer.mock.callCount(), 0);

  const reasons = ['PDF_CELL_TEXT_SCOPE','PDF_CELL_TEXT_NOT_FOUND','PDF_CELL_TEXT_AMBIGUOUS','PDF_CELL_TEXT_FIT',
    'PDF_CELL_TEXT_SYNTAX','PDF_CELL_SOURCE_MISMATCH','PDF_CELL_SOURCE','PDF_CELL_NEW_FILENAME_REQUIRED',
    'PDF_CELL_SIZE','PDF_CELL_TEXT_VERIFY','PDF_CELL_ENCRYPTED','PDF_CELL_UNSUPPORTED'];
  const seen = new Set();
  for (const {lang, message} of prompts) {
    const plan = pdf.plan(message, [file], {});
    for (const reason of reasons) {
      const refusal = pdf.publication({pdfCellPlan:{...plan, error:reason}});
      assert.deepEqual(refusal.computation.files, []);
      assert.equal(refusal.computation.reason, reason);
      assert.equal(refusal.computation.status, 'partial');
      if (lang !== 'mixed') {
        assert.ok(!seen.has(refusal.assistantText), lang+' '+reason);
        seen.add(refusal.assistantText);
      }
    }
  }
});
