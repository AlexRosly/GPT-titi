const test = require('node:test');
const assert = require('node:assert/strict');
const {unverified, publication} = require('../../src/services/xlsx/sourceCopy');

function inspected() {
  return {
    xlsxEditPlan: {sourceFileId:'source', sourceChecksum:'hash'},
    computeState:{kind:'document', pending:false, lastActionFailed:false, lastActionError:null,
      xlsxSelections:{}, files:[], runs:1, executionMs:10},
    providerResult:{computation:{status:'completed', files:[], reason:null}},
  };
}

test('a successful XLSX inspection that ended without a submitted edit reports its own reason', () => {
  for (const responseState of [undefined, {pending:false}]) {
    const turn = {...inspected(), responseState};
    const partial = publication(turn);
    assert.equal(partial.computation.reason,'XLSX_EDIT_NOT_SUBMITTED');
    assert.equal(partial.computation.status,'partial');
    assert.deepEqual(partial.computation.files,[]);
    assert.doesNotMatch(partial.assistantText,/null|undefined|клітинку/);
  }
  for (const state of [{pending:true}, {lastActionFailed:true}, {documentJob:{active:true}}]) {
    const turn = inspected();
    Object.assign(turn.computeState,state);
    assert.equal(publication(turn).computation.reason,'XLSX_COPY_UNVERIFIED');
  }
});

test('unverified XLSX reasons retain a valid base code without private diagnostics', () => {
  const turn = inspected();
  for (const reason of [null,undefined,{},42,'','raw private data','XLSX_INVALID_ACTION\nprivate']) {
    const result = unverified(turn,reason);
    assert.equal(result.computation.reason,'XLSX_COPY_UNVERIFIED');
    assert.doesNotMatch(result.assistantText,/null|undefined|private|\[object/);
  }
  turn.computeState.lastActionError = 'XLSX_FORMULA_UNSUPPORTED (Private (staff)!K3)';
  turn.providerResult.computation.reason = {};
  const partial = publication(turn);
  assert.equal(partial.computation.reason,'XLSX_FORMULA_UNSUPPORTED');
  assert.doesNotMatch(JSON.stringify(partial),/Private|staff/);
  turn.computeState.lastActionFailed = true;
  turn.providerResult.computation.reason = 'XLSX_EDIT_NOT_SUBMITTED';
  assert.equal(publication(turn).computation.reason,'XLSX_FORMULA_UNSUPPORTED');
  turn.providerResult.computation.reason = 'COMPUTE_RUN_LIMIT';
  assert.equal(publication(turn).computation.reason,'COMPUTE_RUN_LIMIT');
});

test('the shared tool executor records the base XLSX validation code and clears it after a successful action', async t => {
  const execute = require('../../src/services/computation/execute');
  const store = require('../../src/services/files/store');
  const {ChatTurn} = require('../../src/models');
  const action = require('../../src/services/xlsx/action');
  const policy = require('../../src/services/computation/policy');
  const {fail} = require('../../src/services/files/validation');
  const turn = inspected();
  const call = {function:{name:'edit_xlsx',arguments:'{}'}};
  t.mock.method(policy,'accepts',()=>true);
  t.mock.method(store,'transaction',fn=>fn({}));
  t.mock.method(ChatTurn,'findOne',()=>({session:async()=>turn}));
  t.mock.method(ChatTurn,'updateOne',async()=>({matchedCount:1}));
  const mock = t.mock.method(action,'run',async()=>{throw fail('XLSX_FORMULA_REFERENCE (Private!K3)');});
  const run = () => execute.run({turn, model:{}, call, save:async state=>{turn.computeState=state;}});
  const first = await run();
  assert.equal(first.next.lastActionFailed,true);
  assert.equal(first.next.lastActionError,'XLSX_FORMULA_REFERENCE');
  assert.equal(publication(turn).computation.reason,'XLSX_FORMULA_REFERENCE');
  mock.mock.mockImplementation(async()=>({result:{ok:true,text:'{}'},prepared:[],statePatch:{xlsxSelections:{}}}));
  call.function.name='inspect_xlsx';
  const next = await run();
  assert.equal(next.next.lastActionFailed,false);
  assert.equal(next.next.lastActionError,null);
});
