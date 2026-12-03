const test=require('node:test');
const assert=require('node:assert/strict');
const Excel=require('exceljs');
const adapter=require('../../src/services/xlsx/filterRange');
const engine=require('../../src/services/xlsx/engine');
const {filterGeometry}=require('../../src/services/xlsx/filterGeometry');
const {main,metadata,children,attr}=require('../../src/services/xlsx/structureXml');

const fileId='0123456789abcdef01234567';
const clear={filterMode:'clear'};
const numeric={filterMode:'apply',filterColumn:'D',filterOperator:'gte',filterValue:3};
async function make(setup) {
  const w=new Excel.Workbook(),data=w.addWorksheet("O'Brien"),summary=w.addWorksheet('Summary');
  for (const [row,name,num] of [[3,'Product','Count'],[4,'First',3],[6,'Second',2],[7,'Third',4]]) {
    data.getCell('C'+row).value=name;
    data.getCell('D'+row).value=num;
  }
  data.getCell('F6').value='outside column';
  summary.getCell('A1').value={formula:"SUM('O''Brien'!D4:D7)",result:9};
  if(setup) setup(data,summary);
  return adapter.load(Buffer.from(await w.xlsx.writeBuffer()));
}

function prepare(book,conditions) {
  const selection={fileId,sourceChecksum:book.checksum};
  const args={...selection,sheetName:"O'Brien",filterRange:'C3:D7',...conditions};
  const records=[...adapter.chunks(book,args,selection)].map(row=>({...row,hash:adapter.hash(row.xml)}));
  return {args,records,selection};
}
async function run(book,conditions) {
  const {args,records,selection}=prepare(book,conditions);
  const {buffer,report}=await adapter.assemble(book,args,selection,records);
  return {buffer,report,book:adapter.load(buffer)};
}
function xml(book) {
  return engine.xmlOf(book.parts,book.sheets[0].path);
}
const asXml=(s)=>metadata(s,main,'worksheet');
function inspect(book) {
  const w=asXml(xml(book));
  const dropdown=children(w,main,'autoFilter')[0];
  const data=children(w,main,'sheetData')[0];
  return {dropdown,hidden:children(data,main,'row').filter(n=>attr(n,'hidden')==='1').map(n=>Number(attr(n,'r')))};
}
async function withXml(book,fn) {
  const parts=new Map(book.parts),name=book.sheets[0].path;
  parts.set(name,Buffer.from(fn(xml(book))));
  return adapter.load((await engine.writeVerified(parts)).buffer);
}
const rejects=code=>err=>err.fileError===code;

test('writes a native numeric criterion, hidden rows and local filter name; preserves records on clear',async()=>{
  const original=await make((s)=>{s.getRow(7).hidden=true; s.getCell('C12').value='outside'; s.getRow(12).hidden=true;});
  const first=await run(original,numeric);
  assert.equal(first.report.verifiedFormulas,1);
  assert.equal(first.report.visibleRows,1);
  assert.deepEqual(inspect(first.book).hidden,[5,6,7,12]);
  assert.match(xml(first.book),/<filterColumn colId="1"><customFilters><customFilter operator="greaterThanOrEqual" val="3"\//);
  assert.match(engine.xmlOf(first.book.parts,'xl/workbook.xml'),/_xlnm\._FilterDatabase[^>]+localSheetId="0"[^>]*>'O''Brien'!\$C\$3:\$D\$7</);
  const repeat=await run(first.book,numeric);
  assert.equal(repeat.report.changed,0);
  assert.deepEqual(repeat.buffer,first.buffer);
  const narrowed=await run(first.book,{...numeric,filterOperator:'lt',filterValue:3});
  assert.deepEqual(inspect(narrowed.book).hidden,[4,5,7,12]);
  // Row 6 was visible after changing the criterion. Model a manual hide after applying.
  const manual=await withXml(narrowed.book,s=>s.replace('<row r="6"','<row hidden="1" r="6"'));
  const clean=await run(manual,clear);
  assert.deepEqual(inspect(clean.book).hidden,[6,7,12]);
  assert.equal(clean.report.visibleRows,2);
  assert.equal(inspect(clean.book).dropdown.children.length,0);
  assert.equal(attr(inspect(clean.book).dropdown,'ref'),'C3:D7');
  assert.doesNotMatch(xml(clean.book),/gptiti-filter-v1|filterMode="1"/);
  assert.equal((await run(clean.book,clear)).report.changed,0);
});

test('literal text with wildcard characters, case variants, ampersands and quotes is a native value list',async()=>{
  const original=await make((s)=>{
    s.autoFilter='C3:D7';
    s.getCell('C4').value='A*? & "Б"';
    s.getCell('C6').value='a*? & "б"';
    s.getCell('C7').value='AX! & "Б"';
  });
  const result=await run(original,{filterMode:'apply',filterColumn:'C',filterOperator:'eq',filterValue:'A*? & "Б"'});
  assert.deepEqual(inspect(result.book).hidden,[5,7]);
  assert.equal(attr(inspect(result.book).dropdown.children[0].children[0].children[0],'val'),'A*? & "Б"');
  assert.deepEqual((await run(result.book,clear)).report.hiddenRows,0);
});

test('recalculates formula keys before selecting rows and refuses unsupported visibility-dependent formulas',async()=>{
  const original=await make(s=>{s.getCell('D4').value={formula:'ROUND(1+2,0)',result:-10};});
  const result=await run(original,numeric);
  assert.deepEqual(inspect(result.book).hidden,[5,6]);
  assert.match(xml(result.book),/<f>ROUND\(1\+2,0\)<\/f><v>3<\/v>/u);
  const subtotal=await make((s,summary)=>{summary.getCell('B1').value={formula:"SUBTOTAL(9,'O''Brien'!D4:D7)",result:9};});
  await assert.rejects(run(subtotal,numeric),e=>Boolean(e.fileError?.startsWith('XLSX_FORMULA_')));
});

test('refuses foreign filters, conflicting ranges, merged areas and invalid checkpoints',async()=>{
  const original=await make(s=>{s.autoFilter='C3:D7';});
  const independent=await withXml(original,s=>s.replace('<sheetFormatPr','<sheetPr filterMode="1"/><sheetFormatPr'));
  const unaffected=await run(independent,clear);
  assert.equal(unaffected.report.changed,0);
  assert.deepEqual(unaffected.buffer,independent.sourceBuffer);
  await assert.rejects(run(independent,numeric),rejects('XLSX_FILTER_RANGE_FEATURE'));
  const active=await run(original,numeric);
  const external=await withXml(active.book,s=>s.replace(/<!--gptiti-filter-v1:[\s\S]*?-->/u,''));
  await assert.rejects(run(external,clear),rejects('XLSX_FILTER_RANGE_FEATURE'));
  await assert.rejects(run(original,{...numeric,filterRange:'D3:D6'}),rejects('XLSX_FILTER_RANGE_FEATURE'));
  const merged=await make(s=>s.mergeCells('C4:C5'));
  await assert.rejects(run(merged,numeric),rejects('XLSX_FILTER_RANGE_FEATURE'));
  const {args,records,selection}=prepare(original,numeric);
  await assert.rejects(adapter.assemble(original,{...args,filterValue:8},selection,records),rejects('DOCUMENT_CHECKPOINT_INVALID'));
  assert.throws(()=>[...adapter.chunks(original,args,{...selection,fileId:'other'})],rejects('XLSX_SOURCE_CHANGED'));
  assert.throws(()=>filterGeometry({...args,filterRange:'A1:D50002'}),rejects('XLSX_FILTER_RANGE_LIMIT'));
  assert.throws(()=>filterGeometry({...args,filterRange:'A1:D1'}),rejects('XLSX_FILTER_RANGE_SCOPE'));
  assert.throws(()=>filterGeometry({...args,filterColumn:'E'}),rejects('XLSX_FILTER_RANGE_SCOPE'));
});
