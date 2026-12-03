const test=require('node:test');
const assert=require('node:assert/strict');
const Excel=require('exceljs');
const sort=require('../../src/services/xlsx/sortRange');
const {sortGeometry}=require('../../src/services/xlsx/rangeGeometry');

const fileId='0123456789abcdef01234567';
async function workbook(setup) {
  const wb=new Excel.Workbook();
  setup(wb.addWorksheet('Data'),wb.addWorksheet('Summary'));
  return sort.load(Buffer.from(await wb.xlsx.writeBuffer()));
}
function job(book,sortRange,sortColumn,direction) {
  const selection={fileId,sourceChecksum:book.checksum};
  const args={...selection,sheetName:'Data',sortRange,sortColumn,direction};
  const records=[...sort.chunks(book,args,selection)].map(c=>({...c,hash:sort.hash(c.xml)}));
  return {args,selection,records};
}
async function apply(book,range,key,direction) {
  const {args,selection,records}=job(book,range,key,direction);
  const {buffer,report}=await sort.assemble(book,args,selection,records);
  const output=new Excel.Workbook();
  await output.xlsx.load(buffer);
  return {report,buffer,output,data:output.getWorksheet('Data')};
}
const code=reason=>err=>err.fileError===reason;

test('stable numeric sort moves all selected fields, cell formats and relative formulas within the rectangle',async()=>{
  const book=await workbook((s,checks)=>{
    s.addRow(['Product','Qty','Price','Amount','Outside']);
    for(const [name,qty,price] of [['First',2,7.5],['Second',4,4.5],['Third',2,3.25]]) {
      const row=s.addRow([name,qty,price]),i=row.number;
      row.getCell(4).value={formula:'ROUND($B'+i+'*C'+i+',2)',result:qty*price};
      row.getCell(5).value='position '+i;
    }
    s.getCell('C2').numFmt='0.000';
    s.getCell('C3').numFmt='0.00';
    checks.getCell('A1').value={formula:"'Data'!D2",result:15};
  });
  const {report,data,output}=await apply(book,'A2:D4','B','desc');
  assert.deepEqual([report.sortedRows,report.movedRows,report.changed,report.verifiedFormulas],[3,2,1,4]);
  assert.deepEqual([2,3,4].map(r=>data.getCell('A'+r).value),['Second','First','Third']);
  assert.deepEqual([2,3,4].map(r=>data.getCell('B'+r).value),[4,2,2]);
  assert.deepEqual([2,3,4].map(r=>data.getCell('D'+r).result),[18,15,6.5]);
  for(const r of [2,3,4]){
    assert.equal(data.getCell('D'+r).formula,'ROUND($B'+r+'*C'+r+',2)');
    assert.equal(data.getCell('E'+r).value,'position '+r);
  }
  assert.equal(data.getCell('A1').value,'Product');
  assert.equal(data.getCell('C2').numFmt,'0.00');
  assert.equal(data.getCell('C3').numFmt,'0.000');
  assert.equal(output.getWorksheet('Summary').getCell('A1').result,18);
});

test('Ukrainian text order is stable across case, blanks always last and wholly absent rows can move',async()=>{
  const book=await workbook(s=>{
    for(const [r,label,id] of [[2,'Ґава','g'],[3,'Гора','h'],[5,'гора','h2'],[6,'Акт','a'],[7,null,'empty']]) {
      s.getCell('A'+r).value=label;
      s.getCell('B'+r).value=id;
    }
    s.getCell('C3').value='outside';
  });
  for(const [direction,ids] of [['asc',['a','h','h2','g',null,'empty']],['desc',['g','h','h2','a',null,'empty']]]) {
    const {data}=await apply(book,'A2:B7','A',direction);
    assert.deepEqual([2,3,4,5,6,7].map(r=>data.getCell('B'+r).value),ids);
    assert.equal(data.getCell('C3').value,'outside');
  }
});

test('reads freshly calculated numeric formula keys, refreshes stale no-op caches and refuses position-dependent reordering',async()=>{
  const book=await workbook(s=>{
    s.getCell('A2').value=2;s.getCell('A3').value=5;
    s.getCell('B2').value={formula:'A2*3',result:100};
    s.getCell('B3').value={formula:'A3*3',result:1};
  });
  const desc=await apply(book,'A2:B3','B','desc');
  assert.deepEqual([desc.data.getCell('A2').value,desc.data.getCell('B2').result,desc.data.getCell('B3').result],[5,15,6]);
  const asc=await apply(book,'A2:B3','B','asc');
  assert.deepEqual([asc.report.movedRows,asc.report.verifiedFormulas,asc.data.getCell('B2').result,asc.data.getCell('B3').result],[0,2,6,15]);
  await assert.rejects(apply(book,'B2:B3','B','desc'),code('XLSX_SORT_RANGE_KEY'));
});

test('already sorted rows return identical original bytes and the durable checkpoint is bound to the request',async()=>{
  const book=await workbook(s=>{s.addRow([1,3]);s.addRow([2,3]);});
  const {report,buffer}=await apply(book,'A1:B2','B','desc');
  assert.deepEqual(buffer,book.sourceBuffer);
  assert.deepEqual([report.movedRows,report.changed,report.verifiedFormulas],[0,0,0]);
  const {args,selection,records}=job(book,'A1:B2','A','asc');
  assert.deepEqual([...sort.chunks(book,args,selection,1)],[]);
  await assert.rejects(sort.assemble(book,{...args,direction:'desc'},selection,records),code('DOCUMENT_CHECKPOINT_INVALID'));
  await assert.rejects(sort.assemble(book,args,selection,[{...records[0],changed:1}]),code('DOCUMENT_CHECKPOINT_INVALID'));
  await assert.rejects(sort.assemble(book,args,{...selection,fileId:'other'},records),code('XLSX_SOURCE_CHANGED'));
});

test('bounds, key and features are validated before producing a reordered file',async()=>{
  const book=await workbook(s=>{
    s.getCell('A2').value=1;s.getCell('A3').value=2;s.mergeCells('B2:C2');s.getCell('B2').value='merged';
  });
  assert.deepEqual(sortGeometry('$a$2:$c$4','$b','asc'),{area:{c1:1,c2:3,r1:2,r2:4},keyColumn:2,sortRange:'A2:C4',sortColumn:'B',sortedRows:3,direction:'asc'});
  assert.throws(()=>sortGeometry('A2:C4','D','asc'),code('XLSX_SORT_RANGE_SCOPE'));
  assert.throws(()=>sortGeometry('A1:Z99999','A','desc'),code('XLSX_SORT_RANGE_LIMIT'));
  await assert.rejects(apply(book,'A2:C3','A','desc'),code('XLSX_SORT_RANGE_FEATURE'));
  const good=await apply(book,'A2:A3','A','desc');
  assert.equal(good.data.getCell('A2').value,2);
  assert.equal(good.data.getCell('B2').value,'merged');
});
