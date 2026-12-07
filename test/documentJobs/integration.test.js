const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
process.env.OPENAI_API_KEY||='mock-not-a-key';
Object.assign(process.env,{PRIVATE_FILES_ENABLED:'true',COMPUTE_V2_ENABLED:'true',DOCUMENT_JOBS_ENABLED:'true',XLSX_EDIT_ENABLED:'true',OCR_ENABLED:'false'});
const mongoose=require('mongoose'),models=require('../../src/models');
const File=require('../../src/models/managedFile'),Quota=require('../../src/models/fileQuota'),FileChunk=require('../../src/models/fileChunk'),Lease=require('../../src/models/computationLease');
const Job=require('../../src/models/documentJob'),Chunk=require('../../src/models/documentJobChunk'),JobLease=require('../../src/models/documentJobLease');
const store=require('../../src/services/files/store'),queue=require('../../src/services/documentJobs/queue'),processXlsx=require('../../src/services/xlsx/process'),engine=require('../../src/services/xlsx/engine');
const worker=require('../../src/services/chatDeliveryV2/worker'),accept=require('../../src/services/chatDeliveryV2/acceptTurn'),cancel=require('../../src/services/chatDeliveryV2/cancelTurn');
const {Completions}=require('openai/resources/chat/completions');
const {Responses}=require('openai/resources/responses/responses');
const {testDatabaseConfig,acquireDatabaseLock}=require('../../scripts/lib/documentJobsTestDatabase');
const uri=process.env.FILES_TEST_MONGO_URI,opts={skip:!uri};let input,book,selection;
let releaseDatabaseLock,databasePrepared=false;
test.before(async()=>{
 if(!uri)return;
 const config=testDatabaseConfig(uri);releaseDatabaseLock=acquireDatabaseLock(config);
 await mongoose.connect(uri,{autoCreate:false,autoIndex:false});
 assert.equal(mongoose.connection.name,config.databaseName);
 // A killed SSH session can bypass test.after. Discard its old queue and leases
 // before runOnce() can claim an earlier fixture instead of the current test's job.
 await mongoose.connection.dropDatabase();databasePrepared=true;
 console.log('Document integration: reset disposable database '+config.databaseName);
 for(const m of Object.values(mongoose.models)){await m.createCollection();await m.createIndexes();}
 test.mock.method(require('../../src/services/tokenLedger'),'notifyCommitted',()=>{});
 input=await require('../xlsx/fixtures').fixture(10000);book=engine.load(input);selection=engine.inspect(book,{sheet:'Дані',range:'A2:E10001',where:null,offset:0}).selection;
});
test.after(async()=>{
 try{if(databasePrepared)await mongoose.connection.dropDatabase();}
 finally{try{if(releaseDatabaseLock)await mongoose.disconnect();}finally{releaseDatabaseLock?.();}}
});
async function setup(t,apiMode='chat_completions',failure=null,{inspections=1,pricing={inputPerM:.1,outputPerM:.2},formulaEdit=false,document}={}){
 const id=crypto.randomUUID(),modelId='xlsx-'+id;
 const user=await models.User.create({email:id+'@example.test',name:'Xlsx integration',status:'active',appTokens:100000});
 await models.ChatModels.create({modelId,enabled:true,...pricing,apiMode,...(apiMode==='responses'?{reasoningEffort:'low'}:{})});
 const conversation=await models.ChatConversation.create({user:user.id,modelId});
 const original=await store.create({user:user.id,name:'source.xlsx',mimetype:require('../../src/services/files/office').mimes.xlsx,buffer:document?.input || input});
 const attachments=[{fileId:original.id,storage:'private'}];
 if(document?.prior){
   await models.ChatMessage.create({user:user.id,conversation:conversation.id,modelId,role:'assistant',
     content:'Source workbook attached.',attachments:[{...attachments[0],originalName:'source.xlsx',mimetype:original.mimetype,size:original.size}]});
 }
 const message = document?.message || (formulaEdit?'Write ROUND(A2*1.5,2) down B2:B10001 and return the verified copy.':'Multiply B2:B10001 by 2, keep all formulas and other content. Return edited copy.');
 const payload={clientMessageId:crypto.randomUUID(),conversationId:conversation.id,modelId,message,files:document?.prior?[]:attachments};
 const inspectArgs = {fileId:original.id,sheet:document?.sheet || 'Дані',range:document?.range || 'A2:E10001',where:null,offset:0};
 const sourceBook = document ? engine.load(document.input) : book;
 const selected = document ? engine.inspect(sourceBook,inspectArgs).selection : selection;
 const editArgs = {
   fileId:original.id,sourceChecksum:sourceBook.checksum,filename:'edited.xlsx',
   selectionId:selected.id,expectedRows:selected.matchingRows,
   operations:document?.operations || (formulaEdit
     ? [{type:'set_formula',range:'B2:B10001',formula:'ROUND(A2*1.5,2)'}]
     : [{column:'B',type:'multiply',value:2,expected:null}]),
 };
 let calls=0;const usage={prompt_tokens:100,completion_tokens:20,total_tokens:120};
 const makeCall=req=>{
  calls++;assert.ok(calls<=inspections+1,'No provider call during background processing or recovery');
  const inspecting = calls<=inspections;
  const name = inspecting?'inspect_xlsx':'edit_xlsx';
  if(document){
    assert.equal(req.tool_choice?.function?.name || req.tool_choice?.name,name);
    assert.deepEqual(req.tools.map(tool=>(tool.function || tool).name).sort(),['edit_xlsx','inspect_xlsx']);
  }
  return {id:'action-'+calls,type:'function',function:{
    name,
    arguments:JSON.stringify(inspecting?inspectArgs:editArgs),
  }};
 };
 t.mock.method(Completions.prototype,'create',req=>{
  assert.equal(apiMode,'chat_completions');const call=makeCall(req);
  if(req.stream)return(async function*(){yield {choices:[{delta:{tool_calls:[{...call,index:0}]},finish_reason:'tool_calls'}],usage};})();
  return Promise.resolve({choices:[{message:{tool_calls:[call]},finish_reason:'tool_calls'}],usage});
 });
 t.mock.method(Responses.prototype,'create',async function*(req){assert.equal(apiMode,'responses');const call=makeCall(req),id='resp-'+calls;
  if(calls===2&&failure==='http')throw Object.assign(Error('Rejected'),{status:400,code:'invalid_request_error'});
  yield {type:'response.created',response:{id}};
  if(calls===2&&failure==='eof')return;
  if(calls===2&&failure==='incomplete'){yield {type:'response.incomplete',response:{id,status:'incomplete',incomplete_details:{reason:'max_output_tokens'},output:[],usage:{input_tokens:50,output_tokens:2048,total_tokens:2098}}};return;}
  yield {type:'response.completed',response:{id,status:'completed',output:[{id:'fc-'+calls,type:'function_call',call_id:call.id,name:call.function.name,arguments:call.function.arguments,status:'completed'}],usage:{input_tokens:100,output_tokens:20,total_tokens:120}}};});
 if(failure==='budget')t.mock.method(require('../../src/services/computation/accounting'),'begin',async()=>{throw Object.assign(Error('Budget refused'),{fileError:'COMPUTE_BUDGET_LIMIT'});});
 const admitted=await accept({userId:user.id,payload}),claimed=await worker.claimTurn(admitted.turn.turnId);await worker.processTurn(claimed);
 const turn=await models.ChatTurn.findById(claimed.turn._id);
 if(!failure){assert.equal(turn.status,'processing');assert.equal(turn.computeState.documentJob.active,true);assert.equal(calls,inspections+1);}
 return {user,original,turn,payload,calls:()=>calls};
}
const dateCases = require('../xlsx/multilingualDateCases');
const transportCases = [
  {apiMode:'chat_completions',lang:'ar',expectedLanguage:'ar',summary:/\p{Script=Arabic}/u},
  {apiMode:'responses',lang:'en',expectedLanguage:'en',summary:/verified/i,prior:true},
  {apiMode:'responses',lang:'pl',expectedLanguage:'pl',summary:/sprawdzono/i},
  {apiMode:'chat_completions',lang:'de',expectedLanguage:'de',summary:/geprüft/i},
  {apiMode:'chat_completions',lang:'mixed',expectedLanguage:'uk',summary:/перевір/iu},
  {apiMode:'responses',lang:'uk',expectedLanguage:'uk',summary:/перевір/iu},
  {apiMode:'chat_completions',lang:'uk',suffix:' Відповідай англійською.',expectedLanguage:'en',summary:/verified/i},
  {apiMode:'chat_completions',lang:'uk',label:'uk multiline',message:dateCases.explicitMultiline,expectedLanguage:'en',summary:/verified/i},
];
for (const item of transportCases) {
 test(`${item.apiMode} persists ${item.expectedLanguage} summary on resumed multilingual date edit (${item.label || item.lang})`,opts,async t=>{
   const {Workbook}=require('exceljs');
   const fixture=new Workbook(),target=fixture.addWorksheet(dateCases.sheet);
   target.getCell('B2').value=3;target.getCell('B3').value=2;
   const source=Buffer.from(await fixture.xlsx.writeBuffer());
   const operations=Object.entries(dateCases.expected).map(([range,[formula]])=>({type:'set_formula',range,formula:'='+formula}));
   const request = item.message || (item.prior ? dateCases.requests.en.replace('attached workbook','previous workbook') : dateCases.requests[item.lang]);
   const ctx=await setup(t,item.apiMode,null,{document:{input:source,sheet:dateCases.sheet,range:'O2:R3',operations,
     message:request+(item.suffix || ''),prior:item.prior}});
   assert.equal(ctx.turn.xlsxEditPlan.sourceFileId,ctx.original.id);
   assert.equal(ctx.turn.xlsxEditPlan.requestedFilename,dateCases.filename);
   assert.equal(ctx.turn.xlsxEditPlan.responseLanguage,item.expectedLanguage);
   const real=processXlsx.run;
   const interrupted=t.mock.method(processXlsx,'run',(buffer,action,args,options)=>{
     if(action!=='chunks')return real(buffer,action,args,options);
     return real(buffer,action,args,{...options,onChunk:async chunk=>{
       await options.onChunk(chunk);
       throw Object.assign(new Error('restart after committed chunk'),{fileError:'DOCUMENT_WORKER_CRASH'});
     }});
   });
   await queue.runOnce();
   const saved=await Job.findOne({turnId:ctx.turn.turnId});
   assert.equal(saved.status,'queued');assert.ok(saved.cursor>0);
   assert.equal(await Chunk.countDocuments({job:saved._id}),1);
   interrupted.mock.restore();
   await Job.updateOne({_id:saved._id},{$set:{notBefore:new Date(0)}});
   await queue.runOnce();
   const ready=await models.ChatTurn.findById(ctx.turn._id);
   const summary=ready.providerResult.assistantText;
   assert.match(summary,item.summary);
   assert.equal((summary.match(/8|٨/gu)||[]).length,2);
   await worker.recoverExpired();await worker.recoverExpired();
   const complete=await models.ChatTurn.findById(ctx.turn._id);
   assert.equal(complete.status,'completed');
   const message=await models.ChatMessage.findById(complete.assistantMessage);
   assert.equal(message.content,summary);
   assert.equal(message.computation.status,'completed');
   assert.equal(message.attachments.length,1);
   const result=await store.read(ctx.user.id,message.attachments[0].fileId);
   assert.equal(result.file.originalName,dateCases.filename);
   assert.equal(result.file.documentEdit.formulaTargets,8);
   assert.equal(result.file.documentEdit.verifiedFormulas,8);
   const reopened=new Workbook();
   await reopened.xlsx.load(result.buffer);
   const cells=reopened.getWorksheet(dateCases.sheet);
   for(const [address,[formula,value]] of Object.entries(dateCases.expected)){
     assert.equal(cells.getCell(address).formula,formula);
     assert.equal(cells.getCell(address).result,value);
   }
   assert.equal(cells.getCell('B2').value,3);assert.equal(cells.getCell('B3').value,2);
   assert.deepEqual((await store.read(ctx.user.id,ctx.original.id)).buffer,source);
   assert.equal(await models.ChatBillingLedger.countDocuments({turnId:ctx.turn.turnId}),1);
   assert.equal(ctx.calls(),2);
 });
}
for (const layout of ['default','prefixed']) test('unsupported localized formula is refused before reservation or attachment ('+layout+')',opts,async()=>{
  const modelId='date-guard-'+crypto.randomUUID();
  const user=await models.User.create({email:modelId+'@example.test',name:'Formula guard',status:'active',appTokens:100000});
  await models.ChatModels.create({modelId,enabled:true,inputPerM:.1,outputPerM:.2});
  const chat=await models.ChatConversation.create({user:user.id,modelId});
  let source, message, filename;
  if (layout==='prefixed') {
    source=require('node:fs').readFileSync(require('node:path').join(__dirname,'../xlsx/data/prefixed-locale.xlsx'));
    filename='GPTiti_locale_input.xlsx';
    message='На аркуші «Контроль» запиши в B2 формулу =SUMME(A2; 1,5). Залиш B3 порожньою. Інші клітинки не змінюй. Поверни файл під назвою GPTiti_locale_test.xlsx.';
  } else {
    const fixture=new (require('exceljs').Workbook)();fixture.addWorksheet('Дані').getCell('A2').value=3.5;
    source=Buffer.from(await fixture.xlsx.writeBuffer());
    filename='source.xlsx';
    message='У прикріпленій книзі на аркуші «Дані» зміни клітинки B2:B3. У B2 запиши =SUMME(A2; 1,5), B3 залиш порожньою. Поверни файл під назвою output.xlsx.';
  }
  const original=await store.create({user:user.id,name:filename,mimetype:require('../../src/services/files/office').mimes.xlsx,buffer:source});
  const payload={clientMessageId:crypto.randomUUID(),conversationId:chat.id,modelId,message,files:[{fileId:original.id,storage:'private'}]};
  await assert.rejects(accept({userId:user.id,payload}), e=>e.protocolError?.code==='XLSX_FORMULA_LOCALE_UNSUPPORTED' && /формул/iu.test(e.protocolError.message));
  if (layout==='prefixed') {
    const writable={...payload,clientMessageId:crypto.randomUUID(),message:message.replace('=SUMME(A2; 1,5)','=SUM(A2,1.5)')};
    await assert.rejects(accept({userId:user.id,payload:writable}),e=>e.fileError==='XLSX_UNSUPPORTED');
  }
  assert.equal(await models.ChatTurn.countDocuments({conversation:chat.id}),0);
  assert.equal((await models.User.findById(user.id)).reservedAppTokens,0);
  assert.equal(await File.countDocuments({user:user.id}),1);
  assert.deepEqual((await store.read(user.id,original.id)).buffer,source);
});
test('diagnostic report reads an existing XLSX turn without mutations or provider calls',opts,async t=>{
 const ctx=await setup(t,'responses');
 const before=(await models.ChatTurn.findById(ctx.turn._id)).toObject();
 const {execFileSync}=require('node:child_process');
 const output=execFileSync(process.execPath,['scripts/diagnoseDocumentTurn.js','--turn-id',ctx.turn.turnId],
  {cwd:require('node:path').join(__dirname,'../..'),env:{...process.env,MONGO_URI:uri},encoding:'utf8',timeout:20000});
 const report=JSON.parse(output);assert.equal(report.readOnly,true);assert.equal(report.reports.length,1);
 assert.equal(report.configurationSource,'diagnostic-process');
 assert.deepEqual(report.reports[0].workerRuntime,require('../../src/services/chatDeliveryV2/runtime'));
 assert.equal(report.reports[0].turnId,ctx.turn.turnId);assert.equal(report.reports[0].files[0].xlsx,true);
 assert.equal(report.reports[0].jobs.length,1);assert.equal(report.reports[0].jobs[0].status,'queued');
 assert.doesNotMatch(output,/example\.test|mongodb:|Multiply B2|source\.xlsx/);
 assert.deepEqual((await models.ChatTurn.findById(ctx.turn._id)).toObject(),before);assert.equal(ctx.calls(),2);
 // Drain this fixture after the read-only assertion so the next test's runOnce
 // cannot accidentally claim our older queued job.
 await queue.runOnce();await worker.recoverExpired();
 assert.equal((await models.ChatTurn.findById(ctx.turn._id)).status,'completed');
});
for(const failure of ['budget','http','incomplete','eof'])test(`Responses ${failure} after XLSX inspection retains exact failure and settles only confirmed usage`,opts,async t=>{
 const ctx=await setup(t,'responses',failure);
 assert.equal(await Job.countDocuments({turnId:ctx.turn.turnId}),0);
 const uncertain=failure==='eof';
 assert.equal(ctx.turn.status,uncertain?'failed':'completed');
 assert.equal(ctx.turn.needsReconciliation,uncertain);
 assert.equal(ctx.turn.reservationState,uncertain?'held':'settled');
 const expected={budget:'COMPUTE_BUDGET_LIMIT',http:'PROVIDER_REQUEST_REJECTED',incomplete:'PROVIDER_RESPONSE_INCOMPLETE',eof:'PROVIDER_STREAM_INTERRUPTED'};
 assert.equal(ctx.turn.failureDiagnostic.code,expected[failure]);
 if(uncertain){
  assert.equal(ctx.turn.failureDiagnostic.terminal.source,'worker.failTurn');
  assert.equal(ctx.turn.failureDiagnostic.terminal.recovery,false);
  assert.deepEqual(ctx.turn.failureDiagnostic.terminal.runtime,require('../../src/services/chatDeliveryV2/runtime'));
 }
 if(!uncertain){
  const msg=await models.ChatMessage.findById(ctx.turn.assistantMessage);
  assert.equal(msg.computation.status,'partial');assert.equal(msg.computation.reason,expected[failure]);assert.equal(msg.attachments.length,0);
  assert.equal(ctx.turn.usage.totalTokens,failure==='incomplete'?2218:120);
  assert.equal((await models.User.findById(ctx.user.id)).reservedAppTokens,0);
 }
 await worker.recoverExpired();await worker.recoverExpired();
 assert.equal(await models.ChatBillingLedger.countDocuments({turnId:ctx.turn.turnId}),uncertain?0:1);
 assert.equal(ctx.calls(),failure==='budget'?1:2);
});
test('an active document job cannot be failed by the chat worker after handoff',opts,async t=>{
 const ctx=await setup(t);
 // Also retain the atomic active-job guard for an already-expired old handoff.
 await models.ChatTurn.updateOne({_id:ctx.turn._id},{$set:{leaseUntil:new Date(0)}});
 const before=(await models.ChatTurn.findById(ctx.turn._id)).toObject();
 await worker.failTurn(ctx.turn,null,require('../../src/services/chatDeliveryV2/protocol').errorFor('PROCESS_INTERRUPTED'),{expiredOnly:true});
 assert.deepEqual((await models.ChatTurn.findById(ctx.turn._id)).toObject(),before);
 assert.equal(await models.ChatBillingLedger.countDocuments({turnId:ctx.turn.turnId}),0);
 await queue.runOnce();await worker.recoverExpired();await worker.recoverExpired();
 const turn=await models.ChatTurn.findById(ctx.turn._id);
 assert.equal(turn.status,'completed');assert.equal(turn.computeState.documentJob.report.processedRows,10000);
 assert.equal(turn.computeState.documentJob.report.changed,10000);assert.equal(ctx.calls(),2);
 assert.equal(await models.ChatBillingLedger.countDocuments({turnId:turn.turnId}),1);
});

test('handoff is not an expired chat even to a legacy recovery scanner',opts,async t=>{
 const ctx=await setup(t),job=await Job.findOne({turnId:ctx.turn.turnId});
 assert.equal(ctx.turn.leaseUntil.getTime(),job.deadline.getTime());assert.ok(ctx.turn.leaseUntil>new Date());
 // Previous workers did not know about computeState.documentJob.active.
 const expired=await models.ChatTurn.find({_id:ctx.turn._id,status:'processing',leaseUntil:{$lte:new Date()}});
 assert.equal(expired.length,0);
 await queue.runOnce();const published=await models.ChatTurn.findById(ctx.turn._id);
 assert.equal(published.leaseUntil.getTime(),0);assert.equal(published.computeState.documentJob.active,false);
 await worker.recoverExpired();assert.equal((await models.ChatTurn.findById(ctx.turn._id)).status,'completed');
 assert.equal(await models.ChatBillingLedger.countDocuments({turnId:ctx.turn.turnId}),1);assert.equal(ctx.calls(),2);
});

for(const apiMode of ['chat_completions','responses'])test(`${apiMode}: explicit test limits allow seven paid continuations, 10000 rows and one charge`,opts,async t=>{
 const old={...process.env};t.after(()=>{process.env=old;});
 Object.assign(process.env,{COMPUTE_MAX_USD:'1',COMPUTE_MAX_RUNS:'12',COMPUTE_MAX_CALLS:'16',COMPUTE_TOTAL_MS:'300000'});
 const ctx=await setup(t,apiMode,null,{inspections:7,pricing:{inputPerM:5,outputPerM:30}});
 assert.equal(ctx.turn.computeState.calls,7);assert.equal(ctx.turn.computeState.runs,8);
 assert.equal(ctx.turn.workerRuntime.computeLimits.usd,1);
 const hold=await models.TokenOperation.findOne({key:`reservation_hold:computation:${ctx.turn.turnId}:1:7`});assert.ok(hold);
 const snapshot=await require('../../src/services/chatDeliveryV2/snapshot').snapshot(ctx.turn);
 assert.equal(snapshot.computationStatus.calls,7);assert.equal(snapshot.computationStatus.runs,8);
 await queue.runOnce();await worker.recoverExpired();await worker.recoverExpired();
 const done=await models.ChatTurn.findById(ctx.turn._id);assert.equal(done.status,'completed');
 assert.equal(done.computeState.documentJob.report.processedRows,10000);assert.equal(done.reservationState,'settled');
 assert.equal(await models.ChatBillingLedger.countDocuments({turnId:done.turnId}),1);assert.equal(ctx.calls(),8);
 assert.equal((await models.User.findById(ctx.user.id)).reservedAppTokens,0);
});

for(const apiMode of ['chat_completions','responses'])test(`${apiMode}: a lowered budget still stops before a paid continuation and records the estimate`,opts,async t=>{
 const old={...process.env};t.after(()=>{process.env=old;});process.env.COMPUTE_MAX_USD='0.001';
 const ctx=await setup(t,apiMode,'real-budget');
 assert.equal(ctx.turn.status,'completed');assert.equal(ctx.turn.computeState.calls,0);assert.equal(ctx.calls(),1);
 assert.equal(ctx.turn.computeState.pending,false);assert.equal(ctx.turn.reservationState,'settled');
 const diagnostic=ctx.turn.computeState.budgetRejection;assert.equal(diagnostic.stage,'before_provider');
 assert.equal(diagnostic.limitUsd,0.001);assert.equal(diagnostic.spentUsd,0);assert.ok(diagnostic.projectedUsd>diagnostic.limitUsd);
 assert.equal(await Job.countDocuments({turnId:ctx.turn.turnId}),0);
 const message=await models.ChatMessage.findById(ctx.turn.assistantMessage);assert.equal(message.computation.reason,'COMPUTE_BUDGET_LIMIT');
 assert.equal(message.attachments.length,0);assert.equal(await models.ChatBillingLedger.countDocuments({turnId:ctx.turn.turnId}),1);
});

for(const knownUsage of [false,true])test(`a stale recovery candidate cannot close an active document job (known usage: ${knownUsage})`,opts,async t=>{
 const ctx=await setup(t),stale=ctx.turn.toObject();
 // The initial scan is not the authority for the final write. Simulate a stale
 // candidate with the same attempt/lease; the persisted handoff must win.
 if(knownUsage)delete stale.computeState.documentJob;else stale.computeState=null;
 const mock=t.mock.method(models.ChatTurn,'find',async()=>[stale]);
 await worker.recoverExpired();mock.mock.restore();
 const live=await models.ChatTurn.findById(ctx.turn._id);
 assert.equal(live.status,'processing');assert.equal(live.providerResult,null);
 assert.equal(live.computeState.documentJob.active,true);assert.equal(live.reservationState,'held');
 assert.equal(await models.ChatBillingLedger.countDocuments({turnId:live.turnId}),0);
 await queue.runOnce();await worker.recoverExpired();
 assert.equal((await models.ChatTurn.findById(live._id)).status,'completed');assert.equal(ctx.calls(),2);
 assert.equal(await models.ChatBillingLedger.countDocuments({turnId:live.turnId}),1);
});

test('completion cannot charge an active document job even if given a live chat lease',opts,async t=>{
 const ctx=await setup(t),token=crypto.randomUUID();
 await models.ChatTurn.updateOne({_id:ctx.turn._id},{$set:{leaseToken:token,leaseUntil:new Date(Date.now()+30000)}});
 await assert.rejects(worker.commitCompletion(ctx.turn,token,'Premature completion',ctx.turn.computeState.usage),e=>e.staleLease===true);
 assert.equal(await models.ChatBillingLedger.countDocuments({turnId:ctx.turn.turnId}),0);
 assert.equal((await models.ChatTurn.findById(ctx.turn._id)).reservationState,'held');
 await models.ChatTurn.updateOne({_id:ctx.turn._id},{$set:{leaseToken:null,leaseUntil:new Date(0)}});
 await queue.runOnce();await worker.recoverExpired();
 assert.equal((await models.ChatTurn.findById(ctx.turn._id)).status,'completed');assert.equal(ctx.calls(),2);
 assert.equal(await models.ChatBillingLedger.countDocuments({turnId:ctx.turn.turnId}),1);
});

test('10000 rows: crash after durable chunk, two competing workers, restart and one final charge',opts,async t=>{
 const ctx=await setup(t),real=processXlsx.run;let failed=false;
 const mock=t.mock.method(processXlsx,'run',async(buffer,action,args,options)=>{
  if(action!=='chunks'||failed)return real(buffer,action,args,options);
  return real(buffer,action,args,{...options,onChunk:async c=>{await options.onChunk(c);if(c.processed===1500){failed=true;throw Object.assign(Error(),{fileError:'DOCUMENT_WORKER_CRASH'});}}});
 });
 await queue.runOnce();const paused=await Job.findOne({turnId:ctx.turn.turnId});assert.equal(paused.cursor,1500);assert.equal(paused.status,'queued');assert.equal(paused.chunks,3);
 assert.equal(await Chunk.countDocuments({job:paused._id}),3);assert.equal((await Quota.findById(ctx.user.id)).bytes,input.length+paused.stagedBytes);
 await worker.recoverExpired();assert.equal((await models.ChatTurn.findById(ctx.turn._id)).status,'processing');assert.equal(await models.ChatBillingLedger.countDocuments({turnId:ctx.turn.turnId}),0);
 mock.mock.restore();await Job.updateOne({_id:paused._id},{$set:{notBefore:new Date(0)}});
 await Promise.all([queue.runOnce(),queue.runOnce()]);assert.equal((await Job.findById(paused._id)).status,'ready');
 await worker.recoverExpired();await worker.recoverExpired();const completed=await models.ChatTurn.findById(ctx.turn._id);
 assert.equal(completed.status,'completed');assert.equal(completed.reservationState,'settled');assert.equal(ctx.calls(),2);assert.equal(await models.ChatBillingLedger.countDocuments({turnId:ctx.turn.turnId}),1);
 const message=await models.ChatMessage.findById(completed.assistantMessage);assert.equal(message.attachments.length,1);
 const result=await store.read(ctx.user.id,message.attachments[0].fileId);assert.equal(result.file.retention,'library');assert.equal(result.file.documentEdit.changed,10000);
 const b=engine.load(result.buffer),s=engine.sheetData(b,'Дані');for(const i of [1499,1500,1501,10000]){const r=s.rows[i];assert.equal(engine.cells(b,s.xml.slice(r.start,r.end),r.r).get(2).value,(i+.125)*2);}
 assert.equal(await Chunk.countDocuments({job:paused._id}),0);assert.equal((await Quota.findById(ctx.user.id)).bytes,input.length+result.buffer.length);
 assert.equal((await models.User.findById(ctx.user.id)).reservedAppTokens,0);assert.deepEqual((await store.read(ctx.user.id,ctx.original.id)).buffer,input);
 assert.equal((await accept({userId:ctx.user.id,payload:ctx.payload})).disposition,'duplicate');assert.equal(ctx.calls(),2);
});
test('cancellation persists without an active chat worker; saved usage settles once and no copy is exposed',opts,async t=>{
 const ctx=await setup(t);await cancel({turnId:ctx.turn.turnId,userId:ctx.user.id});await queue.runOnce();await worker.recoverExpired();
 const turn=await models.ChatTurn.findById(ctx.turn._id),job=await Job.findOne({turnId:turn.turnId});
 assert.equal(job.status,'cancelled');assert.equal(turn.status,'completed');assert.equal(turn.reservationState,'settled');assert.ok(turn.cancelRequestedAt);
 const message=await models.ChatMessage.findById(turn.assistantMessage);assert.equal(message.computation.reason,'USER_CANCELLED');assert.equal(message.attachments.length,0);
 assert.equal(await models.ChatBillingLedger.countDocuments({turnId:turn.turnId}),1);assert.equal((await Quota.findById(ctx.user.id)).bytes,input.length);assert.equal(ctx.calls(),2);
});
test('source deletion during a paused job cleans chunks and releases staging quota',opts,async t=>{
 const ctx=await setup(t),real=processXlsx.run;
 const mock=t.mock.method(processXlsx,'run',(buffer,action,args,options)=>real(buffer,action,args,{...options,onChunk:async c=>{await options.onChunk(c);throw Object.assign(Error(),{fileError:'DOCUMENT_WORKER_CRASH'});}}));
 await queue.runOnce();mock.mock.restore();await store.remove(ctx.user.id,ctx.original.id);await Job.updateOne({turnId:ctx.turn.turnId},{$set:{notBefore:new Date(0)}});
 await queue.runOnce();await worker.recoverExpired();const job=await Job.findOne({turnId:ctx.turn.turnId});assert.equal(job.status,'failed');assert.equal(job.errorCode,'FILE_NOT_FOUND');
 assert.equal(await Chunk.countDocuments({job:job._id}),0);assert.equal((await Quota.findById(ctx.user.id)).bytes,0);assert.equal(ctx.calls(),2);
});


test('Responses API hands off durably and status/F5 restores progress without paid continuation',opts,async t=>{
 const ctx=await setup(t,'responses');
 const before=await require('../../src/services/chatDeliveryV2/snapshot').snapshot(ctx.turn);
 assert.equal(before.computationStatus.job.state,'queued');assert.equal(before.computationStatus.job.total,10000);
 assert.equal(before.computationStatus.job.processed,0);assert.equal(before.computationStatus.job.id,undefined);
 await queue.runOnce();await worker.recoverExpired();const turn=await models.ChatTurn.findById(ctx.turn._id);
 assert.equal(turn.status,'completed');assert.equal(ctx.calls(),2);assert.equal(turn.usage.totalTokens,240);
 assert.equal(await models.ChatBillingLedger.countDocuments({turnId:turn.turnId}),1);
 const restored=await require('../../src/services/chatDeliveryV2/snapshot').snapshot(turn);
 assert.equal(restored.computationStatus,null);assert.equal(restored.assistantMessage.attachments.length,1);
});

test('expired worker lease is reclaimed; a stale worker cannot checkpoint or publish',opts,async t=>{
 const ctx=await setup(t),job=await Job.findOne({turnId:ctx.turn.turnId}).lean();
 await Job.updateOne({_id:job._id},{$set:{status:'running',leaseToken:'dead-worker',leaseUntil:new Date(0)}});
 const c=[...engine.chunks(book,job.plan,job.selection)][0];c.hash=engine.hash(c.xml);
 await assert.rejects(queue.checkpoint(job,'dead-worker',[],c),e=>e.staleLease===true);
 assert.equal(await Chunk.countDocuments({job:job._id}),0);
 await queue.runOnce();await worker.recoverExpired();assert.equal((await models.ChatTurn.findById(ctx.turn._id)).status,'completed');
 assert.equal(await models.ChatBillingLedger.countDocuments({turnId:ctx.turn.turnId}),1);assert.equal(ctx.calls(),2);
});

test('quota failure rolls back a chunk, releases staging and settles only known provider usage',opts,async t=>{
 const ctx=await setup(t);await Quota.updateOne({_id:ctx.user.id},{$set:{bytes:require('../../src/services/files/config').quotaBytes()}});
 await queue.runOnce();await worker.recoverExpired();const job=await Job.findOne({turnId:ctx.turn.turnId});
 assert.equal(job.status,'failed');assert.equal(job.errorCode,'FILE_QUOTA_EXCEEDED');assert.equal(job.stagedBytes,0);assert.equal(await Chunk.countDocuments({job:job._id}),0);
 const turn=await models.ChatTurn.findById(ctx.turn._id);assert.equal(turn.status,'completed');assert.equal(turn.reservationState,'settled');assert.equal(ctx.calls(),2);
});

for(const formulaEdit of [false,true])test('SIGKILL recovers committed chunks after lease expiry: '+(formulaEdit?'formula fill':'value edit'),opts,async t=>{
 const ctx=await setup(t,formulaEdit?'responses':'chat_completions',null,{formulaEdit});
 const child=require('node:child_process').fork(require.resolve('./fixtures/crashWorker'),[],{stdio:['ignore','ignore','ignore','ipc']});
 t.after(()=>{if(child.exitCode===null&&!child.killed)child.kill('SIGKILL');});
 await new Promise((resolve,reject)=>{
  let saved=false;const timer=setTimeout(()=>{child.kill('SIGKILL');reject(Error('Crash fixture timed out'));},30000);
  child.on('message',message=>{if(message==='checkpoint-committed'){saved=true;child.kill('SIGKILL');}else{clearTimeout(timer);reject(Error('Worker finished before crash'));}});
  child.on('error',error=>{clearTimeout(timer);reject(error);});
  child.on('exit',(_,signal)=>{clearTimeout(timer);if(saved&&signal==='SIGKILL')resolve();else reject(Error('Worker exited before durable checkpoint'));});
 });
 const abandoned=await Job.findOne({turnId:ctx.turn.turnId});assert.equal(abandoned.status,'running');assert.equal(abandoned.cursor,1000);
 assert.equal(await Chunk.countDocuments({job:abandoned._id}),2);
 // Advance expired leases in the test instead of waiting 90 real seconds.
 await Job.updateOne({_id:abandoned._id},{$set:{leaseUntil:new Date(0)}});
 await JobLease.updateMany({token:abandoned.leaseToken},{$set:{until:new Date(0)}});
 await queue.runOnce();await worker.recoverExpired();const turn=await models.ChatTurn.findById(ctx.turn._id);
 assert.equal(turn.status,'completed');assert.equal(turn.computeState.documentJob.report.changed,10000);assert.equal(turn.computeState.documentJob.report.chunks,20);
 assert.equal(await models.ChatBillingLedger.countDocuments({turnId:turn.turnId}),1);assert.equal(ctx.calls(),2);
 const msg=await models.ChatMessage.findById(turn.assistantMessage);
 assert.equal(msg.attachments.length,1);
 const {buffer}=await store.read(ctx.user.id,msg.attachments[0].fileId);
 const row=engine.inspect(engine.load(buffer),{sheet:'Дані',range:'B10001:D10001',where:null,offset:0}).items[0].cells;
 if(formulaEdit){
  assert.equal(turn.computeState.documentJob.report.verifiedFormulas,20000);
  assert.equal(row[0].definition.expression,'ROUND(A10001*1.5,2)');assert.equal(row[0].value,15000);
  assert.equal(row[2].value,30000);
 }else{
  assert.equal(turn.computeState.documentJob.report.verifiedFormulas,10000);
  assert.equal(row[0].value,20000.25);assert.equal(row[2].value,40000.5);
 }
 assert.deepEqual((await store.read(ctx.user.id,ctx.original.id)).buffer,input);
 const job=await Job.findById(abandoned._id);assert.equal(job.stagedBytes,0);assert.equal(await Chunk.countDocuments({job:job._id}),0);
});

for (const apiMode of ['chat_completions','responses']) {
  test(apiMode+' creates a formula workbook, then edits its quantity from chat history',opts,async t => {
    const modelId = 'create-xlsx-'+crypto.randomUUID();
    const user = await models.User.create({email:modelId+'@example.test',name:'Workbook QA',status:'active',appTokens:100000});
    await models.ChatModels.create({modelId,enabled:true,inputPerM:0.1,outputPerM:0.2,apiMode,
      ...(apiMode === 'responses' ? {reasoningEffort:'low'} : {})});
    const conversation = await models.ChatConversation.create({user:user.id,modelId});
    const manifest = require('../xlsx/fixtures').creationManifest();
    const steps = [{name:'create_file',args:{filename:'new.xlsx',content:JSON.stringify(manifest),summary:'Книга готова'}}];
    if (apiMode === 'responses') steps.push({text:'Книга готова'});
    let callId = 0, requests = 0, expectedSource = null, editTool = 'edit_xlsx';
    function next(request) {
      requests++;
      const step = steps.shift();
      assert.ok(step,'Unexpected provider request');
      const names = (request.tools || []).map(tool => (tool.function || tool).name);
      if (expectedSource) {
        assert.deepEqual(names.slice().sort(), [editTool,'inspect_xlsx'].sort());
        if (step.firstInspection) assert.equal(request.tool_choice?.function?.name || request.tool_choice?.name, 'inspect_xlsx');
        if (step.firstInspection) {
          const prompt = request.instructions || JSON.stringify(request.messages);
          assert.ok(prompt.includes(expectedSource));
        }
      }
      if (step.afterScopeError) assert.match(JSON.stringify(request.messages || request.input), /XLSX_SINGLE_ROW_REQUIRED/);
      if (step.expectedChoice) assert.equal(request.tool_choice?.function?.name || request.tool_choice?.name,step.expectedChoice);
      if (step.onlyWhenForced && (request.tool_choice?.function?.name || request.tool_choice?.name) !== step.name) {
        // Reproduce a provider which stops in auto mode after a successful read.
        return {text:'Огляд книги завершено.'};
      }
      if (!step.name) return step;
      const tool = request.tools?.map(tool => tool.function || tool).find(tool => tool.name === step.name);
      if (step.attemptRegeneration) assert.ok(!tool, 'generic generation must be unavailable');
      else assert.ok(tool,step.name+' must be offered in this turn');
      if (step.name === 'create_file' && !step.attemptRegeneration) assert.match(tool.description, /"type":"formula"/);
      let args=step.args;
      if (step.useBlankSelection) {
        const output=apiMode==='responses'
          ? request.input.findLast(item=>item.type==='function_call_output').output
          : request.messages.findLast(item=>item.role==='tool').content;
        const inspection=JSON.parse(output).data;
        assert.deepEqual(inspection.items.map(item=>item.cells),[[],[]]);
        assert.equal(inspection.selection.matchingRows,2);
        args={...args,sourceChecksum:inspection.checksum,selectionId:inspection.selection.id,expectedRows:inspection.selection.matchingRows};
      }
      return {id:'call-'+(++callId),type:'function',function:{name:step.name,arguments:JSON.stringify(args)}};
    }
    if (apiMode === 'responses') {
      t.mock.method(Responses.prototype,'create',async function* (request) {
        const action = next(request), id = 'resp-'+crypto.randomUUID();
        const output = action.text ? {type:'message',content:[{type:'output_text',text:action.text}]}
          : {type:'function_call',id:'fc-'+action.id,call_id:action.id,...action.function,status:'completed'};
        yield {type:'response.created',response:{id}};
        yield {type:'response.completed',response:{id,status:'completed',output:[output],usage:{input_tokens:100,output_tokens:20,total_tokens:120}}};
      });
    } else {
      t.mock.method(Completions.prototype,'create',request => {
        const action = next(request), usage = {prompt_tokens:100,completion_tokens:20,total_tokens:120};
        if (!request.stream) {
          const choice=action.text ? {message:{content:action.text},finish_reason:'stop'} : {message:{tool_calls:[action]},finish_reason:'tool_calls'};
          return Promise.resolve({choices:[choice],usage});
        }
        return (async function* () {
          yield {choices:[{delta:{tool_calls:[{...action,index:0}]},finish_reason:'tool_calls'}],usage};
        })();
      });
    }
    async function send(message, outputFile, files=[], chat=conversation) {
      const admitted = await accept({userId:user.id,payload:{clientMessageId:crypto.randomUUID(),conversationId:chat.id,modelId,message,files,outputFile}});
      await worker.processTurn(await worker.claimTurn(admitted.turn.turnId));
      return admitted.turn.turnId;
    }
    async function attachment(turnId) {
      const turn = await models.ChatTurn.findOne({turnId});
      assert.equal(turn.status,'completed');
      assert.equal(turn.reservationState,'settled');
      assert.equal(await models.ChatBillingLedger.countDocuments({turnId}),1);
      const reply = await models.ChatMessage.findById(turn.assistantMessage);
      assert.equal(reply.attachments.length,1);
      return store.read(user.id,reply.attachments[0].fileId);
    }
    const first = await attachment(await send('Створи Excel з аркушами Дані й Підсумок та підрахуй суми формулами.'));
    assert.equal(first.file.generatedPreview.sheets[1].rows[1][1],34);
    const source = engine.load(first.buffer);
    const args = {fileId:first.file.id,sheet:'Дані',range:'B2',where:null,offset:0};
    const {selection} = engine.inspect(source,args);
    expectedSource = first.file.id;
    steps.push({name:'inspect_xlsx',args,firstInspection:true}, {name:'edit_xlsx',args:{fileId:first.file.id,
      sourceChecksum:source.checksum,filename:'updated.xlsx',selectionId:selection.id,expectedRows:1,
      operations:[{type:'set_value',column:'B',value:3,expected:null}]}});
    const second = await send('У щойно створеній книзі зміни першу кількість з 2 на 3 і поверни копію.');
    await queue.runOnce();
    await worker.recoverExpired();
    await worker.recoverExpired();
    const copy = await attachment(second);
    const total = engine.inspect(engine.load(copy.buffer),{sheet:'Підсумок',range:'B2',where:null,offset:0}).items[0].cells[0];
    assert.equal(total.value,44.25);
    assert.equal(total.definition.expression,"SUM('Дані'!D2:D3)");
    assert.deepEqual((await store.read(user.id,first.file.id)).buffer,first.buffer);

    // In production the model inspected the whole sheet and set every quantity
    // to 2. Both data rows start at 3, so filtering on the old value is ambiguous.
    const latest = engine.load(copy.buffer);
    const overview = {fileId:copy.file.id,sheet:'Дані',range:null,where:null,offset:0};
    const item = {...overview,where:{column:'A',operator:'equals',value:'Папка'}};
    function writeFor(query) {
      const {selection} = engine.inspect(latest,query);
      return {name:'edit_xlsx',args:{fileId:copy.file.id,sourceChecksum:latest.checksum,filename:'item-updated.xlsx',
        selectionId:selection.id,expectedRows:selection.matchingRows,operations:[{type:'set_value',column:'B',value:2,expected:null}]}};
    }
    expectedSource = copy.file.id;
    steps.push({name:'inspect_xlsx',args:overview,firstInspection:true}, writeFor(overview),
      {name:'inspect_xlsx',args:item,afterScopeError:true}, writeFor(item));
    const followup = await send('У попередній книзі зміни кількість папок із 3 на 2 та поверни копію.',
      {filename:'named-copy.xlsx'});
    assert.equal(await Job.countDocuments({turn:(await models.ChatTurn.findOne({turnId:followup}))._id}),1);
    await queue.runOnce();
    await worker.recoverExpired();
    const final = await attachment(followup);
    const wb = new (require('exceljs').Workbook)();
    await wb.xlsx.load(final.buffer);
    const data = wb.getWorksheet('Дані');
    assert.equal(final.file.originalName,'named-copy.xlsx');
    assert.equal(final.file.documentEdit.sourceFileId,copy.file.id);
    assert.equal(final.file.documentEdit.sourceChecksum,copy.file.checksum);
    assert.equal(final.file.documentEdit.changed,1);
    assert.deepEqual(data.getColumn('A').values.slice(1), ['Позиція','Папка','Зошит']);
    assert.deepEqual(data.getColumn('B').values.slice(1), ['Кількість',2,3]);
    assert.deepEqual(data.getCell('D2').value,{formula:'ROUND(B2*C2,2)',result:20.5});
    assert.deepEqual(data.getCell('D3').value,{formula:'ROUND(B3*C3,2)',result:13.5});
    assert.deepEqual(wb.getWorksheet('Підсумок').getCell('B2').value,{formula:"SUM('Дані'!D2:D3)",result:34});
    assert.deepEqual((await store.read(user.id,copy.file.id)).buffer,copy.buffer);
    expectedSource = final.file.id;
    steps.push({name:'create_file',attemptRegeneration:true,args:{filename:'forged.xlsx',content:JSON.stringify(manifest),summary:'Edited copy'}});
    if (apiMode === 'responses') steps.push({text:'Claimed success without editing the source'});
    const blockedId = await send('У попередній книзі зміни кількість зошитів на 5 та поверни оновлену копію.');
    const blocked = await models.ChatTurn.findOne({turnId:blockedId});
    assert.equal(blocked.xlsxEditPlan.sourceFileId, final.file.id);
    assert.equal(blocked.reservationState,'settled');
    const refused = await models.ChatMessage.findById(blocked.assistantMessage);
    assert.equal(refused.attachments.length,0);
    assert.equal(refused.computation.status,'partial');
    assert.equal(refused.computation.reason,'XLSX_COPY_UNVERIFIED');
    assert.equal(await File.countDocuments({user:user.id,originalName:'forged.xlsx'}),0);
    assert.equal(await models.ChatBillingLedger.countDocuments({turnId:blockedId}),1);
    expectedSource = null;
    steps.push({name:'create_file',args:{filename:'separate.xlsx',content:JSON.stringify(manifest),summary:'Нова книга'}});
    if (apiMode === 'responses') steps.push({text:'Нова книга'});
    assert.equal((await attachment(await send('Створи нову книгу Excel.'))).file.originalName,'separate.xlsx');
    editTool = 'append_xlsx_sheet';
    async function addSheetTo(original) {
      expectedSource = original.file.id;
      steps.push({name:'inspect_xlsx',firstInspection:true,args:{fileId:expectedSource,sheet:null,range:null,where:null,offset:0}},
        {name:'append_xlsx_sheet',args:{fileId:expectedSource,sourceChecksum:original.file.checksum,filename:'added-'+original.file.originalName}});
      const id = await send('У файлі '+original.file.originalName+' додай порожній аркуш «Контроль» у кінець книги й поверни оновлену копію.',
        apiMode === 'responses' ? {filename:'copy-'+original.file.originalName} : undefined);
      const admitted = await models.ChatTurn.findOne({turnId:id});
      assert.equal(admitted.xlsxEditPlan.sheetName,'Контроль');
      const job = await Job.findOne({turn:admitted._id});
      assert.equal(job.adapter,'xlsx-add-sheet-v1');
      assert.equal(String(job.sourceFile), expectedSource);
      await queue.runOnce();
      await worker.recoverExpired();
      await worker.recoverExpired();
      return id;
    }
    const added = await attachment(await addSheetTo(final));
    assert.equal(added.file.documentEdit.operation,'append_sheet');
    assert.equal(added.file.documentEdit.sourceFileId, final.file.id);
    const nextBook = engine.load(added.buffer);
    assert.deepEqual(nextBook.sheets.map(s=>s.name),['Дані','Підсумок','Контроль']);
    assert.equal(engine.sheetData(nextBook,'Контроль').rows.length,0);
    const prevBook = engine.load(final.buffer);
    for (const sheet of prevBook.sheets) assert.deepEqual(nextBook.parts.get(sheet.path),prevBook.parts.get(sheet.path));
    assert.deepEqual((await store.read(user.id,final.file.id)).buffer,final.buffer);
    // The same title requested again must never produce a numbered or overwritten sheet.
    const duplicate = await addSheetTo(added);
    const duplicateTurn = await models.ChatTurn.findOne({turnId:duplicate});
    const noAttachment = await models.ChatMessage.findById(duplicateTurn.assistantMessage);
    assert.equal(noAttachment.attachments.length,0);
    assert.equal(noAttachment.computation.status,'partial');
    assert.equal(noAttachment.computation.reason,'XLSX_SHEET_EXISTS');
    assert.equal(await models.ChatBillingLedger.countDocuments({turnId:duplicate}),1);
    // Use the last returned copy from history in one mode and a first-message attachment
    // in a separate chat in the other. The model cannot replace either worksheet title.
    editTool = 'rename_xlsx_sheet';
    expectedSource = added.file.id;
    const useAttachment = apiMode === 'responses';
    const renameChat = useAttachment ? await models.ChatConversation.create({user:user.id,modelId}) : conversation;
    const files = useAttachment ? [{fileId:expectedSource,storage:'private'}] : [];
    steps.push({name:'inspect_xlsx',firstInspection:true,args:{fileId:expectedSource,sheet:null,range:null,where:null,offset:0}},
      {name:editTool,args:{fileId:expectedSource,sourceChecksum:added.file.checksum,filename:'renamed.xlsx'}});
    const renameId = await send('У книзі перейменуй аркуш «Дані» на «Витрати листопада» й поверни оновлену копію.',
      undefined,files,renameChat);
    const renameTurn = await models.ChatTurn.findOne({turnId:renameId});
    assert.deepEqual(renameTurn.xlsxEditPlan,{sourceFileId:added.file.id,sourceChecksum:added.file.checksum,
      operation:'rename_sheet',fromSheet:'Дані',sheetName:'Витрати листопада'});
    assert.equal((await Job.findOne({turn:renameTurn._id})).adapter,'xlsx-rename-sheet-v1');
    await queue.runOnce();
    await worker.recoverExpired();
    await worker.recoverExpired();
    const renamed = await attachment(renameId);
    assert.equal(renamed.file.documentEdit.sourceFileId,added.file.id);
    assert.equal(renamed.file.documentEdit.operation,'rename_sheet');
    assert.equal(renamed.file.documentEdit.updatedCellFormulas,1);
    const actual = new (require('exceljs').Workbook)();
    await actual.xlsx.load(renamed.buffer);
    assert.deepEqual(actual.worksheets.map(sheet=>sheet.name),['Витрати листопада','Підсумок','Контроль']);
    assert.deepEqual(actual.getWorksheet('Підсумок').getCell('B2').value,{formula:"SUM('Витрати листопада'!D2:D3)",result:34});
    assert.deepEqual((await store.read(user.id,added.file.id)).buffer,added.buffer);
    expectedSource = renamed.file.id;
    steps.push({name:'inspect_xlsx',firstInspection:true,args:{fileId:expectedSource,sheet:null,range:null,where:null,offset:0}},
      {name:editTool,args:{fileId:expectedSource,sourceChecksum:renamed.file.checksum,filename:'collision.xlsx'}});
    const collision = await send('Перейменуй аркуш «Витрати листопада» на «Підсумок» і поверни копію.',undefined,[],renameChat);
    await queue.runOnce();
    await worker.recoverExpired();
    const stopped = await models.ChatTurn.findOne({turnId:collision});
    const response = await models.ChatMessage.findById(stopped.assistantMessage);
    assert.equal(response.attachments.length,0);
    assert.equal(response.computation.reason,'XLSX_SHEET_EXISTS');
    assert.equal(await File.countDocuments({user:user.id,originalName:'collision.xlsx'}),0);
    assert.equal(await models.ChatBillingLedger.countDocuments({turnId:collision}),1);

    editTool = 'copy_xlsx_sheet';
    const copyChat = useAttachment ? renameChat : await models.ChatConversation.create({user:user.id,modelId});
    const inputFiles = useAttachment ? [] : [{fileId:renamed.file.id,storage:'private'}];
    const copyRequest = 'Скопіюй аркуш «Витрати листопада» під назвою «Копія листопада» у кінець книги й поверни оновлену копію.';
    function structuralSteps(input,filename) {
      expectedSource = input.file.id;
      steps.push({name:'inspect_xlsx',firstInspection:true,args:{fileId:expectedSource,sheet:null,range:null,where:null,offset:0}},
        {name:editTool,args:{fileId:expectedSource,sourceChecksum:input.file.checksum,filename}});
    }
    structuralSteps(renamed,'copied.xlsx');
    const copyId = await send(copyRequest,undefined,inputFiles,copyChat);
    const copiedTurn = await models.ChatTurn.findOne({turnId:copyId});
    assert.deepEqual(copiedTurn.xlsxEditPlan,{sourceFileId:renamed.file.id,sourceChecksum:renamed.file.checksum,
      operation:'copy_sheet',fromSheet:'Витрати листопада',sheetName:'Копія листопада'});
    assert.equal((await Job.findOne({turn:copiedTurn._id})).adapter,'xlsx-copy-sheet-v1');
    await queue.runOnce();
    await worker.recoverExpired();
    await worker.recoverExpired();
    const copied = await attachment(copyId);
    assert.equal(copied.file.documentEdit.sourceFileId,renamed.file.id);
    assert.equal(copied.file.documentEdit.copyVerified,true);
    assert.equal(copied.file.documentEdit.copiedSheets,1);
    const copiedBook = new (require('exceljs').Workbook)();
    await copiedBook.xlsx.load(copied.buffer);
    assert.deepEqual(copiedBook.worksheets.map(s=>s.name),['Витрати листопада','Підсумок','Контроль','Копія листопада']);
    const cloned = copiedBook.getWorksheet('Копія листопада');
    assert.deepEqual(cloned.getCell('D2').value,{formula:'ROUND(B2*C2,2)',result:20.5});
    assert.deepEqual(cloned.getCell('D3').value,{formula:'ROUND(B3*C3,2)',result:13.5});
    assert.equal(cloned.getCell('D2').numFmt,'0.00');
    assert.deepEqual(copiedBook.getWorksheet('Підсумок').getCell('B2').value,actual.getWorksheet('Підсумок').getCell('B2').value);
    assert.deepEqual((await store.read(user.id,renamed.file.id)).buffer,renamed.buffer);
    structuralSteps(copied,'duplicate-copy.xlsx');
    const repeatedId = await send(copyRequest,undefined,[],copyChat);
    await queue.runOnce();
    await worker.recoverExpired();
    const repeatedTurn = await models.ChatTurn.findOne({turnId:repeatedId});
    const repeatedReply = await models.ChatMessage.findById(repeatedTurn.assistantMessage);
    assert.equal(repeatedReply.attachments.length,0);
    assert.equal(repeatedReply.computation.reason,'XLSX_SHEET_EXISTS');
    assert.equal(await File.countDocuments({user:user.id,originalName:'duplicate-copy.xlsx'}),0);
    assert.equal(await models.ChatBillingLedger.countDocuments({turnId:repeatedId}),1);

    editTool='move_xlsx_sheet';
    const moveChat=useAttachment ? await models.ChatConversation.create({user:user.id,modelId}) : copyChat;
    const moveFiles=useAttachment ? [{fileId:copied.file.id,storage:'private'}] : [];
    const moveRequest='Перемісти аркуш «Копія листопада» перед аркушем «Підсумок» і поверни файл під назвою GPTiti_move_test.xlsx.';
    structuralSteps(copied,'moved.xlsx');
    const moveId=await send(moveRequest,{filename:'GPTiti_move_test.xlsx'},moveFiles,moveChat);
    const moveTurn=await models.ChatTurn.findOne({turnId:moveId});
    const movePlan={sourceFileId:copied.file.id,sourceChecksum:copied.file.checksum,operation:'move_sheet',
      sheetName:'Копія листопада',position:'before',relativeTo:'Підсумок'};
    assert.deepEqual(moveTurn.xlsxEditPlan,movePlan);
    const moveJob=await Job.findOne({turn:moveTurn._id});
    assert.equal(moveJob.adapter,'xlsx-move-sheet-v1');
    assert.equal(moveJob.plan.relativeTo,movePlan.relativeTo);
    await queue.runOnce();
    await worker.recoverExpired();
    await worker.recoverExpired();
    const moved=await attachment(moveId), sorted=engine.load(moved.buffer), previous=engine.load(copied.buffer);
    assert.equal(moved.file.originalName,'GPTiti_move_test.xlsx');
    assert.equal(moved.file.documentEdit.sourceFileId,copied.file.id);
    assert.equal(moved.file.documentEdit.movedSheets,1);
    assert.equal(moved.file.documentEdit.newPosition,2);
    assert.deepEqual(sorted.sheets.map(s=>s.name),['Витрати листопада','Копія листопада','Підсумок','Контроль']);
    for (const s of previous.sheets) assert.deepEqual(sorted.parts.get(s.path),previous.parts.get(s.path));
    assert.deepEqual((await store.read(user.id,copied.file.id)).buffer,copied.buffer);
    const afterMove=engine.inspect(sorted,{sheet:'Підсумок',range:'B2',where:null,offset:0}).items[0].cells[0];
    assert.equal(afterMove.value,34);
    assert.equal(afterMove.definition.expression,"SUM('Витрати листопада'!D2:D3)");
    structuralSteps(moved,'already-moved.xlsx');
    const sameId=await send('Перемісти аркуш «Копія листопада» перед аркушем «Підсумок» і поверни копію.',undefined,[],moveChat);
    await queue.runOnce();
    await worker.recoverExpired();
    const same=await attachment(sameId);
    assert.equal(same.file.documentEdit.movedSheets,0);
    assert.equal(same.file.documentEdit.sourceFileId,moved.file.id);
    const sameBook=engine.load(same.buffer);
    assert.deepEqual(sameBook.parts,sorted.parts);
    structuralSteps(same,'missing-reference.xlsx');
    const missingId=await send('Перемісти аркуш «Копія листопада» перед аркушем «Архів» і поверни копію.',undefined,[],moveChat);
    await queue.runOnce();
    await worker.recoverExpired();
    const missingTurn=await models.ChatTurn.findOne({turnId:missingId});
    const missingReply=await models.ChatMessage.findById(missingTurn.assistantMessage);
    assert.equal(missingReply.attachments.length,0);
    assert.equal(missingReply.computation.reason,'XLSX_MOVE_ANCHOR_NOT_FOUND');
    assert.equal(await File.countDocuments({user:user.id,originalName:'missing-reference.xlsx'}),0);
    assert.equal(await models.ChatBillingLedger.countDocuments({turnId:missingId}),1);
    editTool='insert_xlsx_rows';
    const rowChat=useAttachment ? await models.ChatConversation.create({user:user.id,modelId}) : moveChat;
    const input=useAttachment ? moved : same;
    const rowFiles=useAttachment ? [{fileId:input.file.id,storage:'private'}] : [];
    const insertRequest='На аркуші «Витрати листопада» встав один порожній рядок перед рядком 3 і поверни файл під назвою GPTiti_insert_row_test.xlsx.';
    structuralSteps(input,'suggested.xlsx');
    const insertId=await send(insertRequest,{filename:'GPTiti_insert_row_test.xlsx'},rowFiles,rowChat);
    const insertTurn=await models.ChatTurn.findOne({turnId:insertId});
    assert.deepEqual(insertTurn.xlsxEditPlan,{sourceFileId:input.file.id,sourceChecksum:input.file.checksum,
      operation:'insert_rows',sheetName:'Витрати листопада',beforeRow:3,count:1});
    const rowJob=await Job.findOne({turn:insertTurn._id});
    assert.equal(rowJob.adapter,'xlsx-insert-rows-v1');
    assert.equal(rowJob.plan.beforeRow,3);
    assert.equal(rowJob.plan.count,1);
    await queue.runOnce();
    await worker.recoverExpired();
    await worker.recoverExpired();
    const inserted=await attachment(insertId), editedBook=new (require('exceljs').Workbook)();
    await editedBook.xlsx.load(inserted.buffer);
    assert.equal(inserted.file.originalName,'GPTiti_insert_row_test.xlsx');
    assert.equal(inserted.file.documentEdit.sourceFileId,input.file.id);
    assert.equal(inserted.file.documentEdit.verifiedFormulas,5);
    assert.equal(inserted.file.documentEdit.insertedRows,1);
    assert.deepEqual(editedBook.worksheets.map(s=>s.name),sorted.sheets.map(s=>s.name));
    const insertedTab=editedBook.getWorksheet('Витрати листопада');
    assert.equal(insertedTab.getRow(3).actualCellCount,0);
    assert.equal(insertedTab.getCell('A4').value,'Зошит');
    assert.deepEqual(insertedTab.getCell('D4').value,{formula:'ROUND(B4*C4,2)',result:13.5});
    assert.deepEqual(editedBook.getWorksheet('Підсумок').getCell('B2').value,{formula:"SUM('Витрати листопада'!D2:D4)",result:34});
    assert.deepEqual(editedBook.getWorksheet('Копія листопада').getCell('D3').value,{formula:'ROUND(B3*C3,2)',result:13.5});
    assert.deepEqual((await store.read(user.id,input.file.id)).buffer,input.buffer);
    structuralSteps(inserted,'missing-sheet.xlsx');
    const badRow=await send('На аркуші «Архів» встав рядок перед рядком 2 і поверни копію.',undefined,[],rowChat);
    await queue.runOnce();
    await worker.recoverExpired();
    const failedRow=await models.ChatTurn.findOne({turnId:badRow});
    const failedReply=await models.ChatMessage.findById(failedRow.assistantMessage);
    assert.equal(failedReply.attachments.length,0);
    assert.equal(failedReply.computation.reason,'XLSX_SHEET_NOT_FOUND');
    assert.equal(await File.countDocuments({user:user.id,originalName:'missing-sheet.xlsx'}),0);
    assert.equal(await models.ChatBillingLedger.countDocuments({turnId:badRow}),1);
    editTool='delete_xlsx_rows';
    const deleteChat=useAttachment?rowChat:await models.ChatConversation.create({user:user.id,modelId});
    const deleteFiles=useAttachment?[]:[{fileId:inserted.file.id,storage:'private'}];
    const deletion='На аркуші «Витрати листопада» видали рядки 2–3 включно й поверни файл під назвою GPTiti_delete_rows_test.xlsx.';
    structuralSteps(inserted,'model-proposed.xlsx');
    const deletedId=await send(deletion,{filename:'GPTiti_delete_rows_test.xlsx'},deleteFiles,deleteChat);
    const deleteTurn=await models.ChatTurn.findOne({turnId:deletedId});
    assert.deepEqual(deleteTurn.xlsxEditPlan,{sourceFileId:inserted.file.id,sourceChecksum:inserted.file.checksum,
      operation:'delete_rows',sheetName:'Витрати листопада',firstRow:2,count:2});
    const deleteJob=await Job.findOne({turn:deleteTurn._id});
    assert.equal(deleteJob.adapter,'xlsx-delete-rows-v1');
    assert.equal(deleteJob.plan.firstRow,2);
    assert.equal(deleteJob.plan.count,2);
    await queue.runOnce();
    await worker.recoverExpired();
    await worker.recoverExpired();
    const deleted=await attachment(deletedId), deletedBook=new (require('exceljs').Workbook)();
    await deletedBook.xlsx.load(deleted.buffer);
    assert.equal(deleted.file.originalName,'GPTiti_delete_rows_test.xlsx');
    assert.equal(deleted.file.documentEdit.sourceFileId,inserted.file.id);
    assert.equal(deleted.file.documentEdit.deletedRows,2);
    assert.equal(deleted.file.documentEdit.verifiedFormulas,4);
    assert.equal(deleted.file.documentEdit.referenceErrorFormulas,0);
    assert.deepEqual(deletedBook.worksheets.map(s=>s.name),editedBook.worksheets.map(s=>s.name));
    const surviving=deletedBook.getWorksheet('Витрати листопада');
    assert.equal(surviving.actualRowCount,2);
    assert.equal(surviving.getCell('A2').value,'Зошит');
    assert.deepEqual(surviving.getCell('D2').value,{formula:'ROUND(B2*C2,2)',result:13.5});
    assert.deepEqual(deletedBook.getWorksheet('Підсумок').getCell('B2').value,{formula:"SUM('Витрати листопада'!D2:D2)",result:13.5});
    assert.equal(deletedBook.getWorksheet('Копія листопада').getCell('A2').value,'Папка');
    assert.deepEqual((await store.read(user.id,inserted.file.id)).buffer,inserted.buffer);
    structuralSteps(deleted,'bad-deletion.xlsx');
    const badDelete=await send('На аркуші «Архів» видали рядок 2 й поверни копію.',undefined,[],deleteChat);
    await queue.runOnce();
    await worker.recoverExpired();
    const failedDelete=await models.ChatTurn.findOne({turnId:badDelete});
    const deleteReply=await models.ChatMessage.findById(failedDelete.assistantMessage);
    assert.equal(deleteReply.attachments.length,0);
    assert.equal(deleteReply.computation.reason,'XLSX_SHEET_NOT_FOUND');
    assert.equal(await File.countDocuments({user:user.id,originalName:'bad-deletion.xlsx'}),0);
    assert.equal(await models.ChatBillingLedger.countDocuments({turnId:badDelete}),1);

    editTool='insert_xlsx_columns';
    const columnChat=useAttachment?await models.ChatConversation.create({user:user.id,modelId}):deleteChat;
    const columnFiles=useAttachment?[{fileId:deleted.file.id,storage:'private'}]:[];
    const columnPrompt='На аркуші «Витрати листопада» встав один порожній стовпець перед стовпцем C й поверни файл під назвою GPTiti_insert_column_test.xlsx.';
    structuralSteps(deleted,'proposed.xlsx');
    const columnId=await send(columnPrompt,{filename:'GPTiti_insert_column_test.xlsx'},columnFiles,columnChat);
    const columnTurn=await models.ChatTurn.findOne({turnId:columnId});
    assert.deepEqual(columnTurn.xlsxEditPlan,{sourceFileId:deleted.file.id,sourceChecksum:deleted.file.checksum,
      operation:'insert_columns',sheetName:'Витрати листопада',beforeColumn:3,count:1});
    const columnJob=await Job.findOne({turn:columnTurn._id});
    assert.equal(columnJob.adapter,'xlsx-insert-columns-v1');
    assert.equal(columnJob.plan.beforeColumn,3);
    await queue.runOnce();
    await worker.recoverExpired();
    await worker.recoverExpired();
    const columnCopy=await attachment(columnId);
    assert.equal(columnCopy.file.originalName,'GPTiti_insert_column_test.xlsx');
    assert.equal(columnCopy.file.documentEdit.sourceFileId,deleted.file.id);
    assert.equal(columnCopy.file.documentEdit.columnMappingVerified,true);
    assert.equal(columnCopy.file.documentEdit.verifiedFormulas,4);
    const columnBook=new (require('exceljs').Workbook)();
    await columnBook.xlsx.load(columnCopy.buffer);
    const target=columnBook.getWorksheet('Витрати листопада');
    assert.equal(target.getCell('C1').value,null);
    assert.equal(target.getCell('C2').value,null);
    assert.deepEqual(target.getCell('E2').value,{formula:'ROUND(B2*D2,2)',result:13.5});
    assert.deepEqual(columnBook.getWorksheet('Підсумок').getCell('B2').value,{formula:"SUM('Витрати листопада'!E2:E2)",result:13.5});
    assert.deepEqual(columnBook.getWorksheet('Копія листопада').getCell('D3').value,{formula:'ROUND(B3*C3,2)',result:13.5});
    assert.deepEqual((await store.read(user.id,deleted.file.id)).buffer,deleted.buffer);

    editTool='delete_xlsx_columns';
    const removalChat=useAttachment?columnChat:await models.ChatConversation.create({user:user.id,modelId});
    const removalFiles=useAttachment?[]:[{fileId:columnCopy.file.id,storage:'private'}];
    const outputName='GPTiti_delete_columns_test.xlsx';
    const request='На аркуші «Витрати листопада» видали стовпець C й поверни файл під назвою GPTiti_delete_columns_test.xlsx.';
    structuralSteps(columnCopy,'name-from-model.xlsx');
    const removalId=await send(request,undefined,removalFiles,removalChat);
    const removalTurn=await models.ChatTurn.findOne({turnId:removalId});
    assert.deepEqual(removalTurn.xlsxEditPlan,{sourceFileId:columnCopy.file.id,sourceChecksum:columnCopy.file.checksum,
      operation:'delete_columns',sheetName:'Витрати листопада',firstColumn:3,count:1,requestedFilename:outputName});
    const removalJob=await Job.findOne({turn:removalTurn._id});
    assert.equal(removalJob.adapter,'xlsx-delete-columns-v1');
    assert.equal(removalJob.plan.filename,outputName);
    await queue.runOnce();
    await worker.recoverExpired();
    await worker.recoverExpired();
    const restored=await attachment(removalId), restoredBook=engine.load(restored.buffer), expected=engine.load(deleted.buffer);
    assert.equal(restored.file.originalName,outputName);
    assert.equal(restored.file.documentEdit.sourceFileId,columnCopy.file.id);
    assert.equal(restored.file.documentEdit.deletedColumns,1);
    assert.equal(restored.file.documentEdit.verifiedFormulas,4);
    assert.equal(restored.file.documentEdit.referenceErrorFormulas,0);
    assert.deepEqual(restoredBook.parts,expected.parts);
    assert.deepEqual((await store.read(user.id,columnCopy.file.id)).buffer,columnCopy.buffer);

    editTool='copy_xlsx_range';
    const rangeName='GPTiti_copy_range_test.xlsx';
    const rangeChat=useAttachment?await models.ChatConversation.create({user:user.id,modelId}):removalChat;
    const rangeFiles=useAttachment?[{fileId:restored.file.id,storage:'private'}]:[];
    structuralSteps(restored,'suggested-by-model.xlsx');
    const rangeId=await send('Скопіюй діапазон A1:D2 з аркуша «Витрати листопада» у клітинку B3 на аркуші «Контроль» й поверни файл під назвою GPTiti_copy_range_test.xlsx.',undefined,rangeFiles,rangeChat);
    const rangeTurn=await models.ChatTurn.findOne({turnId:rangeId});
    assert.deepEqual(rangeTurn.xlsxEditPlan,{sourceFileId:restored.file.id,sourceChecksum:restored.file.checksum,
      operation:'copy_range',fromSheet:'Витрати листопада',sourceRange:'A1:D2',sheetName:'Контроль',destination:'B3',requestedFilename:rangeName});
    const rangeJob=await Job.findOne({turn:rangeTurn._id});
    assert.equal(rangeJob.adapter,'xlsx-copy-range-v1');
    assert.equal(rangeJob.plan.filename,rangeName);
    await queue.runOnce();
    await worker.recoverExpired();
    await worker.recoverExpired();
    const pasted=await attachment(rangeId), rangeBook=new (require('exceljs').Workbook)();
    assert.equal(pasted.file.originalName,rangeName);
    assert.equal(pasted.file.documentEdit.sourceFileId,restored.file.id);
    assert.equal(pasted.file.documentEdit.rangeVerified,true);
    assert.equal(pasted.file.documentEdit.copiedCells,8);
    assert.equal(pasted.file.documentEdit.copiedFormulas,1);
    assert.equal(pasted.file.documentEdit.verifiedFormulas,5);
    await rangeBook.xlsx.load(pasted.buffer);
    const control=rangeBook.getWorksheet('Контроль');
    assert.deepEqual(control.getRow(3).values.slice(2),['Позиція','Кількість','Ціна','Сума']);
    assert.deepEqual(control.getCell('E4').value,{formula:'ROUND(C4*D4,2)',result:13.5});
    assert.equal(control.getCell('D4').numFmt,'0.00');
    assert.equal(rangeBook.getWorksheet('Підсумок').getCell('B2').result,13.5);
    assert.deepEqual((await store.read(user.id,restored.file.id)).buffer,restored.buffer);

    editTool='fill_xlsx_range';
    const fillChat=useAttachment?rangeChat:await models.ChatConversation.create({user:user.id,modelId});
    const fillFiles=useAttachment?[]:[{fileId:pasted.file.id,storage:'private'}];
    async function fill(source,files,prompt,expected) {
      const {direction,fillRange,filename,filledCells,filledFormulas,verifiedFormulas}=expected;
      structuralSteps(source,'suggested-by-model.xlsx');
      const id=await send(prompt,undefined,files,fillChat);
      const turn=await models.ChatTurn.findOne({turnId:id});
      assert.deepEqual(turn.xlsxEditPlan,{sourceFileId:source.file.id,sourceChecksum:source.file.checksum,
        operation:'fill_range',sheetName:'Контроль',fillRange,direction,requestedFilename:filename});
      const jobs=await Job.find({turn:turn._id});
      assert.equal(jobs.length,1);
      const [job]=jobs;
      assert.equal(job.adapter,'xlsx-fill-range-v1');
      assert.equal(String(job.sourceFile),source.file.id);
      assert.equal(job.sourceChecksum,source.file.checksum);
      assert.equal(job.plan.sheetName,'Контроль');
      assert.equal(job.plan.fillRange,fillRange);
      assert.equal(job.plan.direction,direction);
      assert.equal(job.plan.filename,filename);
      await queue.runOnce();
      await worker.recoverExpired();
      await worker.recoverExpired();
      const result=await attachment(id);
      assert.equal(result.file.originalName,filename);
      assert.equal(await File.countDocuments({user:user.id,originalName:filename}),1);
      const report=result.file.documentEdit;
      assert.equal(report.sourceFileId,source.file.id);
      assert.equal(report.sourceChecksum,source.file.checksum);
      assert.equal(report.resultChecksum,result.file.checksum);
      assert.equal(report.rangeVerified,true);
      assert.equal(report.filledCells,filledCells);
      assert.equal(report.filledFormulas,filledFormulas);
      assert.equal(report.verifiedFormulas,verifiedFormulas);
      assert.deepEqual((await store.read(user.id,source.file.id)).buffer,source.buffer);
      return result;
    }
    const down=await fill(pasted,fillFiles,
      'На аркуші «Контроль» протягни діапазон B4:E6 вниз і поверни файл під назвою GPTiti_fill_range_test.xlsx.',
      {direction:'down',fillRange:'B4:E6',filename:'GPTiti_fill_range_test.xlsx',filledCells:8,filledFormulas:2,verifiedFormulas:7});
    const downBook=new (require('exceljs').Workbook)();
    await downBook.xlsx.load(down.buffer);
    const downSheet=downBook.getWorksheet('Контроль');
    for (const row of [4,5,6]) {
      assert.deepEqual(downSheet.getRow(row).values.slice(2),
        ['Зошит',3,4.5,{formula:`ROUND(C${row}*D${row},2)`,result:13.5}]);
      assert.equal(downSheet.getCell('D'+row).numFmt,'0.00');
      assert.equal(downSheet.getCell('E'+row).numFmt,'0.00');
    }
    assert.deepEqual(downBook.getWorksheet('Витрати листопада').getCell('D2').value,{formula:'ROUND(B2*C2,2)',result:13.5});
    assert.deepEqual(downBook.getWorksheet('Підсумок').getCell('B2').value,
      {formula:"SUM('Витрати листопада'!D2:D2)",result:13.5});

    const right=await fill(down,[],
      'На аркуші «Контроль» протягни діапазон E4:G4 вправо і поверни файл під назвою GPTiti_fill_right_test.xlsx.',
      {direction:'right',fillRange:'E4:G4',filename:'GPTiti_fill_right_test.xlsx',filledCells:2,filledFormulas:2,verifiedFormulas:9});
    const rightBook=new (require('exceljs').Workbook)();
    await rightBook.xlsx.load(right.buffer);
    const rightSheet=rightBook.getWorksheet('Контроль');
    assert.deepEqual(rightSheet.getCell('F4').value,{formula:'ROUND(D4*E4,2)',result:60.75});
    assert.deepEqual(rightSheet.getCell('G4').value,{formula:'ROUND(E4*F4,2)',result:820.13});
    assert.equal(rightSheet.getCell('G4').numFmt,'0.00');
    assert.equal(rightBook.getWorksheet('Підсумок').getCell('B2').result,13.5);

    editTool='find_replace_xlsx';
    async function replaceText(source, chat, files, prompt, expected) {
      const {range, from, to, filename, changes}=expected;
      structuralSteps(source,'model-suggested.xlsx');
      const id=await send(prompt,undefined,files,chat);
      const turn=await models.ChatTurn.findOne({turnId:id});
      assert.deepEqual(turn.xlsxEditPlan,{
        operation:'find_replace',sourceFileId:source.file.id,sourceChecksum:source.file.checksum,
        sheetName:'Контроль',replaceRange:range,findText:from,replaceText:to,requestedFilename:filename
      });
      const jobs=await Job.find({turn:turn._id});
      assert.equal(jobs.length,1);
      const [job]=jobs;
      assert.equal(job.adapter,'xlsx-find-replace-v1');
      assert.equal(String(job.sourceFile),source.file.id);
      assert.equal(job.sourceChecksum,source.file.checksum);
      assert.equal(job.plan.filename,filename);
      await queue.runOnce();
      await worker.recoverExpired();
      await worker.recoverExpired();
      const result=await attachment(id);
      assert.equal(result.file.originalName,filename);
      assert.equal(await File.countDocuments({user:user.id,originalName:filename}),1);
      const report=result.file.documentEdit;
      assert.equal(report.sourceFileId,source.file.id);
      assert.equal(report.sourceChecksum,source.file.checksum);
      assert.equal(report.resultChecksum,result.file.checksum);
      assert.equal(report.matchedCells,changes);
      assert.equal(report.changedCells,changes);
      assert.equal(report.verifiedFormulas,changes ? 9 : 0);
      assert.deepEqual((await store.read(user.id,source.file.id)).buffer,source.buffer);
      return result;
    }
    const replaceChat=useAttachment?await models.ChatConversation.create({user:user.id,modelId}):fillChat;
    const replaceFiles=useAttachment?[{fileId:right.file.id,storage:'private'}]:[];
    const renamedItems=await replaceText(right,replaceChat,replaceFiles,
      'На аркуші «Контроль» заміни в діапазоні B4:B6 усі клітинки з текстом «Зошит» на «Блокнот» і поверни файл під назвою GPTiti_find_replace_test.xlsx.',
      {range:'B4:B6',from:'Зошит',to:'Блокнот',filename:'GPTiti_find_replace_test.xlsx',changes:3});
    const secondChat=useAttachment?replaceChat:await models.ChatConversation.create({user:user.id,modelId});
    const secondFiles=useAttachment?[]:[{fileId:renamedItems.file.id,storage:'private'}];
    const narrowed=await replaceText(renamedItems,secondChat,secondFiles,
      'На аркуші «Контроль» заміни в діапазоні B4:B5 усі клітинки з текстом «Блокнот» на «Зошит» і поверни файл під назвою narrower.xlsx.',
      {range:'B4:B5',from:'Блокнот',to:'Зошит',filename:'narrower.xlsx',changes:2});
    const unmatched=await replaceText(narrowed,secondChat,[],
      'На аркуші «Контроль» заміни в діапазоні B4:B5 усі клітинки з текстом «Блокнот» на «Альбом» і поверни файл під назвою no-matches.xlsx.',
      {range:'B4:B5',from:'Блокнот',to:'Альбом',filename:'no-matches.xlsx',changes:0});
    assert.deepEqual(unmatched.buffer,narrowed.buffer);
    for (const [result,expectedNames] of [[renamedItems,['Блокнот','Блокнот','Блокнот']],[narrowed,['Зошит','Зошит','Блокнот']]]) {
      const resultBook=new (require('exceljs').Workbook)();
      await resultBook.xlsx.load(result.buffer);
      const sheet=resultBook.getWorksheet('Контроль');
      assert.deepEqual(['B4','B5','B6'].map(address=>sheet.getCell(address).value),expectedNames);
      assert.equal(sheet.getCell('B3').value,'Позиція');
      for (const address of ['E4','E5','E6','F4','G4']) {
        assert.deepEqual(sheet.getCell(address).value,rightSheet.getCell(address).value);
        assert.equal(sheet.getCell(address).numFmt,rightSheet.getCell(address).numFmt);
      }
      assert.equal(resultBook.getWorksheet('Витрати листопада').getCell('A2').value,'Зошит');
      assert.equal(resultBook.getWorksheet('Копія листопада').getCell('A3').value,'Зошит');
      assert.deepEqual(resultBook.getWorksheet('Підсумок').getCell('B2').value,rightBook.getWorksheet('Підсумок').getCell('B2').value);
    }
    editTool='sort_xlsx_range';
    const sortChat=useAttachment ? secondChat : await models.ChatConversation.create({user:user.id,modelId});
    const sortFiles=useAttachment ? [] : [{fileId:unmatched.file.id,storage:'private'}];
    const sortPlan={operation:'sort_range',sheetName:'Копія листопада',sortRange:'A2:D3',sortColumn:'B',direction:'desc'};
    async function sortRows(source,files,filename,movedRows) {
      structuralSteps(source,'model-suggested.xlsx');
      const prompt='На аркуші «Копія листопада» відсортуй рядки діапазону A2:D3 за стовпцем B за спаданням і поверни файл під назвою '+filename+'.';
      const id=await send(prompt,undefined,files,sortChat);
      const turn=await models.ChatTurn.findOne({turnId:id});
      assert.deepEqual(turn.xlsxEditPlan,{...sortPlan,requestedFilename:filename,sourceFileId:source.file.id,sourceChecksum:source.file.checksum});
      const jobs=await Job.find({turn:turn._id});
      assert.equal(jobs.length,1);
      const [job]=jobs;
      assert.equal(job.adapter,'xlsx-sort-range-v1');
      assert.equal(String(job.sourceFile),source.file.id);
      assert.equal(job.sourceChecksum,source.file.checksum);
      assert.equal(job.plan.filename,filename);
      await queue.runOnce();
      await worker.recoverExpired();
      await worker.recoverExpired();
      const result=await attachment(id);
      assert.equal(result.file.originalName,filename);
      assert.equal(await File.countDocuments({user:user.id,originalName:filename}),1);
      const report=result.file.documentEdit;
      assert.equal(report.sourceFileId,source.file.id);
      assert.equal(report.sourceChecksum,source.file.checksum);
      assert.equal(report.resultChecksum,result.file.checksum);
      for (const [key,value] of Object.entries(sortPlan)) assert.equal(report[key],value,key);
      assert.equal(report.sortedRows,2);
      assert.equal(report.movedRows,movedRows);
      assert.equal(report.rangeVerified,true);
      assert.deepEqual((await store.read(user.id,source.file.id)).buffer,source.buffer);
      return result;
    }
    const sortedItems=await sortRows(unmatched,sortFiles,'GPTiti_sort_range_test.xlsx',2);
    assert.equal(sortedItems.file.documentEdit.verifiedFormulas,9);
    const sortedBook=new (require('exceljs').Workbook)();
    await sortedBook.xlsx.load(sortedItems.buffer);
    const expenses=sortedBook.getWorksheet('Копія листопада');
    assert.deepEqual(expenses.getRow(1).values.slice(1),['Позиція','Кількість','Ціна','Сума']);
    assert.deepEqual(expenses.getRow(2).values.slice(1),['Зошит',3,4.5,{formula:'ROUND(B2*C2,2)',result:13.5}]);
    assert.deepEqual(expenses.getRow(3).values.slice(1),['Папка',2,10.25,{formula:'ROUND(B3*C3,2)',result:20.5}]);
    for (const address of ['C2','C3','D2','D3']) assert.equal(expenses.getCell(address).numFmt,'0.00');
    assert.deepEqual(sortedBook.getWorksheet('Підсумок').getCell('B2').value,rightBook.getWorksheet('Підсумок').getCell('B2').value);
    assert.equal(sortedBook.getWorksheet('Контроль').getCell('B6').value,'Блокнот');
    assert.equal(sortedBook.getWorksheet('Контроль').getCell('G4').result,820.13);
    const alreadySorted=await sortRows(sortedItems,[],'already-sorted.xlsx',0);
    assert.deepEqual(alreadySorted.buffer,sortedItems.buffer);

    editTool='filter_xlsx_range';
    const filterChat=useAttachment ? await models.ChatConversation.create({user:user.id,modelId}) : sortChat;
    const filterFiles=useAttachment ? [{fileId:alreadySorted.file.id,storage:'private'}] : [];
    const filterScope={operation:'filter_range',sheetName:'Копія листопада',filterRange:'A1:D3'};
    const {metadata,main,one,children,attr}=require('../../src/services/xlsx/structureXml');
    async function filterRows(source,files,prompt,filename,criteria,hiddenRows) {
      structuralSteps(source,'provider-suggestion.xlsx');
      const id=await send(prompt,undefined,files,filterChat);
      const turn=await models.ChatTurn.findOne({turnId:id});
      const requested={...filterScope,...criteria};
      assert.deepEqual(turn.xlsxEditPlan,{...requested,requestedFilename:filename,
        sourceFileId:source.file.id,sourceChecksum:source.file.checksum});
      const jobs=await Job.find({turn:turn._id});
      assert.equal(jobs.length,1);
      const [job]=jobs;
      assert.equal(job.adapter,'xlsx-filter-range-v1');
      assert.equal(job.plan.filename,filename);
      assert.equal(String(job.sourceFile),source.file.id);
      assert.equal(job.sourceChecksum,source.file.checksum);
      await queue.runOnce();
      await worker.recoverExpired();
      await worker.recoverExpired();
      const result=await attachment(id);
      assert.equal(result.file.originalName,filename);
      assert.equal(await File.countDocuments({user:user.id,originalName:filename}),1);
      const report=result.file.documentEdit;
      for (const [field,value] of Object.entries(requested)) assert.equal(report[field],value,field);
      assert.equal(report.sourceFileId,source.file.id);
      assert.equal(report.sourceChecksum,source.file.checksum);
      assert.equal(report.resultChecksum,result.file.checksum);
      assert.equal(report.rangeVerified,true);
      assert.equal(report.dataRows,2);
      assert.equal(report.hiddenRows,hiddenRows);
      assert.equal(report.visibleRows,2-hiddenRows);

      const outputBook=new (require('exceljs').Workbook)();
      await outputBook.xlsx.load(result.buffer);
      const filteredSheet=outputBook.getWorksheet('Копія листопада');
      for (const rowNumber of [1,2,3]) {
        assert.deepEqual(filteredSheet.getRow(rowNumber).values,expenses.getRow(rowNumber).values);
        assert.equal(Boolean(filteredSheet.getRow(rowNumber).hidden),hiddenRows===1 && rowNumber===3);
      }
      for (const address of ['C2','C3','D2','D3']) assert.equal(filteredSheet.getCell(address).numFmt,'0.00');
      assert.deepEqual(outputBook.getWorksheet('Підсумок').getCell('B2').value,sortedBook.getWorksheet('Підсумок').getCell('B2').value);
      assert.equal(outputBook.getWorksheet('Контроль').getCell('B6').value,'Блокнот');
      const parts=engine.load(result.buffer);
      const sheetXml=engine.sheetData(parts,'Копія листопада').xml;
      const nativeFilter=one(metadata(sheetXml,main,'worksheet'),main,'autoFilter');
      assert.equal(attr(nativeFilter,'ref'),'A1:D3');
      if (criteria.filterMode==='apply') {
        const column=one(nativeFilter,main,'filterColumn');
        assert.equal(attr(column,'colId'),'1');
        const condition=one(one(column,main,'customFilters'),main,'customFilter');
        assert.equal(attr(condition,'operator'),'greaterThanOrEqual');
        assert.equal(attr(condition,'val'),'3');
      } else {
        assert.equal(children(nativeFilter,main,'filterColumn').length,0);
      }
      assert.deepEqual((await store.read(user.id,source.file.id)).buffer,source.buffer);
      return result;
    }
    const filtered=await filterRows(alreadySorted,filterFiles,
      'На аркуші «Копія листопада» застосуй автофільтр до діапазону A1:D3 і покажи лише рядки, де значення у стовпці B більше або дорівнює 3. Поверни файл під назвою GPTiti_filter_range_test.xlsx.',
      'GPTiti_filter_range_test.xlsx',{filterMode:'apply',filterColumn:'B',filterOperator:'gte',filterValue:3},1);
    const cleared=await filterRows(filtered,[],
      'На аркуші «Копія листопада» очисти фільтр у діапазоні A1:D3 і поверни файл під назвою GPTiti_clear_filter_test.xlsx.',
      'GPTiti_clear_filter_test.xlsx',{filterMode:'clear'},0);

    editTool='edit_xlsx';
    const formulaSheet='Копія листопада';
    const formulaChat=useAttachment ? await models.ChatConversation.create({user:user.id,modelId}) : filterChat;
    async function editConditionalBook(source,message,filename,range,operations,files=[],chat=formulaChat,testBlankSelection=false) {
      expectedSource=source.file.id;
      const inspect={fileId:expectedSource,sheet:formulaSheet,range,where:null,offset:0};
      const {selection}=engine.inspect(engine.load(source.buffer),inspect);
      const requestsBefore=requests;
      const inspectIndex=testBlankSelection && apiMode==='responses';
      if (inspectIndex) steps.push({name:'inspect_xlsx',firstInspection:true,args:{...inspect,sheet:null,range:null}});
      steps.push({name:'inspect_xlsx',firstInspection:!inspectIndex,onlyWhenForced:inspectIndex,args:inspect},
        {name:editTool,onlyWhenForced:testBlankSelection,useBlankSelection:testBlankSelection,args:{fileId:expectedSource,sourceChecksum:source.file.checksum,filename:'suggested.xlsx',
          selectionId:selection.id,expectedRows:selection.matchingRows,operations}});
      const id=await send(message,undefined,files,chat);
      const turn=await models.ChatTurn.findOne({turnId:id});
      assert.equal(turn.xlsxEditPlan.sourceFileId,expectedSource);
      assert.equal(turn.xlsxEditPlan.sourceChecksum,source.file.checksum);
      const jobs=await Job.find({turn:turn._id});
      assert.equal(jobs.length,1);
      assert.equal(jobs[0].adapter,'xlsx-v1');
      assert.equal(jobs[0].plan.filename,filename);
      assert.deepEqual(jobs[0].plan.operations,operations);
      assert.equal(jobs[0].selection.id,selection.id);
      await queue.runOnce();
      await worker.recoverExpired();
      const output=await attachment(id);
      if (testBlankSelection) {
        const expectedRequests=inspectIndex ? 3 : 2;
        assert.equal(requests-requestsBefore,expectedRequests);
        assert.equal((await models.ChatTurn.findById(turn._id)).usage.totalTokens,120*expectedRequests);
      }
      assert.equal(output.file.originalName,filename);
      assert.equal(output.file.documentEdit.sourceFileId,source.file.id);
      assert.equal(output.file.documentEdit.sourceChecksum,source.file.checksum);
      assert.equal(output.file.documentEdit.resultChecksum,output.file.checksum);
      assert.deepEqual((await store.read(user.id,source.file.id)).buffer,source.buffer);
      return output;
    }
    const formulas=[
      {type:'set_formula',range:'E2:E3',formula:'=IF(B2>=3,D2,0)'},
      {type:'set_formula',range:'F2:F3',formula:'=IFERROR(D2/(B2-2),-1)'},
    ];
    const conditional=await editConditionalBook(cleared,
      'У попередній книзі на аркуші «Копія листопада» зміни клітинки E2:F3. Для E2:E3 запиши формулу =IF(B2>=3,D2,0), для F2:F3 запиши формулу =IFERROR(D2/(B2-2),-1). Формули наведено для рядка 2. У рядку 3 змісти відносні посилання на один рядок вниз. Поверни файл під назвою GPTiti_if_iferror_test.xlsx.',
      'GPTiti_if_iferror_test.xlsx','B2:F3',formulas,useAttachment ? [{fileId:cleared.file.id,storage:'private'}] : []);
    assert.equal(conditional.file.documentEdit.formulaTargets,4);
    assert.equal(conditional.file.documentEdit.verifiedFormulas,4);
    // Fork from the same result. Exercise a fresh attachment in one chat protocol and history in the other.
    const attachedFormulaChat=await models.ChatConversation.create({user:user.id,modelId});
    const conditionalFiles=[{fileId:conditional.file.id,storage:'private'}];
    const updated=await editConditionalBook(conditional,
      'У попередній книзі на аркуші «Копія листопада» зміни кількість у B3 з 2 на 4. Поверни файл під назвою GPTiti_if_iferror_recalc.xlsx.',
      'GPTiti_if_iferror_recalc.xlsx','B3',[{type:'set_value',column:'B',value:4,expected:null}],
      useAttachment?[]:conditionalFiles,useAttachment?formulaChat:attachedFormulaChat);
    assert.equal(updated.file.documentEdit.changed,1);
    assert.equal(updated.file.documentEdit.valueRecalculation.verifiedCount,3);
    assert.equal(updated.file.documentEdit.valueRecalculation.unverifiedCount,0);
    for (const [output,quantity] of [[conditional,2],[updated,4]]) {
      const workbook=new (require('exceljs').Workbook)();
      await workbook.xlsx.load(output.buffer);
      const sheet=workbook.getWorksheet(formulaSheet);
      const total=quantity*10.25;
      const expected={
        E2:['IF(B2>=3,D2,0)',13.5], E3:['IF(B3>=3,D3,0)',quantity===2?0:total],
        F2:['IFERROR(D2/(B2-2),-1)',13.5], F3:['IFERROR(D3/(B3-2),-1)',quantity===2?-1:20.5],
      };
      for (const [address,[expression,value]] of Object.entries(expected)) {
        assert.equal(sheet.getCell(address).formula,expression);
        assert.equal(sheet.getCell(address).result,value);
      }
      assert.deepEqual(workbook.worksheets.map(s=>s.name),sortedBook.worksheets.map(s=>s.name));
      for (const original of sortedBook.worksheets) {
        const result=workbook.getWorksheet(original.name);
        original.eachRow(row=>row.eachCell(cell=>{
          const ownSheet=original.name===formulaSheet;
          const value=ownSheet && cell.address==='B3'?quantity:
            ownSheet && cell.address==='D3'?{formula:'ROUND(B3*C3,2)',result:total}:cell.value;
          assert.deepEqual(result.getCell(cell.address).value,value,original.name+'!'+cell.address);
          assert.equal(result.getCell(cell.address).numFmt,cell.numFmt);
        }));
      }
    }
    const criteriaChat=useAttachment?attachedFormulaChat:formulaChat;
    const criteriaOperations=[
      {type:'set_formula',range:'G2:G3',formula:'=SUMIFS($D$2:$D$3,$B$2:$B$3,B2,$C$2:$C$3,"<10")'},
      {type:'set_formula',range:'H2:H3',formula:'=COUNTIFS($B$2:$B$3,B2,$C$2:$C$3,"<10")'},
    ];
    const grouped=await editConditionalBook(conditional,
      'У попередній книзі на аркуші «Копія листопада» зміни клітинки G2:H3. У G2 запиши =SUMIFS($D$2:$D$3,$B$2:$B$3,B2,$C$2:$C$3,"<10"), у H2 запиши =COUNTIFS($B$2:$B$3,B2,$C$2:$C$3,"<10"). У рядку 3 змісти відносні посилання на один рядок вниз. Поверни файл під назвою GPTiti_sumifs_countifs_test.xlsx.',
      'GPTiti_sumifs_countifs_test.xlsx','B2:H3',criteriaOperations,useAttachment?conditionalFiles:[],criteriaChat);
    assert.equal(grouped.file.documentEdit.formulaTargets,4);
    assert.equal(grouped.file.documentEdit.verifiedFormulas,4);
    const lookupChat=useAttachment?criteriaChat:await models.ChatConversation.create({user:user.id,modelId});
    const lookupOperations=[
      {type:'set_formula',range:'I2:I3',formula:'=VLOOKUP(A2,$A$2:$D$3,3,0)'},
      {type:'set_formula',range:'J2:J3',formula:'=XLOOKUP(A2,$A$2:$A$3,$D$2:$D$3,-1)'},
      {type:'set_formula',range:'K2',formula:'=XLOOKUP("Маркер",$A$2:$A$3,$D$2:$D$3,-1)'},
    ];
    const lookupRequest='У попередній книзі на аркуші «Копія листопада» зміни клітинки I2:K3. В I2 запиши =VLOOKUP(A2,$A$2:$D$3,3,0), у J2 запиши =XLOOKUP(A2,$A$2:$A$3,$D$2:$D$3,-1). У I3 та J3 повтори ці формули з відносним посиланням на A3. У K2 запиши =XLOOKUP("Маркер",$A$2:$A$3,$D$2:$D$3,-1), K3 залиш порожньою. Поверни файл під назвою GPTiti_lookup_test.xlsx.';
    const lookedUp=await editConditionalBook(grouped,lookupRequest,
      'GPTiti_lookup_test.xlsx','I2:K3',lookupOperations,
      useAttachment?[]:[{fileId:grouped.file.id,storage:'private'}],lookupChat,true);
    assert.equal(lookedUp.file.documentEdit.formulaTargets,5);
    assert.equal(lookedUp.file.documentEdit.verifiedFormulas,5);
    const repriced=await editConditionalBook(lookedUp,
      'У попередній книзі на аркуші «Копія листопада» зміни ціну в C3 на 9. Поверни файл під назвою GPTiti_criteria_recalc.xlsx.',
      'GPTiti_criteria_recalc.xlsx','C3',[{type:'set_value',column:'C',value:9,expected:null}],[],lookupChat);
    assert.equal(repriced.file.documentEdit.changed,1);
    assert.equal(repriced.file.documentEdit.valueRecalculation.unverifiedCount,0);
    for (const [output,price,folderSum,folderCount] of [[grouped,10.25,0,0],[lookedUp,10.25,0,0],[repriced,9,18,1]]) {
      const workbook=new (require('exceljs').Workbook)();
      await workbook.xlsx.load(output.buffer);
      const sheet=workbook.getWorksheet(formulaSheet);
      assert.equal(sheet.getCell('C3').value,price);
      assert.equal(sheet.getCell('D3').result,2*price);
      assert.equal(sheet.getCell('F3').result,-1);
      for (const [row,sum,count] of [[2,13.5,1],[3,folderSum,folderCount]]) {
        assert.equal(sheet.getCell('G'+row).formula,`SUMIFS($D$2:$D$3,$B$2:$B$3,B${row},$C$2:$C$3,"<10")`);
        assert.equal(sheet.getCell('H'+row).formula,`COUNTIFS($B$2:$B$3,B${row},$C$2:$C$3,"<10")`);
        assert.equal(sheet.getCell('G'+row).result,sum);
        assert.equal(sheet.getCell('H'+row).result,count);
      }
      if (output!==grouped) {
        for (const [row,itemPrice,itemTotal] of [[2,4.5,13.5],[3,price,2*price]]) {
          assert.equal(sheet.getCell('I'+row).formula,`VLOOKUP(A${row},$A$2:$D$3,3,0)`);
          assert.equal(sheet.getCell('I'+row).result,itemPrice);
          assert.equal(sheet.getCell('J'+row).formula,`_xlfn.XLOOKUP(A${row},$A$2:$A$3,$D$2:$D$3,-1)`);
          assert.equal(sheet.getCell('J'+row).result,itemTotal);
        }
        assert.equal(sheet.getCell('K2').formula,'_xlfn.XLOOKUP("Маркер",$A$2:$A$3,$D$2:$D$3,-1)');
        assert.equal(sheet.getCell('K2').result,-1);
        assert.equal(sheet.getCell('K3').value,null);
      }
      assert.equal(workbook.getWorksheet('Підсумок').getCell('B2').result,13.5);
      assert.equal(workbook.getWorksheet('Контроль').getCell('G4').result,820.13);
    }
    // A provider can violate the forced tool contract. Its text must not be published as a saved copy.
    expectedSource=grouped.file.id;
    steps.push({name:'inspect_xlsx',firstInspection:true,args:{fileId:expectedSource,sheet:formulaSheet,range:'I2:K3',where:null,offset:0}},
      {text:'Копію збережено.',expectedChoice:'edit_xlsx'});
    const beforeIgnored=requests;
    const ignored=await send(lookupRequest,undefined,[{fileId:expectedSource,storage:'private'}],lookupChat);
    await worker.recoverExpired();
    const incomplete=await models.ChatTurn.findOne({turnId:ignored});
    const reply=await models.ChatMessage.findById(incomplete.assistantMessage);
    assert.equal(incomplete.reservationState,'settled');
    assert.equal(incomplete.usage.totalTokens,240);
    assert.equal(requests-beforeIgnored,2);
    assert.equal(await models.ChatBillingLedger.countDocuments({turnId:ignored}),1);
    assert.equal(await Job.countDocuments({turn:incomplete._id}),0);
    assert.equal(reply.computation.status,'partial');
    assert.equal(reply.computation.reason,'XLSX_EDIT_NOT_SUBMITTED');
    assert.equal(reply.attachments.length,0);
    assert.doesNotMatch(reply.content,/Копію збережено\.|\(null\)/);
    assert.equal(steps.length,0);
  });
}

test('recovery refuses an Excel result from another source and settles the turn once', opts, async () => {
  const modelId = 'source-copy-'+crypto.randomUUID();
  const user = await models.User.create({email:modelId+'@example.test',name:'Copy recovery QA',status:'active',appTokens:100000});
  await models.ChatModels.create({modelId,enabled:true,inputPerM:0.1,outputPerM:0.2});
  const conversation = await models.ChatConversation.create({user:user.id,modelId});
  const manifest = require('../xlsx/fixtures').creationManifest();
  const original = await require('../../src/services/files/artifacts').renderOutput({filename:'original.xlsx'},JSON.stringify(manifest));
  const source = await store.create({user:user.id,...original,source:'generated'});
  const other = await store.create({user:user.id,...original,name:'other.xlsx',source:'generated'});
  const message = 'У попередній книзі зміни кількість і поверни копію.';
  const payload = {clientMessageId:crypto.randomUUID(),conversationId:conversation.id,modelId,message,
    files:[source,other].map(f => ({fileId:f.id,storage:'private'}))};
  await assert.rejects(accept({userId:user.id,payload}), e => e.protocolError?.code === 'XLSX_SOURCE_AMBIGUOUS');
  assert.equal(await models.ChatTurn.countDocuments({conversation:conversation.id}),0);
  payload.files.pop();
  const {turn} = await accept({userId:user.id,payload});
  assert.equal(turn.xlsxEditPlan.sourceFileId,source.id);
  await worker.claimTurn(turn.turnId);
  const report = {structuralChecksPassed:true,otherPartsByteIdentical:true,sourceChecksum:source.checksum,
    resultChecksum:source.checksum,processedRows:3,changed:1};
  const wrong = await store.create({user:user.id,...original,name:'copy.xlsx',source:'generated',retention:'temporary',
    resultKey:turn.turnId+':1:compute:document-job',documentEdit:{...report,sourceFileId:other.id}});
  const files = [{fileId:wrong.id,name:wrong.originalName,size:wrong.size}];
  const usage = {promptTokens:100,completionTokens:20,totalTokens:120};
  await models.ChatTurn.updateOne({_id:turn._id},{$set:{leaseUntil:new Date(0),
    computeState:{files,usage,pending:false,documentJob:{active:false,state:'completed',report}},
    providerResult:{assistantText:'Edited copy',usage,computation:{status:'completed',kind:'document',files},
      artifact:{filename:'regenerated.xlsx',content:JSON.stringify(manifest)}}}});
  await worker.recoverExpired();
  await worker.recoverExpired();
  const completed = await models.ChatTurn.findById(turn._id);
  assert.equal(completed.reservationState,'settled');
  const reply = await models.ChatMessage.findById(completed.assistantMessage);
  assert.equal(reply.attachments.length,0);
  assert.equal(reply.computation.reason,'XLSX_COPY_UNVERIFIED');
  assert.equal(await File.countDocuments({user:user.id,originalName:'regenerated.xlsx'}),0);
  assert.equal((await store.owned(user.id,wrong.id)).retention,'temporary');
  assert.equal(await models.ChatBillingLedger.countDocuments({turnId:turn.turnId}),1);
});
