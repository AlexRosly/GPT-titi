const test = require('node:test');
const assert = require('node:assert/strict');
const Excel = require('exceljs');
const engine = require('../../src/services/xlsx/engine');
const remove = require('../../src/services/xlsx/deleteColumns');
const {columnReferences} = require('../../src/services/xlsx/rowReferences');
const {chooseSource,matchesStructure} = require('../../src/services/xlsx/sourceCopy');
const policy = require('../../src/services/xlsx/policy');

const target='Витрати листопада', fileId='0123456789abcdef01234567';
const filename='GPTiti_delete_columns_test.xlsx';
const prompt='На аркуші «Витрати листопада» видали стовпець C й поверни файл під назвою GPTiti_delete_columns_test.xlsx.';
async function build(fill) {
  const wb=new Excel.Workbook();
  fill(wb.addWorksheet(target),wb);
  return engine.load(Buffer.from(await wb.xlsx.writeBuffer()));
}
function job(book,firstColumn,count=1,sheetName=target) {
  const selection={fileId,sourceChecksum:book.checksum}, args={...selection,sheetName,firstColumn,count};
  const records=[...remove.chunks(book,args,selection)].map(r=>({...r,hash:engine.hash(r.xml)}));
  return {args,selection,records};
}
async function run(book,first,count,sheet) {
  const {args,selection,records}=job(book,first,count,sheet);
  return remove.assemble(book,args,selection,records);
}
async function read(out) {
  const wb=new Excel.Workbook();
  await wb.xlsx.load(out.buffer);
  return wb;
}
async function alter(book,part,edit) {
  const parts=new Map(book.parts), xml=engine.xmlOf(parts,part), next=edit(xml);
  assert.notEqual(xml,next);
  parts.set(part,Buffer.from(next));
  return (await engine.writeVerified(parts)).verified;
}

test('blank column removal restores price and total and updates only the two worksheet XML parts',async()=>{
  const book=await build((s,wb)=>{
    s.addRow(['Товар','Кількість',null,'Ціна','Сума']);
    s.addRow(['Зошит',3,null,4.5,{formula:'ROUND(B2*D2,2)',result:13.5}]);
    s.getColumn(4).width=18; s.getColumn(5).width=21;
    s.getCell('D2').numFmt=s.getCell('E2').numFmt='0.00';
    s.autoFilter='A1:E2';s.getRow(2).height=26;
    wb.addWorksheet('Копія').getCell('D2').value={formula:'2*3',result:6};
    wb.addWorksheet('Підсумок').getCell('B2').value={formula:"SUM('Витрати листопада'!E2:E2)",result:888};
  });
  const out=await run(book,3), result=engine.load(out.buffer), wb=await read(out), sheet=wb.getWorksheet(target);
  assert.deepEqual(result.sheets,book.sheets);
  assert.deepEqual([...book.parts].filter(([key,b])=>!b.equals(result.parts.get(key))).map(([key])=>key).sort(),
    [book.sheets[0].path,book.sheets[2].path].sort());
  assert.equal(sheet.getCell('C1').value,'Ціна');
  assert.equal(sheet.getCell('C2').value,4.5);
  assert.deepEqual(sheet.getCell('D2').value,{formula:'ROUND(B2*C2,2)',result:13.5});
  assert.equal(sheet.getCell('E2').value,null);
  assert.equal(sheet.getCell('D2').numFmt,'0.00');
  assert.equal(sheet.getRow(2).height,26);
  assert.equal(sheet.getColumn(3).width,18);
  assert.equal(sheet.getColumn(4).width,21);
  assert.equal(sheet.autoFilter,'A1:D2');
  assert.deepEqual(wb.getWorksheet('Підсумок').getCell('B2').value,{formula:"SUM('Витрати листопада'!D2:D2)",result:13.5});
  assert.equal(out.report.verifiedFormulas,3);
  assert.equal(out.report.referenceErrorFormulas,0);
  assert.equal(out.report.removedStoredCells,0);
});

test('removing populated columns erases orphaned strings, reindexes other sheets and preserves rich text',async()=>{
  const book=await build((s,wb)=>{
    s.addRow(['live','obsolete header','group']);
    s.addRow([10,'obsolete content','shared']);
    s.addRow([12,{richText:[{font:{bold:true},text:'rich obsolete'}]},'retained']);
    const other=wb.addWorksheet('Other');other.getCell('A1').value='shared';
    other.getCell('B1').value={richText:[{font:{italic:true},text:'rich survivor'}]};
    other.getCell('C1').value={formula:"'Витрати листопада'!A2",result:99};
  });
  const out=await run(book,2,2), result=engine.load(out.buffer), wb=await read(out);
  const strings=engine.xmlOf(result.parts,'xl/sharedStrings.xml');
  assert.doesNotMatch(strings,/obsolete|retained|>group</);
  assert.match(strings,/rich survivor/);
  assert.equal(wb.getWorksheet('Other').getCell('A1').value,'shared');
  assert.equal(wb.getWorksheet('Other').getCell('B1').value.richText[0].font.italic,true);
  assert.equal(wb.getWorksheet('Other').getCell('C1').result,10);
  assert.equal(wb.worksheets[0].getRow(2).actualCellCount,1);
  assert.equal(out.report.removedStoredCells,6);
});

test('recalculates lost and partial references and their dependents, including fixed coordinates',async()=>{
  const book=await build((s,wb)=>{
    s.addRow([1,2,3,4,5]);
    const other=wb.addWorksheet('Calc');
    const targetRef="'Витрати листопада'!";
    for(const [address,formula] of Object.entries({
      A1:targetRef+'$B$1', A2:'A1*2', A3:'SUM('+targetRef+'$A1:$E$1)',
      A4:'SUM('+targetRef+'$B$1:$C$1)', A5:'SUM('+targetRef+'$E$1:C1)', A6:targetRef+'$D1',
    }))other.getCell(address).value={formula,result:-123};
  });
  const out=await run(book,2,2), wb=await read(out), s=wb.getWorksheet('Calc');
  for(const k of ['A1','A2','A4']) assert.deepEqual(s.getCell(k).result,{error:'#REF!'});
  assert.equal(s.getCell('A1').formula,"'Витрати листопада'!#REF!");
  assert.equal(s.getCell('A4').formula,"SUM('Витрати листопада'!#REF!)");
  assert.equal(s.getCell('A3').formula,"SUM('Витрати листопада'!$A1:$C$1)");
  assert.equal(s.getCell('A3').result,10);
  assert.equal(s.getCell('A5').formula,"SUM('Витрати листопада'!$C$1:B1)");
  assert.equal(s.getCell('A5').result,9);
  assert.equal(s.getCell('A6').result,4);
  assert.equal(out.report.referenceErrorFormulas,3);
  assert.equal(out.report.verifiedFormulas,6);
  const title="Q'1 Z9", refs=columnReferences({sheets:[{name:title},{name:'Other'}]},title,26,2,true);
  assert.equal(refs.expression(" sum( 'Q''1 Z9'!$y$31:ab$37 , Other!Z31:AA37 ) ",'Other'),
    " sum( 'Q''1 Z9'!$y$31:z$37 , Other!Z31:AA37 ) ");
  assert.equal(refs.expression('$aa$121+SUM(Z9:AA999)',title),"'Q''1 Z9'!#REF!+SUM('Q''1 Z9'!#REF!)");
  assert.equal(refs.areas("'Q''1 Z9'!$Z:$AA,'Q''1 Z9'!$Y:$AB",target,{defined:true}),"'Q''1 Z9'!$Y:$Z");
});

test('shortens widths and row spans and rebinds remaining filter criteria relative to the surviving left edge',async()=>{
  let book=await build(s=>{
    s.addRow([11,22,33,44,55]);
    for(let i=2;i<=5;i++)s.getColumn(i).width=23;
    s.autoFilter='B1:E1';
  });
  const part=book.sheets[0].path;
  book=await alter(book,part,xml=>xml.replace('<autoFilter ref="B1:E1"/>','<autoFilter ref="B1:E1">'+
    '<filterColumn colId="0"><filters><filter val="22"/></filters></filterColumn>'+
    '<filterColumn colId="3"><filters><filter val="55"/></filters></filterColumn></autoFilter>'));
  const result=engine.load((await run(book,1,3)).buffer), xml=engine.xmlOf(result.parts,part);
  assert.match(xml,/<col min="1" max="2" width="23"/);
  assert.match(xml,/spans="1:2"/);
  assert.match(xml,/<autoFilter ref="A1:B1"><filterColumn colId="1">/);
  assert.doesNotMatch(xml,/val="22"/);
  const erased=engine.load((await run(book,1,5)).buffer), blank=engine.xmlOf(erased.parts,part);
  assert.doesNotMatch(blank,/<autoFilter|<cols>|<c\s|spans="/);
});

test('deletes a field of a simple named table and keeps the other field IDs, headers, styles and filter range',async()=>{
  const book=await build(s=>s.addTable({name:'Orders',ref:'B2',headerRow:true,totalsRow:false,
    columns:[{name:'Item'},{name:'Qty'},{name:'Price'}],rows:[['A',3,4.5]]}));
  const id='xl/tables/table1.xml', out=await run(book,3), xml=engine.xmlOf(engine.load(out.buffer).parts,id);
  assert.match(xml,/<table\b[^>]*ref="B2:C3"/);
  assert.match(xml,/<autoFilter ref="B2:C3"/);
  assert.match(xml,/<tableColumns count="2">/);
  assert.match(xml,/<tableColumn id="3" name="Price"/);
  assert.doesNotMatch(xml,/name="Qty"/);
  const sheet=(await read(out)).worksheets[0];
  assert.equal(sheet.getCell('C2').value,'Price');
  assert.equal(sheet.getCell('C3').value,4.5);
  assert.deepEqual(sheet.getTable('Orders').table.columns.map(c=>c.name),['Item','Price']);
  const before=engine.load((await run(book,1)).buffer);
  assert.match(engine.xmlOf(before.parts,id),/<table\b[^>]*ref="A2:C3"/);
  await assert.rejects(run(book,2,3),{fileError:'XLSX_DELETE_ENTIRE_TABLE'});
});

test('adjusts named ranges, validation, print areas, frozen panes and merges; rejects deletion of a surviving merge anchor',async()=>{
  const book=await build(s=>{
    s.views=[{state:'frozen',xSplit:2,ySplit:1,topLeftCell:'C2',activeCell:'F5'}];
    s.getCell('D4').value=2;s.getCell('D4').name='Survivor';
    s.getCell('B4').value=0;s.getCell('B4').name='LostField';
    s.pageSetup.printArea='A1:G5';
    s.mergeCells('D2:F2');s.getCell('D2').value='merged';
    s.getCell('F5').dataValidation={type:'list',formulae:['"Y,N"']};
  });
  const out=await run(book,1,2), wb=await read(out), s=wb.worksheets[0];
  assert.equal(s.views[0].xSplit,0);assert.equal(s.views[0].ySplit,1);
  assert.equal(s.views[0].topLeftCell,'A2');
  assert.ok(s.model.merges.includes('B2:D2'));
  assert.equal(s.getCell('B4').name,'Survivor');
  const workbookXml=engine.xmlOf(engine.load(out.buffer).parts,'xl/workbook.xml');
  assert.match(workbookXml,/name="LostField">[^<]*!#REF!</);
  assert.equal(s.pageSetup.printArea,'A1:E5');
  assert.deepEqual(s.getCell('D5').dataValidation.formulae,['"Y,N"']);
  assert.ok((await read(await run(book,5))).worksheets[0].model.merges.includes('D2:E2'));
  await assert.rejects(run(book,4),{fileError:'XLSX_DELETE_MERGE_ANCHOR'});
});

test('deletes the last legal column and preserves sparse row properties on an otherwise empty sheet',async()=>{
  const book=await build(s=>{s.getCell('XFD4').value=42;s.getRow(4).height=26;});
  const wb=await read(await run(book,16384));
  assert.equal(wb.worksheets[0].getCell('XFD4').value,null);
  assert.equal(wb.worksheets[0].getRow(4).height,26);
  const blank=await build(()=>{});
  assert.deepEqual(engine.load((await run(blank,2,2)).buffer).parts,blank.parts);
  await assert.rejects(run(book,16384,2),{fileError:'XLSX_DELETE_COLUMN_POSITION'});
});

test('validates the exact request, source, checkpoint, result filename and deletion report',async()=>{
  const file={fileId,storage:'private',originalName:'input.xlsx'};
  const plan={operation:'delete_columns',sheetName:target,firstColumn:3,count:1,sourceFileId:fileId,requestedFilename:filename};
  assert.deepEqual(chooseSource(prompt,[file],[]),plan);
  assert.deepEqual(chooseSource(prompt,[],[{attachments:[file]}]),plan);
  assert.deepEqual(chooseSource('Delete columns Z:AB on sheet «Витрати листопада» and return a copy.',[file],[]),
    {sourceFileId:fileId,operation:'delete_columns',sheetName:target,firstColumn:26,count:3});
  assert.equal(chooseSource(prompt.replace('стовпець C','стовпці 2–4'),[file],[]).count,3);
  for(const bad of ['XFE','0','C:A','C2','B2:C2','-1'])
    assert.equal(chooseSource(prompt.replace('стовпець C','стовпці '+bad),[file],[]).error,'XLSX_DELETE_COLUMN_POSITION');
  assert.equal(chooseSource(prompt.replace('й поверни','і видали стовпець E й поверни'),[file],[]).error,'XLSX_DELETE_COLUMN_SCOPE');
  assert.equal(chooseSource(prompt.replace(filename,'«../bad.xlsx»'),[file],[]).error,'XLSX_DELETE_COLUMN_SCOPE');
  assert.equal(chooseSource(prompt.replace('видали','не видали'),[file],[]),null);
  assert.equal(chooseSource('If you delete column B on sheet «Витрати листопада», what happens?',[file],[]),null);
  assert.equal(chooseSource(prompt,[file,{...file,fileId:'f'.repeat(24)}],[]).error,'XLSX_SOURCE_AMBIGUOUS');
  assert.deepEqual(policy.toolsForTurn({xlsxEditPlan:plan}).map(t=>t.function.name),['inspect_xlsx','delete_xlsx_columns']);
  const book=await build(s=>{s.getCell('C3').value=7;});
  const {selection,args,records}=job(book,3), result=await run(book,3);
  assert.deepEqual([...remove.chunks(book,args,selection,1)],[]);
  assert.throws(()=>[...remove.chunks(book,args,{...selection,sourceChecksum:'other'})],{fileError:'XLSX_SOURCE_CHANGED'});
  await assert.rejects(remove.assemble(book,{...args,count:2},selection,records),{fileError:'DOCUMENT_CHECKPOINT_INVALID'});
  await assert.rejects(run(book,1,1,'Missing'),{fileError:'XLSX_SHEET_NOT_FOUND'});
  assert.ok(matchesStructure(plan,result.report));
  for(const wrong of [{firstColumn:2},{deletedColumns:2},{removedStoredCells:-1},{referenceErrorFormulas:9},{columnMappingVerified:false}])
    assert.equal(matchesStructure(plan,{...result.report,...wrong}),false);
});
