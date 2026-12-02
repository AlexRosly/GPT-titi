const test=require('node:test');
const assert=require('node:assert/strict');
const Excel=require('exceljs');
const engine=require('../../src/services/xlsx/engine');
const replace=require('../../src/services/xlsx/findReplace');

const fileId='0123456789abcdef01234567';

async function workbook(fill) {
  const wb=new Excel.Workbook();
  fill(wb.addWorksheet('Data'),wb.addWorksheet('Summary'));
  return replace.load(Buffer.from(await wb.xlsx.writeBuffer()));
}

function job(book,findText,replaceText,opts={}) {
  const selection={fileId,sourceChecksum:book.checksum};
  const args={...selection,sheetName:'Data',findText,replaceText,...opts};
  const records=[...replace.chunks(book,args,selection)].map(c=>({...c,hash:engine.hash(c.xml)}));
  return {args,selection,records};
}

async function apply(book,findText,replaceText,opts) {
  const {args,selection,records}=job(book,findText,replaceText,opts);
  return replace.assemble(book,args,selection,records);
}

function read(book,name) {
  const sheet=engine.sheetData(book,name,{readShared:true});
  return new Map(sheet.rows.flatMap(r=>[...engine.cells(book,sheet.xml.slice(r.start,r.end),r.r,sheet.shared).values()].map(c=>[c.ref,c])));
}

test('changes only full, case-sensitive text literals in the scope and verifies workbook-wide numeric formulas',async()=>{
  const book=await workbook((data,summary)=>{
    for (const [addr,value] of Object.entries({A1:'Old',A2:'Old',B1:'old',B2:'Old kit',A3:'Old',A4:42}))
      data.getCell(addr).value=value;
    data.getCell('A2').numFmt='@';
    data.getCell('C1').value={formula:'SUM(A4,A2)',result:0};
    summary.getCell('A1').value='Old';
    summary.getCell('B1').value={formula:'Data!C1*2',result:5};
  });
  const {buffer,report}=await apply(book,'Old',' =1+1 & _x0041_ \r\n',{replaceRange:'A1:B2'});
  const after=replace.load(buffer), data=read(after,'Data'), summary=read(after,'Summary');
  assert.equal(report.matchedCells,2);
  assert.equal(report.changedCells,2);
  assert.equal(report.verifiedFormulas,2);
  for (const ref of ['A1','A2']) {
    assert.equal(data.get(ref).value,' =1+1 & _x0041_ \r\n');
    assert.equal(data.get(ref).formula,false);
    assert.equal(data.get(ref).style,read(book,'Data').get(ref).style);
  }
  assert.equal(data.get('B1').value,'old');
  assert.equal(data.get('B2').value,'Old kit');
  assert.equal(data.get('A3').value,'Old');
  assert.equal(summary.get('A1').value,'Old');
  assert.equal(data.get('C1').definition.expression,'SUM(A4,A2)');
  assert.equal(data.get('C1').value,42);
  assert.equal(summary.get('B1').definition.expression,'Data!C1*2');
  assert.equal(summary.get('B1').value,84);
  assert.equal(read(book,'Data').get('A1').value,'Old');
});

test('whole-sheet supports literal metacharacters, inline sources and empty replacement, keeping numeric lookalikes',async()=>{
  const book=await workbook(data=>{
    data.getCell('A1').value='*?[]';
    data.getCell('A2').value='*?[]';
    data.getCell('B1').value='*?[]x';
    data.getCell('A4').value='42';
    data.getCell('B4').value=42;
  });
  const first=await apply(book,'*?[]','42');
  assert.equal(first.report.changedCells,2);
  const second=await apply(replace.load(first.buffer),'42','');
  assert.equal(second.report.changedCells,3);
  const cells=read(replace.load(second.buffer),'Data');
  for (const ref of ['A1','A2','A4']) {
    assert.equal(cells.get(ref).type,'inlineStr');
    assert.equal(cells.get(ref).value,'');
  }
  assert.equal(cells.get('B4').value,42);
  assert.equal(cells.get('B1').value,'*?[]x');
});

test('no matches and identical replacement retain all original XLSX bytes, even with unsupported formulas',async()=>{
  const book=await workbook(data=>{
    data.getCell('B1').value='item';
    data.getCell('B2').value={formula:'CONCAT("it","em")',result:'item'};
  });
  for (const [find,replacement,matches,opts] of [['missing','new',0,{}],['item','item',1,{}],['item','new',0,{replaceRange:'B2'}]]) {
    const {buffer,report}=await apply(book,find,replacement,opts);
    assert.equal(report.matchedCells,matches);
    assert.equal(report.changedCells,0);
    assert.equal(report.verifiedFormulas,0);
    assert.equal(report.changed,0);
    assert.deepEqual(buffer,book.sourceBuffer);
  }
});

test('refuses matching rich text, structured table and protected targets without disturbing unrelated matches',async()=>{
  const book=await workbook(data=>{
    data.getCell('B1').value={richText:[{text:'ri',font:{bold:true}},{text:'ch'}]};
    data.addTable({name:'Items',ref:'B3',columns:[{name:'Heading'}],rows:[['row']]});
    data.getCell('A1').value='plain';
  });
  const {report}=await apply(book,'plain','plain2');
  assert.equal(report.changedCells,1);
  for (const text of ['rich','Heading']) await assert.rejects(apply(book,text,'new'),{fileError:'XLSX_FIND_REPLACE_FEATURE'});
  const protectedBook=await workbook(data=>{data.getCell('A1').value='a';data.sheetProtection={sheet:true};});
  await assert.rejects(apply(protectedBook,'a','b'),{fileError:'XLSX_WORKBOOK_PROTECTED'});
});

test('checks source, scope, cursor and persisted checkpoint binding',async()=>{
  const book=await workbook(data=>{data.getCell('A1').value='a';});
  const {args,selection,records}=job(book,'a','b');
  for (const bad of [{findText:''},{replaceText:'invalid\u0001'},{replaceText:'x'.repeat(32768)},{replaceRange:'XFE1'}])
    assert.throws(()=>[...replace.chunks(book,{...args,...bad},selection)],{fileError:'XLSX_FIND_REPLACE_SCOPE'});
  assert.throws(()=>[...replace.chunks(book,{...args,sheetName:'Absent'},selection)],{fileError:'XLSX_SHEET_NOT_FOUND'});
  assert.throws(()=>[...replace.chunks(book,args,{...selection,fileId:'other'})],{fileError:'XLSX_SOURCE_CHANGED'});
  assert.deepEqual([...replace.chunks(book,args,selection,1)],[]);
  assert.throws(()=>[...replace.chunks(book,args,selection,10)],{fileError:'DOCUMENT_CHECKPOINT_INVALID'});
  for (const wrong of [{changed:0},{hash:'forged'},{matched:2},{cursor:1}])
    await assert.rejects(replace.assemble(book,args,selection,[{...records[0],...wrong}]),{fileError:'DOCUMENT_CHECKPOINT_INVALID'});
  await assert.rejects(replace.assemble(book,{...args,replaceRange:'A1'},selection,records),{fileError:'DOCUMENT_CHECKPOINT_INVALID'});
});
