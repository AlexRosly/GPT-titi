const test = require('node:test');
const assert = require('node:assert/strict');
const Excel = require('exceljs');
const engine = require('../../src/services/xlsx/engine');
const move = require('../../src/services/xlsx/moveSheet');
const policy = require('../../src/services/xlsx/policy');
const {chooseSource,matchesStructure} = require('../../src/services/xlsx/sourceCopy');
const {main,children,attr,one,metadata} = require('../../src/services/xlsx/structureXml');
const fileId='1234567890abcdef12345678';
const names=['Витрати листопада','Підсумок','Контроль','Копія листопада'];
const [data,summary,control,clone]=names, wbPath='xl/workbook.xml';
const directory='docProps/app.xml';
let source;
test.before(async()=>{
  const wb=new Excel.Workbook();
  const sheets=names.map(name=>wb.addWorksheet(name));
  for (const s of [sheets[0],sheets[3]]) {
    s.addRow(['Товар','Кількість','Ціна','Сума']);
    s.addRow(['Папка',2,10.25,{formula:'ROUND(B2*C2,2)',result:20.5}]);
    s.addRow(['Зошит',3,4.5,{formula:'ROUND(B3*C3,2)',result:13.5}]);
    s.getColumn('D').numFmt='0.00';
    s.views=[{state:'frozen',ySplit:1}];
  }
  sheets[1].getCell('B2').value={formula:"SUM('Витрати листопада'!D2:D3)",result:34};
  source=engine.load(Buffer.from(await wb.xlsx.writeBuffer()));
});
function plan(book,sheetName=clone,position='before',relativeTo=summary) {
  const selection={fileId,sourceChecksum:book.checksum};
  const args={...selection,sheetName,position,...(relativeTo!=null?{relativeTo}:{})};
  const chunks=Array.from(move.chunks(book,args,selection),c=>({...c,hash:engine.hash(c.xml)}));
  return {args,selection,chunks};
}
async function run(book,sheetName,position,relativeTo) {
  const {args,selection,chunks}=plan(book,sheetName,position,relativeTo);
  return move.assemble(book,args,selection,chunks);
}
async function modified(fn) {
  const parts=new Map(source.parts);
  function edit(part,before,after) {
    const xml=engine.xmlOf(parts,part);
    assert.ok(xml.includes(before),before);
    parts.set(part,Buffer.from(xml.replace(before,()=>after)));
  }
  fn(edit,parts);
  return (await engine.writeVerified(parts)).verified;
}
const xml=(book,p=wbPath)=>engine.xmlOf(book.parts,p);
const workbook=book=>metadata(xml(book),main,'workbook');

test('moves the existing tab, with stable sheet IDs, relationships, cached results, styling and cell bytes',async()=>{
  const {buffer,report}=await run(source,clone,'before',summary);
  const book=engine.load(buffer);
  assert.deepEqual(book.sheets.map(s=>s.name),[data,clone,summary,control]);
  assert.deepEqual(book.sheets.map(s=>s.path),[0,3,1,2].map(i=>source.sheets[i].path));
  assert.equal(book.parts.size,source.parts.size);
  for (const [p,b] of source.parts) if (![wbPath,directory].includes(p)) assert.deepEqual(book.parts.get(p),b,p);
  const list=children(one(workbook(book),main,'sheets'),main,'sheet');
  assert.deepEqual(list.map(s=>attr(s,'sheetId')),['1','4','2','3']);
  const wb=new Excel.Workbook(); await wb.xlsx.load(buffer);
  assert.deepEqual(wb.worksheets.map(s=>s.name),[data,clone,summary,control]);
  assert.deepEqual(wb.getWorksheet(clone).getCell('D2').value,{formula:'ROUND(B2*C2,2)',result:20.5});
  assert.deepEqual(wb.getWorksheet(data).getCell('D3').value,{formula:'ROUND(B3*C3,2)',result:13.5});
  assert.equal(wb.getWorksheet(clone).getCell('D2').numFmt,'0.00');
  assert.equal(wb.getWorksheet(clone).views[0].ySplit,1);
  assert.deepEqual(wb.getWorksheet(summary).getCell('B2').value,{formula:"SUM('Витрати листопада'!D2:D3)",result:34});
  assert.equal(wb.getWorksheet(control).rowCount,0);
  assert.ok(matchesStructure({operation:'move_sheet',sheetName:clone,position:'before',relativeTo:summary},report));
  assert.deepEqual([report.previousPosition,report.newPosition,report.anchorPosition],[4,2,3]);
});
test('first, last and after placement work in either direction and an already satisfied move is byte-identical per part',async()=>{
  for (const [sheet,position,relativeTo,target] of [
    [clone,'first',null,[clone,data,summary,control]],[data,'last',null,[summary,control,clone,data]],
    [data,'after',control,[summary,control,data,clone]],[clone,'after',data,[data,clone,summary,control]],
    [data,'before',clone,[summary,control,data,clone]],
  ]) {
    const result=await run(source,sheet,position,relativeTo);
    assert.deepEqual(engine.load(result.buffer).sheets.map(s=>s.name),target);
    assert.ok(matchesStructure({operation:'move_sheet',sheetName:sheet,position,...(relativeTo?{relativeTo}:{})},result.report));
  }
  const done=await run(source,'кОпІя ЛиСтОпАдА','last',null);
  assert.equal(done.report.movedSheets,0); assert.equal(done.report.sourceSheet,clone);
  assert.deepEqual(engine.load(done.buffer).parts,source.parts);
});
test('sheet-scoped names and open windows follow the same tabs, even with hidden sheets and nonsequential IDs',async()=>{
  const book=await modified(edit=>{
    edit(wbPath,'<sheets>','<bookViews><workbookView activeTab="1" firstSheet="1"/><workbookView/></bookViews><sheets>');
    edit(wbPath,'sheetId="2"','sheetId="42"');
    edit(wbPath,'name="'+control+'" state="visible"','name="'+control+'" state="veryHidden"');
    edit(wbPath,'</sheets>',"</sheets><definedNames><definedName name=\"AllRows\">'Витрати листопада'!$A$1</definedName><definedName name=\"_xlnm.Print_Area\" localSheetId=\"1\">'Підсумок'!$A$1:$B$2</definedName><definedName name=\"Sample\" localSheetId=\"3\">'Копія листопада'!$D$3</definedName></definedNames>");
    edit(wbPath,'<calcPr','<customWorkbookViews><customWorkbookView name="review" guid="{00000000-0000-0000-0000-000000000042}" activeSheetId="42"/></customWorkbookViews><calcPr');
  });
  const result=engine.load((await run(book,clone,'first',null)).buffer), wb=workbook(result);
  const views=children(one(wb,main,'bookViews'),main,'workbookView');
  assert.deepEqual(views.map(v=>[attr(v,'activeTab'),attr(v,'firstSheet')]),[['2','2'],['1',undefined]]);
  const defs=children(one(wb,main,'definedNames'),main,'definedName');
  assert.deepEqual(defs.map(d=>attr(d,'localSheetId')),[undefined,'2','0']);
  assert.deepEqual(defs.map(d=>d.text),["'Витрати листопада'!$A$1","'Підсумок'!$A$1:$B$2","'Копія листопада'!$D$3"]);
  assert.match(xml(result),/name="Контроль" state="veryHidden"/);
  assert.match(xml(result),/activeSheetId="42"/);
  for (const s of book.sheets) assert.deepEqual(result.parts.get(s.path),book.parts.get(s.path));
  const implicit=workbook(engine.load((await run(source,clone,'first',null)).buffer));
  assert.equal(attr(one(one(implicit,main,'bookViews'),main,'workbookView'),'activeTab'),'1');
});
test('reorders only worksheet titles within localized extended properties, preserving other title groups',async()=>{
  const book=await modified(edit=>{
    edit(directory,'size="2" baseType="variant"','size="4" baseType="variant"');
    edit(directory,'Worksheets','Аркуші');
    edit(directory,'</vt:vector></HeadingPairs>','<vt:variant><vt:lpstr>Імена</vt:lpstr></vt:variant><vt:variant><vt:i4>1</vt:i4></vt:variant></vt:vector></HeadingPairs>');
    edit(directory,'size="4" baseType="lpstr"','size="5" baseType="lpstr"');
    edit(directory,'</vt:vector></TitlesOfParts>',"<vt:lpstr>'Підсумок'!Print_Area</vt:lpstr></vt:vector></TitlesOfParts>");
  });
  const result=engine.load((await run(book)).buffer), props=xml(result,directory);
  assert.match(props,/<vt:lpstr>Витрати листопада<\/vt:lpstr><vt:lpstr>Копія листопада<\/vt:lpstr><vt:lpstr>Підсумок<\/vt:lpstr><vt:lpstr>Контроль<\/vt:lpstr>/);
  assert.ok(props.includes("<vt:lpstr>'Підсумок'!Print_Area</vt:lpstr>"));
  assert.ok(props.includes('<vt:i4>4</vt:i4>') && props.includes('size="5" baseType="lpstr"'));
  const dangling=await modified((edit,parts)=>parts.delete(directory));
  await assert.rejects(run(dangling),{fileError:'XLSX_INVALID_DOCUMENT'});
  const minimal=await modified((edit,parts)=>{
    parts.delete(directory);
    for (const [part,pattern] of [['_rels/.rels',/<Relationship\b[^>]*extended-properties[^>]*\/>/u],
      ['[Content_Types].xml',/<Override\b[^>]*docProps\/app\.xml[^>]*\/>/u]]) {
      const path=engine.xmlOf(parts,part).match(pattern)[0];
      edit(part,path,'');
    }
  });
  assert.equal((await run(minimal)).report.movedSheets,1);
});
test('protects dependent caches while permitting ordinary ranges, literals, stable 3-D spans and SHEETS()',async()=>{
  const formulaBook=formula=>modified(edit=>edit('xl/worksheets/sheet1.xml','ROUND(B2*C2,2)',formula));
  for (const f of ["SUM('Витрати листопада:Контроль'!A1)","SUM('Витрати листопада':'Контроль'!A1)",'SUM(Підсумок:Контроль!A1)',
      '_xlfn.SHEET(Підсумок!A1)','INDIRECT(B2)','GET.WORKBOOK(1)']) {
    // The move actually changes the span in the first two formulas; for the third
    // move Контроль outside its previous interval.
    const b=await formulaBook(f);
    const call=f==='SUM(Підсумок:Контроль!A1)'?run(b,control,'first',null):run(b);
    await assert.rejects(call,{fileError:'XLSX_MOVE_DEPENDENCY'});
  }
  for (const f of ['SUM(Підсумок:Контроль!A1)',"SUM('Підсумок:Контроль'!A1)",'ROUND(B2*C2,2)+0*SHEETS()','SHEET()',
    "SUM('Підсумок'!A1:'Підсумок'!B2)",'SUM(A1:Підсумок!B2)','N(&quot;SHEET() Підсумок:Контроль!A1&quot;)']) {
    const b=await formulaBook(f);
    assert.equal((await run(b)).report.movedSheets,1,f);
  }
  const shifted=await formulaBook('SHEET()');
  await assert.rejects(run(shifted,clone,'first',null),{fileError:'XLSX_MOVE_DEPENDENCY'});
});
test('fails closed on unknown source or anchor, ambiguous destination, protection or invalid saved scope',async()=>{
  for (const [s,pos,target,reason] of [['Other','first',null,'XLSX_SHEET_NOT_FOUND'],[clone,'after','Other','XLSX_MOVE_ANCHOR_NOT_FOUND'],
    [clone,'before',clone,'XLSX_MOVE_SAME_SHEET'],[clone,'between',summary,'XLSX_MOVE_POSITION'],[clone,'last',summary,'XLSX_MOVE_POSITION']]) {
    await assert.rejects(run(source,s,pos,target),{fileError:reason});
  }
  const locked=await modified(edit=>edit(wbPath,'<sheets>','<workbookProtection lockStructure="true"/><sheets>'));
  await assert.rejects(run(locked),{fileError:'XLSX_WORKBOOK_PROTECTED'});
  const invalid=await modified(edit=>edit(wbPath,'</sheets>','</sheets><definedNames><definedName name="Broken" localSheetId="9">$B$2</definedName></definedNames>'));
  await assert.rejects(run(invalid),{fileError:'XLSX_STRUCTURE_METADATA'});
});
test('resume and publication bind the workbook checksum, sheet, anchor, position and verified ordinal result',async()=>{
  const {args,selection,chunks}=plan(source);
  assert.deepEqual([...move.chunks(source,args,selection,1)],[]);
  assert.throws(()=>[...move.chunks(source,args,selection,2)],{fileError:'DOCUMENT_CHECKPOINT_INVALID'});
  await assert.rejects(move.assemble(source,args,{...selection,fileId:'other'},chunks),{fileError:'XLSX_SOURCE_CHANGED'});
  for (const field of [{sheetName:data},{position:'after'},{relativeTo:control}])
    await assert.rejects(move.assemble(source,{...args,...field},selection,chunks),{fileError:'DOCUMENT_CHECKPOINT_INVALID'});
  await assert.rejects(move.assemble(source,args,selection,[{...chunks[0],hash:'bad'}]),{fileError:'DOCUMENT_CHECKPOINT_INVALID'});
  const {report}=await move.assemble(source,args,selection,chunks), request={operation:'move_sheet',...args};
  for (const wrong of [{operation:'copy_sheet'},{relativeTo:control},{position:'last'},{anchorPosition:4},{newPosition:0},
    {originalSheetsByteIdentical:false},{checkedSheets:0},{movedSheets:0}]) assert.equal(matchesStructure(request,{...report,...wrong}),false);
});
test('recognizes explicit moves in the attached or previous workbook without granting a model positional arguments',()=>{
  const file={fileId,originalName:'budget.xlsx',storage:'private'};
  const call=(s,files=[file],prior=[])=>chooseSource(s,files,prior);
  const expected={sourceFileId:fileId,operation:'move_sheet',sheetName:clone,position:'before',relativeTo:summary};
  const live='Перемісти аркуш «Копія листопада» перед аркушем «Підсумок» і поверни файл під назвою GPTiti_move_test.xlsx.';
  assert.deepEqual(call(live),expected);
  assert.deepEqual(call(live,[],[{attachments:[file]}]),expected);
  assert.deepEqual(call('Move the worksheet "Копія листопада" before the sheet "Підсумок".'),expected);
  assert.deepEqual(call('Перемести лист «Копія листопада» перед листом «Підсумок».'),expected);
  assert.deepEqual(call('Przenieś arkusz «Копія листопада» przed arkuszem «Підсумок».'),expected);
  assert.equal(call('Перемісти аркуш «Копія листопада» після аркуша «Підсумок».').position,'after');
  assert.equal(call('Перемісти аркуш «Копія листопада» на початок книги.').position,'first');
  assert.equal(call('Move worksheet "Old.xlsx" to the end of the workbook.').position,'last');
  assert.equal(call('Move sheet "Old.xlsx" before sheet "New.xlsx".').sourceFileId,fileId);
  for (const s of ['Do not move the sheet Old before New.','How can I move the sheet Old before New?']) assert.equal(call(s),null);
  assert.equal(call('Перемісти аркуш «Підсумок».').error,'XLSX_MOVE_POSITION');
  assert.equal(call('Move sheet Old before New and change A1.').error,'XLSX_MOVE_SCOPE');
  assert.equal(call('Move sheet Old to the beginning of a new workbook.').error,'XLSX_MOVE_SCOPE');
  assert.equal(call('Move sheet Old before New to budget.xlsx.').error,'XLSX_MOVE_SCOPE');
  assert.equal(call(live,[],[]).error,'XLSX_SOURCE_REQUIRED');
  assert.deepEqual(policy.toolsForTurn({xlsxEditPlan:expected}).map(t=>t.function.name),['inspect_xlsx','move_xlsx_sheet']);
  assert.throws(()=>policy.parse('move_xlsx_sheet',JSON.stringify({...expected,fileId})),{fileError:'XLSX_INVALID_ACTION'});
});
