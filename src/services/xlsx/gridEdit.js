// Durable whole-row and whole-column edits share the coordinate mapping, numerical verification and publication contract.
const engine = require('./engine');
const formulaEdit = require('./formulaEdit');
const {fail} = require('../files/validation');
const {validSheetName} = require('../files/office');
const {key} = require('./structureXml');
const {rowReferences,columnReferences,validPosition,lastColumn,unsupported} = require('./rowReferences');
const {adjustParts} = require('./gridEditParts');
const invalid = () => {throw fail('XLSX_VERIFICATION_FAILED');};
const checkpointError = () => {throw fail('DOCUMENT_CHECKPOINT_INVALID');};

function targetSheet(book,args,selection,first,invalidPosition,limit) {
  if (book.checksum!==args.sourceChecksum || selection?.sourceChecksum!==book.checksum || selection.fileId!==args.fileId)
    throw fail('XLSX_SOURCE_CHANGED');
  if (!validSheetName(args.sheetName) || !validPosition(first,args.count,limit)) throw fail(invalidPosition);
  if (new Set(book.sheets.map(s=>key(s.name))).size!==book.sheets.length ||
      new Set(book.sheets.map(s=>s.name.toUpperCase())).size!==book.sheets.length ||
      new Set(book.sheets.map(s=>s.path)).size!==book.sheets.length) unsupported();
  const sheet=book.sheets.find(s=>key(s.name)===key(args.sheetName));
  if (!sheet) throw fail('XLSX_SHEET_NOT_FOUND');
  return sheet;
}
function calculateCaches(book,allowRefError) {
  // This uses the same numeric evaluator as formula edits. Calculate across all tabs,
  // including dependencies whose text did not change, without trusting input caches.
  const plan=formulaEdit.build(book,new Map(),{sheet:null},{allowRefError});
  for (const state of plan.sheets.values()) {
    for (const item of state.cells.values()) {
      if (!item.formula || item.result===item.cell.value && (item.result!=='#REF!' || item.cell.type==='e')) continue;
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

function verifyCells(original,output,target,refs,calculation) {
  let verifiedFormulas=0, removedStoredRows=0, removedStoredCells=0, referenceErrorFormulas=0;
  if (original.sheets.length!==output.sheets.length) invalid();
  for (const [i,info] of original.sheets.entries()) {
    if (info.name!==output.sheets[i].name || info.path!==output.sheets[i].path) invalid();
    const before=engine.sheetData(original,info.name,{readShared:true}), after=engine.sheetData(output,info.name,{readShared:true});
    const expected=calculation.sheets.get(info.name.toUpperCase()).cells;
    let index=0;
    for (const old of before.rows) {
      const newRow=info.path===target.path?refs.row(old.r):old.r;
      if (newRow===null) { removedStoredRows++; continue; }
      const row=after.rows[index++];
      if (row?.r!==newRow) invalid();
      const source=engine.cells(original,before.xml.slice(old.start,old.end),old.r,before.shared);
      const saved=engine.cells(output,after.xml.slice(row.start,row.end),row.r,after.shared);
      let kept=0;
      for (const [column,cell] of source) {
        const mappedColumn=info.path===target.path?refs.column(column):column;
        if (mappedColumn===null) { removedStoredCells++; continue; }
        kept++;
        const result=saved.get(mappedColumn);
        if (!result || cell.style!==result.style || cell.formula!==result.formula) invalid();
        if (cell.formula) {
          const expression=refs.expression(cell.definition.expression,info.name);
          if (result.definition?.expression!==expression || result.value!==expected.get(result.ref)?.result) invalid();
          if (result.value==='#REF!') {
            if (result.type!=='e') invalid();
            referenceErrorFormulas++;
          }
          verifiedFormulas++;
        } else if (result.type!==cell.type || result.value!==cell.value) invalid();
      }
      if (kept!==saved.size) invalid();
    }
    if (index!==after.rows.length) invalid();
  }
  return {verifiedFormulas,removedStoredRows,removedStoredCells,referenceErrorFormulas};
}

module.exports = function gridAdapter(operation) {
  const field=require('./policy').structureFor({operation}).field;
  const deleting=field.startsWith('first'), columns=field.endsWith('Column');
  const invalidPosition=columns && deleting?'XLSX_DELETE_COLUMN_POSITION':
    columns?'XLSX_COLUMN_POSITION':deleting?'XLSX_DELETE_POSITION':'XLSX_INSERT_POSITION';
  const limit=columns?lastColumn:undefined;
  const checkpoint=args=>JSON.stringify([operation,args.sourceChecksum,args.sheetName,args[field],args.count]);
  function* chunks(book,args,selection,cursor=0) {
    targetSheet(book,args,selection,args[field],invalidPosition,limit);
    if (cursor===1) return;
    if (cursor!==0) checkpointError();
    yield {cursor:0,processed:1,total:1,start:0,end:0,xml:checkpoint(args),matched:1,changed:1,formulaSkipped:0,nonNumericSkipped:0};
  }
  async function assemble(book,args,selection,records) {
    const first=args[field], target=targetSheet(book,args,selection,first,invalidPosition,limit);
    const saved=records?.[0], payload=checkpoint(args);
    if (records?.length!==1 || saved?.cursor!==0 || saved.processed!==1 || saved.total!==1 ||
        saved.matched!==1 || saved.changed!==1 || saved.xml!==payload || saved.hash!==engine.hash(payload)) checkpointError();
    const refs=columns?columnReferences(book,target.name,first,args.count,deleting):rowReferences(book,target.name,first,args.count,deleting);
    const stats={updatedCellFormulas:0};
    let parts;
    try {
      parts=adjustParts(book,target,args,refs,stats);
    } catch (error) {
      if (deleting && error.fileError==='XLSX_INSERT_DEPENDENCY') throw fail('XLSX_DELETE_DEPENDENCY');
      throw error;
    }
    const calculation=calculateCaches({...book,parts},deleting || columns);
    if (deleting) require('./gridDeleteStrings').compactSharedStrings(book,parts,target,refs);
    const {buffer,verified}=await engine.writeVerified(parts);
    const {verifiedFormulas,removedStoredRows,removedStoredCells,referenceErrorFormulas}=verifyCells(book,verified,target,refs,calculation);
    const action={[field]:first};
    if (deleting) {
      action.referenceErrorFormulas=referenceErrorFormulas;
      if (columns) Object.assign(action,{deletedColumns:args.count,removedStoredCells});
      else Object.assign(action,{deletedRows:args.count,removedStoredRows});
    } else action[columns?'insertedColumns':'insertedRows']=args.count;
    return {buffer,report:{version:1,operation,sheetName:args.sheetName,...action,
      checkedSheets:1,sheetCount:book.sheets.length,verifiedFormulas,...stats,
      sourceChecksum:book.checksum,resultChecksum:engine.hash(buffer),matched:1,changed:1,chunks:1,
      [columns?'columnMappingVerified':'rowMappingVerified']:true,otherPartsByteIdentical:true,structuralChecksPassed:true}};
  }
  return {load:engine.load,hash:engine.hash,chunks,assemble};
};
