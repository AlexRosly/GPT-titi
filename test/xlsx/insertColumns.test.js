const test = require('node:test');
const assert = require('node:assert/strict');
const Excel = require('exceljs');
const engine = require('../../src/services/xlsx/engine');
const insert = require('../../src/services/xlsx/insertColumns');
const {columnReferences} = require('../../src/services/xlsx/rowReferences');
const {chooseSource,matchesStructure} = require('../../src/services/xlsx/sourceCopy');
const policy = require('../../src/services/xlsx/policy');

const sheetName='Витрати листопада', fileId='123456789abcdef123456789';
async function workbook(build) {
  const wb=new Excel.Workbook();
  build(wb.addWorksheet(sheetName),wb);
  return engine.load(Buffer.from(await wb.xlsx.writeBuffer()));
}
async function replacePart(book,part,edit) {
  const before=engine.xmlOf(book.parts,part), after=edit(before);
  assert.notEqual(before,after);
  const parts=new Map(book.parts);
  parts.set(part,Buffer.from(after));
  return (await engine.writeVerified(parts)).verified;
}
function job(book,beforeColumn,count=1) {
  const selection={fileId,sourceChecksum:book.checksum};
  const args={...selection,sheetName,beforeColumn,count};
  const records=[...insert.chunks(book,args,selection)].map(chunk=>({...chunk,hash:engine.hash(chunk.xml)}));
  return {args,selection,records};
}
async function run(book,beforeColumn,count) {
  const {args,selection,records}=job(book,beforeColumn,count);
  return insert.assemble(book,args,selection,records);
}
async function reopen(buffer) {
  const wb=new Excel.Workbook();
  await wb.xlsx.load(buffer);
  return wb;
}

test('whole columns preserve rows, widths, styles, tracked filter fields and checked cross-sheet totals',async()=>{
  let book=await workbook((data,wb)=>{
    data.addRow(['Товар','Кількість','Ціна','Сума']);
    data.addRow(['Зошит',3,4.5,{formula:'ROUND(B2*C2,2)',result:1}]);
    data.getColumn(3).width=19;
    data.getColumn(4).width=22;
    data.getRow(2).height=31;
    data.getCell('C2').numFmt=data.getCell('D2').numFmt='0.00';
    data.autoFilter='A1:D2';
    wb.addWorksheet('Копія').getCell('D2').value={formula:'2*3',result:6};
    wb.addWorksheet('Підсумок').getCell('B2').value={formula:"SUM('Витрати листопада'!D2:D2)",result:99};
  });
  const target=book.sheets[0].path;
  book=await replacePart(book,target,xml=>xml.replace('<autoFilter ref="A1:D2"/>',
    '<autoFilter ref="A1:D2"><filterColumn colId="2"><filters><filter val="4.5"/></filters></filterColumn></autoFilter>'));
  const {buffer,report}=await run(book,3);
  const reopened=await reopen(buffer), result=engine.load(buffer), data=reopened.getWorksheet(sheetName);
  assert.deepEqual(result.sheets,book.sheets);
  assert.deepEqual([...book.parts].filter(([p,b])=>!b.equals(result.parts.get(p))).map(([p])=>p).sort(),[target,book.sheets[2].path].sort());
  assert.deepEqual(data.getColumn('C').values,[]);
  assert.equal(data.getCell('D1').value,'Ціна');
  assert.equal(data.getCell('D2').value,4.5);
  assert.equal(data.getColumn('D').width,19);
  assert.equal(data.getColumn('E').width,22);
  assert.equal(data.getRow(2).height,31);
  assert.equal(data.getCell('E2').numFmt,'0.00');
  assert.deepEqual(data.getCell('E2').value,{formula:'ROUND(B2*D2,2)',result:13.5});
  assert.deepEqual(reopened.getWorksheet('Підсумок').getCell('B2').value,{formula:"SUM('Витрати листопада'!E2:E2)",result:13.5});
  const xml=engine.xmlOf(result.parts,target);
  assert.match(xml,/<autoFilter ref="A1:E2"><filterColumn colId="3">/);
  assert.match(xml,/<row\b[^>]*\bspans="1:5"/);
  assert.equal(report.verifiedFormulas,3);
  assert.ok(matchesStructure({operation:'insert_columns',...job(book,3).args},report));
  assert.ok(!matchesStructure({operation:'insert_columns',...job(book,2).args},report));
  assert.ok(!matchesStructure({operation:'insert_columns',...job(book,3).args},{...report,columnMappingVerified:false}));
});

test('columns rebind absolute, mixed and sheet-qualified references, full columns, print ranges and descending endpoints',()=>{
  const name="O'Brien, Z9", other='Other';
  const refs=columnReferences({sheets:[{name},{name:other}]},name,26,2);
  assert.equal(refs.expression(" = sum( 'O''Brien, Z9'!$z$3:AA5 , Other!Z1:AA2 ) + z3 ",other),
    " = sum( 'O''Brien, Z9'!$ab$3:AC5 , Other!Z1:AA2 ) + z3 ");
  assert.equal(refs.expression('Z3+Other!$Z$3+SUM($AA1:Y2)',name),'AB3+Other!$Z$3+SUM($AC1:Y2)');
  assert.equal(refs.areas("'O''Brien, Z9'!$Y:$AA,'O''Brien, Z9'!$1:$9",null,{defined:true}),
    "'O''Brien, Z9'!$Y:$AC,'O''Brien, Z9'!$1:$9");
  assert.equal(refs.areas('$Z$5:A1 Z3',name,{local:true}),'$AB$5:A1 AB3');
  assert.throws(()=>refs.areas('Z$2',name,{defined:true}),{fileError:'XLSX_INSERT_DEPENDENCY'});
});

test('column insertion adjusts freezes, selection, validation, merges, named ranges and internal links',async()=>{
  let book=await workbook((s,wb)=>{
    s.getCell('B1').value=2;
    s.views=[{state:'frozen',xSplit:2,ySplit:1,topLeftCell:'C2',activeCell:'D4'}];
    s.mergeCells('C3:E3'); s.getCell('C3').value='Група';
    s.getCell('D4').dataValidation={type:'list',formulae:['"A,B"']};
    s.pageSetup.printArea='A1:E4';
    s.getCell('E4').name='LastCell';
    wb.addWorksheet('Links').getCell('A1').value='jump';
  });
  const linkPart=book.sheets[1].path;
  book=await replacePart(book,linkPart,xml=>xml.replace('</sheetData>',
    '</sheetData><hyperlinks><hyperlink ref="A1" location="&apos;Витрати листопада&apos;!E4"/></hyperlinks>'));
  const shifted=await run(book,2,2), wb=await reopen(shifted.buffer), data=wb.getWorksheet(sheetName);
  assert.deepEqual([data.views[0].xSplit,data.views[0].ySplit,data.views[0].topLeftCell],[4,1,'E2']);
  assert.equal(data.views[0].activeCell,'F4');
  assert.equal(data.getCell('D1').value,2);
  assert.ok(data.model.merges.includes('E3:G3'));
  assert.deepEqual(data.getCell('F4').dataValidation.formulae,['"A,B"']);
  assert.equal(data.getCell('G4').name,'LastCell');
  assert.match(engine.xmlOf(engine.load(shifted.buffer).parts,linkPart),/<hyperlink\b[^>]*location="[^"]*!G4"/);
  assert.equal(data.pageSetup.printArea,'A1:G4');
  const boundary=(await reopen((await run(book,3)).buffer)).getWorksheet(sheetName);
  assert.equal(boundary.views[0].xSplit,2);
  assert.equal(boundary.views[0].topLeftCell,'C2');
  const inside=(await reopen((await run(book,4)).buffer)).getWorksheet(sheetName);
  assert.ok(inside.model.merges.includes('C3:F3'));
});

test('moves a named Excel table intact and rejects inserting an unnamed field inside it',async()=>{
  const book=await workbook(s=>s.addTable({name:'Orders',ref:'C2',headerRow:true,totalsRow:false,
    columns:[{name:'Item'},{name:'Qty'}],rows:[['A',2]]}));
  const moved=engine.load((await run(book,3)).buffer);
  const table=engine.xmlOf(moved.parts,'xl/tables/table1.xml');
  assert.match(table,/<table\b[^>]*ref="D2:E3"/);
  assert.match(table,/<autoFilter ref="D2:E3"/);
  assert.match(table,/<tableColumns count="2"/);
  await assert.rejects(run(book,4),{fileError:'XLSX_COLUMN_TABLE'});
  const after=engine.load((await run(book,5)).buffer);
  assert.deepEqual(after.parts.get('xl/tables/table1.xml'),book.parts.get('xl/tables/table1.xml'));
});

test('missing sheets, protection, unsupported dependencies and right-edge overflow stop before publication',async()=>{
  const book=await workbook((s,wb)=>{s.getCell('B1').value=7;wb.addWorksheet('Totals').getCell('A1').value={formula:"'Витрати листопада'!B1",result:7};});
  const data=book.sheets[0].path, total=book.sheets[1].path;
  for (const [part,edit,code] of [
    [data,xml=>xml.replace('</sheetData>','</sheetData><sheetProtection sheet="1"/>'),'XLSX_WORKBOOK_PROTECTED'],
    [total,xml=>xml.replace('</sheetData>','</sheetData><drawing r:id="rId8"/>'),'XLSX_INSERT_DEPENDENCY'],
    [total,xml=>xml.replace('!B1</f>','!XFD1</f>'),'XLSX_COLUMN_OVERFLOW'],
    [data,xml=>xml.replace('r="B1"', 'r="XFD1"'),'XLSX_COLUMN_OVERFLOW'],
  ]) await assert.rejects(run(await replacePart(book,part,edit),2),{fileError:code});
  const {args,selection}=job(book,2);
  assert.throws(()=>[...insert.chunks(book,{...args,sheetName:'Missing'},selection)],{fileError:'XLSX_SHEET_NOT_FOUND'});
  assert.deepEqual(engine.load((await run(book,16384)).buffer).parts,book.parts);
});

test('preserves existing reference errors from a prior row deletion and recalculates transitive numeric results',async()=>{
  const book=await workbook((s,wb)=>{
    s.getCell('A1').value=3;
    s.getCell('B1').value={formula:'A1*2',result:1};
    const calc=wb.addWorksheet('Calc');
    calc.getCell('A1').value={formula:"'Витрати листопада'!#REF!",result:{error:'#REF!'}};
    calc.getCell('A2').value={formula:"'Витрати листопада'!B1+1",result:88};
    calc.getCell('A3').value={formula:'A2+1',result:89};
  });
  const wb=await reopen((await run(book,2)).buffer), calc=wb.getWorksheet('Calc');
  assert.deepEqual(calc.getCell('A1').value,{formula:"'Витрати листопада'!#REF!",result:{error:'#REF!'}});
  assert.deepEqual(calc.getCell('A2').value,{formula:"'Витрати листопада'!C1+1",result:7});
  assert.deepEqual(calc.getCell('A3').value,{formula:'A2+1',result:8});
});

test('admission binds named columns, detects ambiguous or mixed requests and keeps checkpoint identity',async()=>{
  const file={fileId,storage:'private',originalName:'in.xlsx'};
  const message='На аркуші «Витрати листопада» встав один порожній стовпець перед стовпцем C й поверни файл під назвою GPTiti_insert_column_test.xlsx.';
  const expected={sourceFileId:fileId,operation:'insert_columns',sheetName,beforeColumn:3,count:1};
  assert.deepEqual(chooseSource(message,[file],[]),expected);
  assert.deepEqual(chooseSource(message,[],[{attachments:[file]}]),expected);
  assert.deepEqual(chooseSource('Insert 2 blank columns before column AA on sheet «Витрати листопада» and return a copy.',[file],[]),{...expected,beforeColumn:27,count:2});
  assert.deepEqual(chooseSource(message.replace('стовпцем C','стовпцем 3'),[file],[]),expected);
  for (const label of ['XFE','0','C2']) assert.equal(chooseSource(message.replace('стовпцем C','стовпцем '+label),[file],[]).error,'XLSX_COLUMN_POSITION');
  assert.equal(chooseSource(message.replace('один порожній стовпець','0 стовпців'),[file],[]).error,'XLSX_COLUMN_POSITION');
  assert.equal(chooseSource(message,[file,{...file,fileId:'987654321abcdef987654321',originalName:'two.xlsx'}],[]).error,'XLSX_SOURCE_AMBIGUOUS');
  assert.equal(chooseSource(message.replace('й поверни','і видали рядок 2 й поверни'),[file],[]).error,'XLSX_COLUMN_SCOPE');
  assert.equal(chooseSource('Explain how to insert a column before column C on sheet «Витрати листопада».',[file],[]),null);
  assert.equal(chooseSource('Не встав один стовпець перед стовпцем C на аркуші «Витрати листопада».',[file],[]),null);
  assert.deepEqual(policy.toolsForTurn({xlsxEditPlan:expected}).map(t=>t.function.name),['inspect_xlsx','insert_xlsx_columns']);
  const book=await workbook(s=>{s.getCell('B2').value=3;});
  const {args,selection,records}=job(book,3);
  assert.deepEqual([...insert.chunks(book,args,selection,1)],[]);
  assert.throws(()=>[...insert.chunks(book,args,{...selection,fileId:'changed'})],{fileError:'XLSX_SOURCE_CHANGED'});
  await assert.rejects(insert.assemble(book,{...args,beforeColumn:2},selection,records),{fileError:'DOCUMENT_CHECKPOINT_INVALID'});
  await assert.rejects(insert.assemble(book,args,selection,[{...records[0],hash:'bad'}]),{fileError:'DOCUMENT_CHECKPOINT_INVALID'});
});
