// Append one visible blank worksheet. Keep each original worksheet part byte-for-byte.
const engine = require('./engine');
const {hash} = engine;
const {validSheetName} = require('../files/office');
const {fail} = require('../files/validation');
const {main,key,updateAppProperties} = require('./structureXml');
const {registerSheet,verifySheets} = require('./sheetRegistration');
const blank = `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="${main}"><sheetData/></worksheet>`;
function verifyRequest(book, args, selection) {
  if (book.checksum !== args.sourceChecksum || selection?.sourceChecksum !== book.checksum ||
      selection.fileId !== args.fileId) throw fail('XLSX_SOURCE_CHANGED');
  if (!validSheetName(args.sheetName)) throw fail('XLSX_APPEND_NAME_REQUIRED');
  if (book.sheets.some(s=>key(s.name)===key(args.sheetName))) throw fail('XLSX_SHEET_EXISTS');
  if (book.sheets.length >= 256) throw fail('XLSX_RESOURCE_LIMIT');
}
function* chunks(book,args,selection,cursor=0) {
  verifyRequest(book,args,selection);
  if (cursor === 1) return;
  if (cursor !== 0) throw fail('DOCUMENT_CHECKPOINT_INVALID');
  yield {cursor:0,processed:1,total:1,start:0,end:0,xml:blank,matched:1,changed:1,formulaSkipped:0,nonNumericSkipped:0};
}

async function assemble(book,args,selection,records) {
  verifyRequest(book,args,selection);
  const saved = records?.[0];
  if (records?.length !== 1 || saved.cursor !== 0 || saved.processed !== 1 || saved.total !== 1 ||
      saved.xml !== blank || saved.hash !== hash(blank) || saved.matched !== 1 || saved.changed !== 1) throw fail('DOCUMENT_CHECKPOINT_INVALID');
  const {parts,part}=registerSheet(book,args.sheetName);
  parts.set(part,Buffer.from(saved.xml));
  updateAppProperties(parts,book.sheets.map(s=>s.name),{sheetName:args.sheetName});
  const {buffer,verified}=await engine.writeVerified(parts);
  verifySheets(book,verified,args.sheetName,part);
  if (engine.sheetData(verified,args.sheetName).rows.length) throw fail('XLSX_VERIFICATION_FAILED');
  return {buffer,report:{version:1,operation:'append_sheet',sheetName:args.sheetName,sheetCount:verified.sheets.length,
    sourceChecksum:book.checksum,resultChecksum:hash(buffer),matched:1,changed:1,chunks:1,addedSheets:1,
    originalSheetsByteIdentical:true,otherPartsByteIdentical:true,structuralChecksPassed:true}};
}
module.exports = {load:engine.load,hash,chunks,assemble};
