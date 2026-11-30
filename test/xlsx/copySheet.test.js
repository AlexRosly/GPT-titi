const test = require('node:test');
const assert = require('node:assert/strict');
const Excel = require('exceljs');
const engine = require('../../src/services/xlsx/engine');
const copy = require('../../src/services/xlsx/copySheet');
const policy = require('../../src/services/xlsx/policy');
const {chooseSource,matchesStructure} = require('../../src/services/xlsx/sourceCopy');
const {main,docRel,rel,metadata,children,attr} = require('../../src/services/xlsx/structureXml');
const {creationManifest} = require('./fixtures');

const fileId = '1234567890abcdef12345678';
const defaultTitle = 'Копія листопада';
let source;

test.before(async () => {
  const output = await require('../../src/services/files/artifacts').renderOutput({filename:'budget.xlsx'},JSON.stringify(creationManifest()));
  source = engine.load(output.buffer);
});
function prepare(book,fromSheet='Дані',sheetName=defaultTitle) {
  const selection = {fileId,sourceChecksum:book.checksum};
  const args = {...selection,fromSheet,sheetName};
  const chunks = Array.from(copy.chunks(book,args,selection),record=>({...record,hash:engine.hash(record.xml)}));
  return {args,selection,chunks};
}
async function run(book,fromSheet,sheetName) {
  const {args,selection,chunks} = prepare(book,fromSheet,sheetName);
  return copy.assemble(book,args,selection,chunks);
}
async function modified(fn) {
  const parts = new Map(source.parts);
  function edit(part,before,after) {
    const xml = engine.xmlOf(parts,part);
    assert.ok(xml.includes(before),before);
    parts.set(part,Buffer.from(xml.replace(before,()=>after)));
  }
  fn(edit,parts);
  return (await engine.writeVerified(parts)).verified;
}
async function readExcel(buffer) {
  const wb = new Excel.Workbook();
  await wb.xlsx.load(buffer);
  return wb;
}

test('copy appends a new tab and keeps original sheets, formulas, values and styles',async () => {
  const {buffer,report} = await run(source,'дАНІ');
  const book = engine.load(buffer);
  const changedMetadata = new Set(['xl/workbook.xml','xl/_rels/workbook.xml.rels','[Content_Types].xml','docProps/app.xml','xl/sharedStrings.xml']);
  for (const [name,bytes] of source.parts) if (!changedMetadata.has(name)) assert.deepEqual(book.parts.get(name),bytes,name);
  assert.deepEqual(book.parts.get(book.sheets.at(-1).path),source.parts.get(source.sheets[0].path));
  const strings = metadata(engine.xmlOf(book.parts,'xl/sharedStrings.xml'),main,'sst');
  assert.equal(attr(strings,'count'),'15');
  assert.equal(attr(strings,'uniqueCount'),String(book.strings.length));
  const wb = await readExcel(buffer);
  assert.deepEqual(wb.worksheets.map(s=>s.name),['Дані','Підсумок',defaultTitle]);
  for (const s of [wb.getWorksheet('Дані'),wb.getWorksheet(defaultTitle)]) {
    assert.equal(s.getCell('B2').value,2);
    assert.equal(s.getCell('B3').value,3);
    assert.deepEqual(s.getCell('D2').value,{formula:'ROUND(B2*C2,2)',result:20.5});
    assert.deepEqual(s.getCell('D3').value,{formula:'ROUND(B3*C3,2)',result:13.5});
    assert.equal(s.getCell('D2').numFmt,'0.00');
  }
  assert.deepEqual(wb.getWorksheet('Підсумок').getCell('B2').value,{formula:"SUM('Дані'!D2:D3)",result:34});
  assert.ok(matchesStructure({operation:'copy_sheet',fromSheet:'дАНІ',sheetName:defaultTitle},report));
  assert.equal(report.sourceSheet,'Дані');
});

test('only cloned formulas, hyperlinks, conditional rules and sheet-local names bind to the copy',async () => {
  const originalFormula = "ROUND('Дані'!B2*C2,2)+0*'Підсумок'!B2+N(&quot;Дані!A1&quot;)";
  const book = await modified(edit=>{
    edit('xl/worksheets/sheet1.xml','ROUND(B2*C2,2)',originalFormula);
    edit('xl/worksheets/sheet1.xml','</worksheet>','<conditionalFormatting sqref="B2"><cfRule type="expression" priority="1"><formula>Дані!B2&gt;0</formula></cfRule></conditionalFormatting><hyperlinks><hyperlink ref="A2" location="Дані!A1"/></hyperlinks></worksheet>');
    edit('xl/workbook.xml','</sheets>',"</sheets><definedNames><definedName name=\"AllDates\">'Дані'!$A$2</definedName><definedName name=\"_xlnm.Print_Area\" localSheetId=\"0\">'Дані'!$A$1:$D$3</definedName></definedNames>");
  });
  const title = "Копія О'Браєна", escaped = "'Копія О''Браєна'!";
  const {buffer} = await run(book,'Дані',title);
  const out = engine.load(buffer);
  const cloneXml = engine.xmlOf(out.parts,out.sheets.at(-1).path);
  assert.ok(cloneXml.includes('<formula>'+escaped+'B2&gt;0</formula>'));
  assert.ok(cloneXml.includes('location="'+escaped+'A1"'));
  const wb = await readExcel(buffer);
  assert.deepEqual(wb.getWorksheet(title).getCell('D2').value,{formula:'ROUND('+escaped+'B2*C2,2)+0*\'Підсумок\'!B2+N("Дані!A1")',result:20.5});
  const workbook = metadata(engine.xmlOf(out.parts,'xl/workbook.xml'),main,'workbook');
  const names = children(children(workbook,main,'definedNames')[0],main,'definedName');
  assert.deepEqual(names.map(n=>[attr(n,'name'),attr(n,'localSheetId'),n.text]),[
    ['AllDates',undefined,"'Дані'!$A$2"],['_xlnm.Print_Area','0',"'Дані'!$A$1:$D$3"],['_xlnm.Print_Area','2',escaped+'$A$1:$D$3']]);
  for (const s of book.sheets) assert.deepEqual(out.parts.get(s.path),book.parts.get(s.path));
});

test('tab state, workbook title groups and calculation chain are maintained independently', async () => {
  const book = await modified((edit,parts)=>{
    edit('xl/workbook.xml','name="Дані" state="visible"','name="Дані" state="veryHidden"');
    edit('xl/worksheets/sheet1.xml','<sheetView workbookViewId="0">','<sheetView workbookViewId="0" tabSelected="1">');
    edit('docProps/app.xml','size="2" baseType="variant"','size="4" baseType="variant"');
    edit('docProps/app.xml','</vt:vector></HeadingPairs>','<vt:variant><vt:lpstr>Named ranges</vt:lpstr></vt:variant><vt:variant><vt:i4>1</vt:i4></vt:variant></vt:vector></HeadingPairs>');
    edit('docProps/app.xml','size="2" baseType="lpstr"','size="3" baseType="lpstr"');
    edit('docProps/app.xml','</vt:vector></TitlesOfParts>',"<vt:lpstr>'Дані'!Print_Area</vt:lpstr></vt:vector></TitlesOfParts>");
    const ct = 'application/vnd.openxmlformats-officedocument.spreadsheetml.calcChain+xml';
    parts.set('xl/calcChain.xml',Buffer.from('<calcChain xmlns="'+main+'"><c r="D2" i="1"/></calcChain>'));
    edit('xl/_rels/workbook.xml.rels','</Relationships>','<Relationship Id="rCalc" Type="'+docRel+'/calcChain" Target="calcChain.xml"/></Relationships>');
    edit('[Content_Types].xml','</Types>','<Override PartName="/xl/calcChain.xml" ContentType="'+ct+'"/></Types>');
  });
  const {buffer} = await run(book);
  const out = engine.load(buffer), xml = engine.xmlOf(out.parts,'xl/workbook.xml');
  assert.match(xml,/name="Копія листопада" sheetId="[^"]+" state="veryHidden"/);
  assert.match(engine.xmlOf(out.parts,out.sheets.at(-1).path),/tabSelected="0"/);
  assert.match(xml,/fullCalcOnLoad="1"/);
  assert.equal(out.parts.has('xl/calcChain.xml'),false);
  for (const p of ['xl/_rels/workbook.xml.rels','[Content_Types].xml']) assert.doesNotMatch(engine.xmlOf(out.parts,p),/calcChain/);
  const app = engine.xmlOf(out.parts,'docProps/app.xml');
  assert.match(app,/size="5" baseType="lpstr"/);
  assert.ok(app.includes("'Копія листопада'!Print_Area"));
});

test('ordinary Excel tables in the clone are independent and structured formulas rebind only there', async () => {
  const wb = new Excel.Workbook();
  const sheet = wb.addWorksheet('Дані'), other = wb.addWorksheet('Підсумок');
  function add(s,name) { s.addTable({name,ref:'A1',columns:[{name:'Amount'}],rows:[[10],[20]]}); }
  add(sheet,'Sales'); add(other,'Sales_2');
  for (const s of [sheet,other]) s.getCell('B2').value={formula:'SUM(Sales[Amount])+N("Sales")',result:30};
  sheet.getCell('B2').font={bold:true,color:{argb:'FF123456'}};
  sheet.mergeCells('C3:D3'); sheet.getCell('C3').value='Merged';
  sheet.views=[{state:'frozen',ySplit:1}];
  sheet.pageSetup.orientation='landscape';
  const input=engine.load(Buffer.from(await wb.xlsx.writeBuffer()));
  const {buffer,report}=await run(input), out=engine.load(buffer);
  const loaded=await readExcel(buffer), cloned=loaded.getWorksheet(defaultTitle);
  assert.equal(report.copiedTables,1);
  for (const [p,b] of input.parts) if (p.includes('/tables/') || p.includes('worksheets/')) assert.deepEqual(out.parts.get(p),b,p);
  const tablePaths=[...out.parts.keys()].filter(p=>/^xl\/tables\/[^/]+\.xml$/.test(p));
  const tables=tablePaths.map(p=>metadata(engine.xmlOf(out.parts,p),main,'table'));
  assert.deepEqual(tables.map(t=>attr(t,'displayName')).sort(),['Sales','Sales_2','Sales_3']);
  assert.equal(new Set(tables.map(t=>attr(t,'id'))).size,3);
  assert.equal(cloned.getTable('Sales_3').table.displayName,'Sales_3');
  assert.deepEqual(cloned.getCell('B2').value,{formula:'SUM(Sales_3[Amount])+N("Sales")',result:30});
  assert.deepEqual(loaded.getWorksheet('Підсумок').getCell('B2').value,other.getCell('B2').value);
  assert.deepEqual(cloned.getCell('B2').font,loaded.getWorksheet('Дані').getCell('B2').font);
  assert.equal(cloned.getCell('D3').master.address,'C3');
  assert.equal(cloned.views[0].ySplit,1);
  assert.equal(cloned.pageSetup.orientation,'landscape');
});

test('rejects collisions, protected books, unsupported target objects and dependencies without publishing a copy', async () => {
  for (const [from,to,reason] of [['Архів','Копія','XLSX_SHEET_NOT_FOUND'],['Дані','підсумок','XLSX_SHEET_EXISTS'],['Дані','A/B','XLSX_COPY_NAMES_REQUIRED']]) {
    await assert.rejects(run(source,from,to),{fileError:reason});
  }
  const locked=await modified(edit=>edit('xl/workbook.xml','<sheets>','<workbookProtection lockStructure="true"/><sheets>'));
  await assert.rejects(run(locked),{fileError:'XLSX_WORKBOOK_PROTECTED'});
  const drawing=await modified((edit,parts)=>{
    parts.set('xl/worksheets/_rels/sheet1.xml.rels',Buffer.from('<Relationships xmlns="'+rel+'"><Relationship Id="rD" Type="'+docRel+'/drawing" Target="../drawings/drawing1.xml"/></Relationships>'));
  });
  await assert.rejects(run(drawing),{fileError:'XLSX_COPY_RELATED'});
  assert.ok((await run(drawing,'Підсумок','Архів')).report.copyVerified);
  for (const [formula,reason] of [['SHEETS()','XLSX_STRUCTURE_DEPENDENCY'],["SUM('Дані:Підсумок'!A1)",'XLSX_COPY_DEPENDENCY'],
    ["SUM('Копія листопада:Підсумок'!A1)",'XLSX_STRUCTURE_DEPENDENCY']]) {
    const changed=await modified(edit=>edit('xl/worksheets/sheet1.xml','ROUND(B2*C2,2)',formula));
    await assert.rejects(run(changed),{fileError:reason});
  }
});

test('checks persisted source, checkpoint and report before publishing the duplicate',async () => {
  const {args,selection,chunks} = prepare(source);
  assert.deepEqual([...copy.chunks(source,args,selection,1)],[]);
  assert.throws(()=>[...copy.chunks(source,args,selection,2)],{fileError:'DOCUMENT_CHECKPOINT_INVALID'});
  await assert.rejects(copy.assemble(source,args,{...selection,fileId:'wrong'},chunks),{fileError:'XLSX_SOURCE_CHANGED'});
  await assert.rejects(copy.assemble(source,{...args,fromSheet:'Підсумок'},selection,chunks),{fileError:'DOCUMENT_CHECKPOINT_INVALID'});
  await assert.rejects(copy.assemble(source,args,selection,[{...chunks[0],hash:'wrong'}]),{fileError:'DOCUMENT_CHECKPOINT_INVALID'});
  const {report} = await copy.assemble(source,args,selection,chunks);
  const plan={operation:'copy_sheet',fromSheet:'Дані',sheetName:defaultTitle};
  for (const extra of [{operation:'rename_sheet'},{fromSheet:'Підсумок'},{sheetName:'Звіт'},{copiedSheets:0},{copyVerified:false},{originalSheetsByteIdentical:false}]) {
    assert.equal(matchesStructure(plan,{...report,...extra}),false);
  }
});

test('binds both titles to a single source and recognizes only a requested same-workbook copy at the end', () => {
  const invoice={fileId,storage:'private',originalName:'budget.xlsx'};
  const call=s=>chooseSource(s,[invoice],[]);
  const expected={sourceFileId:fileId,operation:'copy_sheet',fromSheet:'Витрати листопада',sheetName:defaultTitle};
  assert.deepEqual(call('У прикріпленій книзі скопіюй аркуш «Витрати листопада» під назвою «Копія листопада» у кінець книги й поверни оновлену копію.'),expected);
  assert.deepEqual(call('In budget.xlsx duplicate the sheet "Витрати листопада" as "Копія листопада" at the end of the workbook and return the copy.'),expected);
  assert.deepEqual(call('Скопируй лист «Витрати листопада» под названием «Копія листопада».'),expected);
  assert.deepEqual(call('Skopiuj arkusz «Витрати листопада» jako «Копія листопада».'),expected);
  assert.equal(call('Copy sheet "Old.xlsx" as "New.xlsx".').sourceFileId,fileId);
  for (const prompt of ['Do not copy sheet Old as New.','How can I copy sheet Old as New?']) assert.equal(call(prompt),null);
  for (const prompt of ['Copy sheet Old as New before First.','Copy sheet Old as New and set A2 to 3.','In a different workbook copy sheet Old as New.',
    'В іншій книзі скопіюй аркуш Old як New.','Copy sheet Old as New to budget.xlsx.']) {
    assert.equal(call(prompt).error,'XLSX_COPY_SCOPE',prompt);
  }
  assert.equal(call('Скопіюй аркуш «Дані».').error,'XLSX_COPY_NAMES_REQUIRED');
  assert.equal(chooseSource('Copy sheet Old as New.',[],[]).error,'XLSX_SOURCE_REQUIRED');
  assert.deepEqual(policy.toolsForTurn({xlsxEditPlan:expected}).map(t=>t.function.name),['inspect_xlsx','copy_xlsx_sheet']);
  assert.throws(()=>policy.parse('copy_xlsx_sheet',JSON.stringify({...expected,fileId})),{fileError:'XLSX_INVALID_ACTION'});
});
