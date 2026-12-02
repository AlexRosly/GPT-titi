const test = require('node:test');
const assert = require('node:assert/strict');
const Excel = require('exceljs');
const engine = require('../../src/services/xlsx/engine');
const fill = require('../../src/services/xlsx/fillRange');
const {fillGeometry} = require('../../src/services/xlsx/rangeGeometry');

const fileId = '0123456789abcdef01234567';
async function workbook(populate) {
  const wb = new Excel.Workbook();
  populate(wb.addWorksheet('Data'), wb.addWorksheet('Checks'));
  return engine.load(Buffer.from(await wb.xlsx.writeBuffer()));
}

function job(book, fillRange, direction) {
  const selection = {fileId, sourceChecksum: book.checksum};
  const args = {...selection, sheetName: 'Data', fillRange, direction};
  const records = [...fill.chunks(book, args, selection)].map(chunk => ({...chunk, hash: engine.hash(chunk.xml)}));
  return {args, selection, records};
}

async function apply(book, range, direction) {
  const {args, selection, records} = job(book, range, direction);
  const {buffer, report} = await fill.assemble(book, args, selection, records);
  const result = new Excel.Workbook();
  await result.xlsx.load(buffer);
  return {data: result.getWorksheet('Data'), checks: result.getWorksheet('Checks'), saved: engine.load(buffer), report};
}

test('fill down repeats each top-row cell, translates only relative row references and recalculates dependent sheets', async () => {
  const before = await workbook((data, checks) => {
    data.getCell('G1').value = 0.25;
    data.getCell('G2').value = 1;
    for (const [row, value] of [[2,1], [3,2], [4,3]]) data.getCell('A'+row).value = value;
    data.getCell('B2').value = 3;
    data.getCell('C2').value = 4.5;
    data.getCell('C2').numFmt = '0.00';
    data.getCell('D2').value = {formula:'round( $A2 * C2 + $G$1 + G$2 , 2 )', result:5.75};
    data.getCell('D2').numFmt = '0.00';
    data.getCell('B3').value = 888;
    data.getCell('D4').value = {formula:'100', result:100};
    data.getCell('E3').value = 'outside';
    checks.getCell('A1').value = {formula:"SUM('Data'!D2:D4)", result:105.75};
  });
  const {data, checks, report} = await apply(before, 'B2:D4', 'down');
  for (const [row, amount] of [[2,5.75], [3,10.25], [4,14.75]]) {
    assert.equal(data.getCell('B'+row).value, 3);
    assert.equal(data.getCell('C'+row).value, 4.5);
    assert.equal(data.getCell('C'+row).numFmt, '0.00');
    const cell = data.getCell('D'+row);
    assert.equal(cell.formula, 'round( $A'+row+' * C'+row+' + $G$1 + G$2 , 2 )');
    assert.equal(cell.result, amount);
    assert.equal(cell.numFmt, '0.00');
  }
  assert.deepEqual(checks.getCell('A1').value, {formula:"SUM('Data'!D2:D4)", result:30.75});
  assert.equal(data.getCell('E3').value, 'outside');
  assert.equal(report.direction, 'down');
  assert.equal(report.fillRange, 'B2:D4');
  assert.equal(report.filledCells, 6);
  assert.equal(report.filledFormulas, 2);
  assert.equal(report.verifiedFormulas, 4);
  assert.equal(report.rangeVerified, true);
  assert.equal(report.checkedSheets, 1);
  assert.equal(report.changed, 1);
});

test('fill right repeats each left-column cell across Z into AA and AB, including blanks and false', async () => {
  const book = await workbook((data, checks) => {
    for (const [address, amount, rate] of [['Y',1,2],['Z',10,3],['AA',100,4],['AB',1000,5]]) {
      data.getCell(address+'1').value = amount;
      checks.getCell(address+'1').value = rate;
    }
    data.getCell('W1').value = 4;
    data.getCell('W2').value = 7;
    data.getCell('Y2').value = {formula:"y$1+$W2+$W$1+'Checks'!Y1", result:14};
    data.getCell('Y3').value = false;
    data.getCell('Z3').value = true;
    data.getCell('Z4').value = 'obsolete';
    data.getCell('AB4').value = {formula:'2', result:2};
    data.getCell('AC4').value = 'outside';
    data.getRow(4).height = 25;
  });
  const {data, report, saved} = await apply(book, 'Y2:AB4', 'right');
  for (const [column, amount] of [['Y',14], ['Z',24], ['AA',115], ['AB',1016]]) {
    assert.equal(data.getCell(column+'2').formula, column.toLowerCase()+"$1+$W2+$W$1+'Checks'!"+column+'1');
    assert.equal(data.getCell(column+'2').result, amount);
    assert.equal(data.getCell(column+'3').value, false);
    assert.equal(data.getCell(column+'4').value, null);
  }
  assert.equal(data.getCell('AC4').value, 'outside');
  assert.equal(data.getRow(4).height, 25);
  assert.doesNotMatch(engine.xmlOf(saved.parts, 'xl/sharedStrings.xml'), /obsolete/);
  assert.equal(report.filledCells, 9);
  assert.equal(report.filledFormulas, 3);
  assert.equal(report.verifiedFormulas, 4);
});

test('copies rich strings, dates and inherited styles on blank cells while retaining only live shared strings', async () => {
  const date = new Date(Date.UTC(2026,11,2));
  const book = await workbook((data, checks) => {
    data.getRow(2).numFmt = '0.000';
    data.getRow(2).height = 21;
    data.getCell('A2').value = {richText:[{font:{bold:true},text:'Rich'},{text:' seed'}]};
    data.getCell('C2').value = date;
    data.getCell('C2').numFmt = 'yyyy-mm-dd';
    data.getCell('B3').value = 'erased unique string';
    data.getCell('B4').value = 'retained elsewhere';
    checks.getCell('A1').value = 'retained elsewhere';
  });
  const {data, saved, checks} = await apply(book, 'A2:C4', 'down');
  for (const row of [3,4]) {
    assert.deepEqual(data.getCell('A'+row).value.richText, data.getCell('A2').value.richText);
    assert.equal(data.getCell('B'+row).value, null);
    assert.equal(data.getCell('B'+row).numFmt, '0.000');
    assert.deepEqual(data.getCell('C'+row).value, date);
    assert.equal(data.getCell('C'+row).numFmt, 'yyyy-mm-dd');
  }
  assert.equal(checks.getCell('A1').value, 'retained elsewhere');
  const strings = engine.xmlOf(saved.parts, 'xl/sharedStrings.xml');
  assert.doesNotMatch(strings, /erased unique string/);
  assert.match(strings, /count="4"/);
  assert.match(strings, /uniqueCount="2"/);
});

test('fills into previously absent rows and cells at the legal sheet edge, preserving row metadata', async () => {
  const book = await workbook(data => {
    data.getCell('XFC1048574').value = 3;
    data.getCell('XFD1048574').value = {formula:'XFC1048574*2', result:6};
    data.getRow(1048575).height = 30;
  });
  const {data, saved, report} = await apply(book, 'XFC1048574:XFD1048576', 'down');
  for (const row of [1048575,1048576]) {
    assert.equal(data.getCell('XFC'+row).value, 3);
    assert.deepEqual(data.getCell('XFD'+row).value, {formula:'XFC'+row+'*2',result:6});
  }
  assert.equal(data.getRow(1048575).height, 30);
  const previous = engine.sheetData(book, 'Data').dimension;
  assert.equal(engine.sheetData(saved, 'Data').dimension, previous.split(':')[0]+':XFD1048576');
  assert.equal(report.filledCells, 4);
});

test('expands shared formulas in the seed into normal target formulas and protects existing target groups', async () => {
  const book = await workbook(data => {
    data.getCell('A2').value = 7;
    data.getCell('A3').value = 6;
    data.getCell('A4').value = 5;
    data.fillFormula('B2:C2', 'A2*2', [14,28], 'shared');
  });
  const {data, report} = await apply(book, 'B2:C4', 'down');
  assert.equal(data.getCell('C2').value.sharedFormula, 'B2');
  for (const [row, value] of [[3,6],[4,5]]) {
    assert.deepEqual(data.getCell('B'+row).value, {formula:'A'+row+'*2', result:value*2});
    assert.deepEqual(data.getCell('C'+row).value, {formula:'B'+row+'*2', result:value*4});
  }
  assert.equal(report.filledFormulas, 4);
  await assert.rejects(apply(book, 'B1:B2', 'down'), {fileError:'XLSX_FILL_RANGE_FEATURE'});
});

test('rejects protected worksheets, grouped cells, incompatible rules, invalid references and cycles', async () => {
  const guarded = await workbook(data => {data.getCell('A1').value=2; data.sheetProtection={sheet:true};});
  await assert.rejects(apply(guarded, 'A1:A2', 'down'), {fileError:'XLSX_WORKBOOK_PROTECTED'});
  const features = await workbook(data => {
    data.getCell('A1').value=2;
    data.mergeCells('B1:C1');
    data.getCell('D2').dataValidation={type:'whole',operator:'greaterThan',formulae:[0]};
  });
  await assert.rejects(apply(features, 'A1:C1', 'right'), {fileError:'XLSX_FILL_RANGE_FEATURE'});
  await assert.rejects(apply(features, 'D1:D2', 'down'), {fileError:'XLSX_FILL_RANGE_FEATURE'});
  const references = await workbook(data => {
    data.getCell('A1').value={formula:'XFD1',result:0};
    data.getCell('C1').value={formula:'$C$2',result:0};
  });
  await assert.rejects(apply(references, 'A1:B1', 'right'), {fileError:'XLSX_FORMULA_REFERENCE'});
  await assert.rejects(apply(references, 'C1:C2', 'down'), error => error.fileError.startsWith('XLSX_FORMULA_CYCLE'));
});

test('checks the expanded size of repeated inline text before producing the output', async () => {
  const seed = await workbook(data => {data.getCell('A1').value = 1;});
  const sheetPath = seed.sheets[0].path;
  const xml = engine.xmlOf(seed.parts, sheetPath);
  const cell = '<c r="A1" t="inlineStr"><is><t>'+'x'.repeat(32767)+'</t></is></c>';
  const inline = xml.replace('<c r="A1"><v>1</v></c>', cell);
  assert.notEqual(inline, xml);
  const parts = new Map(seed.parts);
  parts.set(sheetPath, Buffer.from(inline));
  const {verified} = await engine.writeVerified(parts);
  await assert.rejects(apply(verified, 'A1:A3001', 'down'), {fileError:'XLSX_RESOURCE_LIMIT'});
});

test('enforces the fill size and axis, checkpoint identity and immutable source binding', async () => {
  for (const [range, axis] of [['A1:A2','right'],['A1:B1','down'],['A1:B2','left'],['A5:A2','down'],
    ['A1:A50002','down'],['A1:XFE1','right'],['A1:A1048577','down'],['A1,B3:C4','down']]) {
    assert.throws(() => fillGeometry(range,axis), {fileError:'XLSX_FILL_RANGE_POSITION'});
  }
  assert.equal(fillGeometry('A1:A50001','down').filledCells, 50000);
  const book = await workbook(data => {data.getCell('A1').value=1;});
  const {args,selection,records} = job(book, 'A1:B3','down');
  assert.deepEqual([...fill.chunks(book,args,selection,1)], []);
  assert.throws(() => [...fill.chunks(book,args,selection,2)], {fileError:'DOCUMENT_CHECKPOINT_INVALID'});
  await assert.rejects(fill.assemble(book,{...args,direction:'right'},selection,records), {fileError:'DOCUMENT_CHECKPOINT_INVALID'});
  await assert.rejects(fill.assemble(book,{...args,fillRange:'A1:B4'},selection,records), {fileError:'DOCUMENT_CHECKPOINT_INVALID'});
  await assert.rejects(fill.assemble(book,args,selection,[{...records[0],hash:'wrong'}]), {fileError:'DOCUMENT_CHECKPOINT_INVALID'});
  await assert.rejects(fill.assemble(book,args,{...selection,fileId:'deadbeef'},records), {fileError:'XLSX_SOURCE_CHANGED'});
  assert.throws(() => [...fill.chunks(book,{...args,sheetName:'Missing'},selection)], {fileError:'XLSX_SHEET_NOT_FOUND'});
});
