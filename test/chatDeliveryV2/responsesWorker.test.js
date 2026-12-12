const test = require('node:test');
const assert = require('node:assert/strict');
process.env.OPENAI_API_KEY ||= 'test-placeholder';
const mongoose = require('mongoose');
const { Responses } = require('openai/resources/responses/responses');
const { Completions } = require('openai/resources/chat/completions');
const models = require('../../src/models');
const reservations = require('../../src/services/chatDeliveryV2/reservations');
const charge = require('../../src/services/finalizeCharge');
const { snapshot } = require('../../src/services/chatDeliveryV2/snapshot');
const { responsesModels: additions } = require('../../src/config/modelCatalog202611');

function fixture(t, selected = additions[0]) {
  const doc = { _id: 'turn', turnId: 'turn-id', user: 'owner', conversation: 'conversation-id',
    clientMessageId: 'client-id', modelId: selected.modelId, attempt: 1, status: 'processing', leaseToken: 'lease',
    leaseUntil: new Date(Date.now() + 60000), reservationState: 'held', providerResult: null,
    partialContent: '', lastSeq: 0, providerResponseIds: [], pricing: {}, createdAt: new Date() };
  let assistant, providerCalls = 0, charges = 0, releases = 0;
  const events = [];
  const query = value => ({ lean: async () => value, session: async () => value });
  t.mock.method(mongoose, 'startSession', async () => ({ withTransaction: async fn => fn(), endSession: async () => {} }));
  t.mock.method(models.ChatModels, 'findOne', () => ({ select: () => query({ ...selected, computationEnabled: false, fileOutputEnabled: false }) }));
  t.mock.method(models.ChatTurn, 'findOne', () => query(doc));
  t.mock.method(models.ChatTurn, 'find', async () => doc.status === 'processing' ? [doc] : []);
  t.mock.method(models.ChatTurn, 'updateOne', async (q, update) => {
    if (q.leaseToken && q.leaseToken !== doc.leaseToken || q.cancelRequestedAt === null && doc.cancelRequestedAt) return { matchedCount: 0, modifiedCount: 0 };
    if (q.lastSeq !== undefined) assert.equal(q.lastSeq, doc.lastSeq);
    Object.assign(doc, update.$set);
    if (update.$addToSet?.providerResponseIds) doc.providerResponseIds.push(update.$addToSet.providerResponseIds);
    return { matchedCount: 1, modifiedCount: 1 };
  });
  t.mock.method(models.ChatTurn, 'findOneAndUpdate', async (_, update) => { Object.assign(doc, update.$set); return doc; });
  t.mock.method(models.ChatMessage, 'create', async ([value]) => {
    assistant = { _id: 'assistant', ...value, createdAt: new Date(), updatedAt: new Date() };
    return [{ ...assistant, toObject: () => assistant }];
  });
  t.mock.method(models.ChatMessage, 'findById', () => query(assistant));
  t.mock.method(models.ChatConversation, 'updateOne', async () => ({ matchedCount: 1 }));
  t.mock.method(charge, 'finalizeChargeInTransaction', async () => { charges++; return { appTokens: 1, usd: 0.01, balance: 99 }; });
  t.mock.method(reservations, 'release', async (_, __, state = 'released') => { releases++; doc.reservationState = state; });
  t.mock.method(require('../../src/services/tokenLedger'), 'notifyCommitted', () => {});
  t.mock.method(require('../../src/services/files/textContext'), 'forTurn', async () => [{ role: 'user', content: 'Prepared OCR input', attachments: [] }]);
  t.mock.method(require('../../src/services/files/messages'), 'providerContent', async () => 'Prepared OCR input');
  t.mock.method(require('../../src/services/files/messages'), 'hydrate', async (_, values) => values);
  t.mock.method(require('../../src/services/files/exactTranscription'), 'candidates', async () => []);
  t.mock.method(require('../../src/services/computation/policy'), 'availability', () => 'COMPUTE_DISABLED');
  t.mock.method(require('../../src/services/web/context'), 'prepare', async () => null);
  t.mock.method(Completions.prototype, 'create', () => { throw Error('Must not call Chat Completions for a Responses model'); });
  t.mock.method(Responses.prototype, 'create', async function* (request) {
    providerCalls++;
    assert.equal(request.model, selected.modelId);
    assert.deepEqual(request.reasoning, { effort: selected.modelId === 'gpt-6.3-astra' ? 'low' : selected.reasoningEffort });
    assert.match(JSON.stringify(request.input), /Prepared OCR input/);
    yield { type: 'response.created', response: { id: 'resp_test' } };
    yield { type: 'response.output_text.delta', delta: 'Вітаю!' };
    yield { type: 'response.completed', response: { id: 'resp_test', status: 'completed',
      output: [{ type: 'message', content: [{ type: 'output_text', text: 'Вітаю!' }] }],
      usage: { input_tokens: 12, output_tokens: 4, total_tokens: 16 } } };
  });
  const workerPath = require.resolve('../../src/services/chatDeliveryV2/worker');
  delete require.cache[workerPath];
  const worker = require(workerPath);
  t.after(() => delete require.cache[workerPath]);
  worker.setIo({ to: user => ({ emit: (name, value) => events.push({ user, name, value }) }) });
  return { doc, worker, events, counts: () => ({ providerCalls, charges, releases }) };
}

for (const selected of additions) test(`${selected.modelId}: V2 identity/seq, actual usage, status/F5 and one completion charge`, async t => {
  const f = fixture(t, selected);
  await f.worker.processTurn({ turn: f.doc, leaseToken: 'lease' });
  assert.equal(f.doc.status, 'completed');
  assert.equal(f.doc.usage.totalTokens, 16);
  assert.deepEqual(f.doc.providerResponseIds, ['resp_test']);
  const delta = f.events.find(e => e.name === 'chat:stream').value;
  assert.equal(delta.turnId, 'turn-id');
  assert.equal(delta.clientMessageId, 'client-id');
  assert.equal(delta.attempt, 1);
  assert.equal(delta.payload.seq, 1);
  assert.equal(f.events.filter(e => e.name === 'chat:end').length, 1);
  const restored = await snapshot(f.doc);
  assert.equal(restored.status, 'completed');
  assert.equal(restored.assistantMessage.content, 'Вітаю!');
  await f.worker.recoverExpired();
  assert.deepEqual(f.counts(), { providerCalls: 1, charges: 1, releases: 1 });
});

test('GPT-6.3 worker normalizes a saved Chat Completions/high configuration to Responses/low', async t => {
  const f = fixture(t, { modelId: 'gpt-6.3-astra', apiMode: 'chat_completions', reasoningEffort: 'high' });
  f.doc.providerConfig = { apiMode: 'chat_completions', reasoningEffort: 'max' };
  await f.worker.processTurn({ turn: f.doc, leaseToken: 'lease' });
  assert.equal(f.doc.status, 'completed');
  assert.deepEqual(f.counts(), { providerCalls: 1, charges: 1, releases: 1 });
});

test('provider EOF creates an error, keeps uncertain hold and never emits successful chat:end', async t => {
  const f = fixture(t);
  t.mock.method(Responses.prototype, 'create', async function* () {
    yield { type: 'response.created', response: { id: 'resp_uncertain' } };
    yield { type: 'response.output_text.delta', delta: 'partial' };
  });
  await f.worker.processTurn({ turn: f.doc, leaseToken: 'lease' });
  assert.equal(f.doc.status, 'failed');
  assert.equal(f.doc.needsReconciliation, true);
  assert.equal(f.doc.reservationState, 'held');
  assert.equal(f.events.some(e => e.name === 'chat:end'), false);
  assert.equal(f.counts().charges, 0);
  assert.equal(f.doc.failureDiagnostic.code, 'PROVIDER_STREAM_INTERRUPTED');
});

test('budget rejection after known inspection produces a partial result and settles once, without reconciliation', async t => {
  const f = fixture(t), usage = { promptTokens: 12, completionTokens: 4, totalTokens: 16 };
  t.mock.method(require('../../src/services/chatDeliveryV2/responsesTurn'),'run',async()=>{
    f.doc.responseState={pending:false,calls:1,usage,partialData:{assistantText:''}};
    f.doc.computeState={kind:'document',pending:false,usage,runs:1,executionMs:10,files:[]};
    throw Object.assign(Error('Budget exhausted'),{fileError:'COMPUTE_BUDGET_LIMIT'});
  });
  await f.worker.processTurn({turn:f.doc,leaseToken:'lease'});
  const result=await snapshot(f.doc);
  assert.equal(f.doc.status,'completed');assert.notEqual(f.doc.needsReconciliation,true);
  assert.equal(result.assistantMessage.computation.status,'partial');
  assert.equal(result.assistantMessage.computation.reason,'COMPUTE_BUDGET_LIMIT');
  assert.equal(f.doc.failureDiagnostic.code,'COMPUTE_BUDGET_LIMIT');
  await f.worker.recoverExpired();assert.equal(f.counts().charges,1);
});

for(const known of [true,false])test(`incomplete provider response with ${known?'known':'unknown'} usage is handled without executing tools`,async t=>{
  const f=fixture(t);
  t.mock.method(Responses.prototype,'create',async function*(){
    yield {type:'response.created',response:{id:'resp_limit'}};
    yield {type:'response.incomplete',response:{id:'resp_limit',status:'incomplete',
      incomplete_details:{reason:'max_output_tokens'},output:[{type:'function_call',name:'edit_xlsx',arguments:'{unfinished'}],
      ...(known?{usage:{input_tokens:12,output_tokens:2048,total_tokens:2060}}:{})}};
  });
  await f.worker.processTurn({turn:f.doc,leaseToken:'lease'});
  assert.equal(f.doc.failureDiagnostic.incompleteReason,'max_output_tokens');
  if(known){assert.equal(f.doc.status,'completed');assert.equal(f.doc.usage.totalTokens,2060);
    assert.notEqual(f.doc.needsReconciliation,true);assert.match((await snapshot(f.doc)).assistantMessage.content,/PROVIDER_RESPONSE_INCOMPLETE/);
    await f.worker.recoverExpired();assert.equal(f.counts().charges,1);
  }else{assert.equal(f.doc.status,'failed');assert.equal(f.doc.needsReconciliation,true);assert.equal(f.counts().charges,0);}
});

test('unavailable model returns MODEL_NOT_AVAILABLE without hidden fallback or charge', async t => {
  const f = fixture(t);
  t.mock.method(Responses.prototype, 'create', async () => { throw Object.assign(Error('Not found'), { status: 404 }); });
  await f.worker.processTurn({ turn: f.doc, leaseToken: 'lease' });
  assert.equal(f.doc.status, 'failed');
  assert.equal(f.doc.error.code, 'MODEL_NOT_AVAILABLE');
  assert.equal(f.doc.reservationState, 'released');
  assert.equal(f.counts().charges, 0);
});

test('persisted final result recovers without any request to the model', async t => {
  const f = fixture(t);
  f.doc.providerResult = { assistantText: 'Durable answer', usage: { promptTokens: 12, completionTokens: 4, totalTokens: 16 } };
  f.doc.leaseUntil = new Date(0);
  await f.worker.recoverExpired();
  assert.equal(f.doc.status, 'completed');
  assert.deepEqual(f.counts(), { providerCalls: 0, charges: 1, releases: 1 });
});

test('cancel persisted before a worker crash terminates without replaying or committing a partial tool workflow', async t => {
  const f = fixture(t);
  f.doc.leaseUntil = new Date(0);
  f.doc.cancelRequestedAt = new Date();
  f.doc.providerStartedAt = new Date();
  f.doc.responseState = { pending: false, calls: 1, usage: { promptTokens: 12, completionTokens: 4, totalTokens: 16 },
    partialData: { assistantText: 'Intermediate tool step' } };
  await f.worker.recoverExpired();
  assert.equal(f.doc.status, 'failed');
  assert.equal(f.doc.needsReconciliation, true);
  assert.deepEqual(f.counts(), { providerCalls: 0, charges: 0, releases: 0 });
  assert.equal(f.events.some(e => e.name === 'chat:end'), false);
});

test('user cancel aborts the live provider signal and terminates the V2 turn', async t => {
  const f = fixture(t);
  let entered;
  const started = new Promise(resolve => { entered = resolve; });
  t.mock.method(Responses.prototype, 'create', async function* (_, { signal }) {
    yield { type: 'response.created', response: { id: 'resp_cancel' } };
    entered();
    await new Promise(resolve => { if (signal.aborted) resolve(); else signal.addEventListener('abort', resolve, { once: true }); });
    signal.throwIfAborted();
  });
  const processing = f.worker.processTurn({ turn: f.doc, leaseToken: 'lease' });
  await started;
  f.worker.abortTurn('turn-id');
  await processing;
  assert.equal(f.doc.status, 'failed');
  assert.equal(f.events.some(e => e.name === 'chat:error'), true);
  assert.equal(f.events.some(e => e.name === 'chat:end'), false);
  assert.equal(f.doc.needsReconciliation, true);
});

test('document checkpoint recovery retains document status without a provider replay or second charge',async t=>{
  const f=fixture(t),usage={promptTokens:12,completionTokens:4,totalTokens:16};
  f.doc.leaseUntil=new Date(0);
  f.doc.responseState={pending:false,calls:1,usage,partialData:{assistantText:'Inspection completed.'}};
  f.doc.computeState={kind:'document',pending:false,calls:1,runs:1,executionMs:40,usage,files:[]};
  await f.worker.recoverExpired();
  const restored=await snapshot(f.doc);
  assert.equal(restored.assistantMessage.computation.kind,'document');
  assert.equal(restored.assistantMessage.computation.status,'partial');
  assert.equal(restored.assistantMessage.computation.reason,'PROCESS_INTERRUPTED');
  await f.worker.recoverExpired();
  assert.deepEqual(f.counts(),{providerCalls:0,charges:1,releases:1});
});

for(const responses of [false,true])test(`verified final DOCX checkpoint recovers as completed (${responses?'Responses':'Chat Completions'}) with one charge`,async t=>{
  const f=fixture(t),usage={promptTokens:12,completionTokens:4,totalTokens:16};
  const fileId='012345678901234567890123';
  f.doc.leaseUntil=new Date(0);
  if(responses)f.doc.responseState={pending:false,calls:2,usage,partialData:{assistantText:'Preparing edit'}};
  f.doc.computeState={kind:'document',pending:false,calls:1,runs:2,executionMs:40,usage,files:[{fileId,name:'edited.docx',size:100}],docxCompletion:{version:1,run:2,fileId}};
  const store=require('../../src/services/files/store');
  t.mock.method(store,'owned',async()=>({_id:fileId,user:'owner',status:'ready',originalName:'edited.docx',size:100,resultKey:'turn-id:1:compute:2:0'}));
  t.mock.method(require('../../src/models/managedFile'),'updateOne',async()=>({matchedCount:1}));
  await f.worker.recoverExpired();
  assert.equal(f.doc.status,'completed');
  const restored=await snapshot(f.doc);
  assert.equal(restored.assistantMessage.computation.status,'completed');assert.equal(restored.assistantMessage.attachments.length,1);
  assert.match(restored.assistantMessage.content,/Structural checks passed/);
  await f.worker.recoverExpired();
  assert.deepEqual(f.counts(),{providerCalls:0,charges:1,releases:1});
});

test('protected commit refuses a provider-only file, settles once and survives refresh', async t => {
  const f=fixture(t),usage={promptTokens:12,completionTokens:4,totalTokens:16};
  f.doc.leaseUntil=new Date(0);
  f.doc.docxQualityPlan={profile:'signature-lines-v1',sourceFileId:'original',expected:7};
  f.doc.providerResult={usage,assistantText:'Done',artifact:{filename:'wrong.docx'},computation:{status:'completed',files:[{fileId:'wrong'}]}};
  t.mock.method(require('../../src/services/files/artifacts'),'renderOutput',()=>assert.fail('unexpected render'));
  t.mock.method(require('../../src/services/files/store'),'owned',()=>assert.fail('unexpected promotion'));
  await f.worker.recoverExpired();
  const restored=await snapshot(f.doc);
  assert.equal(restored.assistantMessage.computation.reason,'DOCX_QUALITY_UNVERIFIED');
  assert.deepEqual(restored.assistantMessage.attachments,[]);
  await f.worker.recoverExpired();
  assert.deepEqual(f.counts(),{providerCalls:0,charges:1,releases:1});
});

test('protected recovery publishes the checked copy with its quality report', async t => {
  const f=fixture(t),fileId='012345678901234567890123',sourceFileId='original';
  const usage={promptTokens:12,completionTokens:4,totalTokens:16};
  const quality={profile:'signature-lines-v1',signatures:7,pages:5,changedPages:2};
  f.doc.leaseUntil=new Date(0);
  f.doc.docxQualityPlan={profile:quality.profile,sourceFileId,expected:7};
  f.doc.computeState={kind:'document',pending:false,usage,runs:2,files:[{fileId}],docxCompletion:{version:1,run:2,fileId,sourceFileId,quality}};
  t.mock.method(require('../../src/services/files/store'),'owned',async()=>({_id:fileId,status:'ready',originalName:'checked.docx',
    resultKey:'turn-id:1:compute:2:0',documentEdit:{sourceFileId,visualVerification:true,signatureQuality:quality}}));
  t.mock.method(require('../../src/models/managedFile'),'updateOne',async()=>({matchedCount:1}));
  await f.worker.recoverExpired();
  const restored=await snapshot(f.doc);
  assert.equal(restored.assistantMessage.computation.status,'completed');
  assert.equal(restored.assistantMessage.attachments[0].fileId,fileId);
  assert.match(restored.assistantMessage.content,/all 5 rendered pages/);
  await f.worker.recoverExpired();
  assert.deepEqual(f.counts(),{providerCalls:0,charges:1,releases:1});
});

for (const withFileReport of [true,false]) test('table cell recovery checks the actual file report: '+withFileReport, async t => {
  const f=fixture(t), fileId='012345678901234567890123', sourceFileId='original';
  const usage={promptTokens:12,completionTokens:4,totalTokens:16};
  const quality={profile:'table-cell-text-v1',changedCells:1,pages:1,changedPages:1,repairAttempts:1};
  f.doc.leaseUntil=new Date(0);
  f.doc.docxQualityPlan={profile:quality.profile,sourceFileId};
  f.doc.computeState={kind:'document',pending:false,usage,runs:2,files:[{fileId}],
    docxCompletion:{version:1,run:2,fileId,sourceFileId,quality}};
  t.mock.method(require('../../src/services/files/store'),'owned',async()=>({_id:fileId,status:'ready',
    originalName:'checked.docx',resultKey:'turn-id:1:compute:2:0',
    documentEdit:{sourceFileId,visualVerification:true,...(withFileReport ? {tableTextQuality:quality} : {})}}));
  t.mock.method(require('../../src/models/managedFile'),'updateOne',async()=>({matchedCount:1}));
  await f.worker.recoverExpired();
  const {assistantMessage}=await snapshot(f.doc);
  assert.equal(assistantMessage.computation.status,withFileReport ? 'completed' : 'partial');
  assert.equal(assistantMessage.attachments.length,withFileReport ? 1 : 0);
  if(withFileReport)assert.match(assistantMessage.content,/one table cell/);
  else assert.equal(assistantMessage.computation.reason,'DOCX_QUALITY_UNVERIFIED');
  await f.worker.recoverExpired();
  assert.deepEqual(f.counts(),{providerCalls:0,charges:1,releases:1});
});

const pdfBatch = require('../pdfCell/batchFixture');
const pdfText = require('../pdfCell/textFixture');
for (const apiMode of ['chat_completions','responses']) {
for (const scenario of ['single','multiple','missing','partial-report','text','text-missing','section-date']) test('PDF '+scenario+' in '+apiMode, async t => {
  const selected = {modelId:'pdf-cell-test',apiMode,reasoningEffort:'low'};
  const f = fixture(t, selected);
  for (const key of ['PDF_CELL_EDIT_ENABLED','PRIVATE_FILES_ENABLED','COMPUTE_V2_ENABLED']) {
    const previous=process.env[key]; process.env[key]='true';
    t.after(()=>{ if(previous===undefined) delete process.env[key]; else process.env[key]=previous; });
  }
  const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
  const hash = data=>crypto.createHash('sha256').update(data).digest('hex');
  const read = name=>fs.readFileSync(path.join(__dirname,'../pdfCell',name));
  const isDate = scenario === 'section-date';
  const isText = isDate || scenario.startsWith('text');
  const source=read(isDate ? 'date_section_source.pdf' : isText ? 'text_source.pdf' : 'source.pdf');
  const output=read(isDate ? 'date_section_reference.pdf' : isText ? 'text_reference.pdf' : scenario==='single' ? 'date_reference.pdf' : 'multiple_reference.pdf');
  const original={_id:'0123456789abcdef01234567',originalName:'source.pdf',size:source.length,
    checksum:hash(source),mimetype:'application/pdf',status:'ready'};
  const pdf = require('../../src/services/pdfCell');
  const message=isDate ? require('../pdfCell/dateSectionRequests.json').find(r => r.lang === 'en').message :
    isText ? pdfText.prompt : scenario !== 'single' ? pdfBatch.prompt : 'У PDF на сторінці 2 у рядку «QA-202» у колонці «Дата» заміни «13.11.2026» на «07.11.2026». Поверни копію з назвою copy.pdf.';
  f.doc.pdfCellPlan=pdf.plan(message,[{...original,fileId:original._id,storage:'private'}],selected);
  assert.ok(f.doc.pdfCellPlan);
  let generated, calls=0;
  const store=require('../../src/services/files/store');
  t.mock.method(models.ChatModels,'findOne',()=>({select:()=>({lean:async()=>selected})}));
  t.mock.method(require('../../src/services/computation/policy'),'availability',()=> 'AVAILABLE');
  t.mock.method(require('../../src/services/computation/files'),'candidates',async()=>[{fileId:original._id,name:original.originalName}]);
  t.mock.method(require('../../src/services/computation/leases'),'acquire',async()=>async()=>{});
  t.mock.method(store,'owned',async(_,id)=>id===original._id?original:generated);
  t.mock.method(store,'read',async()=>({buffer:source,file:original}));
  t.mock.method(store,'transaction',async fn=>fn({}));
  t.mock.method(store,'create',async item=>{
    assert.deepEqual(item.buffer,output);
    assert.equal(generated,undefined);
    generated={...item,_id:'111111111111111111111111', originalName:item.name,size:item.buffer.length,checksum:hash(item.buffer),status:'ready'};
    return generated;
  });
  t.mock.method(require('../../src/models/managedFile'),'updateOne',async()=>({matchedCount:1}));
  t.mock.method(require('../../src/services/computation/session'),'runPdfCell',async req=>{
    assert.equal(req.source,source.toString('base64'));if (scenario === 'single') assert.deepEqual(req.cell, f.doc.pdfCellPlan.cell);
    else if (isDate) {
      assert.equal(req.textVerification, 2);
      assert.deepEqual(req.text, {scope:{page:2, section:'Умови оплати', party:null},
        changes:[{old:'13.11.2026', new:'07.11.2026'}]});
      const report = {targetPages:[2],pages:2,changedTexts:1,changedPages:1,
        box:[48,167.3632816,128.1582068,181.3632816], sourceChecksum:hash(source), outputChecksum:hash(output),
        verifiedTexts:[hash(JSON.stringify(['13.11.2026','07.11.2026',2,'Умови оплати']))]};
      return {ok:true,text:JSON.stringify(report),exports:[output.toString('base64')]};
    }
    else if (isText) assert.deepEqual(req.text,{scope:pdfText.scope,changes:pdfText.changes});
    else assert.deepEqual(req.cells, pdfBatch.cells);
    if (scenario==='text-missing') return {ok:false, text:'PDF_CELL_TEXT_NOT_FOUND', failedIndex:1, exports:[]};
    if (scenario === 'missing') return {ok:false, text:'PDF_CELL_NOT_FOUND', failedIndex:1, exports:[]};
    const report = isText ? pdfText.report : scenario === 'single' ? {
      changedCells:1, changedPages:1, page:2, pages:2, box:[305,250,430,287],
      verifiedCells:['e98dd0fd4fe72b49a3cb9039176c1a1763cc4787d24c9ea09179e0869991b16a'],
      sourceChecksum:original.checksum, outputChecksum:hash(output),
    } : {...pdfBatch.report};
    if (scenario === 'partial-report') report.verifiedCells = report.verifiedCells.slice(1);
    return {ok:true,text:JSON.stringify(report),exports:[output.toString('base64')]};
  });
  const terminal = {input_tokens:12,output_tokens:4,total_tokens:16};
  const toolName = isText ? 'edit_pdf_text' : pdf.name;
  const call = {id:'call-1',type:'function',function:{name:toolName,arguments:'{}'}};
  if(apiMode==='responses') t.mock.method(Responses.prototype,'create',async function*(req){
    calls++;assert.deepEqual(req.tools.map(x=>x.name),[toolName]);assert.equal(req.tool_choice.name,toolName);
    yield {type:'response.completed',response:{id:'resp-qa',status:'completed',usage:terminal,
      output:[{id:'fc-1',type:'function_call',status:'completed',call_id:call.id,...call.function}]}};
  });
  else t.mock.method(Completions.prototype,'create',async function*(req){
    calls++;assert.deepEqual(req.tools.map(x=>x.function.name),[toolName]);assert.equal(req.tool_choice.function.name,toolName);
    yield {choices:[{delta:{tool_calls:[{...call,index:0}]},finish_reason:'tool_calls'}],
      usage:{prompt_tokens:12,completion_tokens:4,total_tokens:16}};
  });
  await f.worker.processTurn({turn:f.doc,leaseToken:'lease'});
  await f.worker.recoverExpired();
  const result=await snapshot(f.doc);
  assert.equal(result.status,'completed');
  assert.equal(calls,1);assert.equal(f.counts().charges,1);assert.equal(f.counts().releases,1);
  if (scenario === 'missing' || scenario === 'partial-report' || scenario==='text-missing') {
    assert.equal(result.assistantMessage.computation.status,'partial');
    assert.equal(result.assistantMessage.computation.reason,scenario==='text-missing'?'PDF_CELL_TEXT_NOT_FOUND':scenario==='missing'?'PDF_CELL_NOT_FOUND':'PDF_CELL_UNVERIFIED');
    if (scenario==='missing') assert.match(result.assistantMessage.content,/QA-202.*Сума, грн/);
    assert.deepEqual(result.assistantMessage.attachments,[]);
    assert.equal(generated,undefined);
    return;
  }
  assert.equal(result.assistantMessage.computation.status,'completed');
  assert.equal(result.assistantMessage.attachments.length,1);assert.equal(generated.retention,'library');
  if (isDate) {
    assert.equal(generated.originalName, 'QA_PDF_date_result.pdf');
    assert.match(result.assistantMessage.content, /Verified one date replacement.*compared — 2/);
  }
  assert.equal(pdf.matchesFile(f.doc,generated),true);
  assert.equal(pdf.matchesFile(f.doc,{...generated,checksum:original.checksum}),false);
  assert.equal(pdf.completion({...f.doc,cancelRequestedAt:new Date()}),null);
});
}

test('protected PDF turn refuses a provider-generated substitute when restoring a saved response', async t=>{
  const f=fixture(t);
  f.doc.leaseUntil=new Date(0);
  f.doc.pdfCellPlan={profile:'pdf-table-number-v1',fileId:'original',filename:'copy.pdf',
    cell:{page_number:2,row_key:'QA-202',column:'Дата',old:'13.11.2026',new:'07.11.2026'}};
  f.doc.providerResult={assistantText:'Done',usage:{promptTokens:12,completionTokens:4,totalTokens:16},
    artifact:{filename:'copy.pdf',content:'{"title":"Copy","blocks":[]}',summary:'Success!'}};
  t.mock.method(require('../../src/services/files/store'),'create',()=>assert.fail('unexpected file'));
  await f.worker.recoverExpired();
  const result=await snapshot(f.doc);
  assert.equal(result.assistantMessage.computation.reason,'PDF_CELL_UNVERIFIED');
  assert.deepEqual(result.assistantMessage.attachments,[]);
  await f.worker.recoverExpired();
  assert.deepEqual(f.counts(),{providerCalls:0,charges:1,releases:1});
});
