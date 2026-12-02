const test=require('node:test');
const assert=require('node:assert/strict');
const policy=require('../../src/services/xlsx/policy');
const {matchesStructure,matchesFile,publication}=require('../../src/services/xlsx/sourceCopy');
const {mimes}=require('../../src/services/files/office');

const plan={operation:'find_replace',sheetName:'Контроль',replaceRange:'B4:B6',
  findText:'Зошит',replaceText:'Блокнот',requestedFilename:'result.xlsx',
  sourceFileId:'0123456789abcdef01234567',sourceChecksum:'a'.repeat(64)};
const report={operation:plan.operation,sheetName:plan.sheetName,replaceRange:plan.replaceRange,
  findText:plan.findText,replaceText:plan.replaceText,matchedCells:3,changedCells:3,
  checkedSheets:1,matched:1,changed:1,rangeVerified:true,verifiedFormulas:9,
  sourceChecksum:plan.sourceChecksum,resultChecksum:'b'.repeat(64),structuralChecksPassed:true,otherPartsByteIdentical:true};
const fileRef={fileId:'1123456789abcdef01234567'};
const turn={turnId:'replace',attempt:1,xlsxEditPlan:plan,computeState:{pending:false,files:[fileRef],
  documentJob:{active:false,state:'completed',report}},providerResult:{computation:{status:'completed',files:[fileRef]}}};
const file={resultKey:'replace:1:compute:document-job',mimetype:mimes.xlsx,originalName:plan.requestedFilename,
  checksum:report.resultChecksum,documentEdit:{...report,sourceFileId:plan.sourceFileId}};

test('the model supplies the file and checksum, while the user plan supplies all replace parameters',()=>{
  const {tool,adapter}=policy.structureFor(plan);
  assert.equal(adapter,'xlsx-find-replace-v1');
  assert.deepEqual(policy.toolsForTurn({xlsxEditPlan:plan}).map(t=>t.function.name),['inspect_xlsx',tool.function.name]);
  const args={fileId:plan.sourceFileId,sourceChecksum:plan.sourceChecksum,filename:'result.xlsx'};
  assert.deepEqual(policy.parse(tool.function.name,JSON.stringify(args)),args);
  for (const field of ['sheetName','findText','replaceText','replaceRange']) {
    assert.throws(()=>policy.parse(tool.function.name,JSON.stringify({...args,[field]:'forged'})),{fileError:'XLSX_INVALID_ACTION'});
  }
});

test('only an attachment with the admitted scope and verified counts is publishable',()=>{
  assert.equal(matchesFile(turn,file),true);
  assert.match(publication(turn).assistantText,/знайдено точних збігів — 3, замінено клітинок — 3/);
  for (const mismatch of [{operation:'fill_range'},{sheetName:'Other'},{replaceRange:undefined},
    {findText:'зошит'},{replaceText:'Other'},{matchedCells:4,changedCells:4},{matchedCells:-1},
    {matchedCells:1.5},{changedCells:2},{rangeVerified:false},{checkedSheets:0},{matched:0},{changed:0},{verifiedFormulas:-1}]) {
    assert.equal(matchesStructure(plan,{...report,...mismatch}),false);
  }
  for (const mismatch of [{matchedCells:1,changedCells:1},{verifiedFormulas:8},{resultChecksum:'z'}]) {
    assert.equal(matchesFile(turn,{...file,documentEdit:{...file.documentEdit,...mismatch}}),false);
  }
  assert.equal(matchesFile(turn,{...file,originalName:'other.xlsx'}),false);
});

test('zero matches and a request to replace a string with itself both verify precise counts',()=>{
  assert.equal(matchesStructure(plan,{...report,matchedCells:0,changedCells:0,changed:0}),true);
  const same={...plan,replaceRange:undefined,replaceText:plan.findText};
  const checked={...report,replaceRange:undefined,replaceText:plan.findText,changed:0,changedCells:0};
  assert.equal(matchesStructure(same,checked),true);
  assert.equal(matchesStructure(same,{...checked,changedCells:3}),false);
  assert.equal(matchesStructure(same,{...checked,matchedCells:50001}),false);
});
