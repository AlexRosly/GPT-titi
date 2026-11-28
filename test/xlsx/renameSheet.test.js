const test = require('node:test');
const assert = require('node:assert/strict');
const Excel = require('exceljs');
const engine = require('../../src/services/xlsx/engine');
const rename = require('../../src/services/xlsx/renameSheet');
const {rewriter} = require('../../src/services/xlsx/renameReferences');
const {chooseSource,matchesStructure} = require('../../src/services/xlsx/sourceCopy');
const policy = require('../../src/services/xlsx/policy');
const {creationManifest} = require('./fixtures');
const fileId='1234567890abcdef12345678', name='Витрати листопада';
const invoice={fileId,originalName:'budget.xlsx',storage:'private'};
let source;
test.before(async()=>{
  const {buffer}=await require('../../src/services/files/artifacts').renderOutput({filename:'budget.xlsx'},JSON.stringify(creationManifest()));
  source=engine.load(buffer);
});
function prepared(book,fromSheet='Дані',sheetName=name) {
  const args={fromSheet,sheetName,fileId,sourceChecksum:book.checksum};
  const selection={fileId,sourceChecksum:book.checksum};
  const records=Array.from(rename.chunks(book,args,selection),chunk=>({...chunk,hash:engine.hash(chunk.xml)}));
  return {args,selection,records};
}
async function run(book,fromSheet,sheetName) {
  const {args,selection,records}=prepared(book,fromSheet,sheetName);
  return rename.assemble(book,args,selection,records);
}
async function modified(fn) {
  const parts=new Map(source.parts);
  function edit(part,old,next) {
    const xml=parts.get(part).toString(); assert.ok(xml.includes(old),old);
    parts.set(part,Buffer.from(xml.replace(old,()=>next)));
  }
  fn(edit,parts);
  return (await engine.writeVerified(parts)).verified;
}
test('renames the original worksheet, keeps every cache and edits only the affected package parts',async()=>{
  const out=await run(source,'дАнІ',name), verified=engine.load(out.buffer);
  const allowed=new Set(['xl/workbook.xml','docProps/app.xml','xl/worksheets/sheet2.xml']);
  for (const [path,bytes] of source.parts) if (!allowed.has(path)) assert.deepEqual(verified.parts.get(path),bytes,path);
  assert.equal(verified.parts.size,source.parts.size);
  assert.deepEqual(verified.sheets.map(s=>s.path),source.sheets.map(s=>s.path));
  const old=source.parts.get('xl/worksheets/sheet2.xml').toString();
  assert.equal(verified.parts.get('xl/worksheets/sheet2.xml').toString(),old.replace("&apos;Дані&apos;!", "'Витрати листопада'!"));
  const wb=new Excel.Workbook(); await wb.xlsx.load(out.buffer);
  assert.deepEqual(wb.worksheets.map(s=>s.name),[name,'Підсумок']);
  assert.deepEqual(wb.getWorksheet(name).getCell('D2').value,{formula:'ROUND(B2*C2,2)',result:20.5});
  assert.deepEqual(wb.getWorksheet('Підсумок').getCell('B2').value,{formula:"SUM('Витрати листопада'!D2:D3)",result:34});
  assert.equal(wb.getWorksheet('Підсумок').getCell('B2').numFmt,'0.00');
  assert.equal(out.report.updatedCellFormulas,1);
  assert.equal(out.report.previousName,'Дані');
  assert.ok(matchesStructure({operation:'rename_sheet',fromSheet:'дАнІ',sheetName:name},out.report));
});
test('rewrites exact local qualifiers, sheet ranges, mixed references and embedded apostrophes',()=>{
  const rewrite=rewriter('Дані',"Звіт О'Браєна",['Дані','Підсумок','Архів','Дані2']);
  const ref="'Звіт О''Браєна'!";
  assert.equal(rewrite("SUM(дАні!$D$2:$D3,'Дані'!A1,Дані2!B2)"),'SUM('+ref+'$D$2:$D3,'+ref+'A1,Дані2!B2)');
  assert.equal(rewrite("SUM('Дані:Архів'!A1)"),"SUM('Звіт О''Браєна:Архів'!A1)");
  assert.equal(rewrite("SUM(Архів:Дані!A1)"),"SUM('Архів:Звіт О''Браєна'!A1)");
  assert.equal(rewrite('SUM(Дані!A1:Дані!B2)'),'SUM('+ref+'A1:'+ref+'B2)');
  const literal='"Текст ""Дані!A1"" і INDIRECT("';
  assert.equal(rewrite('IF(A1='+literal+',Дані!B1,0)'),'IF(A1='+literal+','+ref+'B1,0)');
  assert.equal(rewrite('SUM(Table1[[#Data],[Дані!A1]])'),'SUM(Table1[[#Data],[Дані!A1]])');
  assert.equal(rewrite("SUM([1]Дані!A1,'[Else.xlsx]Дані'!B2)"),"SUM([1]Дані!A1,'[Else.xlsx]Дані'!B2)");
  assert.equal(rewriter("O'Brien",'Now',["O'Brien"])("'O''Brien'!A1"),"'Now'!A1");
  assert.equal(rewriter('REF','New',['REF'])('#REF!'),'#REF!');
  assert.equal(rewrite('SHEET()+CELL("row",Дані!A2)+INDIRECT("A1")'),'SHEET()+CELL("row",'+ref+'A2)+INDIRECT("A1")');
  assert.throws(()=>rewrite('SHEET("Дані")'),{fileError:'XLSX_RENAME_DEPENDENCY'});
});
test('defined names, worksheet hyperlinks, conditional formats, table and chart formulas follow the sheet',async()=>{
  const srcName="'Дані'!";
  const book=await modified((edit,parts)=>{
    edit('xl/workbook.xml','</sheets>','</sheets><definedNames><definedName name="_xlnm.Print_Area" localSheetId="0">'+srcName+'$A$1:$D$3</definedName></definedNames>');
    edit('xl/worksheets/sheet2.xml','</worksheet>','<conditionalFormatting sqref="A1"><cfRule type="expression" priority="1"><formula>'+srcName+'$B$2&gt;0</formula></cfRule></conditionalFormatting><hyperlinks><hyperlink ref="B2" location="&apos;Дані&apos;!A1"/></hyperlinks></worksheet>');
    parts.set('xl/drawings/_rels/drawing1.xml.rels',Buffer.from('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="#&apos;Дані&apos;!B1"/></Relationships>'));
    parts.set('xl/tables/table1.xml',Buffer.from('<table xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><tableColumns><tableColumn id="1" name="Value"><calculatedColumnFormula>'+srcName+'$B$1</calculatedColumnFormula></tableColumn></tableColumns></table>'));
    parts.set('xl/charts/chart1.xml',Buffer.from('<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:numRef><c:f>'+srcName+'$D$2:$D$3</c:f><c:numCache><c:pt idx="0"><c:v>20.5</c:v></c:pt></c:numCache></c:numRef></c:chartSpace>'));
  });
  const target='Витрати & офіс', encoded="'Витрати &amp; офіс'!";
  const out=await run(book,'Дані',target), parts=engine.load(out.buffer).parts;
  for (const p of ['xl/workbook.xml','xl/worksheets/sheet2.xml','xl/tables/table1.xml','xl/charts/chart1.xml','xl/drawings/_rels/drawing1.xml.rels']) {
    assert.ok(parts.get(p).toString().includes(encoded),p);
    assert.ok(!parts.get(p).toString().includes(srcName),p);
  }
  assert.match(parts.get('xl/charts/chart1.xml').toString(),/<c:v>20.5<\/c:v>/);
  assert.equal(out.report.updatedCellFormulas,1);
  assert.equal(out.report.updatedOtherReferences,6);
});
test('preserves case-only renames, scoped titles, localized title groups, order and sheet visibility',async()=>{
  const book=await modified(edit=>{
    edit('xl/workbook.xml','name="Дані" state="visible"',"name='Дані' state=\"hidden\"");
    edit('docProps/app.xml','size="2" baseType="variant"','size="4" baseType="variant"');
    edit('docProps/app.xml','Worksheets','Аркуші');
    edit('docProps/app.xml','</vt:vector></HeadingPairs>','<vt:variant><vt:lpstr>Імена</vt:lpstr></vt:variant><vt:variant><vt:i4>1</vt:i4></vt:variant></vt:vector></HeadingPairs>');
    edit('docProps/app.xml','size="2" baseType="lpstr"','size="3" baseType="lpstr"');
    edit('docProps/app.xml','</vt:vector></TitlesOfParts>',"<vt:lpstr>'Дані'!Print_Area</vt:lpstr></vt:vector></TitlesOfParts>");
  });
  const out=await run(book,'Дані','ДАНІ'), v=engine.load(out.buffer);
  assert.equal(v.sheets[0].name,'ДАНІ');
  assert.match(v.parts.get('xl/workbook.xml').toString(),/name="ДАНІ" state="hidden"/);
  const app=v.parts.get('docProps/app.xml').toString();
  assert.match(app,/<vt:lpstr>ДАНІ<\/vt:lpstr>/);
  assert.match(app,/'ДАНІ'!Print_Area/);
  assert.match(app,/size="3" baseType="lpstr"/);
});
test('duplicate, missing, identical and invalid titles and unsupported dependencies produce no copy',async()=>{
  for (const [old,title,code] of [['Дані','ПІДСУМОК','XLSX_SHEET_EXISTS'],['Архів',name,'XLSX_SHEET_NOT_FOUND'],
    ['Дані','Дані','XLSX_RENAME_UNCHANGED'],['Дані','A/B','XLSX_RENAME_NAMES_REQUIRED']]) {
    await assert.rejects(run(source,old,title),{fileError:code});
  }
  const locked=await modified(edit=>edit('xl/workbook.xml','<sheets>','<workbookProtection lockStructure="true"/><sheets>'));
  await assert.rejects(run(locked,'Дані',name),{fileError:'XLSX_WORKBOOK_PROTECTED'});
  for (const formula of ['INDIRECT("Дані!B2")','_xlfn.FORMULATEXT(A1)','CELL("filename",A1)',"'Витрати листопада'!A1"]) {
    const book=await modified(edit=>edit('xl/worksheets/sheet1.xml','ROUND(B2*C2,2)',formula));
    await assert.rejects(run(book,'Дані',name),{fileError:'XLSX_RENAME_DEPENDENCY'});
  }
});
test('resume and publication verify the original, both titles, result type and committed checkpoint',async()=>{
  const {args,selection,records}=prepared(source);
  assert.deepEqual([...rename.chunks(source,args,selection,1)],[]);
  await assert.rejects(rename.assemble(source,args,{...selection,fileId:'other'},records),{fileError:'XLSX_SOURCE_CHANGED'});
  await assert.rejects(rename.assemble(source,{...args,sheetName:'Інший'},selection,records),{fileError:'DOCUMENT_CHECKPOINT_INVALID'});
  await assert.rejects(rename.assemble(source,args,selection,[{...records[0],hash:'bad'}]),{fileError:'DOCUMENT_CHECKPOINT_INVALID'});
  const {report}=await rename.assemble(source,args,selection,records);
  const plan={operation:'rename_sheet',fromSheet:'Дані',sheetName:name};
  for (const extra of [{operation:'append_sheet'},{fromSheet:'Архів'},{sheetName:'other'},{cellCachesPreserved:false},{renamedSheets:0}]) {
    assert.equal(matchesStructure(plan,{...report,...extra}),false);
  }
});
test('binds the two user titles to the exact source even when a title ends in .xlsx',()=>{
  const expected={operation:'rename_sheet',fromSheet:'Дані',sheetName:name,sourceFileId:fileId};
  const call=s=>chooseSource(s,[invoice],[]);
  assert.deepEqual(call('У файлі budget.xlsx перейменуй аркуш «Дані» на «Витрати листопада» й поверни оновлену копію.'),expected);
  assert.deepEqual(call('Rename the sheet "Дані" to "Витрати листопада" and update all references and return the copy.'),expected);
  assert.deepEqual(call("Zmień nazwę arkusza «Дані» na «Витрати листопада»."),expected);
  assert.deepEqual(call('Переименуй лист «Дані» в «Витрати листопада».'),expected);
  assert.equal(call('Rename sheet Дані to PDF.').sheetName,'PDF');
  assert.deepEqual(call('Додай аркуш «Rename sheet» та поверни копію.'),{operation:'append_sheet',sheetName:'Rename sheet',sourceFileId:fileId});
  assert.equal(call('Do not change the name of the sheet "Дані" to "Інше".'),null);
  assert.equal(call('Як мені перейменувати аркуш «Дані» на «Витрати»?'),null);
  assert.equal(call('Do not rename the worksheet "Дані" to "Витрати".'),null);
  assert.equal(call('У книзі перейменуй аркуш «Дані» на «План» і видали рядок.').error,'XLSX_RENAME_SCOPE');
  assert.equal(call('У книзі перейменуй аркуш «Дані».').error,'XLSX_RENAME_NAMES_REQUIRED');
  assert.equal(call('У книзі перейменуй аркуш «Дані» на «A/B».').error,'XLSX_RENAME_NAMES_REQUIRED');
  assert.equal(chooseSource('Rename sheet "Old.xlsx" to "New.xlsx".',[invoice],[]).sourceFileId,fileId);
  assert.equal(chooseSource('Rename sheet Old to New.',[],[]).error,'XLSX_SOURCE_REQUIRED');
  assert.deepEqual(policy.toolsForTurn({xlsxEditPlan:expected}).map(t=>t.function.name),['inspect_xlsx','rename_xlsx_sheet']);
  assert.throws(()=>policy.parse('rename_xlsx_sheet',JSON.stringify({...expected,fileId})),{fileError:'XLSX_INVALID_ACTION'});
});
