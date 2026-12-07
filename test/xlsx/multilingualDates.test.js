const test = require('node:test');
const assert = require('node:assert/strict');
const ExcelJS = require('exceljs');
const engine = require('../../src/services/xlsx/engine');
const explicit = require('../../src/services/xlsx/explicitFormulaEdit');
const policy = require('../../src/services/xlsx/policy');
const {chooseSource} = require('../../src/services/xlsx/sourceCopy');

const {requests,expected,sheet,filename,explicitMultiline} = require('./multilingualDateCases');
const fileId = '1234567890abcdef12345678';
const attachment = {storage:'private', fileId, originalName:'input.xlsx'};

async function fixture(secondMonth=2) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(sheet);
  ws.addRow(['Початкове число','Місяць','Контрольна формула']);
  ws.addRow([3.5,3,{formula:'A2*B2',result:10.5}]);
  ws.addRow([2,secondMonth]);
  ws.getCell('A2').numFmt = '0.00';
  wb.addWorksheet('Контроль').getCell('A1').value = 'مرحبا';
  return Buffer.from(await wb.xlsx.writeBuffer());
}

function snapshot(book) {
  const cells = new Map();
  for (const info of book.sheets) {
    const ws = engine.sheetData(book, info.name, {readShared:true});
    for (const row of ws.rows) {
      const xml = ws.xml.slice(row.start,row.end);
      for (const cell of engine.cells(book,xml,row.r,ws.shared).values()) {
        cells.set(info.name+'!'+cell.ref, xml.slice(cell.start,cell.end));
      }
    }
  }
  return cells;
}

function request(book, message) {
  const source = chooseSource(message,[attachment],[]);
  assert.equal(source?.sourceFileId,fileId);
  assert.equal(source.requestedFilename,filename);
  return {message, xlsxEditPlan:{...source,sourceChecksum:book.checksum}};
}

function inspect(book, turn, rectangle, blanks=[]) {
  const inspection = engine.inspect(book,{sheet,range:rectangle,where:null,offset:0,requestedBlanks:blanks});
  return {...inspection.selection,fileId,...explicit.noteBlankState(explicit.intent(turn),inspection)};
}

async function write(book, turn, selection, operations) {
  const args = policy.parse('edit_xlsx',JSON.stringify({
    fileId,sourceChecksum:book.checksum,filename,selectionId:selection.id,expectedRows:selection.matchingRows,operations,
  }));
  explicit.bind(turn,explicit.intent(turn),args,selection);
  const chunks = [...engine.chunks(book,args,selection)].map(c=>({...c,hash:engine.hash(c.xml)}));
  return engine.assemble(book,args,selection,chunks);
}

for (const [language,message] of Object.entries(requests)) {
  test('date edit from '+language+' reaches the same eight formulas and preserves original cells', async () => {
    const bytes = await fixture(), book = engine.load(bytes), before = snapshot(book);
    const turn = request(book,message), plan = explicit.intent(turn);
    assert.equal(plan?.sheet,sheet);
    assert.equal(plan.target,'O2:R3');
    assert.equal(explicit.nextTool(turn),'inspect_xlsx');
    const selection = inspect(book,turn,plan.target);
    const ready = {...turn,computeState:{xlsxSelections:{[selection.id]:selection}}};
    assert.equal(explicit.nextTool(ready),'edit_xlsx');
    const {buffer,report} = await write(book,ready,selection,plan.operations);
    assert.deepEqual([report.formulaTargets,report.verifiedFormulas,report.changed],[8,8,8]);

    const reopened = engine.load(buffer);
    const after = snapshot(reopened);
    for (const [address,xml] of before) assert.equal(after.get(address),xml,address);
    assert.deepEqual([...after.keys()].filter(k=>!before.has(k)).sort(),
      Object.keys(expected).map(address=>sheet+'!'+address).sort());
    const copy = new ExcelJS.Workbook();
    await copy.xlsx.load(buffer);
    for (const [address,[formula,result]] of Object.entries(expected)) {
      assert.deepEqual(copy.getWorksheet(sheet).getCell(address).value,{formula,result},address);
    }
    assert.equal(engine.hash(bytes),book.checksum);
  });
}

test('the exact multiline live date request writes all eight formulas and preserves the remaining workbook', async () => {
  const bytes = await fixture(), book = engine.load(bytes), before = snapshot(book);
  const turn = request(book,explicitMultiline), plan = explicit.intent(turn);
  assert.equal(explicit.guardReason(turn),null);
  assert.equal(plan?.target,'O2:R3');assert.equal(plan?.sheet,sheet);
  assert.deepEqual(plan.operations,Object.entries(expected).map(([range,[formula]])=>({type:'set_formula',range,formula:'='+formula})));
  assert.equal(require('../../src/services/documentJobs/responseLanguage').replyLanguage(explicitMultiline),'en');
  const selection = inspect(book,turn,plan.target);
  const {buffer,report} = await write(book,turn,selection,plan.operations);
  assert.deepEqual([report.formulaTargets,report.verifiedFormulas,report.changed],[8,8,8]);
  const after = snapshot(engine.load(buffer));
  for (const [address,xml] of before) assert.equal(after.get(address),xml,address);
  assert.deepEqual([...after.keys()].filter(k=>!before.has(k)).sort(),Object.keys(expected).map(address=>sheet+'!'+address).sort());
  const copy = new ExcelJS.Workbook();await copy.xlsx.load(buffer);
  for(const [address,[formula,result]] of Object.entries(expected))assert.deepEqual(copy.getWorksheet(sheet).getCell(address).value,{formula,result},address);
  assert.equal(engine.hash(bytes),book.checksum);
});

const protectedEdits = {
  uk:'У B2 запиши =A2. B3 залиш без змін',
  en:'In B2 enter =A2. Leave B3 unchanged',
  pl:'W B2 wpisz =A2. Pozostaw komórkę B3 bez zmian',
  de:'Trage in B2 =A2 ein. Lasse die Zelle B3 unverändert',
  ar:'اكتب في B2 الصيغة =A2. اترك الخلية B3 دون تغيير',
  mixed:'In B2 enter =A2. B3 залиш без змін',
};

for (const [language, edit] of Object.entries(protectedEdits)) {
  test('an existing B3 stays protected in '+language, async () => {
    const dateRequest = requests[language].split('. ');
    const message = [dateRequest[0].replace('O2:R3','B2:B3'),edit,dateRequest.at(-1)].join('. ');
    const book = engine.load(await fixture());
    const turn = request(book,message), plan = explicit.intent(turn);
    assert.equal(plan?.target,'B2:B3');
    const selection = inspect(book,turn,plan.target);
    await assert.rejects(write(book,turn,selection,[{type:'set_formula',range:'B2:B3',formula:'=A2'}]),/XLSX_INVALID_RANGE/);
    const {buffer} = await write(book,turn,selection,plan.operations);
    const before = snapshot(book), after = snapshot(engine.load(buffer));
    assert.equal(after.get(sheet+'!B3'),before.get(sheet+'!B3'));
    assert.notEqual(after.get(sheet+'!B2'),before.get(sheet+'!B2'));
  });
}

test('bind rejects a provider proposal that writes a protected blank B3', async () => {
  const book = engine.load(await fixture(null));
  const message = 'У прикріпленій книзі на аркуші «Копія листопада» зміни клітинки B2:B3. '+
    'У B2 запиши =A2, B3 залиш порожньою. Поверни файл під назвою '+filename+'.';
  const turn = request(book,message), plan = explicit.intent(turn);
  assert.deepEqual(plan.blanks,['B3']);
  const selection = inspect(book,turn,plan.target,plan.blanks);
  assert.equal(selection.requestedBlanksVerified,true);
  await assert.rejects(write(book,turn,selection,[{type:'set_formula',range:'B2:B3',formula:'=A2'}]),/XLSX_INVALID_RANGE/);
  const {buffer,report} = await write(book,turn,selection,plan.operations);
  const values = engine.inspect(engine.load(buffer),{sheet,range:'B2:B3',where:null,offset:0});
  assert.deepEqual(values.items.map(row=>row.cells.map(cell=>cell.value)),[[3.5],[]]);
  assert.equal(report.formulaTargets,1);
  const occupied = engine.load(await fixture());
  assert.throws(()=>inspect(occupied,request(occupied,message),plan.target,plan.blanks),/XLSX_BLANK_NOT_CONFIRMED/);
});

for (const [name,literal] of [
  ['plain','=SUMME(A2; 1,5)'], ['quoted','"=SUMME(A2; 1,5)"'], ['typographic','“=SUMME(A2; 1,5)”'],
]) {
  test('a '+name+' localized decimal cannot become a third SUM argument', async () => {
    const bytes = await fixture(), book = engine.load(bytes);
    const message = 'In the attached workbook, on the sheet “Копія листопада”, change cells B2:B2. '+
      'In B2 enter '+literal+'. Return the file named '+filename+'.';
    const turn = request(book,message), selection = inspect(book,turn,'B2:B2');
    // Deliberately propose two integer literals in place of the single decimal 1.5.
    let result;
    try {
      result = await write(book,turn,selection,[{type:'set_formula',range:'B2',formula:'=SUM(A2,1,5)'}]);
    } catch (error) {
      assert.match(error.message,/XLSX_FORMULA_LOCALE_UNSUPPORTED/);
    }
    if (result) {
      const {items} = engine.inspect(engine.load(result.buffer),{sheet,range:'B2',where:null,offset:0});
      assert.equal(items[0].cells[0].value,5);
    }
    assert.equal(engine.hash(bytes),book.checksum);
  });
}

test('a decimal literal in canonical Excel syntax is written as one value', async () => {
  const book = engine.load(await fixture());
  const message = 'In the attached workbook, on the sheet “Копія листопада”, change cells B2:B2. '+
    'In B2 enter =SUM(A2,1.5). Return the file named '+filename+'.';
  const turn = request(book,message), plan = explicit.intent(turn);
  assert.equal(plan?.operations[0].formula,'=SUM(A2,1.5)');
  const selection = inspect(book,turn,plan.target);
  const {buffer} = await write(book,turn,selection,plan.operations);
  const copy = new ExcelJS.Workbook();
  await copy.xlsx.load(buffer);
  assert.deepEqual(copy.getWorksheet(sheet).getCell('B2').value,{formula:'SUM(A2,1.5)',result:5});
});
