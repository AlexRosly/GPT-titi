const test = require('node:test');
const assert = require('node:assert/strict');
const ExcelJS = require('exceljs');
const JSZip = require('jszip');
const engine = require('../../src/services/xlsx/engine');
const {main,metadata,children,attr} = require('../../src/services/xlsx/structureXml');

const part = 'xl/workbook.xml';
const dateFormula = {type:'set_formula',range:'B1',formula:'=DATE(2024,1,A1*3)'};
async function fixture(rewrite) {
  const wb = new ExcelJS.Workbook(), sheet = wb.addWorksheet('Dates');
  sheet.getCell('A1').value=1.4;
  sheet.getCell('A1').numFmt='0';
  sheet.getCell('B1').value={formula:'DATE(2024,1,A1*3)',result:45294};
  const zip=await JSZip.loadAsync(await wb.xlsx.writeBuffer());
  zip.file(part,rewrite(await zip.file(part).async('string')));
  return engine.load(await zip.generateAsync({type:'nodebuffer'}));
}

const inspect = (book,range) => engine.inspect(book,{sheet:'Dates',range,where:null,offset:0});
async function edit(book,range,operation) {
  const {selection}=inspect(book,range);
  const args={sourceChecksum:book.checksum,selectionId:selection.id,expectedRows:1,operations:[operation]};
  const records=[...engine.chunks(book,args,selection)].map(chunk=>({...chunk,hash:engine.hash(chunk.xml)}));
  const {buffer,report}=await engine.assemble(book,args,selection,records);
  return {saved:engine.load(buffer),report};
}

test('fullPrecision on the real calcPr prevents publication of raw date results, including after a value edit', async () => {
  const book=await fixture(xml=>xml.replace('<workbookPr ','<workbookPr date1904=" true " ')
    .replace(/<calcPr[^>]*\/>/,'<s:calcPr xmlns:s="'+main+'" fullPrecision = " false " calcMode="auto"/>'));
  assert.equal(inspect(book,'A1').dateSystem,'1904');
  await assert.rejects(edit(book,'B1',dateFormula),/XLSX_FORMULA_PRECISION_AS_DISPLAYED/);
  const {saved,report}=await edit(book,'A1',{type:'set_value',column:'A',value:1.6,expected:null});
  assert.equal(report.valueRecalculation.verifiedCount,0);
  assert.equal(report.valueRecalculation.unverifiedCount,1);
  assert.equal(report.valueRecalculation.unverifiedSample[0].reason,'XLSX_FORMULA_PRECISION_AS_DISPLAYED');
  assert.equal(inspect(saved,'B1').items[0].cells[0].value,null);
  const root=metadata(engine.xmlOf(saved.parts,part),main,'workbook');
  const props=children(root,main,'calcPr');
  assert.equal(props.length,1);
  assert.equal(props[0].prefix,'s');
  assert.equal(attr(props[0],'fullPrecision').trim(),'false');
  assert.equal(attr(props[0],'calcMode'),'auto');
  assert.equal(attr(props[0],'forceFullCalc'),'1');
});

test('a calcPr lookalike inside an extension does not set workbook precision or receive calculation flags', async () => {
  const extension='<extLst><ext uri="urn:sample"><calcPr xmlns="urn:sample" fullPrecision="0"/></ext></extLst>';
  const book=await fixture(xml=>xml.replace(/<calcPr[^>]*\/>/,'').replace('</workbook>',extension+'</workbook>'));
  const {saved}=await edit(book,'B1',dateFormula);
  assert.equal(inspect(saved,'B1').items[0].cells[0].value,45295);
  const xml=engine.xmlOf(saved.parts,part),root=metadata(xml,main,'workbook');
  assert.ok(xml.includes(extension));
  const [calc]=children(root,main,'calcPr'),[extensions]=children(root,main,'extLst');
  assert.equal(attr(calc,'fullCalcOnLoad'),'1');
  assert.ok(calc.start<extensions.start);
});
