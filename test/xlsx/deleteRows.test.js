const test=require('node:test');
const assert=require('node:assert/strict');
const Excel=require('exceljs');
const engine=require('../../src/services/xlsx/engine');
const remove=require('../../src/services/xlsx/deleteRows');
const {rowReferences}=require('../../src/services/xlsx/rowReferences');
const {chooseSource,matchesStructure}=require('../../src/services/xlsx/sourceCopy');
const policy=require('../../src/services/xlsx/policy');
const adapters=require('../../src/services/documentJobs/adapters');

const target='Витрати листопада', copy='Копія листопада', total='Підсумок';
const fileId='0123456789abcdef01234567';
const prompt='На аркуші «Витрати листопада» видали рядки 2–3 включно й поверни файл під назвою GPTiti_delete_rows_test.xlsx.';
async function example(fill) {
  const w=new Excel.Workbook();
  fill(w);
  return engine.load(Buffer.from(await w.xlsx.writeBuffer()));
}
function planned(book,firstRow=2,count=2,sheetName=target) {
  const selection={fileId,sourceChecksum:book.checksum}, args={...selection,sheetName,firstRow,count};
  const records=[...remove.chunks(book,args,selection)].map(r=>({...r,hash:engine.hash(r.xml)}));
  return {selection,args,records};
}
async function run(book,start,count,sheet) {
  const {args,selection,records}=planned(book,start,count,sheet);
  return remove.assemble(book,args,selection,records);
}
async function reopen(out) {const w=new Excel.Workbook();await w.xlsx.load(out.buffer);return w;}
async function alter(book,part,edit) {
  const parts=new Map(book.parts), xml=engine.xmlOf(parts,part), next=edit(xml);
  assert.notEqual(xml,next);parts.set(part,Buffer.from(next));return (await engine.writeVerified(parts)).verified;
}
let source;
test.before(async()=>{
  source=await example(w=>{
    const a=w.addWorksheet(target), b=w.addWorksheet(copy), summary=w.addWorksheet(total);
    w.addWorksheet('Контроль');
    for (const [s,last] of [[a,4],[b,3]]) {
      s.addRow(['Товар','Кількість','Ціна','Сума']);
      s.addRow(['Папка',2,10.25,{formula:'ROUND(B2*C2,2)',result:20.5}]);
      s.getRow(last).values=['Зошит',3,4.5,{formula:'ROUND(B'+last+'*C'+last+',2)',result:13.5}];
      s.getRow(last).height=27;s.getCell('D'+last).numFmt='0.00';
      s.autoFilter='A1:D'+last;s.views=[{state:'frozen',ySplit:1}];
    }
    summary.getCell('B2').value={formula:"SUM('Витрати листопада'!D2:D4)",result:34};
  });
});
test('removes exactly the requested rows including a gap, preserves formatting and updates cross-sheet ranges',async()=>{
  const out=await run(source), saved=engine.load(out.buffer), wb=await reopen(out);
  assert.deepEqual(saved.sheets,source.sheets);
  const [edited,cloned,summary]=wb.worksheets;
  assert.equal(edited.actualRowCount,2);
  assert.deepEqual(edited.getRow(2).values.slice(1),['Зошит',3,4.5,{formula:'ROUND(B2*C2,2)',result:13.5}]);
  assert.equal(edited.getCell('D2').numFmt,'0.00');assert.equal(edited.getRow(2).height,27);
  assert.equal(edited.autoFilter,'A1:D2');assert.equal(edited.views[0].topLeftCell,'A2');
  assert.deepEqual(summary.getCell('B2').value,{formula:"SUM('Витрати листопада'!D2:D2)",result:13.5});
  assert.equal(cloned.getCell('A2').value,'Папка');
  assert.deepEqual(saved.parts.get(source.sheets[1].path),source.parts.get(source.sheets[1].path));
  assert.deepEqual(saved.parts.get(source.sheets[3].path),source.parts.get(source.sheets[3].path));
  assert.equal(out.report.verifiedFormulas,4);assert.equal(out.report.referenceErrorFormulas,0);
  assert.equal(out.report.removedStoredRows,1);assert.equal(out.report.deletedRows,2);
});
test('clips either endpoint of a deleted interval, including reversed ranges, quotes and anchored references',()=>{
  const name="O'Brien, Q1", refs=rowReferences({sheets:[{name},{name:'Calc'}]},name,3,3,true);
  for (const [input,expected] of [
    ['B1:B2','B1:B2'],['B2:B4','B2:B2'],['B4:B7','B3:B4'],['B1:B9','B1:B6'],
    ['B5:B3',null],['B7:B4','B4:B3'],['B7:B9','B4:B6'],['B3:B6','B3:B3'],
  ]) {
    assert.equal(refs.expression('SUM('+input+')',name),'SUM('+(expected||"'O''Brien, Q1'!#REF!")+')');
    assert.equal(refs.areas(input,name),expected||'');
  }
  assert.equal(refs.expression(" = SUM( 'O''Brien, Q1'!$b$3:c$6 , Calc!B3:C5 ) + D5 ", 'Calc'),
    " = SUM( 'O''Brien, Q1'!$b$3:c$3 , Calc!B3:C5 ) + D5 ");
  assert.equal(refs.expression('B$3+$B8+Calc!$C$4',name),"'O''Brien, Q1'!#REF!+$B5+Calc!$C$4");
  assert.equal(refs.expression("SUM('O''Brien, Q1'!#REF!,B7)",name),"SUM('O''Brien, Q1'!#REF!,B4)");
  assert.equal(refs.areas("'O''Brien, Q1'!$3:$5,'O''Brien, Q1'!$B:$D",null,{defined:true}),"'O''Brien, Q1'!$B:$D");
});
test('preserves real #REF! values and propagates them through dependent SUM and arithmetic without treating text as an error',async()=>{
  const book=await example(w=>{
    const s=w.addWorksheet(target), t=w.addWorksheet('Calc'), t2=w.addWorksheet('Again');
    s.getCell('B3').value=4;s.getCell('A5').value={formula:'2+3',result:-1};
    t.getCell('A1').value={formula:"'Витрати листопада'!B3",result:4};
    t.getCell('B1').value={formula:'SUM(A1:A2)',result:4};
    t.getCell('C1').value='#REF!';
    t.getCell('D1').value={formula:'SUM(C1:C2)',result:0};
    t.getCell('E1').value={formula:"SUM('Витрати листопада'!B3:B4)",result:4};
    t2.getCell('B2').value={formula:'Calc!B1*2',result:8};
  });
  const out=await run(book,3,2), wb=await reopen(out), s=wb.getWorksheet('Calc');
  assert.equal(out.report.verifiedFormulas,6);
  assert.equal(out.report.referenceErrorFormulas,4);
  for (const [sheet,address,formula] of [[s,'A1',"'Витрати листопада'!#REF!"],[s,'B1','SUM(A1:A2)'],[s,'E1',"SUM('Витрати листопада'!#REF!)"],[wb.getWorksheet('Again'),'B2','Calc!B1*2']])
    assert.deepEqual(sheet.getCell(address).value,{formula,result:{error:'#REF!'}});
  assert.equal(s.getCell('C1').value,'#REF!');
  assert.equal(s.getCell('D1').result,0);
  assert.equal(wb.getWorksheet(target).getCell('A3').result,5);
  assert.match(adapters.get('xlsx-delete-rows-v1').summary(out.report),/#REF!.*4/u);
  const second=await run(engine.load(out.buffer),22,1);
  assert.equal(second.report.referenceErrorFormulas,4);
});
test('deletes orphan shared strings, preserves rich text and rebinds indexes in all worksheets',async()=>{
  const b=await example(w=>{
    const a=w.addWorksheet(target), other=w.addWorksheet('Keep');
    a.getCell('A1').value='Stay';a.getCell('A2').value='Only removed';a.getCell('B2').value='Shared';
    a.getCell('A3').value='Shared';other.getCell('A1').value={richText:[{font:{bold:true},text:'Rich'},{text:' text'}]};
  });
  const out=await run(b,2,1), edited=engine.load(out.buffer), wb=await reopen(out);
  assert.equal(wb.getWorksheet(target).getCell('A2').value,'Shared');
  assert.equal(wb.getWorksheet('Keep').getCell('A1').value.richText[0].font.bold,true);
  const xml=engine.xmlOf(edited.parts,'xl/sharedStrings.xml');
  assert.ok(!xml.includes('Only removed') && xml.includes('uniqueCount="3"') && xml.includes('count="3"'));
  const all=await run(b,1,3);
  assert.equal((await reopen(all)).getWorksheet(target).actualRowCount,0);
  assert.deepEqual(engine.load(all.buffer).strings,['Rich text']);
});
test('prunes vanished validations and merges, keeps counts, shrinks print area and adjusts frozen rows',async()=>{
  const b=await example(w=>{
    const a=w.addWorksheet(target);
    a.getCell('A1').value='Header';a.getCell('A7').value=9;
    a.views=[{state:'frozen',ySplit:3}];a.pageSetup.printArea='A1:F7';
    a.mergeCells('C2:D2');a.mergeCells('C6:D6');
    a.getCell('E2').dataValidation={type:'list',allowBlank:true,formulae:['"A,B"']};
    a.getCell('F6').dataValidation={type:'whole',operator:'greaterThan',formulae:[0]};
  });
  const out=await run(b,2,2), edited=engine.load(out.buffer), xml=engine.xmlOf(edited.parts,b.sheets[0].path), wb=await reopen(out);
  assert.match(xml,/<mergeCells count="1"><mergeCell ref="C4:D4"\/><\/mergeCells>/u);
  assert.match(xml,/<dataValidations count="1">/u);
  assert.match(xml,/sqref="F4"/u);
  assert.equal(wb.worksheets[0].views[0].ySplit,1);assert.equal(wb.worksheets[0].views[0].topLeftCell,'A2');
  assert.match(engine.xmlOf(edited.parts,'xl/workbook.xml'),/A\$?1:\$?F\$?5/u);
  const wipe=engine.load((await run(b,1,7)).buffer), empty=engine.xmlOf(wipe.parts,b.sheets[0].path);
  assert.ok(!/<(?:mergeCells|dataValidations|pane)\b/u.test(empty));
  assert.ok(!engine.xmlOf(wipe.parts,'xl/workbook.xml').includes('_xlnm.Print_Area'));
});
test('removes a deleted range filter header without turning the next data record into a header',async()=>{
  const wbXml='xl/workbook.xml';
  const first=await alter(source,wbXml,s=>s.replace('</sheets>','</sheets><definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0">&apos;Витрати листопада&apos;!$A$1:$D$4</definedName></definedNames>'));
  const out=await run(first,1,1), b=engine.load(out.buffer), xml=engine.xmlOf(b.parts,b.sheets[0].path);
  assert.ok(!/<autoFilter|<pane\b|selection pane=/u.test(xml));
  assert.ok(!engine.xmlOf(b.parts,wbXml).includes('_xlnm._FilterDatabase'));
  assert.equal((await reopen(out)).worksheets[0].getCell('A1').value,'Папка');
  assert.match(engine.xmlOf(b.parts,b.sheets[1].path),/<autoFilter/u);
});
test('updates an Excel table body and preserves its header and totals boundaries',async()=>{
  const t=await example(w=>{
    const s=w.addWorksheet(target);
    s.addTable({name:'Orders',ref:'A1',headerRow:true,totalsRow:false,columns:[{name:'Item'},{name:'Qty'}],rows:[['A',1],['B',2],['C',3]]});
  });
  const res=await run(t,3,1), b=engine.load(res.buffer), xml=engine.xmlOf(b.parts,'xl/tables/table1.xml');
  assert.match(xml,/<table\b[^>]*ref="A1:B3"/u);assert.match(xml,/<autoFilter ref="A1:B3"/u);
  assert.equal((await reopen(res)).worksheets[0].getCell('A3').value,'C');
  for (const [first,n] of [[1,1],[2,3]]) await assert.rejects(run(t,first,n),{fileError:'XLSX_DELETE_TABLE_BOUNDARY'});
});
test('handles implicit blanks and the final Excel row without publishing on structural errors',async()=>{
  const out=await run(source,1048576,1);
  assert.equal(out.report.removedStoredRows,0);assert.deepEqual(engine.load(out.buffer).parts,source.parts);
  for (const [first,n] of [[0,1],[1,0],[1048576,2]]) await assert.rejects(run(source,first,n),{fileError:'XLSX_DELETE_POSITION'});
  await assert.rejects(run(source,1,1,'Missing'),{fileError:'XLSX_SHEET_NOT_FOUND'});
  const part=source.sheets[0].path, protect=await alter(source,part,s=>s.replace('<sheetData>','<sheetProtection sheet="1"/><sheetData>'));
  await assert.rejects(run(protect),{fileError:'XLSX_WORKBOOK_PROTECTED'});
  const unusual=await alter(source,part,s=>s.replace('ROUND(B4*C4,2)','INDIRECT("A1")'));
  await assert.rejects(run(unusual),{fileError:'XLSX_DELETE_DEPENDENCY'});
  const merged=await example(w=>{const s=w.addWorksheet(target);s.mergeCells('A2:C6');s.getCell('A2').value='Group';});
  await assert.rejects(run(merged,2,2),{fileError:'XLSX_DELETE_MERGE_ANCHOR'});
  const shared=await alter(source,part,s=>s.replace('<f>ROUND(B2*C2,2)','<f t="array" ref="D2:D5">ROUND(B2*C2,2)'));
  await assert.rejects(run(shared),{fileError:'XLSX_DELETE_DEPENDENCY'});
});
test('binds only an explicit contiguous row deletion to one workbook across attachments and chat history',()=>{
  const f={storage:'private',fileId,originalName:'audit.xlsx'}, expected={sourceFileId:fileId,operation:'delete_rows',sheetName:target,firstRow:2,count:2};
  assert.deepEqual(chooseSource(prompt,[f],[]),expected);
  assert.deepEqual(chooseSource(prompt,[],[{attachments:[f]}]),expected);
  assert.deepEqual(chooseSource('Delete rows 2 through 3 on sheet «Витрати листопада» and return a copy.',[f],[]),expected);
  assert.deepEqual(chooseSource('Видали рядок 3 на аркуші «Витрати листопада».',[f],[]),{...expected,firstRow:3,count:1});
  assert.deepEqual(chooseSource(prompt.replace('2–3','з 2 по 3'),[f],[]),expected);
  assert.deepEqual(chooseSource(prompt,[],[]),{error:'XLSX_SOURCE_REQUIRED'});
  assert.deepEqual(chooseSource(prompt,[f,{...f,fileId:'f'.repeat(24)}],[]),{error:'XLSX_SOURCE_AMBIGUOUS'});
  assert.equal(chooseSource(prompt.replace('видали','не видали'),[f],[]),null);
  assert.equal(chooseSource('Якщо рахунок оплачено, '+prompt,[f],[]),null);
  assert.equal(chooseSource('Delete row 4 in my text.',[],[]),null);
  for (const range of ['0','4–2','1048577','2.5','2,4','2 та 5']) assert.ok(chooseSource(prompt.replace('2–3',range),[f],[]).error);
  assert.ok(chooseSource(prompt.replace('включно','включно та зміни A1'),[f],[]).error);
  assert.deepEqual(policy.toolsForTurn({xlsxEditPlan:expected}).map(t=>t.function.name),['inspect_xlsx','delete_xlsx_rows']);
  assert.throws(()=>policy.parse('delete_xlsx_rows',JSON.stringify({fileId,sourceChecksum:source.checksum,filename:'out.xlsx',firstRow:8})),{fileError:'XLSX_INVALID_ACTION'});
});
test('resumes the bound operation and rejects mismatched, cross-adapter or tampered checkpoints and reports',async()=>{
  const {args,selection,records}=planned(source), plan={operation:'delete_rows',...args}, {report}=await run(source);
  assert.deepEqual([...remove.chunks(source,args,selection,1)],[]);
  assert.throws(()=>[...remove.chunks(source,args,selection,3)],{fileError:'DOCUMENT_CHECKPOINT_INVALID'});
  await assert.rejects(remove.assemble(source,{...args,firstRow:1},selection,records),{fileError:'DOCUMENT_CHECKPOINT_INVALID'});
  const fake=JSON.stringify(['insert_rows',source.checksum,target,2,2]);
  await assert.rejects(remove.assemble(source,args,selection,[{...records[0],xml:fake,hash:engine.hash(fake)}]),{fileError:'DOCUMENT_CHECKPOINT_INVALID'});
  await assert.rejects(remove.assemble(source,args,{...selection,sourceChecksum:'x'},records),{fileError:'XLSX_SOURCE_CHANGED'});
  assert.ok(matchesStructure(plan,report));
  for (const bad of [{operation:'insert_rows'},{firstRow:1},{deletedRows:7},{removedStoredRows:3},{referenceErrorFormulas:7},{rowMappingVerified:false}])
    assert.equal(matchesStructure(plan,{...report,...bad}),false);
});
