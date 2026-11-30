// Insert whole rows by moving existing coordinates. Blank Excel rows need no sheetData entries.
const engine = require('./engine');
const formulaEdit = require('./formulaEdit');
const {fail} = require('../files/validation');
const {validSheetName} = require('../files/office');
const {key} = require('./structureXml');
const {rowReferences,validPosition,unsupported} = require('./rowReferences');
const {adjustParts} = require('./insertRowParts');
const invalid = () => {throw fail('XLSX_VERIFICATION_FAILED');};
const checkpointError = () => {throw fail('DOCUMENT_CHECKPOINT_INVALID');};

function targetSheet(book,args,selection) {
  if (book.checksum!==args.sourceChecksum || selection?.sourceChecksum!==book.checksum || selection.fileId!==args.fileId)
    throw fail('XLSX_SOURCE_CHANGED');
  if (!validSheetName(args.sheetName) || !validPosition(args.beforeRow,args.count)) throw fail('XLSX_INSERT_POSITION');
  if (new Set(book.sheets.map(s=>key(s.name))).size!==book.sheets.length ||
      new Set(book.sheets.map(s=>s.name.toUpperCase())).size!==book.sheets.length ||
      new Set(book.sheets.map(s=>s.path)).size!==book.sheets.length) unsupported();
  const sheet=book.sheets.find(s=>key(s.name)===key(args.sheetName));
  if (!sheet) throw fail('XLSX_SHEET_NOT_FOUND');
  return sheet;
}
const checkpoint=args=>JSON.stringify(['insert_rows',args.sourceChecksum,args.sheetName,args.beforeRow,args.count]);
function* chunks(book,args,selection,cursor=0) {
  targetSheet(book,args,selection);
  if (cursor===1) return;
  if (cursor!==0) checkpointError();
  yield {cursor:0,processed:1,total:1,start:0,end:0,xml:checkpoint(args),matched:1,changed:1,formulaSkipped:0,nonNumericSkipped:0};
}

function calculateCaches(book) {
  // This uses the same numeric evaluator as formula edits. Calculate across all tabs,
  // including dependencies whose text did not change, without trusting input caches.
  const plan=formulaEdit.build(book,new Map(),{sheet:null});
  for (const state of plan.sheets.values()) {
    for (const item of state.cells.values()) {
      if (!item.formula || item.result===item.cell.value) continue;
      if (!state.updates.has(item.r)) state.updates.set(item.r,[]);
      item.cacheOnly=true;
      state.updates.get(item.r).push(item);
    }
    if (!state.updates.size) continue;
    const {xml,rows,path}=state.sheet, output=[];
    let end=0;
    for (const row of rows) if (state.updates.has(row.r)) {
      output.push(xml.slice(end,row.start),formulaEdit.rewrite(book,state,row,xml.slice(row.start,row.end)));
      end=row.end;
    }
    book.parts.set(path,Buffer.from(output.join('')+xml.slice(end)));
  }
  return plan;
}

function verifyRows(original,output,target,refs,calculation) {
  let verifiedFormulas=0;
  if (original.sheets.length!==output.sheets.length) invalid();
  for (const [i,info] of original.sheets.entries()) {
    if (info.name!==output.sheets[i].name || info.path!==output.sheets[i].path) invalid();
    const before=engine.sheetData(original,info.name,{readShared:true}), after=engine.sheetData(output,info.name,{readShared:true});
    const expected=calculation.sheets.get(info.name.toUpperCase()).cells;
    if (before.rows.length!==after.rows.length) invalid();
    for (const [j,old] of before.rows.entries()) {
      const row=after.rows[j], newRow=info.path===target.path?refs.row(old.r):old.r;
      if (row.r!==newRow) invalid();
      const source=engine.cells(original,before.xml.slice(old.start,old.end),old.r,before.shared);
      const saved=engine.cells(output,after.xml.slice(row.start,row.end),row.r,after.shared);
      if (source.size!==saved.size) invalid();
      for (const [column,cell] of source) {
        const result=saved.get(column);
        if (!result || cell.style!==result.style || cell.formula!==result.formula) invalid();
        if (cell.formula) {
          const expression=refs.expression(cell.definition.expression,info.name);
          if (result.definition?.expression!==expression || result.value!==expected.get(result.ref)?.result) invalid();
          verifiedFormulas++;
        } else if (result.type!==cell.type || result.value!==cell.value) invalid();
      }
    }
  }
  return verifiedFormulas;
}

async function assemble(book,args,selection,records) {
  const target=targetSheet(book,args,selection), saved=records?.[0], payload=checkpoint(args);
  if (records?.length!==1 || saved?.cursor!==0 || saved.processed!==1 || saved.total!==1 ||
      saved.matched!==1 || saved.changed!==1 || saved.xml!==payload || saved.hash!==engine.hash(payload)) checkpointError();
  const refs=rowReferences(book,target.name,args.beforeRow,args.count), stats={updatedCellFormulas:0};
  const parts=adjustParts(book,target,args,refs,stats);
  const calculation=calculateCaches({...book,parts});
  const {buffer,verified}=await engine.writeVerified(parts);
  const verifiedFormulas=verifyRows(book,verified,target,refs,calculation);
  return {buffer,report:{version:1,operation:'insert_rows',sheetName:args.sheetName,beforeRow:args.beforeRow,
    insertedRows:args.count,checkedSheets:1,sheetCount:book.sheets.length,verifiedFormulas,...stats,
    sourceChecksum:book.checksum,resultChecksum:engine.hash(buffer),matched:1,changed:1,chunks:1,
    rowMappingVerified:true,otherPartsByteIdentical:true,structuralChecksPassed:true}};
}
module.exports={load:engine.load,hash:engine.hash,chunks,assemble};
