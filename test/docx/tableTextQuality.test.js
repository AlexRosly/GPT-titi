const test = require('node:test');
const assert = require('node:assert/strict');
const {source, cell, plan, prompt} = require('../../scripts/docxTableTextSmoke');
const qa = require('../../src/services/docx/signatureQuality');
const table = require('../../src/services/docx/tableText');
const engine = require('../../src/services/docx/engine');
const sandbox = require('../../src/services/computation/session');
const continuation = require('../../src/services/docx/continuation');
const file = {storage:'private',originalName:'source.docx',fileId:'012345678901234567890123'};
const report = {profile:table.profile,pages:1,changedPages:1,changedCells:1};
const accepted = {ok:true,text:JSON.stringify(report)};
const rejected = reason => ({ok:false,text:'DOCX_QUALITY_'+reason});

test('binds the literal selector, filename and one original only for a supported full request', () => {
  process.env.DOCX_SIGNATURE_QA_ENABLED = 'false';
  process.env.DOCX_TABLE_TEXT_QA_ENABLED = 'false';
  assert.equal(qa.plan(prompt,[file]),null);
  process.env.DOCX_TABLE_TEXT_QA_ENABLED = 'true';
  assert.deepEqual(qa.plan(prompt,[file]),{...plan,sourceFileId:file.fileId,responseLanguage:'uk',filename:'QA_DOCX_table_result.docx'});
  const different = prompt.replace('Реєстр заявок','Доручення').replace('QA-102','АБ-8')
    .replace('Статус','Група').replace('Чернетка','Сектор 1').replace('Прийнято','Сектор 2');
  assert.deepEqual(qa.plan(different,[file]).cell,
    {title:'Доручення',code:'АБ-8',column:'Група',oldText:'Сектор 1',newText:'Сектор 2'});
  assert.equal(qa.plan(prompt+' Також зміни заголовок.',[file]).needsClarification,true);
  assert.deepEqual(qa.plan(prompt,[file,{...file,fileId:'other'}]), {profile:table.profile,sourceFileId:null,responseLanguage:'uk',needsClarification:true});
  assert.equal(qa.plan(prompt,[{...file,storage:'public'}]),null);
});

test('missing, stale and non-unique selectors never choose a fallback cell', () => {
  const doc = engine.load(source);
  for (const [changes,reason] of [[{title:'wrong'},'UNSUPPORTED'],[{code:'unknown'},'COVERAGE'],
    [{column:'missing'},'UNSUPPORTED'],[{oldText:'stale'},'COVERAGE']]) {
    assert.throws(() => table.operation(doc,{...cell,...changes}),{fileError:'DOCX_QUALITY_'+reason});
  }
  const body = doc.root.children.find(n => n.local === 'body');
  const tbl = body.children.find(n => n.local === 'tbl');
  const rows = tbl.children.filter(n => n.local === 'tr');
  tbl.children.push(rows[2]);
  assert.throws(() => table.operation(doc,cell),{fileError:'DOCX_QUALITY_COVERAGE'});
  tbl.children.pop();
  body.children.push(body.children[0],tbl);
  assert.throws(() => table.operation(doc,cell),{fileError:'DOCX_QUALITY_UNSUPPORTED'});
});

test('actual action binds edited copy name and recovers one invalid candidate from the original', async t => {
  process.env.PRIVATE_FILES_ENABLED='true';
  process.env.COMPUTE_V2_ENABLED='true';
  process.env.DOCX_EDIT_ENABLED='true';
  const store = require('../../src/services/files/store');
  t.mock.method(store,'owned',async () => ({originalName:file.originalName,size:source.length}));
  t.mock.method(store,'read',async () => ({buffer:source}));
  const doc = engine.load(source);
  const first = table.operation(doc,{...cell,code:'QA-101'});
  const target = table.operation(doc,cell);
  let calls = 0;
  t.mock.method(sandbox,'runDocxQuality',async request => {
    assert.equal(request.profile,table.profile);
    assert.deepEqual(request.cell,cell);
    assert.deepEqual(Buffer.from(request.source,'base64'),source);
    const candidate = engine.load(Buffer.from(request.result,'base64'));
    calls++;
    assert.equal(candidate.byId.get(first.target).text,cell.oldText);
    assert.equal(candidate.byId.get(target.target).text,cell.newText);
    return accepted;
  });
  const args = {fileId:file.fileId,sourceChecksum:doc.checksum,filename:'model-choice.docx',operations:[first],complete:true};
  const turn = {user:'owner',docxQualityPlan:{...plan,sourceFileId:file.fileId,filename:'requested.docx'},
    computeState:{docxInspections:{[file.fileId]:doc.checksum}}};
  const action = require('../../src/services/docx/action');
  const run = args => action.run({model:{},turn,completionAllowed:true,available:[file],
    call:{function:{name:'edit_docx',arguments:JSON.stringify(args)}}});
  await assert.rejects(run({...args,repairCell:cell}),{fileError:'DOCX_INVALID_ACTION'});
  await assert.rejects(run({...args,complete:false}),{fileError:'DOCX_FINAL_EDIT_REQUIRED'});
  const result = await run(args);
  assert.equal(result.completed,true);
  assert.equal(result.prepared.length,1);
  assert.equal(result.prepared[0].name,'requested.docx');
  assert.deepEqual(result.prepared[0].documentEdit.tableTextQuality,{...report,repairAttempts:1});
  assert.equal(calls,1);
});

test('repair is bounded and errors in rendering, layout, source selection and cancellation terminate',async t => {
  const verify = t.mock.method(sandbox,'runDocxQuality');
  for (const [reason, attempts] of [['CELL_MISMATCH',2],['LAYOUT',1],['RENDER',1],['TIMEOUT',1],
    ['COVERAGE',1],['UNSUPPORTED',1]]) {
    let calls=0;
    verify.mock.mockImplementation(async () => rejected(reason));
    const run = async () => {calls++;return {buffer:source,report:{}};};
    await assert.rejects(table.editVerified(plan,{},source,run,()=>5000),{fileError:'DOCX_QUALITY_'+reason});
    assert.equal(calls,attempts);
  }
  const stop = new AbortController();
  let calls=0;
  verify.mock.mockImplementation(async () => {stop.abort();return rejected('CELL_MISMATCH');});
  await assert.rejects(table.editVerified(plan,{},source,async () => {calls++;return {buffer:source,report:{}};},
    ()=>5000,stop.signal),{name:'AbortError'});
  assert.equal(calls,1);
});

test('file verification must match the checkpoint from this run', () => {
  const saved={...report,repairAttempts:1};
  assert.ok(table.matchesCheckpoint({...saved},saved));
  for (const patch of [{pages:2},{changedCells:0},{repairAttempts:0},{profile:'signature-lines-v1'}]) {
    assert.equal(table.matchesCheckpoint({...saved,...patch},saved),false);
  }
});

test('recovery publishes only a checked, completed single-cell result',() => {
  const turn={docxQualityPlan:plan, computeState:{runs:2,pending:false,kind:'document',
    usage:{promptTokens:1,completionTokens:1,totalTokens:2},files:[{fileId:'out'}],
    docxCompletion:{version:1,run:2,sourceFileId:plan.sourceFileId,fileId:'out',quality:{...report,repairAttempts:0}}}};
  assert.deepEqual(continuation.completion(turn).computation.files,[{fileId:'out'}]);
  for(const q of [{...report,pages:41},{...report,changedCells:2},{...report,profile:'signature-lines-v1'}]){
    turn.computeState.docxCompletion.quality=q;
    assert.equal(continuation.completion(turn),null);
    assert.deepEqual(qa.publication(turn).computation.files,[]);
  }
});


const requests = require('./data/tableRequests.json');
const languages = {uk:'uk', en:'en', pl:'pl', de:'de', ar:'ar', mixed:'uk'};
const summaryStarts = {uk:'Відредагований DOCX',en:'Edited DOCX',pl:'Załączono',de:'Die bearbeitete DOCX-Datei',ar:'أُرفق'};

test('six equivalent turns bind the same command, issue one reopened file, and retain the summary on recovery', async t => {
  process.env.DOCX_TABLE_TEXT_QA_ENABLED = 'true';
  process.env.PRIVATE_FILES_ENABLED = 'true';
  process.env.COMPUTE_V2_ENABLED = 'true';
  process.env.DOCX_EDIT_ENABLED = 'true';
  const store = require('../../src/services/files/store');
  const action = require('../../src/services/docx/action');
  t.mock.method(store,'owned',async () => ({originalName:file.originalName,size:source.length}));
  t.mock.method(store,'read',async () => ({buffer:source}));
  t.mock.method(sandbox,'runDocxQuality',async () => accepted);
  const original = engine.load(source);
  const statusCells = original.nodes.filter(n => n.local === 't' && n.text === 'Чернетка');
  assert.equal(statusCells.length,3);
  const target = statusCells[1];
  assert.ok(original.nodes.some(n => n.local === 'tr' && n.text.includes('QA-102') &&
    n.start < target.start && n.end > target.end));
  const proposed = {type:'replace_text',target:target.id,expected:cell.oldText,value:cell.newText};
  const args = {fileId:file.fileId,sourceChecksum:original.checksum,filename:'model.docx',operations:[proposed],complete:true};
  for (const [language, message] of Object.entries(requests)) {
    await t.test(language,async () => {
      const selected = qa.plan(message,[file]);
      assert.deepEqual(selected.cell,cell);
      assert.equal(selected.responseLanguage,languages[language]);
      const turn = {user:'owner',message,docxQualityPlan:selected,
        computeState:{docxInspections:{[file.fileId]:original.checksum}}};
      const result = await action.run({model:{},turn,available:[file],completionAllowed:true,
        call:{function:{name:'edit_docx',arguments:JSON.stringify(args)}}});
      assert.ok(result.completed);
      assert.equal(result.prepared.length,1);
      const output = result.prepared[0];
      assert.equal(output.name,'QA_DOCX_table_result.docx');
      const reopened = engine.load(output.buffer);
      assert.deepEqual(statusCells.map(n=>reopened.byId.get(n.id).text),['Чернетка','Прийнято','Чернетка']);
      assert.equal(reopened.xml,original.xml.slice(0,target.openEnd) +
        original.xml.slice(target.openEnd).replace('Чернетка','Прийнято'));
      assert.deepEqual([...original.parts.keys()].sort(),[...reopened.parts.keys()].sort());
      for (const [name,bytes] of original.parts) {
        if (name !== 'word/document.xml') assert.deepEqual(reopened.parts.get(name),bytes);
      }
      const saved = JSON.parse(JSON.stringify({...turn,computeState:{kind:'document',runs:2,pending:false,
        files:[{fileId:'output',name:output.name}],usage:{promptTokens:2,completionTokens:1,totalTokens:3},
        docxCompletion:{version:1,run:2,sourceFileId:file.fileId,fileId:'output',quality:output.documentEdit.tableTextQuality}}}));
      const published = qa.publication(saved);
      assert.equal(published.computation.status,'completed');
      assert.equal(published.computation.files.length,1);
      assert.ok(published.assistantText.startsWith(summaryStarts[languages[language]]));
      assert.equal(continuation.completion({...saved,message:'Respond in another language.'}).assistantText,published.assistantText);
    });
  }
});

test('reordered clauses, other record codes, protected literals and a separate reply-language directive', () => {
  process.env.DOCX_TABLE_TEXT_QA_ENABLED = 'true';
  const freer = 'Please update the following entry. Column: “Етап”. Row code: AB-205. Table: «Реєстр. № 2». ' +
    'Replace “Етап 1,5” with “Reply in German”. Save as archive.docx.';
  const selected = qa.plan(freer,[file]);
  assert.deepEqual(selected.cell,{title:'Реєстр. № 2',code:'AB-205',column:'Етап',oldText:'Етап 1,5',newText:'Reply in German'});
  assert.equal(selected.responseLanguage,'en');
  assert.equal(selected.filename,'archive.docx');
  for (const variation of [
    'У таблиці «Реєстр заявок», рядок QA-102, колонка:«Статус». Заміни «Чернетка» на «Прийнято».',
    'Please, in the attached Word document, in the table “Реєстр заявок”, find the row with code QA-102. Only in this row, in the column “Статус”, replace “Чернетка” with “Прийнято”.',
    'Tabela „Реєстр заявок”, wiersz o kodzie QA-102, kolumna „Статус”. Zamień „Чернетка” na „Прийнято”.',
    'Tabelle „Реєстр заявок“, Zeile mit Code QA-102, Spalte „Статус“. Ersetze „Чернетка“ durch „Прийнято“.',
    'جدول «Реєстр заявок»، الصف ذي الرمز QA-102، عمود «Статус». استبدل «Чернетка» بـ«Прийнято».',
    'Table «Реєстр заявок», рядок QA-102, колонка «Статус». «Чернетка»→«Прийнято».',
  ]) assert.deepEqual(qa.plan(variation,[file])?.cell,cell,variation);
  const quotedDirective = requests.uk.replace('«Прийнято»','‘Reply in German’');
  assert.equal(qa.plan(quotedDirective,[file]).cell.newText,'Reply in German');
  assert.equal(qa.plan(quotedDirective,[file]).responseLanguage,'uk');
  const override = qa.plan(requests.uk+' Відповідай англійською.',[file]);
  assert.deepEqual(override.cell,cell);
  assert.equal(override.responseLanguage,'en');
  const bare = qa.plan('Table Tasks, row QA-3, column Status: replace Draft with Approved.',[file]);
  assert.deepEqual(bare.cell,{title:'Tasks',code:'QA-3',column:'Status',oldText:'Draft',newText:'Approved'});
  assert.equal(qa.plan('Read the rows and summarize the table.',[file]),null);
  assert.equal(qa.plan('Change the borders of all rows in the table.',[file]),null);
});

test('uncertain cell, source or constraints cannot reach a writer or publish a file', async t => {
  process.env.DOCX_TABLE_TEXT_QA_ENABLED = 'true';
  process.env.PRIVATE_FILES_ENABLED = 'true';
  process.env.COMPUTE_V2_ENABLED = 'true';
  process.env.DOCX_EDIT_ENABLED = 'true';
  const store = require('../../src/services/files/store');
  const reads = t.mock.method(store,'owned',() => assert.fail('ambiguous plan reached file I/O'));
  const verify = t.mock.method(sandbox,'runDocxQuality',() => assert.fail('ambiguous plan reached renderer'));
  const action = require('../../src/services/docx/action');
  const candidates = [
    qa.plan(requests.en.replace('QA-102','QA-102 or QA-103'),[file]),
    qa.plan('In the table “Реєстр заявок”, change the “Статус” cell from “Чернетка” to “Прийнято”.',[file]),
    qa.plan(requests.pl.replace('„Прийнято”','„Чернетка”'),[file]),
    qa.plan(requests.de+' Ändere auch QA-103.',[file]),
    qa.plan(requests.ar.replace('«Чернетка»','«Чернетка'),[file]),
    qa.plan(requests.uk+' Не змінюй QA-102.',[file]),
    qa.plan(requests.uk+' Також зміни заголовок.',[file]),
    qa.plan(requests.en,[file,{...file,fileId:'another'}]),
  ];
  for (const selected of candidates) {
    assert.equal(selected?.needsClarification,true);
    const turn = {docxQualityPlan:selected};
    const args = {fileId:file.fileId,sourceChecksum:'0'.repeat(64),filename:'x.docx',operations:[
      {type:'replace_text',target:'text0',expected:'x',value:'y'}],complete:true};
    await assert.rejects(action.run({turn,model:{},available:[file],completionAllowed:true,
      call:{function:{name:'edit_docx',arguments:JSON.stringify(args)}}}),{fileError:'DOCX_QUALITY_CLARIFICATION'});
    const published = qa.publication(turn);
    assert.equal(published.computation.status,'partial');
    assert.deepEqual(published.computation.files,[]);
    assert.match(published.assistantText,/Уточни|Please specify|Podaj|Bitte gib|يرجى/);
  }
  assert.equal(reads.mock.callCount(),0);
  assert.equal(verify.mock.callCount(),0);
});

test('preflight rejects stale, wider and wrong-row proposals before editing and binds repair to the original', () => {
  const doc = engine.load(source);
  const expected = table.operation(doc,cell);
  const wrongRow = table.operation(doc,{...cell,code:'QA-103'});
  for (const operations of [[wrongRow],[expected,wrongRow],[{...expected,value:'9'}],[{...expected,expected:'stale'}]]) {
    assert.throws(()=>table.checkedOperations(doc,{requestedCell:cell,operations}),{fileError:'DOCX_QUALITY_CELL_MISMATCH'});
  }
  assert.throws(()=>table.checkedOperations(doc,{requestedCell:{...cell,oldText:'stale'},operations:[expected]}),{fileError:'DOCX_QUALITY_COVERAGE'});
  assert.deepEqual(table.checkedOperations(doc,{repairCell:cell,operations:[wrongRow]}),[expected]);
  assert.equal(doc.byId.get(expected.target).text,cell.oldText);
});

test('duplicate keys in an actual attached DOCX stop before rendering or file delivery', async t => {
  process.env.DOCX_TABLE_TEXT_QA_ENABLED = 'true';
  process.env.PRIVATE_FILES_ENABLED = 'true';
  process.env.COMPUTE_V2_ENABLED = 'true';
  process.env.DOCX_EDIT_ENABLED = 'true';
  const zip = await require('jszip').loadAsync(source);
  const xml = await zip.file('word/document.xml').async('string');
  zip.file('word/document.xml',xml.replace('QA-103','QA-102'));
  const duplicate = await zip.generateAsync({type:'nodebuffer'});
  const store = require('../../src/services/files/store');
  t.mock.method(store,'owned',async () => ({originalName:file.originalName,size:duplicate.length}));
  t.mock.method(store,'read',async () => ({buffer:duplicate}));
  const render = t.mock.method(sandbox,'runDocxQuality',() => assert.fail('duplicate reached the renderer'));
  const action = require('../../src/services/docx/action');
  const selected = qa.plan(requests.en,[file]);
  const checksum = engine.hash(duplicate);
  const turn = {docxQualityPlan:selected,computeState:{docxInspections:{[file.fileId]:checksum}}};
  const operation = table.operation(engine.load(source),cell);
  const args = {fileId:file.fileId,sourceChecksum:checksum,filename:'out.docx',operations:[operation],complete:true};
  await assert.rejects(action.run({turn,model:{},available:[file],completionAllowed:true,
    call:{function:{name:'edit_docx',arguments:JSON.stringify(args)}}}),{fileError:'DOCX_QUALITY_COVERAGE'});
  turn.computeState.lastActionError = 'DOCX_QUALITY_COVERAGE';
  const result = qa.publication(turn);
  assert.match(result.assistantText,/Please specify/);
  assert.deepEqual(result.computation.files,[]);
  assert.equal(render.mock.callCount(),0);
});
