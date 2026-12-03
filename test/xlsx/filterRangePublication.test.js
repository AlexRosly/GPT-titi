const test=require('node:test');
const assert=require('node:assert/strict');
const policy=require('../../src/services/xlsx/policy');
const {matchesStructure,matchesFile,publication}=require('../../src/services/xlsx/sourceCopy');
const {mimes}=require('../../src/services/files/office');

const base={operation:'filter_range',sheetName:'Копія листопада',filterRange:'A1:D3',
  requestedFilename:'filtered.xlsx',sourceFileId:'0123456789abcdef01234567',sourceChecksum:'a'.repeat(64)};
const condition={filterColumn:'B',filterOperator:'gte',filterValue:3};
const apply={...base,filterMode:'apply',...condition};
const clear={...base,filterMode:'clear'};
const record={operation:base.operation,sheetName:base.sheetName,filterRange:base.filterRange,dataRows:2,
  checkedSheets:1,matched:1,changed:1,rangeVerified:true,verifiedFormulas:9,sourceChecksum:base.sourceChecksum,
  resultChecksum:'b'.repeat(64),structuralChecksPassed:true,otherPartsByteIdentical:true};
const applied={...record,filterMode:'apply',...condition,visibleRows:1,hiddenRows:1};
const cleared={...record,filterMode:'clear',visibleRows:2,hiddenRows:0};
const fileRef={fileId:'1123456789abcdef01234567'};
const turn={turnId:'filter',attempt:1,xlsxEditPlan:apply,computeState:{pending:false,files:[fileRef],
  documentJob:{active:false,state:'completed',report:applied}},providerResult:{computation:{status:'completed',files:[fileRef]}}};
const file={resultKey:'filter:1:compute:document-job',mimetype:mimes.xlsx,originalName:base.requestedFilename,
  checksum:record.resultChecksum,documentEdit:{...applied,sourceFileId:base.sourceFileId}};

test('filter tool obtains its mode, range and typed criterion from the admitted plan',()=>{
  const {tool,adapter}=policy.structureFor(apply);
  assert.equal(adapter,'xlsx-filter-range-v1');
  assert.equal(tool.function.name,'filter_xlsx_range');
  assert.deepEqual(policy.toolsForTurn({xlsxEditPlan:clear}).map(t=>t.function.name),['inspect_xlsx','filter_xlsx_range']);
  const args={fileId:base.sourceFileId,sourceChecksum:base.sourceChecksum,filename:'filtered.xlsx'};
  assert.deepEqual(policy.parse(tool.function.name,JSON.stringify(args)),args);
  for (const field of ['sheetName','filterRange','filterMode','filterColumn','filterOperator','filterValue'])
    assert.throws(()=>policy.parse(tool.function.name,JSON.stringify({...args,[field]:apply[field]})),{fileError:'XLSX_INVALID_ACTION'});
});

test('filter verification binds the complete request and accounts for every data row',()=>{
  assert.equal(matchesStructure(apply,applied),true);
  assert.equal(matchesStructure(clear,cleared),true);
  for (const invalid of [{operation:'sort_range'},{sheetName:'Контроль'},{filterRange:'A2:D3'},{filterMode:'clear'},
    {filterColumn:'C'},{filterOperator:'lte'},{filterValue:'3'},{dataRows:3},{visibleRows:0},{hiddenRows:2},
    {hiddenRows:-1,visibleRows:3},{visibleRows:0.5,hiddenRows:1.5},{matched:0},{changed:2},{checkedSheets:0},
    {rangeVerified:false},{verifiedFormulas:-1}])
    assert.equal(matchesStructure(apply,{...applied,...invalid}),false);
  for (const [field,value] of Object.entries(condition))
    assert.equal(matchesStructure(clear,{...cleared,[field]:value}),false);
  const noChange={...cleared,changed:0,verifiedFormulas:0};
  assert.equal(matchesStructure(clear,noChange),true);
  const summary=require('../../src/services/documentJobs/adapters').get('xlsx-filter-range-v1').summary(noChange);
  assert.match(summary,/видимих — 2, прихованих — 0/);
  assert.doesNotMatch(summary,/формул/);
});

test('recovered filter result matches its source, filename, verified counts and completed job',()=>{
  assert.equal(matchesFile(turn,file),true);
  assert.match(publication(turn).assistantText,/видимих — 1, прихованих — 1/);
  for (const invalid of [{visibleRows:0,hiddenRows:2},{changed:0},{verifiedFormulas:8},{filterOperator:'eq'},
    {sourceChecksum:'c'.repeat(64)},{sourceFileId:fileRef.fileId},{resultChecksum:'d'.repeat(64)}])
    assert.equal(matchesFile(turn,{...file,documentEdit:{...file.documentEdit,...invalid}}),false);
  assert.equal(matchesFile(turn,{...file,originalName:'other.xlsx'}),false);
  assert.equal(matchesFile(turn,{...file,resultKey:'other-turn'}),false);
});
