const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const pdf = require('../../src/services/pdfCell');
const {key, covers} = require('../../src/services/pdfCell/plan');
const session = require('../../src/services/computation/session');
const store = require('../../src/services/files/store');
const requests = require('./numberRequests.json');
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const file = {fileId:'0123456789abcdef01234567', originalName:'input.pdf', storage:'private',version:3};
const cell = {page_number:2, row_key:'QA-202', column:'Сума, грн', old:'760,18', new:'7606,18'};
const prefixes = {uk:'Відредагований', en:'Edited', pl:'Załączono', de:'Die bearbeitete', ar:'أُرفقت'};
Object.assign(process.env,{PDF_CELL_EDIT_ENABLED:'true',COMPUTE_V2_ENABLED:'true',PRIVATE_FILES_ENABLED:'true'});

function completed(plan, report) {
  const evidence = {...report, key:key(plan), profile:plan.profile};
  const ref = {fileId:'copy',name:plan.filename};
  const turn = {pdfCellPlan:plan,computeState:{pending:false,files:[ref],pdfCellFileId:'copy',pdfCellEvidence:evidence,
    usage:{promptTokens:2,completionTokens:1,totalTokens:3}}};
  return turn;
}

test('six languages use the same cell and receipts and retain the chosen summary on recovery', () => {
  const expected = pdf.plan(requests.en,[file],{});
  for (const [variant,prompt] of Object.entries(requests)) {
    const lang = variant === 'mixed' ? 'uk' : variant;
    const p = pdf.plan(prompt,[file],{});
    assert.deepEqual(p.cell,cell);
    assert.equal(p.filename,'QA_PDF_number_result.pdf');
    assert.equal(p.sourceVersion,3);
    assert.equal(p.responseLanguage,lang);
    assert.equal(key(p),key(expected));
    const report = {page:2,pages:2,changedPages:1,changedCells:1,box:[430,250,552.2756,287],
      sourceChecksum:sha('original'), outputChecksum:sha('verified copy'),
      verifiedCells:['da24ad22d87fd9ef8ae01504f7473bc57132cdac8ce3adbfbef13e26a3b6391d']};
    const t = completed(p, report);
    const reply = pdf.completion(t);
    assert.equal(reply.computation.files.length,1);
    assert.ok(reply.assistantText.startsWith(prefixes[lang]));
    assert.ok(reply.assistantText.includes('2'));
    const saved = JSON.parse(JSON.stringify(t));
    assert.deepEqual(pdf.completion({...saved,message:'Réponds en français.'}),reply);
    for (const wrong of [{sourceChecksum:undefined},{outputChecksum:report.sourceChecksum},{verifiedCells:[]},{verifiedCells:['wrong']},{page:1},{changedCells:2},{box:[0,3,1,2]}]) {
      assert.equal(covers(p,{...report,...wrong}),false);
    }
  }
  const legacy = {...expected};
  delete legacy.cellVerification;
  const oldReport = {page:2,pages:2,changedPages:1,changedCells:1};
  assert.equal(covers(legacy,oldReport),true);
  assert.equal(covers(expected,oldReport),false);
  const overridden = pdf.plan(requests.uk+' Відповідай англійською.',[file],{});
  assert.equal(overridden.responseLanguage,'en');
  assert.deepEqual(overridden.cell,cell);
  assert.equal(key(overridden),key(expected));
});

test('clauses may move, literals stay exact, the user may omit a filename or specify it in outputFile', () => {
  const p = pdf.plan('Replace 760,18 with 7606,18. In column “Сума, грн”, in row QA-202, on page 2.',[file],{});
  assert.deepEqual(p.cell,cell);
  assert.equal(p.filename,'input_edited.pdf');
  const reordered = pdf.plan('Update this numeric field. New value: 19.50. In the “Gross, USD” column of row E-09 on page 4 of the attached PDF. Old value: 15.00. Return the edited copy.',[file],{});
  assert.deepEqual(reordered.cell,{page_number:4,row_key:'E-09',column:'Gross, USD',old:'15.00',new:'19.50'});
  const q = pdf.plan('In row QA-377, on page ٣, in column “Reply in Polish”, replace 1.20 with 1.25.',[file],{},[],{filename:'chosen.pdf'});
  assert.equal(q.filename,'chosen.pdf');
  assert.equal(q.responseLanguage,'en');
  assert.deepEqual(q.cell,{page_number:3,row_key:'QA-377',column:'Reply in Polish',old:'1.20',new:'1.25'});
});

test('unbound, stale or widened requests never reach the PDF writer', async t => {
  t.mock.method(session,'runPdfCell',()=>assert.fail('writer was reached'));
  t.mock.method(store,'owned',async()=>({version:4}));
  for (const msg of ['In the attached PDF, change the amount from 1.50 to 5.00.', requests.en.replace('on page 2, ',''), requests.en.replace('in row “QA-202”, ',''),
    requests.en.replace('“7606,18”','“760,18”'), requests.en+' Also change row QA-203.',
    requests.en.replace('on page 2,','on page 2, on page 1,')]) {
    const p=pdf.plan(msg,[file],{});
    assert.equal(p.error,'PDF_CELL_ADDRESS');
    assert.equal(pdf.publication({pdfCellPlan:p}).computation.files.length,0);
  }
  assert.equal(pdf.plan(requests.en,[file,file],{}).error,'PDF_CELL_SOURCE');
  assert.equal(pdf.plan(requests.en,[],{}).error,'PDF_CELL_SOURCE');
  assert.equal(pdf.plan(requests.en,[file],{},[],{filename:'other.pdf'}).error,'PDF_CELL_NEW_FILENAME_REQUIRED');
  const turn={pdfCellPlan:pdf.plan(requests.en,[file],{}),user:'owner'};
  const run=args=>pdf.run({turn,call:{function:{name:pdf.name,arguments:args}},model:{},available:[file],completionAllowed:true});
  await assert.rejects(run('{"new":"999"}'),{fileError:'PDF_CELL_INVALID_ACTION'});
  await assert.rejects(run('{}'),{fileError:'PDF_CELL_SOURCE_MISMATCH'});
});

test('a valid selector receipt paired with unrelated output bytes cannot publish', async t => {
  const read = name=>fs.readFileSync(path.join(__dirname,name));
  const source=read('source.pdf'), output=read('date_reference.pdf');
  const p=pdf.plan(requests.en,[file],{});
  const turn={pdfCellPlan:p,user:'owner',computeState:{executionMs:0}};
  const stored={...file,size:source.length,mimetype:'application/pdf', checksum:sha(source)};
  t.mock.method(store,'owned',async()=>stored);
  t.mock.method(store,'read',async()=>({buffer:source,file:stored}));
  t.mock.method(session,'runPdfCell',async request=>{
    assert.equal(request.cellVerification,2);
    return {ok:true,text:JSON.stringify({page:2,pages:2,changedCells:1,changedPages:1,
      verifiedCells:['da24ad22d87fd9ef8ae01504f7473bc57132cdac8ce3adbfbef13e26a3b6391d'],
      box:[430,250,552.2756,287],sourceChecksum:sha(source),outputChecksum:sha(Buffer.from('different'))}),
      exports:[output.toString('base64')]};
  });
  await assert.rejects(pdf.run({turn,model:{},available:[file],completionAllowed:true,
    call:{function:{name:pdf.name,arguments:'{}'}}}),{fileError:'PDF_CELL_UNVERIFIED'});
});
