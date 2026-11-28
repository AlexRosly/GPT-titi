const test = require('node:test');
const assert = require('node:assert/strict');
const JSZip = require('jszip');
const Excel = require('exceljs');
const engine = require('../../src/services/xlsx/engine');
const append = require('../../src/services/xlsx/appendSheet');
const {chooseSource,publication} = require('../../src/services/xlsx/sourceCopy');
const policy = require('../../src/services/xlsx/policy');
const {creationManifest} = require('./fixtures');
const filename='koshtorys_updated.xlsx', fileId='1234567890abcdef12345678';
const history=[{attachments:[{fileId,originalName:filename,storage:'private'}]}];
let source;
test.before(async()=>{
  const {buffer}=await require('../../src/services/files/artifacts').renderOutput({filename},JSON.stringify(creationManifest()));
  source=engine.load(buffer);
});
function plan(book, sheetName) {
  const args={fileId,sourceChecksum:book.checksum,sheetName};
  const selection={fileId,sourceChecksum:book.checksum};
  const records=Array.from(append.chunks(book,args,selection),chunk=>({...chunk,hash:engine.hash(chunk.xml)}));
  return {args,selection,records};
}
async function add(book,name='Контроль') {
  const {args,selection,records}=plan(book,name);
  return append.assemble(book,args,selection,records);
}
async function modified(fn) {
  const zip=new JSZip();
  const parts=new Map(source.parts);fn(parts);
  for(const [name,bytes] of parts) zip.file(name,bytes,{createFolders:false});
  return engine.load(await zip.generateAsync({type:'nodebuffer',compression:'DEFLATE'}));
}
function editPart(parts,path,from,to) {
  const xml=parts.get(path).toString();assert.ok(xml.includes(from),from);parts.set(path,Buffer.from(xml.replace(from,to)));
}

test('adds exactly one empty visible tab; original sheet and ancillary XML stay identical',async()=>{
  const name='План & Звіт', out=await add(source,name), verified=engine.load(out.buffer);
  assert.equal(out.report.originalSheetsByteIdentical,true);
  assert.equal(out.report.addedSheets,1);
  assert.equal(out.report.resultChecksum,verified.checksum);
  const mutable=new Set(['xl/workbook.xml','xl/_rels/workbook.xml.rels','[Content_Types].xml','docProps/app.xml']);
  for(const [part,bytes] of source.parts) if(!mutable.has(part)) assert.deepEqual(verified.parts.get(part),bytes,part);
  assert.equal(verified.parts.size,source.parts.size+1);
  const wb=new Excel.Workbook();await wb.xlsx.load(out.buffer);
  assert.deepEqual(wb.worksheets.map(s=>s.name),['Дані','Підсумок',name]);
  assert.equal(wb.getWorksheet(name).actualRowCount,0);
  assert.equal(wb.getWorksheet(name).state,'visible');
  assert.deepEqual(wb.getWorksheet('Підсумок').getCell('B2').value,{formula:"SUM('Дані'!D2:D3)",result:34});
  assert.match(verified.parts.get('docProps/app.xml').toString(),/План &amp; Звіт/);
});

test('chooses free relationship, part and worksheet identifiers and preserves position of other title groups',async()=>{
  const book=await modified(parts=>{
    editPart(parts,'xl/workbook.xml','sheetId="2"','sheetId="17"');
    editPart(parts,'xl/_rels/workbook.xml.rels','</Relationships>','<Relationship Id="rId6" Target="custom.xml" Type="urn:custom"/></Relationships>');
    parts.set('xl/custom.xml',Buffer.from('<test/>'));
    parts.set('xl/worksheets/sheet3.xml',Buffer.from('<orphan/>'));
    parts.set('xl/worksheets/_rels/sheet4.xml.rels',Buffer.from('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>'));
    editPart(parts,'docProps/app.xml','size="2" baseType="variant"','size="4" baseType="variant"');
    editPart(parts,'docProps/app.xml','</vt:vector></HeadingPairs>','<vt:variant><vt:lpstr>Named ranges</vt:lpstr></vt:variant><vt:variant><vt:i4>1</vt:i4></vt:variant></vt:vector></HeadingPairs>');
    editPart(parts,'docProps/app.xml','size="2" baseType="lpstr"','size="3" baseType="lpstr"');
    editPart(parts,'docProps/app.xml','</vt:vector></TitlesOfParts>','<vt:lpstr>Totals</vt:lpstr></vt:vector></TitlesOfParts>');
  });
  const out=engine.load((await add(book)).buffer);
  assert.equal(out.sheets.at(-1).path,'xl/worksheets/sheet5.xml');
  assert.match(out.parts.get('xl/_rels/workbook.xml.rels').toString(),/Id="rId7"/);
  assert.match(out.parts.get('docProps/app.xml').toString(),/Контроль<[^>]+><vt:lpstr>Totals</);
  assert.deepEqual(out.parts.get('xl/worksheets/sheet3.xml'),book.parts.get('xl/worksheets/sheet3.xml'));
});

test('supports an app properties part without a title inventory and an alternate sheet namespace prefix',async()=>{
  const book=await modified(parts=>{
    parts.set('docProps/app.xml',Buffer.from('<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>OpenPyXL</Application></Properties>'));
    editPart(parts,'xl/workbook.xml','<sheets>','<r:sheets xmlns:r="http://schemas.openxmlformats.org/spreadsheetml/2006/main">');
    let xml=parts.get('xl/workbook.xml').toString().replaceAll(' r:id=', ' xmlns:q="http://schemas.openxmlformats.org/officeDocument/2006/relationships" q:id=').replace('</sheets>','</r:sheets>');
    parts.set('xl/workbook.xml',Buffer.from(xml));
  });
  const out=engine.load((await add(book,"Лист О'Браєна")).buffer);
  assert.deepEqual(out.parts.get('docProps/app.xml'),book.parts.get('docProps/app.xml'));
  assert.equal(out.sheets.at(-1).name,"Лист О'Браєна");
});

test('a duplicate title, invalid name, protected workbook and structure-sensitive formulas do not publish a copy',async()=>{
  await assert.rejects(add(source,'дАнІ'),{fileError:'XLSX_SHEET_EXISTS'});
  for(const name of ['Bad/name','History',"'quote",'a'.repeat(32),''])await assert.rejects(add(source,name),{fileError:'XLSX_APPEND_NAME_REQUIRED'});
  const locked=await modified(p=>editPart(p,'xl/workbook.xml','<sheets>','<workbookProtection lockStructure="1"/><sheets>'));
  await assert.rejects(add(locked),{fileError:'XLSX_WORKBOOK_PROTECTED'});
  for(const formula of ['_xlfn.SHEETS()','INDIRECT("A1")',"'Контроль'!A1"]) {
    const dependent=await modified(p=>editPart(p,'xl/worksheets/sheet1.xml','ROUND(B2*C2,2)',formula));
    await assert.rejects(add(dependent),{fileError:'XLSX_STRUCTURE_DEPENDENCY'});
  }
  const text=await modified(p=>editPart(p,'xl/worksheets/sheet1.xml','ROUND(B2*C2,2)','IF(A1="SHEETS()",1,2)'));
  assert.equal((await add(text)).report.addedSheets,1);
  const stale=await modified(p=>editPart(p,'docProps/app.xml','size="2" baseType="lpstr"','size="99" baseType="lpstr"'));
  await assert.rejects(add(stale),{fileError:'XLSX_STRUCTURE_METADATA'});
});
test('a resumed job reuses its sole checkpoint and rejects corruption or a different source',async()=>{
  const {args,selection,records}=plan(source,'Контроль');
  assert.deepEqual([...append.chunks(source,args,selection,1)],[]);
  await assert.rejects(append.assemble(source,args,selection,[{...records[0],xml:'edited'}]),{fileError:'DOCUMENT_CHECKPOINT_INVALID'});
  await assert.rejects(append.assemble(source,args,{...selection,fileId:'other'},records),{fileError:'XLSX_SOURCE_CHANGED'});
  assert.equal((await append.assemble(source,args,selection,records)).report.sheetCount,3);
});
test('binds a named structural edit to the correct history entry and restricts the tool contract',()=>{
  const older={attachments:[{fileId:'other',originalName:'different.xlsx',storage:'private'}]};
  const request='У файлі koshtorys_updated.xlsx додай порожній аркуш «Контроль» у кінець книги й поверни оновлену копію.';
  const expected={sourceFileId:fileId,operation:'append_sheet',sheetName:'Контроль'};
  assert.deepEqual(chooseSource(request,[],[...history,older]),expected);
  assert.deepEqual(chooseSource('Append a blank worksheet named "Контроль" to the end of the workbook and return a copy.',[],history),expected);
  assert.deepEqual(policy.toolsForTurn({xlsxEditPlan:expected}).map(t=>t.function.name),['inspect_xlsx','append_xlsx_sheet']);
  assert.equal(chooseSource('Створи нову книгу Excel з аркушами «Дані» і «Контроль».',[],history),null);
  assert.deepEqual(chooseSource('Додай порожній аркуш «Контроль» у файл koshtorys_updated.xlsx та поверни копію під назвою result.xlsx.',[],[...history,older]),expected);
  assert.equal(chooseSource('Do not add sheet "Контроль" to the workbook.',[],history),null);
  assert.equal(chooseSource('Can I add a sheet called "Контроль" to the workbook?',[],history),null);
  assert.equal(chooseSource('How do I add a sheet called "Контроль" to the workbook?',[],history),null);
  for(const prompt of ['Спочатку видали рядок, а потім додай аркуш «Контроль».', 'Додай аркуш «Контроль» перед першим.', 'Додай аркуш «Контроль» і запиши суму у A1.', 'Додай аркуш «Контроль» та аркуш «Архів».']){
    assert.equal(chooseSource(prompt,[],history).error,'XLSX_APPEND_SCOPE',prompt);
  }
  assert.equal(chooseSource('Додай аркуш «A/B».',[],history).error,'XLSX_APPEND_NAME_REQUIRED');
  assert.throws(()=>policy.parse('append_xlsx_sheet',JSON.stringify({...expected,fileId})),{fileError:'XLSX_INVALID_ACTION'});
  assert.equal(publication({xlsxEditPlan:expected}).computation.status,'partial');
});
