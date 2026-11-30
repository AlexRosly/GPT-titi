const test = require('node:test');
const assert = require('node:assert/strict');
const Excel = require('exceljs');
const engine = require('../../src/services/xlsx/engine');
const insert = require('../../src/services/xlsx/insertRows');
const {rowReferences} = require('../../src/services/xlsx/rowReferences');
const {chooseSource,matchesStructure} = require('../../src/services/xlsx/sourceCopy');
const policy = require('../../src/services/xlsx/policy');

const id='0123456789abcdef01234567', name='Витрати листопада', clone='Копія листопада', summary='Підсумок';
const wbPath='xl/workbook.xml';
let source;
async function workbook(configure) {
  const wb=new Excel.Workbook();
  configure(wb);
  return engine.load(Buffer.from(await wb.xlsx.writeBuffer()));
}
test.before(async()=>{
  source=await workbook(wb=>{
    const data=wb.addWorksheet(name), copy=wb.addWorksheet(clone), total=wb.addWorksheet(summary);
    wb.addWorksheet('Контроль');
    for (const tab of [data,copy]) {
      tab.addRow(['Товар','Кількість','Ціна','Сума']);
      tab.addRow(['Папка',2,10.25,{formula:'ROUND(B2*C2,2)',result:20.5}]);
      tab.addRow(['Зошит',3,4.5,{formula:'ROUND(B3*C3,2)',result:13.5}]);
      tab.getCell('D3').numFmt='0.00';
      tab.getRow(3).height=28;
      tab.views=[{state:'frozen',ySplit:1}];
      tab.autoFilter='A1:D3';
    }
    total.getCell('B2').value={formula:"SUM('Витрати листопада'!D2:D3)",result:34};
  });
});
function plan(book,beforeRow=3,count=1,sheetName=name) {
  const selection={fileId:id,sourceChecksum:book.checksum};
  const args={...selection,sheetName,beforeRow,count};
  const records=[...insert.chunks(book,args,selection)].map(r=>({...r,hash:engine.hash(r.xml)}));
  return {args,selection,records};
}
async function run(book,before,count,sheet) {
  const {args,selection,records}=plan(book,before,count,sheet);
  return insert.assemble(book,args,selection,records);
}
async function editPart(book,path,edit) {
  const parts=new Map(book.parts);
  const original=engine.xmlOf(parts,path), modified=edit(original);
  assert.notEqual(modified,original);
  parts.set(path,Buffer.from(modified));
  return (await engine.writeVerified(parts)).verified;
}
const read=async b=>{const wb=new Excel.Workbook();await wb.xlsx.load(b);return wb;};

test('whole-row insertion preserves records, styles and sheet identity, expands the total and leaves other worksheet bytes intact',async()=>{
  const {buffer,report}=await run(source), book=engine.load(buffer), result=await read(buffer);
  const data=result.getWorksheet(name);
  assert.deepEqual(book.sheets,source.sheets);
  assert.deepEqual([...source.parts].filter(([p,b])=>!b.equals(book.parts.get(p))).map(([p])=>p).sort(),
    [source.sheets[0].path,source.sheets[2].path].sort());
  assert.equal(data.getRow(3).actualCellCount,0);
  assert.equal(data.getRow(4).height,28);
  assert.equal(data.getCell('A4').value,'Зошит');
  assert.equal(data.getCell('D4').numFmt,'0.00');
  assert.deepEqual(data.getCell('D4').value,{formula:'ROUND(B4*C4,2)',result:13.5});
  assert.deepEqual(result.getWorksheet(summary).getCell('B2').value,{formula:"SUM('Витрати листопада'!D2:D4)",result:34});
  assert.deepEqual(result.getWorksheet(clone).getCell('D3').value,{formula:'ROUND(B3*C3,2)',result:13.5});
  assert.equal(data.autoFilter,'A1:D4');
  assert.equal(data.views[0].ySplit,1);
  assert.equal(report.verifiedFormulas,5);
  assert.equal(report.updatedCellFormulas,2);
  assert.equal(report.resultChecksum,engine.hash(buffer));
  assert.ok(matchesStructure({operation:'insert_rows',...plan(source).args},report));
});
test('multiple rows before a header shift the whole range, including frozen and selected positions',async()=>{
  const {buffer}=await run(source,1,2), wb=await read(buffer), data=wb.getWorksheet(name);
  assert.equal(data.getRow(1).actualCellCount+data.getRow(2).actualCellCount,0);
  assert.equal(data.getCell('A3').value,'Товар');
  assert.equal(data.getCell('A5').value,'Зошит');
  assert.equal(data.getCell('D5').numFmt,'0.00');
  assert.deepEqual(data.getCell('D5').value,{formula:'ROUND(B5*C5,2)',result:13.5});
  assert.equal(data.autoFilter,'A3:D5');
  assert.equal(data.views[0].ySplit,3);
  assert.equal(data.views[0].topLeftCell,'A4');
  assert.deepEqual(wb.getWorksheet(summary).getCell('B2').value,{formula:"SUM('Витрати листопада'!D4:D5)",result:34});
  const boundary=await read((await run(source,2,3)).buffer);
  assert.equal(boundary.getWorksheet(name).views[0].topLeftCell,'A2');
  assert.equal(boundary.getWorksheet(name).views[0].ySplit,1);
});
test('absolute rows move with their cells; each range inherits its own qualifier and retains its original spelling',()=>{
  const target="O'Brien, Q1", book={sheets:[{name:target},{name:'Sheet2'}]};
  const refs=rowReferences(book,target,3,2);
  assert.equal(refs.expression(" = sum( 'O''Brien, Q1'!$b$2:c$3 , Sheet2!B3:C4 ) + D3 ", 'Sheet2'),
    " = sum( 'O''Brien, Q1'!$b$2:c$5 , Sheet2!B3:C4 ) + D3 ");
  assert.equal(refs.expression('ROUND(Sheet2!B3 + B$3 * $A4, 2)',target),'ROUND(Sheet2!B3 + B$5 * $A6, 2)');
  assert.equal(refs.areas("'O''Brien, Q1'!$1:$3,'O''Brien, Q1'!$A:$C",null,{defined:true}),
    "'O''Brien, Q1'!$1:$5,'O''Brien, Q1'!$A:$C");
  assert.equal(refs.areas('A2:B3 D9:F11',target,{local:true}),'A2:B5 D11:F13');
  assert.throws(()=>refs.areas('B3:C4',undefined,{defined:true}),{fileError:'XLSX_INSERT_DEPENDENCY'});
});
test('recomputes stale or absent caches across multiple sheets before publishing',async()=>{
  const book=await workbook(wb=>{
    const data=wb.addWorksheet(name), other=wb.addWorksheet('Two'), last=wb.addWorksheet('Three');
    data.getCell('A3').value=7;
    data.getCell('B3').value={formula:'A$3+2',result:404};
    other.getCell('A1').value={formula:"'Витрати листопада'!$B$3*2"};
    last.getCell('A1').value={formula:'Two!A1+1',result:-1};
  });
  const {buffer,report}=await run(book,3,3), wb=await read(buffer);
  assert.deepEqual(wb.getWorksheet(name).getCell('B6').value,{formula:'A$6+2',result:9});
  assert.deepEqual(wb.getWorksheet('Two').getCell('A1').value,{formula:"'Витрати листопада'!$B$6*2",result:18});
  assert.deepEqual(wb.getWorksheet('Three').getCell('A1').value,{formula:'Two!A1+1',result:19});
  assert.equal(report.verifiedFormulas,3);
});
test('rebinds simple tables, merged areas, validation, print areas and internal hyperlinks',async()=>{
  const book=await workbook(wb=>{
    const s=wb.addWorksheet(name), second=wb.addWorksheet('Other');
    s.addTable({name:'Orders',ref:'A1',headerRow:true,totalsRow:false,columns:[{name:'Item'},{name:'Qty'}],
      rows:[['A',2],['B',5]]});
    s.mergeCells('D2:D4');s.getCell('D2').value='Group';
    s.getCell('F3').dataValidation={type:'list',allowBlank:true,formulae:['"A,B"']};
    s.pageSetup.printArea='A1:F4';
    second.getCell('B2').value=3;
  });
  const withLink=await editPart(book,book.sheets[1].path,xml=>xml.replace('</sheetData>',
    '</sheetData><hyperlinks><hyperlink ref="B2" location="&apos;Витрати листопада&apos;!B3"/></hyperlinks>'));
  const {buffer}=await run(withLink,3,2), edited=engine.load(buffer);
  const xml=engine.xmlOf(edited.parts,edited.sheets[0].path), table=engine.xmlOf(edited.parts,'xl/tables/table1.xml');
  assert.match(table,/<table\b[^>]*ref="A1:B5"/);
  assert.match(table,/<autoFilter ref="A1:B5"/);
  assert.match(xml,/<mergeCell ref="D2:D6"/);
  assert.match(xml,/<dataValidation\b[^>]*sqref="F5"/);
  assert.match(engine.xmlOf(edited.parts,wbPath),/\$?A\$?1:\$?F\$?6/);
  assert.match(engine.xmlOf(edited.parts,edited.sheets[1].path),/!B5"/);
});
test('removes an obsolete calculation chain and its registrations while keeping unrelated package entries',async()=>{
  const parts=new Map(source.parts), chain='xl/calcChain.xml', rels='xl/_rels/workbook.xml.rels', types='[Content_Types].xml';
  parts.set(chain,Buffer.from('<calcChain xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><c r="D3" i="1"/></calcChain>'));
  parts.set(rels,Buffer.from(engine.xmlOf(parts,rels).replace('</Relationships>',
    '<Relationship Id="rIdCalc" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/calcChain" Target="calcChain.xml"/></Relationships>')));
  parts.set(types,Buffer.from(engine.xmlOf(parts,types).replace('</Types>',
    '<Override PartName="/xl/calcChain.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.calcChain+xml"/></Types>')));
  const input=(await engine.writeVerified(parts)).verified, book=engine.load((await run(input)).buffer);
  assert.equal(book.parts.has(chain),false);
  assert.deepEqual(book.parts.get(rels),source.parts.get(rels));
  assert.deepEqual(book.parts.get(types),source.parts.get(types));
  assert.ok(input.parts.has(chain));
});
test('protection, unverified formulas, worksheet objects and bottom overflow stop publication',async()=>{
  const data=source.sheets[0].path;
  const cases=[
    [data,xml=>xml.replace('<sheetData>','<sheetProtection sheet="1"/><sheetData>'),'XLSX_WORKBOOK_PROTECTED'],
    [wbPath,xml=>xml.replace('<sheets>','<workbookProtection lockStructure="1"/><sheets>'),'XLSX_WORKBOOK_PROTECTED'],
    [data,xml=>xml.replace('ROUND(B3*C3,2)','ROW()'),'XLSX_INSERT_DEPENDENCY'],
    [data,xml=>xml.replace('ROUND(B3*C3,2)','COUNTBLANK(B2:B3)'),'XLSX_INSERT_DEPENDENCY'],
    [data,xml=>xml.replace('<f>','<f t="array" ref="D2:D3">'),'XLSX_INSERT_DEPENDENCY'],
    [data,xml=>xml.replace('</worksheet>','<drawing r:id="rId999"/></worksheet>'),'XLSX_INSERT_DEPENDENCY'],
    [data,xml=>xml.replace('</sheetData>','<row r="1048576"><c r="A1048576"><v>1</v></c></row></sheetData>'),'XLSX_INSERT_OVERFLOW'],
    [data,xml=>xml.replace('ROUND(B3*C3,2)','B1048576'),'XLSX_INSERT_OVERFLOW'],
  ];
  for (const [part,edit,code] of cases)
    await assert.rejects(run(await editPart(source,part,edit)),{fileError:code});
  await assert.rejects(run(source,3,1,'Missing'),{fileError:'XLSX_SHEET_NOT_FOUND'});
});
test('empty and sparse sheets preserve gaps, including insertion after the last used row',async()=>{
  const book=await workbook(wb=>{const tab=wb.addWorksheet(name);tab.getCell('C7').value=42;wb.addWorksheet('Blank');});
  const first=await read((await run(book,3,2)).buffer);
  assert.equal(first.getWorksheet(name).getCell('C9').value,42);
  assert.equal(first.getWorksheet(name).getCell('C7').value,null);
  const last=engine.load((await run(book,1048576,1)).buffer);
  assert.deepEqual(last.parts,book.parts);
  const blank=await read((await run(book,2,5,'Blank')).buffer);
  assert.equal(blank.getWorksheet('Blank').actualRowCount,0);
});
test('binds explicit input, worksheet, count and boundary at admission; rejects ambiguous and compound requests',()=>{
  const file={fileId:id,originalName:'source.xlsx',storage:'private'};
  const prompt='На аркуші «Витрати листопада» встав один порожній рядок перед рядком 3 і поверни файл під назвою GPTiti_insert_row_test.xlsx.';
  const request={sourceFileId:id,operation:'insert_rows',sheetName:name,beforeRow:3,count:1};
  assert.deepEqual(chooseSource(prompt,[file],[]),request);
  assert.deepEqual(chooseSource(prompt,[],[{attachments:[file]}]),request);
  assert.deepEqual(chooseSource('Insert 3 blank rows before row 12 on sheet «Витрати листопада» and return a copy.',[file],[]),
    {...request,count:3,beforeRow:12});
  assert.deepEqual(chooseSource('Встав два порожні рядки перед рядком 5 на аркуші «Витрати листопада».',[file],[]),
    {...request,count:2,beforeRow:5});
  assert.deepEqual(chooseSource(prompt,[],[]),{error:'XLSX_SOURCE_REQUIRED'});
  assert.deepEqual(chooseSource(prompt,[file,{...file,fileId:'b'.repeat(24)}],[]),{error:'XLSX_SOURCE_AMBIGUOUS'});
  for (const arg of ['0','-2','1.5','1048576']) assert.deepEqual(chooseSource(prompt.replace('один',arg),[file],[]),{error:'XLSX_INSERT_POSITION'});
  assert.deepEqual(chooseSource(prompt.replace('перед рядком 3','перед рядком 3 і видали стовпець A'),[file],[]),{error:'XLSX_INSERT_SCOPE'});
  assert.equal(chooseSource(prompt.replace('встав','не встав'),[file],[]),null);
  assert.equal(chooseSource('Insert a blank row before row 3 in my poem.',[],[]),null);
  assert.deepEqual(chooseSource('Insert a blank row above row 3 on sheet «Витрати листопада».',[file],[]),request);
  assert.deepEqual(policy.toolsForTurn({xlsxEditPlan:request}).map(t=>t.function.name),['inspect_xlsx','insert_xlsx_rows']);
  assert.throws(()=>policy.parse('insert_xlsx_rows',JSON.stringify({fileId:id,sourceChecksum:source.checksum,filename:'r.xlsx',count:15})),{fileError:'XLSX_INVALID_ACTION'});
});
test('checks source, checkpoints and report fields independently and supports resume',async()=>{
  const {args,selection,records}=plan(source), {report}=await run(source);
  assert.deepEqual([...insert.chunks(source,args,selection,1)],[]);
  assert.throws(()=>[...insert.chunks(source,args,selection,2)],{fileError:'DOCUMENT_CHECKPOINT_INVALID'});
  await assert.rejects(insert.assemble(source,{...args,count:2},selection,records),{fileError:'DOCUMENT_CHECKPOINT_INVALID'});
  await assert.rejects(insert.assemble(source,args,{...selection,fileId:'other'},records),{fileError:'XLSX_SOURCE_CHANGED'});
  const request={operation:'insert_rows',...args};
  for (const bad of [{beforeRow:4},{insertedRows:2},{rowMappingVerified:false},{verifiedFormulas:-1},{changed:0}])
    assert.equal(matchesStructure(request,{...report,...bad}),false);
});
