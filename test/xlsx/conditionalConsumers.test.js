const test = require('node:test');
const assert = require('node:assert/strict');
const ExcelJS = require('exceljs');
const artifacts = require('../../src/services/files/artifacts');
const engine = require('../../src/services/xlsx/engine');
const fillRange = require('../../src/services/xlsx/fillRange');
const copyRange = require('../../src/services/xlsx/copyRange');

async function assemble(adapter, book, selection, args) {
  const records = Array.from(adapter.chunks(book,args,selection), c => ({...c,hash:engine.hash(c.xml)}));
  const {buffer,report} = await adapter.assemble(book,args,selection,records);
  return {book:engine.load(buffer),report};
}

function edit(book, sheet, range, operations) {
  const {selection} = engine.inspect(book,{sheet,range,where:null,offset:0});
  return assemble(engine,book,selection,{
    sourceChecksum:book.checksum,selectionId:selection.id,expectedRows:selection.matchingRows,operations,
  });
}

function structure(adapter, book, fields) {
  const selection = {fileId:'0123456789abcdef01234567',sourceChecksum:book.checksum};
  return assemble(adapter,book,selection,{...selection,...fields});
}

function cells(book, sheet, range) {
  return engine.inspect(book,{sheet,range,where:null,offset:0}).items.flatMap(row => row.cells);
}

const setFormula = (range, formula) => ({type:'set_formula',range,formula});
const literal = (column, value) => ({type:'set_value',column,value,expected:null});
const typed = formula => ({type:'formula',formula,numberFormat:'0.00'});

test('creates, reopens, edits and recalculates numeric conditionals across worksheet boundaries', async () => {
  const manifest = {sheets:[
    {name:'Data',rows:[
      [2,0,typed("IF(A1>=2,'Other tab'!A1,1/B1)"),typed('IFERROR(A1/B1,-1)')],
      [1,2],
    ]},
    {name:'Other tab',rows:[[8,typed('IF(1,2,3)')],[typed("SUM('Data'!C1:D2)")]]},
  ]};
  const created = await artifacts.renderOutput({filename:'conditional.xlsx'},JSON.stringify(manifest));
  assert.deepEqual(created.generatedPreview.sheets[0].rows[0],[2,0,8,-1]);
  assert.deepEqual(created.generatedPreview.sheets[1].rows,[[8,2],[7]]);
  const source = engine.load(created.buffer);
  const edited = await edit(source,'Data','C1:D2',[
    setFormula('C1:C2',"IF(A1>=2,'Other tab'!$A$1,1/B1)"),
    setFormula('D1:D2','IFERROR(A1/B1,-1)'),
  ]);
  assert.deepEqual(cells(edited.book,'Data','C1:D2').map(c => [c.definition.expression,c.value]),[
    ["IF(A1>=2,'Other tab'!$A$1,1/B1)",8],['IFERROR(A1/B1,-1)',-1],
    ["IF(A2>=2,'Other tab'!$A$1,1/B2)",0.5],['IFERROR(A2/B2,-1)',0.5],
  ]);
  assert.equal(cells(edited.book,'Other tab','A2')[0].value,8);
  // Move both the IF test and the IFERROR divisor across their branch boundaries.
  const changed = await edit(edited.book,'Data','A1:B1',[literal('A',1),literal('B',4)]);
  assert.deepEqual(cells(changed.book,'Data','C1:D1').map(c => [c.value,c.numberFormat]),[[0.25,'0.00'],[0.25,'0.00']]);
  assert.equal(cells(changed.book,'Other tab','A2')[0].value,1.5);
  assert.equal(changed.report.verifiedFormulas,3);
  assert.equal(changed.report.valueRecalculation.unverifiedCount,0);
});

test('fill and copy translate conditional references in both branches and refresh dependent results', async () => {
  const wb = new ExcelJS.Workbook();
  const data = wb.addWorksheet('Data'), checks = wb.addWorksheet('Checks');
  data.addRow([1,4,{formula:'IF($A1<>0,IFERROR(B1/$A1,7),B1+1)',result:4}]);
  data.addRow([0,9]);
  checks.addRow([3,12]);
  checks.addRow([2,6]);
  checks.getCell('D1').value = {formula:'SUM(C1:C2)',result:0};
  const input = engine.load(Buffer.from(await wb.xlsx.writeBuffer()));
  const filled = await structure(fillRange,input,{sheetName:'Data',fillRange:'C1:C2',direction:'down'});
  assert.equal(cells(filled.book,'Data','C2')[0].value,10);
  const copied = await structure(copyRange,filled.book,{fromSheet:'Data',sheetName:'Checks',sourceRange:'C1:C2',destination:'C1'});
  assert.deepEqual(cells(copied.book,'Checks','C1:C2').map(c => [c.definition.expression,c.value]),[
    ['IF($A1<>0,IFERROR(B1/$A1,7),B1+1)',4],['IF($A2<>0,IFERROR(B2/$A2,7),B2+1)',3],
  ]);
  assert.equal(cells(copied.book,'Checks','D1')[0].value,7);
});

test('a true Excel input error can select IFERROR fallback while text and unsupported input errors cannot', async () => {
  const wb = new ExcelJS.Workbook(), sheet = wb.addWorksheet('Data');
  sheet.addRow([{error:'#N/A'}, {error:'#UNKNOWN_PRODUCER!'}, '#N/A', 0]);
  const source = engine.load(Buffer.from(await wb.xlsx.writeBuffer()));
  const formula = expr => edit(source,'Data','D1',[setFormula('D1',expr)]);
  const native = await formula('IFERROR(A1,17)');
  assert.equal(cells(native.book,'Data','D1')[0].value,17);
  const skipped = await formula('IF(1,23,B1)');
  assert.equal(cells(skipped.book,'Data','D1')[0].value,23);
  await assert.rejects(formula('IFERROR(B1,17)'),{fileError:'XLSX_FORMULA_UNSUPPORTED (Data!D1)'});
  await assert.rejects(formula('IFERROR(C1,17)'),{fileError:'XLSX_FORMULA_NON_NUMERIC (Data!D1)'});
});

test('value edits distinguish upstream Excel calculation errors from unavailable calculations', async () => {
  const wb = new ExcelJS.Workbook(), sheet = wb.addWorksheet('Data');
  sheet.addRow([1,{formula:'1/A1',result:1},{formula:'IFERROR(B1,17)',result:1},
    {formula:'ABS(A1)',result:1},{formula:'IFERROR(D1,18)',result:1},
    {formula:'IF(A1=0,23,D1)',result:1}]);
  const source = engine.load(Buffer.from(await wb.xlsx.writeBuffer()));
  const {book,report} = await edit(source,'Data','A1',[literal('A',0)]);
  assert.deepEqual(cells(book,'Data','B1:F1').map(c => c.value),[null,17,null,null,23]);
  assert.equal(report.valueRecalculation.verifiedCount,2);
  const reasons = report.valueRecalculation.unverifiedSample.map(({cell,reason}) => [cell,reason]);
  assert.deepEqual(Object.fromEntries(reasons),{
    B1:'XLSX_FORMULA_DIV_ZERO',D1:'XLSX_FORMULA_UNSUPPORTED',E1:'XLSX_FORMULA_UNSUPPORTED',
  });
});

test('an inactive large range consumes no evaluation budget and an active limit cannot trigger IFERROR fallback', async () => {
  const wb = new ExcelJS.Workbook(), sheet = wb.addWorksheet('Data');
  sheet.addRow([1,8,{formula:'IFERROR(IF(A1>0,A1,SUM(B1:B1048576)),42)',result:1},
    {formula:'A1+1',result:2}]);
  const source = engine.load(Buffer.from(await wb.xlsx.writeBuffer()));
  const withinLimit = await edit(source,'Data','A1',[literal('A',2)]);
  assert.deepEqual(cells(withinLimit.book,'Data','C1:D1').map(c => c.value),[2,3]);
  const exceedsLimit = await edit(withinLimit.book,'Data','A1',[literal('A',0)]);
  assert.deepEqual(cells(exceedsLimit.book,'Data','C1:D1').map(c => c.value),[null,1]);
  assert.equal(exceedsLimit.report.valueRecalculation.unverifiedSample[0].reason,'XLSX_FORMULA_LIMIT');
});
