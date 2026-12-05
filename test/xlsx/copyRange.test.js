const test=require('node:test');
const assert=require('node:assert/strict');
const Excel=require('exceljs');
const engine=require('../../src/services/xlsx/engine');
const copy=require('../../src/services/xlsx/copyRange');
const {geometry}=require('../../src/services/xlsx/rangeGeometry');
const {chooseSource,matchesStructure}=require('../../src/services/xlsx/sourceCopy');
const policy=require('../../src/services/xlsx/policy');
const fileId='0123456789abcdef01234567';
const file={storage:'private',originalName:'input.xlsx',fileId};
async function workbook(fill) {
  const wb=new Excel.Workbook();
  fill(wb.addWorksheet('Source'),wb.addWorksheet('Target'),wb);
  return engine.load(Buffer.from(await wb.xlsx.writeBuffer()));
}
function job(book,sourceRange,destination,fromSheet='Source',sheetName='Target') {
  const selection={fileId,sourceChecksum:book.checksum};
  const args={...selection,fromSheet,sheetName,sourceRange,destination};
  const records=[...copy.chunks(book,args,selection)].map(r=>({...r,hash:engine.hash(r.xml)}));
  return {args,selection,records};
}
async function paste(book,src,dst,from,sheet) {
  const {args,selection,records}=job(book,src,dst,from,sheet);
  const result=await copy.assemble(book,args,selection,records), wb=new Excel.Workbook();
  await wb.xlsx.load(result.buffer);
  return {wb,report:result.report,saved:engine.load(result.buffer)};
}

test('copies a rectangle across sheets, preserving cell styles and translating relative, absolute and mixed references',async()=>{
  const book=await workbook((s,t,wb)=>{
    s.addRow(['Item','Quantity','Price','Total']);
    s.addRow([2,3,4.5,{formula:'round( B2 * C2 , 2 )',result:-1}]);
    s.getCell('C2').numFmt=s.getCell('D2').numFmt='0.00';
    s.getCell('A1').font={bold:true};s.autoFilter='A1:D2';
    s.getCell('E2').value={formula:"$A2*0+C$1*0+$B$2+'Source'!b2",result:-20};
    s.getCell('C1').value=2;
    t.getCell('B4').value=7;
    t.getCell('B2').value=1;t.getCell('D1').value=3;
    wb.addWorksheet('Summary').getCell('A1').value={formula:"Target!E4*2",result:-1};
  });
  const {wb,report}=await paste(book,'A1:E2','B3');
  const t=wb.getWorksheet('Target');
  assert.equal(t.getCell('B3').font.bold,true);
  assert.equal(t.getCell('B4').value,2);
  assert.equal(t.getCell('D4').numFmt,'0.00');
  assert.equal(t.getCell('E4').formula,'round( C4 * D4 , 2 )');
  assert.equal(t.getCell('E4').result,13.5);
  assert.equal(t.getCell('F4').formula,"$A4*0+D$1*0+$B$2+'Source'!c4");
  assert.equal(wb.getWorksheet('Summary').getCell('A1').result,27);
  assert.equal(wb.getWorksheet('Source').getCell('D2').result,13.5);
  assert.equal(report.destinationRange,'B3:F4');assert.equal(report.copiedFormulas,2);assert.equal(report.copiedCells,10);
});

test('overlapping copies in both directions use a snapshot, clear blanks and preserve cells beyond the exact rectangle',async()=>{
  const book=await workbook(s=>{
    s.addRow([1,2,3,4,5]);s.addRow([10,null,30,40,50]);s.addRow([100,200,300,400,500]);
    s.getCell('A1').numFmt='0.00';s.getCell('E1').font={italic:true};
  });
  let {wb}=await paste(book,'A1:C2','B2','Source','Source');
  const s=wb.getWorksheet('Source');
  assert.deepEqual([s.getCell('B2').value,s.getCell('C2').value,s.getCell('D2').value],[1,2,3]);
  assert.deepEqual([s.getCell('B3').value,s.getCell('C3').value,s.getCell('D3').value],[10,null,30]);
  assert.equal(s.getCell('B2').numFmt,'0.00');assert.equal(s.getCell('E1').font.italic,true);
  wb=(await paste(book,'B2:D3','A1','Source','Source')).wb;
  assert.deepEqual(wb.getWorksheet('Source').getRow(1).values.slice(2),[30,40,4,5]);
  assert.equal(wb.getWorksheet('Source').getCell('A1').value,null);
});

test('copies native dates and booleans and keeps the original number formats and unrelated data',async()=>{
  const date=new Date(Date.UTC(2026,10,30));
  const book=await workbook((s,t)=>{
    s.getCell('B1').value=date;s.getCell('B1').numFmt='yyyy-mm-dd';
    s.getCell('B2').value=false;t.getCell('A3').value=true;
    t.getCell('D2').value='outside';t.getCell('D2').font={italic:true};
  });
  const {wb}=await paste(book,'B1:B2','A2');
  const t=wb.getWorksheet('Target');
  assert.deepEqual(t.getCell('A2').value,date);assert.equal(t.getCell('A2').numFmt,'yyyy-mm-dd');
  assert.equal(t.getCell('A3').value,false);assert.equal(t.getCell('D2').value,'outside');
  assert.equal(t.getCell('D2').font.italic,true);
});

test('updates shared string counts and removes only overwritten strings with no remaining references',async()=>{
  const book=await workbook((s,t)=>{
    s.getCell('A1').value={richText:[{font:{bold:true},text:'Rich'},{text:' text'}]};
    s.getCell('A2').value='also used';
    t.getCell('C2').value='overwritten private string';t.getCell('C3').value='also used';t.getCell('F5').value='keep';
  });
  const {wb,saved}=await paste(book,'A1:A2','C2');
  const text=engine.xmlOf(saved.parts,'xl/sharedStrings.xml');
  assert.doesNotMatch(text,/overwritten private string/);
  assert.match(text,/count="5"/);assert.match(text,/uniqueCount="3"/);
  const t=wb.getWorksheet('Target');assert.equal(t.getCell('C2').value.richText[0].font.bold,true);
  assert.equal(t.getCell('C3').value,'also used');assert.equal(t.getCell('F5').value,'keep');
});

test('handles a wholly empty target, sparse rows, dimensions and cleared expressions whose dependents must recalculate',async()=>{
  const book=await workbook((s,t)=>{
    s.getCell('A1').value=4;s.getCell('B3').value={formula:'A1*2',result:111};
    t.getCell('A1').value={formula:'D5*2',result:18};
    t.getCell('D5').value={formula:'9',result:9};t.getRow(5).height=41;t.getRow(10).height=32;
  });
  const {wb,saved}=await paste(book,'A1:B3','C4');
  const t=wb.getWorksheet('Target');assert.equal(t.getCell('C4').value,4);
  assert.equal(t.getCell('D5').value,null);assert.equal(t.getRow(5).height,41);
  assert.deepEqual(t.getCell('D6').value,{formula:'C4*2',result:8});
  assert.equal(t.getCell('A1').result,0);assert.equal(t.getRow(10).height,32);
  assert.match(engine.xmlOf(saved.parts,book.sheets[1].path),/<dimension ref="A1:D10"/);
  const empty=await workbook(s=>{s.getCell('A1').value=2;});
  const out=await paste(empty,'A1','XFD1048576');
  assert.equal(out.wb.getWorksheet('Target').getCell('XFD1048576').value,2);
});

test('copies inherited row and column styles on empty and populated cells across different defaults',async()=>{
  const book=await workbook((s,t)=>{
    s.getRow(2).height=24;s.getRow(2).numFmt='0.000';s.getColumn(2).numFmt='0%';s.getCell('B1').value=0.5;
    t.getColumn(4).numFmt='0.00';t.getCell('D2').value=12;t.getCell('E3').value=99;
  });
  const {wb}=await paste(book,'A1:B2','D2');
  const t=wb.getWorksheet('Target');assert.equal(t.getCell('D2').value,null);
  assert.equal(t.getCell('E2').numFmt,'0%');assert.equal(t.getCell('E2').value,0.5);
  assert.equal(t.getCell('D3').numFmt,'0.000');assert.equal(t.getCell('E3').numFmt,'0.000');
});

test('materializes shared formulas without changing their source group, and refuses overlapping group writes',async()=>{
  const book=await workbook(s=>{
    s.getCell('A1').value=4;s.getCell('A2').value=8;
    s.fillFormula('B1:B2','A1+1',[5,9],'shared');
  });
  const {wb}=await paste(book,'A1:B2','C1');
  const t=wb.getWorksheet('Target');
  assert.deepEqual(t.getCell('D2').value,{formula:'C2+1',result:9});
  assert.equal(wb.getWorksheet('Source').getCell('B2').value.sharedFormula,'B1');
  await assert.rejects(paste(book,'A1','B2','Source','Source'),{fileError:'XLSX_COPY_RANGE_FEATURE'});
});

test('refuses intersecting metadata or protected destinations and keeps unrelated objects intact',async()=>{
  const book=await workbook((s,t)=>{
    s.getCell('A1').value=2;s.mergeCells('C4:D5');
    s.getCell('F2').dataValidation={type:'whole',operator:'greaterThan',formulae:[2]};
    t.addTable({name:'Costs',ref:'B2',headerRow:true,columns:[{name:'A'},{name:'B'}],rows:[[1,2]]});
  });
  for(const [from,dest] of [['C4','A1'],['D5','A1'],['F2','A1'],['A1','C3']])
    await assert.rejects(paste(book,from,dest),{fileError:'XLSX_COPY_RANGE_FEATURE'});
  assert.equal((await paste(book,'A1','H9')).wb.getWorksheet('Target').getCell('H9').value,2);
  const guarded=await workbook((s,t)=>{s.getCell('C4').value=3;t.sheetProtection={sheet:true};});
  await assert.rejects(paste(guarded,'C4','A1'),{fileError:'XLSX_WORKBOOK_PROTECTED'});
});

test('avoids invalid ranges, out-of-grid formula translation, cycles, incorrect checkpoints and mismatched publication',async()=>{
  for(const [a,b] of [['A1:B2','XFD1048576'],['A1:B2','C1:C2'],['A2:A1','B1'],['A1:A50001','A1']])
    assert.throws(()=>geometry(a,b),{fileError:'XLSX_COPY_RANGE_POSITION'});
  const book=await workbook((s,t)=>{s.getCell('B2').value={formula:'A1',result:1};t.getCell('B2').value={formula:"Source!B2",result:1};});
  await assert.rejects(paste(book,'B2','A1'),{fileError:'XLSX_FORMULA_REFERENCE'});
  const circular=await workbook((s,t)=>{s.getCell('A1').value={formula:"Target!$B$1",result:1};});
  await assert.rejects(paste(circular,'A1','B1'),e=>e.fileError.startsWith('XLSX_FORMULA_CYCLE'));
  const j=job(book,'B2','C3');
  assert.equal([...copy.chunks(book,j.args,j.selection,1)].length,0);
  await assert.rejects(copy.assemble(book,{...j.args,destination:'D4'},j.selection,j.records),{fileError:'DOCUMENT_CHECKPOINT_INVALID'});
  await assert.rejects(copy.assemble(book,j.args,{...j.selection,fileId:'other'},j.records),{fileError:'XLSX_SOURCE_CHANGED'});
  const out=await copy.assemble(book,j.args,j.selection,j.records), plan={operation:'copy_range',...j.args};
  assert.equal(matchesStructure(plan,out.report),true);
  for (const patch of [{rangeVerified:false},{sourceRange:'A1'},{destinationRange:'A1'},{copiedCells:2},{copiedFormulas:100}])
    assert.equal(matchesStructure(plan,{...out.report,...patch}),false);
});

test('binds sheet names, scope and the user filename in a new chat and in history',()=>{
  const prompt='Скопіюй діапазон A1:D2 з аркуша «Витрати листопада» у клітинку B3 на аркуші «Контроль» й поверни файл під назвою GPTiti_copy_range_test.xlsx.';
  const args={sourceFileId:fileId,operation:'copy_range',fromSheet:'Витрати листопада',sheetName:'Контроль',sourceRange:'A1:D2',destination:'B3',requestedFilename:'GPTiti_copy_range_test.xlsx'};
  assert.deepEqual(chooseSource(prompt,[file],[]),args);
  assert.deepEqual(chooseSource(prompt,[],[{attachments:[file]}]),args);
  assert.deepEqual(policy.toolsForTurn({xlsxEditPlan:args}).map(t=>t.function.name),['inspect_xlsx','copy_xlsx_range']);
  for (const message of ['On sheet Source copy range A1:B2 to D3:E4.','На аркуші Source скопіюй A1:B2 у D3.','На листе Source скопируй диапазон A1:B2 в D3.','Na arkuszu Source skopiuj zakres A1:B2 do D3.'])
    assert.deepEqual(chooseSource(message,[file],[]),{sourceFileId:fileId,operation:'copy_range',sheetName:'Source',fromSheet:'Source',sourceRange:'A1:B2',destination:'D3'});
  for (const message of ['Copy A1:B2 to B3.','Copy A1:B2 from sheet Source to C2:D44 on sheet Target.','On sheet Source copy A1 to B3 and delete rows 1–3.','On sheet Source copy A1 from sheet Other to B1.'])
    assert.ok(chooseSource(message,[file],[])?.error);
  assert.equal(chooseSource('Explain how to copy range A1:B2 to B3 on sheet Source.',[file],[]),null);
});

test('a cross-sheet copy of date parts uses the 1904 epoch and translates its formatted date source', async () => {
  const book = await workbook((source, target, wb) => {
    wb.properties.date1904 = true;
    source.getCell('A1').value = 59;
    source.getCell('A1').numFmt = 'yyyy-mm-dd';
    source.getCell('B1').value = {formula:'DAY(A1)',result:29};
    source.getCell('C1').value = {formula:'YEAR(A1)',result:1904};
  });
  const {wb, saved} = await paste(book, 'A1:C1', 'B3');
  assert.equal(wb.properties.date1904, true);
  const target = wb.getWorksheet('Target');
  assert.equal(target.getCell('B3').numFmt, 'yyyy-mm-dd');
  assert.equal(target.getCell('C3').formula, 'DAY(B3)');
  assert.equal(target.getCell('D3').formula, 'YEAR(B3)');
  const {items} = engine.inspect(saved,{sheet:'Target',range:'B3:D3',where:null,offset:0});
  assert.deepEqual(items[0].cells.map(cell => cell.value), [59,29,1904]);
});
