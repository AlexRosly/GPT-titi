const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const qa = require('../../scripts/lib/dateRecoveryQa');
const { report, createEmptyQaChat, validateProcessEntry } = require('../../scripts/dateRecoveryQa');

const config = () => ({ version: 1, id: 'one-test', enabled: true, conversationId: '0123456789abcdef01234567',
  sourceChecksum: qa.SOURCE_SHA256, filename: qa.FILENAME, modelId: 'gpt-5.4', expiresAt: new Date(Date.now() + 60000).toISOString() });
const args = { filename: qa.FILENAME, sourceChecksum: qa.SOURCE_SHA256, fileId: 'source' };
const job = { _id: 'job', turnId: 'turn', attempt: 1, cursor: 0, chunks: 0, total: 3, restarts: 1 };

test('QA only arms for the exact input checksum, output name, model, conversation and expiry', () => {
  assert.equal(qa.armed(config()), true);
  for (const patch of [{enabled:false},{sourceChecksum:'different'},{filename:'other.xlsx'},{modelId:'gpt-5.5'},
    {conversationId:'bad'},{expiresAt:new Date(0).toISOString()},{version:2}]) assert.equal(qa.armed({...config(),...patch}), false);
});

test('unarmed, expired and unrelated requests run without resolving a job or injecting an error', async () => {
  let calls = 0;
  for (const [control,action,parameters] of [[null,'chunks',args],[{...config(),enabled:false},'chunks',args],
    [{...config(),expiresAt:new Date(0).toISOString()},'chunks',args],[config(),'assemble',args],
    [config(),'chunks',{...args,sourceChecksum:'different'}],[config(),'chunks',{...args,filename:'other.xlsx'}]]) {
    const run = qa.wrapRun(async()=>++calls,{read:()=>control,resolve:()=>assert.fail('Unrelated job must not be queried')});
    await run(Buffer.alloc(0),action,parameters);
  }
  assert.equal(calls,6);
});

test('a different conversation/job is not interrupted', async () => {
  let committed = false;
  const run = qa.wrapRun(async(_b,_a,_p,o)=>o.onChunk({processed:3}),{read:config,resolve:async()=>null,record:()=>assert.fail()});
  await run(null,'chunks',args,{onChunk:async()=>{committed=true;}});
  assert.equal(committed,true);
});

test('interrupts only after the real checkpoint callback committed, then resumes the same cursor once', async () => {
  let control = config(), committed = false;
  const order = [];
  const run = qa.wrapRun(async(_b,_a,_p,o)=>{
    if (!o.cursor) await o.onChunk({processed:3,hash:'saved-hash'});
    else order.push('execute-resume');
  },{read:()=>control,resolve:async()=>({...job,restarts:control.checkpoint?2:1}),record:(_c,kind,event)=>{
    assert.ok(committed);order.push(kind);control={...control,[kind]:event};return true;
  }});
  await assert.rejects(run(null,'chunks',args,{onChunk:async()=>{committed=true;order.push('commit');}}),e=>e.fileError==='DOCUMENT_WORKER_CRASH');
  assert.deepEqual(order,['commit','checkpoint']);
  assert.equal(control.checkpoint.cursor,3);assert.equal(control.checkpoint.chunks,1);
  await run(null,'chunks',args,{cursor:3,onChunk:()=>assert.fail('Saved rows must not execute again')});
  assert.deepEqual(order,['commit','checkpoint','resume','execute-resume']);
  assert.equal(control.resume.jobId,control.checkpoint.jobId);assert.equal(control.resume.cursor,3);
});

test('a failed transaction or unavailable evidence cannot be reported as a successful QA checkpoint', async () => {
  const run = qa.wrapRun(async(_b,_a,_p,o)=>o.onChunk({processed:3,hash:'h'}),{
    read:config,resolve:async()=>job,record:()=>assert.fail('Transaction did not commit')});
  const failure = Error('database transaction aborted');
  await assert.rejects(run(null,'chunks',args,{onChunk:async()=>{throw failure;}}),e=>e===failure);
  const unrecorded = qa.wrapRun(async(_b,_a,_p,o)=>o.onChunk({processed:3,hash:'h'}),{
    read:config,resolve:async()=>job,record:()=>false});
  await assert.doesNotReject(unrecorded(null,'chunks',args,{onChunk:async()=>{}}));
});

test('an unrelated job and a lower cursor cannot be recorded as recovery', async () => {
  const control = {...config(),checkpoint:{jobId:'job',cursor:3}};
  for (const [current,cursor] of [[{...job,_id:'other'},3],[job,2]]) {
    const run = qa.wrapRun(async()=>{}, {read:()=>control,resolve:async()=>current,record:()=>assert.fail('Not a valid resume')});
    await run(null,'chunks',args,{cursor});
  }
});

test('control files survive restart and retain checkpoint evidence without exposing DB credentials', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(),'gptiti-date-qa-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const filename = path.join(directory,'active.json');
  const value = {...config(),checkpoint:{jobId:'job',cursor:3,chunks:1}};
  qa.writeControl(value,filename);assert.deepEqual(qa.readControl(filename),value);
  qa.writeControl({...value,enabled:false},filename);assert.equal(qa.readControl(filename).checkpoint.cursor,3);
  assert.equal(qa.armed(qa.readControl(filename)),false);
  assert.deepEqual(fs.readdirSync(directory),['active.json']);
});

test('acceptance requires the same recovered job, one charge, one matching file, English summary and 8/8 verification', async t => {
  const control = {...config(),checkpoint:{jobId:'job',turnId:'turn',attempt:1,cursor:3,chunks:1,restarts:1},
    resume:{jobId:'job',turnId:'turn',cursor:3,restarts:2}};
  t.mock.method(qa,'readControl',()=>control);
  const turn = {turnId:'turn',attempt:1,status:'completed',reservationState:'settled',assistantMessage:'message'};
  const currentJob = {...job,status:'ready',restarts:2,resultFile:'file'};
  const message = {attachments:[{fileId:'file'}],content:'Edited Excel copy attached. Wrote 8 formula cells. Reopened the copy and verified the expressions and numeric results of 8 cells.'};
  const file = {_id:'file',status:'ready',originalName:qa.FILENAME,documentEdit:{formulaTargets:8,verifiedFormulas:8}};
  let billingCount = 1;
  const rows = {chatturns:turn,documentjobs:currentJob,chatmessages:message,managedfiles:file};
  const db = {collection:name=>({findOne:async()=>rows[name],countDocuments:async()=>billingCount})};
  assert.equal((await report(db,control)).passed,true);
  billingCount=2;assert.equal((await report(db,control)).passed,false);billingCount=1;
  currentJob.restarts=1;assert.equal((await report(db,control)).passed,false);currentJob.restarts=2;
  message.attachments[0].fileId='different';assert.equal((await report(db,control)).passed,false);message.attachments[0].fileId='file';
  file.documentEdit.verifiedFormulas=7;assert.equal((await report(db,control)).passed,false);file.documentEdit.verifiedFormulas=8;
  message.content='Записано 8, перевірено 8';assert.equal((await report(db,control)).passed,false);
});

test('a replaced QA session cannot certify another conversation', async t => {
  t.mock.method(qa,'readControl',()=>({...config(),id:'another-session'}));
  const db = {collection:()=>assert.fail('Do not inspect another session as this one')};
  assert.deepEqual(await report(db,config()),{passed:false,error:'QA_SESSION_CHANGED'});
});

test('creates a separate empty GPT-5.4 chat with schema defaults and the same owner, without copying history or project', async () => {
  const { ObjectId } = require('mongodb');
  const source = {_id:new ObjectId(),user:new ObjectId(),modelId:'gpt-5.5',project:new ObjectId(),title:'Existing chat'};
  const before = JSON.stringify(source), inserted = [];
  const db = {collection:name=>{
    assert.equal(name,'chatconversations');
    return {insertOne:async document=>{inserted.push(document);return {insertedId:document._id};}};
  }};
  const created = await createEmptyQaChat(db,source);
  assert.notEqual(String(created._id),String(source._id));
  assert.equal(String(created.user),String(source.user));assert.equal(created.modelId,'gpt-5.4');
  assert.equal(created.archived,false);assert.equal(created.project,null);assert.equal(created.title,'Dates recovery QA');
  assert.ok(created.createdAt instanceof Date);assert.ok(created.updatedAt instanceof Date);
  assert.equal(inserted.length,1);assert.equal(JSON.stringify(source),before);
  assert.equal(created.messages,undefined);assert.equal(created.appTokens,undefined);
  assert.doesNotThrow(()=>require('mongodb').BSON.serialize(created));
  await assert.rejects(createEmptyQaChat({collection:()=>assert.fail('Invalid owner must not be inserted')},{}),/no valid owner/);
});

test('PM2 validation accepts the backend server and npm start, preserves existing Node options, and rejects other apps', () => {
  const base = {pm2_env:{pm_cwd:qa.ROOT,pm_exec_path:path.join(qa.ROOT,'server.js'),exec_mode:'fork_mode',status:'online',NODE_OPTIONS:'--max-old-space-size=1024'}};
  assert.equal(validateProcessEntry(base).nodeOptions,'--max-old-space-size=1024');
  for(const args of [['start'],['run','start'],'run start']) {
    assert.equal(validateProcessEntry({pm2_env:{...base.pm2_env,pm_exec_path:'/usr/bin/npm',args}}).status,'online');
  }
  for(const patch of [{pm_cwd:path.dirname(qa.ROOT)},{exec_mode:'cluster_mode'},
    {pm_exec_path:'/usr/bin/npm',args:['run','dev']},{pm_exec_path:'/usr/bin/npm',args:['run','build']},
    {pm_exec_path:path.join(qa.ROOT,'different.js')}]) {
    assert.throws(()=>validateProcessEntry({pm2_env:{...base.pm2_env,...patch}}),/Expected a fork-mode PM2 backend/);
  }
});
