const test=require('node:test');
const assert=require('node:assert/strict');
const policy=require('../../src/services/xlsx/policy');
const {matchesStructure,matchesFile,publication}=require('../../src/services/xlsx/sourceCopy');
const {mimes}=require('../../src/services/files/office');

const plan={operation:'sort_range',sheetName:'Копія листопада',sortRange:'A2:D4',sortColumn:'B',
  direction:'desc',requestedFilename:'sorted.xlsx',sourceFileId:'0123456789abcdef01234567',sourceChecksum:'a'.repeat(64)};
const report={operation:plan.operation,sheetName:plan.sheetName,sortRange:plan.sortRange,sortColumn:plan.sortColumn,
  direction:plan.direction,sortedRows:3,movedRows:2,checkedSheets:1,matched:1,changed:1,rangeVerified:true,
  verifiedFormulas:9,sourceChecksum:plan.sourceChecksum,resultChecksum:'b'.repeat(64),structuralChecksPassed:true,otherPartsByteIdentical:true};
const fileRef={fileId:'1123456789abcdef01234567'};
const turn={turnId:'sort',attempt:1,xlsxEditPlan:plan,computeState:{pending:false,files:[fileRef],
  documentJob:{active:false,state:'completed',report}},providerResult:{computation:{status:'completed',files:[fileRef]}}};
const file={resultKey:'sort:1:compute:document-job',mimetype:mimes.xlsx,originalName:plan.requestedFilename,
  checksum:report.resultChecksum,documentEdit:{...report,sourceFileId:plan.sourceFileId}};

test('sort tool delegates scope to the admitted user request',()=>{
  const {tool,adapter}=policy.structureFor(plan);
  assert.equal(adapter,'xlsx-sort-range-v1');
  assert.equal(tool.function.name,'sort_xlsx_range');
  assert.deepEqual(policy.toolsForTurn({xlsxEditPlan:plan}).map(t=>t.function.name),['inspect_xlsx','sort_xlsx_range']);
  const args={fileId:plan.sourceFileId,sourceChecksum:plan.sourceChecksum,filename:'sorted.xlsx'};
  assert.deepEqual(policy.parse(tool.function.name,JSON.stringify(args)),args);
  for (const field of ['sheetName','sortColumn','sortRange','direction'])
    assert.throws(()=>policy.parse(tool.function.name,JSON.stringify({...args,[field]:plan[field]})),{fileError:'XLSX_INVALID_ACTION'});
});

test('a sort report proves the selected geometry, order and permutation counts',()=>{
  assert.equal(matchesStructure(plan,report),true);
  for (const invalid of [{operation:'fill_range'},{sheetName:'Other'},{sortRange:'A1:D3'},{sortColumn:'C'},{direction:'asc'},
    {sortedRows:4},{movedRows:1},{movedRows:-1},{movedRows:4},{movedRows:2.5},{changed:0},{rangeVerified:false},
    {checkedSheets:0},{matched:0},{verifiedFormulas:-1}])
    assert.equal(matchesStructure(plan,{...report,...invalid}),false);
  assert.equal(matchesStructure({...plan,sortColumn:'E'},{...report,sortColumn:'E'}),false);
  const alreadySorted={...report,movedRows:0,changed:0,verifiedFormulas:0};
  assert.equal(matchesStructure(plan,alreadySorted),true);
  const format=require('../../src/services/documentJobs/adapters').get('xlsx-sort-range-v1');
  assert.match(format.summary(alreadySorted),/уже впорядковані за стовпцем B за спаданням/);
  assert.doesNotMatch(format.summary(alreadySorted),/формул/);
});

test('publication pairs the file with the completed job and its original named source',()=>{
  assert.equal(matchesFile(turn,file),true);
  assert.match(publication(turn).assistantText,/змінили позицію — 2/);
  for (const invalid of [{movedRows:3},{verifiedFormulas:8},{sourceChecksum:'c'.repeat(64)},
    {sourceFileId:fileRef.fileId},{resultChecksum:'c'.repeat(64)},{rangeVerified:false}])
    assert.equal(matchesFile(turn,{...file,documentEdit:{...file.documentEdit,...invalid}}),false);
  assert.equal(matchesFile(turn,{...file,originalName:'other.xlsx'}),false);
  assert.equal(matchesFile(turn,{...file,resultKey:'another-turn'}),false);
});
