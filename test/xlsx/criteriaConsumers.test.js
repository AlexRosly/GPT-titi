const test = require('node:test');
const assert = require('node:assert/strict');
const ExcelJS = require('exceljs');
const artifacts = require('../../src/services/files/artifacts');
const engine = require('../../src/services/xlsx/engine');
const copy = require('../../src/services/xlsx/copyRange');
const fill = require('../../src/services/xlsx/fillRange');
const insert = require('../../src/services/xlsx/insertRows');
const remove = require('../../src/services/xlsx/deleteRows');

const typed = formula => ({type:'formula',formula,numberFormat:'0.00'});
const literal = (column,value) => ({type:'set_value',column,value,expected:null});
const refRange = (column,last) => "'Sales data'!$"+column+'$2:$'+column+'$'+last;

function summaryFormulas(threshold,last=4) {
  const conditions = refRange('A',last)+','+threshold+','+refRange('B',last)+',"<10"';
  return ['SUMIFS('+refRange('C',last)+','+conditions+')','COUNTIFS('+conditions+')'];
}

async function apply(adapter, book, args, selection) {
  const records = Array.from(adapter.chunks(book,args,selection),chunk => ({...chunk,hash:engine.hash(chunk.xml)}));
  const {buffer,report} = await adapter.assemble(book,args,selection,records);
  return {book:engine.load(buffer),report};
}

function edit(book, sheet, range, operations) {
  const {selection} = engine.inspect(book,{sheet,range,where:null,offset:0});
  return apply(engine,book,{
    sourceChecksum:book.checksum,selectionId:selection.id,expectedRows:selection.matchingRows,operations,
  },selection);
}

function structure(adapter, book, fields) {
  const selection = {sourceChecksum:book.checksum,fileId:'0123456789abcdef01234567'};
  return apply(adapter,book,{...selection,...fields},selection);
}

function cells(book, sheet, range) {
  return engine.inspect(book,{sheet,range,where:null,offset:0}).items.flatMap(row => row.cells);
}

const values = (book,sheet,range) => cells(book,sheet,range).map(cell => cell.value);
const expressions = (book,sheet,range) => cells(book,sheet,range).map(cell => cell.definition.expression);

test('create and edit produce real criteria formulas; changes to every input range and threshold update dependent caches', async () => {
  const manifest = {sheets:[
    {name:'Report',rows:[[3,...summaryFormulas('$A1').map(typed),typed('SUM(B1:B2)')],[2]]},
    {name:'Sales data',rows:[
      ['Qty','Price','Amount'],[3,4.5,typed('A2*B2')],[2,10.25,typed('A3*B3')],[3,8,typed('A4*B4')],
    ]},
  ]};
  const created = await artifacts.renderOutput({filename:'criteria.xlsx'},JSON.stringify(manifest));
  assert.deepEqual(created.generatedPreview.sheets[0].rows,[[3,37.5,2,37.5],[2]]);
  const source = engine.load(created.buffer);
  const formulas = summaryFormulas('$A1');
  const edited = await edit(source,'Report','B1:C2',[
    {type:'set_formula',range:'B1:B2',formula:formulas[0]},
    {type:'set_formula',range:'C1:C2',formula:formulas[1]},
  ]);
  assert.deepEqual(expressions(edited.book,'Report','B2:C2'),summaryFormulas('$A2'));
  assert.deepEqual(values(edited.book,'Report','B1:C2'),[37.5,2,0,0]);
  const price = await edit(edited.book,'Sales data','B3',[literal('B',5)]);
  assert.deepEqual(values(price.book,'Report','B1:D2'),[37.5,2,47.5,10,1,null]);
  const quantity = await edit(price.book,'Sales data','A4',[literal('A',2)]);
  assert.deepEqual(values(quantity.book,'Report','B1:D2'),[13.5,1,39.5,26,2,null]);
  const threshold = await edit(quantity.book,'Report','A2',[literal('A',3)]);
  assert.deepEqual(values(threshold.book,'Report','B1:D2'),[13.5,1,27,13.5,1,null]);
  assert.equal(threshold.report.valueRecalculation.verifiedCount,3);
  assert.equal(threshold.report.valueRecalculation.unverifiedCount,0);
});

test('copy, fill and inserting a source row translate criterion references and preserve comparison literals', async () => {
  const wb = new ExcelJS.Workbook();
  const data = wb.addWorksheet('Sales data'), report = wb.addWorksheet('Report'), other = wb.addWorksheet('Copy');
  data.addRows([['Qty','Price','Amount'],[3,4.5,13.5],[2,10.25,20.5],[3,8,24]]);
  const first = summaryFormulas('$A1');
  report.addRow([3,{formula:first[0],result:37.5},{formula:first[1],result:2}]);
  report.addRow([2]);
  other.addRows([[2],[3]]);
  const source = engine.load(Buffer.from(await wb.xlsx.writeBuffer()));
  const filled = await structure(fill,source,{sheetName:'Report',fillRange:'B1:C2',direction:'down'});
  assert.deepEqual(expressions(filled.book,'Report','B2:C2'),summaryFormulas('$A2'));
  assert.deepEqual(values(filled.book,'Report','B2:C2'),[0,0]);
  const copied = await structure(copy,filled.book,{fromSheet:'Report',sheetName:'Copy',sourceRange:'B1:C2',destination:'D1'});
  assert.deepEqual(values(copied.book,'Copy','D1:E2'),[0,0,37.5,2]);
  const inserted = await structure(insert,copied.book,{sheetName:'Sales data',beforeRow:3,count:1});
  assert.deepEqual(expressions(inserted.book,'Copy','D2:E2'),summaryFormulas('$A2',5));
  assert.deepEqual(values(inserted.book,'Copy','D1:E2'),[0,0,37.5,2]);
  assert.equal(inserted.report.verifiedFormulas,8);
});

test('deleting a complete criteria range preserves its reference error and guarded fallback', async () => {
  const wb = new ExcelJS.Workbook(), data = wb.addWorksheet('Data'), report = wb.addWorksheet('Report');
  data.addRows([['Qty','Amount'],[3,10],[4,7]]);
  report.addRow([{formula:'SUMIFS(Data!B2:B3,Data!A2:A3,">2")',result:17},
    {formula:'IFERROR(COUNTIFS(Data!A2:A3,">2"),-1)',result:2}]);
  const source = engine.load(Buffer.from(await wb.xlsx.writeBuffer()));
  const {book} = await structure(remove,source,{sheetName:'Data',firstRow:2,count:2});
  assert.deepEqual(values(book,'Report','A1:B1'),['#REF!',-1]);
  assert.deepEqual(expressions(book,'Report','A1:B1'),[
    'SUMIFS(\'Data\'!#REF!,\'Data\'!#REF!,">2")','IFERROR(COUNTIFS(\'Data\'!#REF!,">2"),-1)',
  ]);
});

test('unsupported text criteria on imported formulas clear affected caches, including their dependents', async () => {
  const wb = new ExcelJS.Workbook(), data = wb.addWorksheet('Data');
  data.addRow(['Notebook',9,{formula:'COUNTIFS(A1:A1,"Note*")',result:1},{formula:'C1+10',result:11}]);
  const source = engine.load(Buffer.from(await wb.xlsx.writeBuffer()));
  const {book,report} = await edit(source,'Data','A1',[literal('A','Folder')]);
  assert.deepEqual(values(book,'Data','C1:D1'),[null,null]);
  assert.deepEqual(expressions(book,'Data','C1:D1'),['COUNTIFS(A1:A1,"Note*")','C1+10']);
  assert.equal(report.valueRecalculation.unverifiedCount,2);
});

test('a missing sum sheet cannot publish a zero result when no rows match a numeric criterion', async () => {
  const formula = 'IFERROR(SUMIFS(Missing!A1:A1,A1:A1,99),-1)';
  const manifest = {sheets:[{name:'Data',rows:[[1,typed(formula)]]}]};
  await assert.rejects(artifacts.renderOutput({filename:'criteria.xlsx'},JSON.stringify(manifest)),/XLSX_FORMULA_SHEET_NOT_FOUND/);
  const wb = new ExcelJS.Workbook(), sheet = wb.addWorksheet('Data');
  sheet.addRow([1,{formula,result:0}]);
  const source = engine.load(Buffer.from(await wb.xlsx.writeBuffer()));
  await assert.rejects(edit(source,'Data','B1',[{type:'set_formula',range:'B1',formula}]),
    /XLSX_FORMULA_SHEET_NOT_FOUND/);
  const edited = await edit(source,'Data','A1',[literal('A',2)]);
  assert.deepEqual(values(edited.book,'Data','B1'),[null]);
  assert.equal(edited.report.valueRecalculation.unverifiedSample[0].reason,'XLSX_FORMULA_SHEET_NOT_FOUND');
});
