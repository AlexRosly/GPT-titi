const test = require('node:test');
const assert = require('node:assert/strict');
const ExcelJS = require('exceljs');
const artifacts = require('../../src/services/files/artifacts');
const engine = require('../../src/services/xlsx/engine');
const copy = require('../../src/services/xlsx/copyRange');
const fill = require('../../src/services/xlsx/fillRange');
const insertRows = require('../../src/services/xlsx/insertRows');
const insertColumns = require('../../src/services/xlsx/insertColumns');

const typed = formula => ({type:'formula',formula,numberFormat:'0.00'});
const literal = (column,value) => ({type:'set_value',column,value,expected:null});
const setFormula = (range,formula) => ({type:'set_formula',range,formula});
const fileId = '0123456789abcdef01234567';

async function assemble(adapter,book,selection,args) {
  const records = Array.from(adapter.chunks(book,args,selection),chunk => ({...chunk,hash:engine.hash(chunk.xml)}));
  const {buffer,report} = await adapter.assemble(book,args,selection,records);
  return {book:engine.load(buffer),report};
}

function edit(book,sheet,range,operations) {
  const {selection} = engine.inspect(book,{sheet,range,where:null,offset:0});
  return assemble(engine,book,selection,{
    selectionId:selection.id,sourceChecksum:book.checksum,expectedRows:selection.matchingRows,operations,
  });
}

function structure(adapter,book,fields) {
  const selection = {fileId,sourceChecksum:book.checksum};
  return assemble(adapter,book,selection,{...selection,...fields});
}

const cells = (book,sheet,range) => engine.inspect(book,{sheet,range,where:null,offset:0}).items.flatMap(row => row.cells);
const values = (book,sheet,range) => cells(book,sheet,range).map(cell => cell.value);
const expressions = (book,sheet,range) => cells(book,sheet,range).map(cell => cell.definition.expression);
const qualify = addr => "'Ціни дані'!"+addr;
function formulas(key) {
  return [
    'IFERROR(VLOOKUP('+key+','+qualify('$A$2:$C$4')+',2,0),-1)',
    'XLOOKUP('+key+','+qualify('$A$2:$A$4')+','+qualify('$C$2:$C$4')+',-2)',
  ];
}

test('generated and filled lookups refresh duplicate keys, lookup inputs and the downstream sum in saved copies', async () => {
  const [v,x] = formulas('$A1');
  const manifest = {sheets:[
    {name:'Перевірка',rows:[
      ['папка',typed(v),typed(x),typed('SUM(B1:C3)')],['Зошит'],['Відсутнє'],
    ]},
    {name:'Ціни дані',rows:[
      ['Назва','Ціна','Сума'],['Папка',10.25,typed('B2*2')],['Зошит',4.5,typed('B3*2')],['Папка',3.5,typed('B4*2')],
    ]},
  ]};
  const created = await artifacts.renderOutput({filename:'lookups.xlsx'},JSON.stringify(manifest));
  assert.deepEqual(created.generatedPreview.sheets[0].rows[0],['папка',10.25,20.5,30.75]);
  const source = engine.load(created.buffer);
  assert.deepEqual(expressions(source,'Перевірка','B1:C1'),[v,'_xlfn.'+x]);
  const filled = await edit(source,'Перевірка','B1:C3',[setFormula('B1:B3',v),setFormula('C1:C3',x)]);
  assert.deepEqual(values(filled.book,'Перевірка','B1:C3'),[10.25,20.5,4.5,9,-1,-2]);
  assert.equal(values(filled.book,'Перевірка','D1')[0],41.25);
  const price = await edit(filled.book,'Ціни дані','B2',[literal('B',9)]);
  assert.deepEqual(values(price.book,'Перевірка','B1:D1'),[9,18,37.5]);
  const rename = await edit(price.book,'Ціни дані','A2',[literal('A','Інше')]);
  assert.deepEqual(values(rename.book,'Перевірка','B1:D1'),[3.5,7,21]);
  const key = await edit(rename.book,'Перевірка','A3',[literal('A','ІНШЕ')]);
  assert.deepEqual(values(key.book,'Перевірка','B3:C3'),[9,18]);
  assert.equal(values(key.book,'Перевірка','D1')[0],51);
  assert.equal(key.report.valueRecalculation.verifiedCount,3);
  assert.equal(key.report.valueRecalculation.unverifiedCount,0);
});

test('fill, cross-sheet copy and grid insertion update qualified lookup ranges while leaving a quoted cell-like key intact', async () => {
  const wb = new ExcelJS.Workbook(), data = wb.addWorksheet('Ціни дані'), checks = wb.addWorksheet('Check'), dest = wb.addWorksheet('Dest');
  data.addRows([['Код','Ціна','Сума'],['A2',7,14],['B3',9,18],['C4',10,20]]);
  const [v,x] = formulas('$A1');
  const fixed = '_xlfn.XLOOKUP("A2",'+qualify('$A$2:$A$4')+','+qualify('$C$2:$C$4')+',-1)';
  checks.addRows([['A2',{formula:v,result:7},{formula:'_xlfn.'+x,result:14},{formula:fixed,result:14}],['B3']]);
  dest.addRows([['C4'],['A2']]);
  const source = engine.load(Buffer.from(await wb.xlsx.writeBuffer()));
  const filled = await structure(fill,source,{sheetName:'Check',fillRange:'B1:D2',direction:'down'});
  assert.deepEqual(values(filled.book,'Check','B2:D2'),[9,18,14]);
  const copied = await structure(copy,filled.book,{fromSheet:'Check',sheetName:'Dest',sourceRange:'B1:D2',destination:'E1'});
  assert.deepEqual(values(copied.book,'Dest','E1:G2'),[10,20,14,7,14,14]);
  const row = await structure(insertRows,copied.book,{sheetName:'Ціни дані',beforeRow:2,count:1});
  const column = await structure(insertColumns,row.book,{sheetName:'Ціни дані',beforeColumn:1,count:1});
  assert.deepEqual(expressions(column.book,'Dest','E2:G2'),[
    "IFERROR(VLOOKUP($A2,'Ціни дані'!$B$3:$D$5,2,0),-1)",
    "_xlfn.XLOOKUP($A2,'Ціни дані'!$B$3:$B$5,'Ціни дані'!$D$3:$D$5,-2)",
    '_xlfn.XLOOKUP("A2",'+qualify('$B$3:$B$5')+','+qualify('$D$3:$D$5')+',-1)',
  ]);
  assert.deepEqual(values(column.book,'Dest','E1:G2'),[10,20,14,7,14,14]);
});

test('a fallback covers missing keys but not a text-valued match or an absent return worksheet', async () => {
  const wb = new ExcelJS.Workbook(), sheet = wb.addWorksheet('Data');
  sheet.addRow(['key','text',17]);
  const source = engine.load(Buffer.from(await wb.xlsx.writeBuffer()));
  const lookup = expr => edit(source,'Data','C1',[setFormula('C1',expr)]);
  const missing = await lookup('IFERROR(VLOOKUP("missing",A1:B1,2,0),-1)');
  assert.deepEqual(values(missing.book,'Data','C1'),[-1]);
  for (const expr of ['IFERROR(VLOOKUP("key",A1:B1,2,0),-1)','XLOOKUP("key",A1:A1,B1:B1,-1)']) {
    await assert.rejects(lookup(expr),/XLSX_FORMULA_NON_NUMERIC/);
  }
  await assert.rejects(lookup('VLOOKUP("other",A1:B1,2,0)'),/XLSX_FORMULA_NOT_FOUND/);
  await assert.rejects(lookup('IFERROR(XLOOKUP("other",A1:A1,Missing!B1:B1,17),19)'),/XLSX_FORMULA_SHEET_NOT_FOUND/);
});

test('single-cell XLOOKUP array anchors retain their formula and metadata when another source or formula is changed', async () => {
  const wb = new ExcelJS.Workbook(), sheet = wb.addWorksheet('Data');
  const formula = '_xlfn.XLOOKUP("Notebook",A1:A2,B1:B2,-1)';
  sheet.addRows([['Notebook',5,{formula,result:5,shareType:'array',ref:'C1'},{formula:'C1+1',result:6}],['Folder',3]]);
  const source = engine.load(Buffer.from(await wb.xlsx.writeBuffer()));
  const definition = cells(source,'Data','C1')[0].definition;
  assert.deepEqual(definition,{type:'array',range:'C1',expression:formula});
  const price = await edit(source,'Data','B1',[literal('B',10)]);
  assert.deepEqual(values(price.book,'Data','C1:D1'),[10,11]);
  assert.deepEqual(cells(price.book,'Data','C1')[0].definition,definition);
  const driver = await edit(price.book,'Data','B1',[setFormula('B1','3+4')]);
  assert.deepEqual(values(driver.book,'Data','C1:D1'),[7,8]);
  assert.deepEqual(cells(driver.book,'Data','C1')[0].definition,definition);
  await assert.rejects(edit(driver.book,'Data','C1',[setFormula('C1','27')]),/XLSX_FORMULA_UNSUPPORTED/);
});

test('a matched text return clears affected caches and numeric data restores them on the next edit', async () => {
  const wb = new ExcelJS.Workbook(), sheet = wb.addWorksheet('Data');
  const x = '_xlfn.XLOOKUP("A",A1:A1,B1:B1,-1)';
  sheet.addRow(['A',5,{formula:x,result:5},{formula:'IFERROR(C1,19)',result:5}]);
  const source = engine.load(Buffer.from(await wb.xlsx.writeBuffer()));
  const textReturn = await edit(source,'Data','B1',[literal('B','005')]);
  assert.deepEqual(values(textReturn.book,'Data','C1:D1'),[null,null]);
  assert.equal(textReturn.report.valueRecalculation.unverifiedCount,2);
  const numeric = await edit(textReturn.book,'Data','B1',[literal('B',8)]);
  assert.deepEqual(values(numeric.book,'Data','C1:D1'),[8,8]);
  assert.equal(numeric.report.valueRecalculation.verifiedCount,2);
});

test('scalar anchor support keeps spill ranges outside the numeric cache writer', async () => {
  const wb = new ExcelJS.Workbook(), sheet = wb.addWorksheet('Data');
  const x = '_xlfn.XLOOKUP("A",A1:A2,B1:B2,-1)';
  sheet.addRows([['A',5,{formula:x,result:5,shareType:'array',ref:'C1:C2'}],['B',6,6]]);
  const source = engine.load(Buffer.from(await wb.xlsx.writeBuffer()));
  await assert.rejects(edit(source,'Data','B1',[setFormula('B1','3+4')]),/XLSX_FORMULA_UNSUPPORTED/);
  const price = await edit(source,'Data','B1',[literal('B',10)]);
  assert.equal(price.report.valueRecalculation.unverifiedCount,1);
  assert.equal(price.report.valueRecalculation.clearedRangeCells,1);
  assert.deepEqual(values(price.book,'Data','C1:C2'),[null,null]);
});

test('saved INDEX/MATCH expressions follow source edits, row insertion and cross-sheet copying', async () => {
  const keys = "'Ціни дані'!$A$2:$A$4";
  const totals = "'Ціни дані'!$C$2:$C$4";
  const position = `IFERROR(MATCH($A1,${keys},0),-1)`;
  const amount = `IFERROR(INDEX(${totals},MATCH($A1,${keys},0)),-1)`;
  const manifest = {sheets: [
    {name:'Перевірка',rows:[['папка',typed(position),typed(amount),typed('SUM(C1:C3)')],['Зошит'],['Маркер']]},
    {name:'Ціни дані',rows:[['Назва','Ціна','Сума'],['Папка',10.25,typed('B2*2')],
      ['Зошит',4.5,typed('B3*3')],['Папка',3.5,typed('B4*2')]]},
    {name:'Копія',rows:[['Маркер'],['Папка']]},
  ]};
  const generated = await artifacts.renderOutput({filename:'index-match.xlsx'},JSON.stringify(manifest));
  const original = engine.load(generated.buffer);
  assert.deepEqual(values(original,'Перевірка','B1:D1'),[1,20.5,20.5]);
  const filled = await edit(original,'Перевірка','B1:C3',[
    setFormula('B1:B3',position),setFormula('C1:C3',amount),
  ]);
  assert.deepEqual(values(filled.book,'Перевірка','B1:C3'),[1,20.5,2,13.5,-1,-1]);
  assert.equal(values(filled.book,'Перевірка','D1')[0],33);
  const price = await edit(filled.book,'Ціни дані','B2',[literal('B',9)]);
  assert.equal(values(price.book,'Перевірка','D1')[0],30.5);
  const key = await edit(price.book,'Ціни дані','A2',[literal('A','Маркер')]);
  assert.deepEqual(values(key.book,'Перевірка','B1:C3'),[3,7,2,13.5,1,18]);
  assert.equal(values(key.book,'Перевірка','D1')[0],38.5);
  const inserted = await structure(insertRows,key.book,{sheetName:'Ціни дані',beforeRow:2,count:1});
  const copied = await structure(copy,inserted.book,{
    fromSheet:'Перевірка',sheetName:'Копія',sourceRange:'B1:C2',destination:'E1',
  });
  assert.deepEqual(values(copied.book,'Копія','E1:F2'),[1,18,3,7]);
  assert.deepEqual(expressions(copied.book,'Копія','E2:F2'),[
    "IFERROR(MATCH($A2,'Ціни дані'!$A$3:$A$5,0),-1)",
    "IFERROR(INDEX('Ціни дані'!$C$3:$C$5,MATCH($A2,'Ціни дані'!$A$3:$A$5,0)),-1)",
  ]);
});
