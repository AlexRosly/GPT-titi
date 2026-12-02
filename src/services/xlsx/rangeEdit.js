const engine=require('./engine');
const {isDeepStrictEqual}=require('node:util');
const formulas=require('./formulaEdit');
const {layout,paste}=require('./copyRangeXml');
const {geometry,fillGeometry}=require('./rangeGeometry');
const {key,main,metadata,checkProtection}=require('./structureXml');
const {validSheetName}=require('../files/office');
const {fail}=require('../files/validation');

const invalid=()=>{throw fail('XLSX_VERIFICATION_FAILED');};
const checkpointError=()=>{throw fail('DOCUMENT_CHECKPOINT_INVALID');};

function verify(original,book,plan,target,bounds,expected) {
  let verifiedFormulas=0;
  for (const info of book.sheets) {
    const sheet=engine.sheetData(book,info.name,{readShared:true});
    const inTarget=info.path===target.path;
    const states=plan.sheets.get(info.name.toUpperCase()).cells;
    const changed=!original.parts.get(info.path).equals(book.parts.get(info.path));
    const before=changed && engine.sheetData(original,info.name,{readShared:true});
    let oldIndex=0;
    const inBlock=(row,column)=>inTarget && row>=bounds.r1 && row<=bounds.r2 && column>=bounds.c1 && column<=bounds.c2;
    const checked=new Set();
    for (const row of sheet.rows) {
      const values=engine.cells(book,sheet.xml.slice(row.start,row.end),row.r,sheet.shared);
      const oldRow=before && before.rows[oldIndex];
      if (oldRow && oldRow.r<row.r) invalid();
      const previous=oldRow?.r===row.r?engine.cells(original,before.xml.slice(oldRow.start,oldRow.end),row.r,before.shared):new Map();
      if (oldRow?.r===row.r) oldIndex++;
      for (const cell of values.values()) {
        if (cell.formula) {
          const state=states.get(cell.ref);
          if (!state?.formula || state.result!==cell.value || cell.value==='#REF!' && cell.type!=='e') invalid();
          verifiedFormulas++;
        }
        if (!inBlock(row.r,cell.col)) {
          if (before) {
            const old=previous.get(cell.col);
            if (!old || old.style!==cell.style || old.formula!==cell.formula ||
                (cell.formula?!isDeepStrictEqual(cell.definition,old.definition):cell.type!==old.type || cell.value!==old.value)) invalid();
            previous.delete(cell.col);
          }
          continue;
        }
        const want=expected.get(cell.ref);
        if (!want || (cell.style??target.inherited(row.r,cell.col))!==want.style) invalid();
        if (want.expression!==undefined) {
          if (cell.definition?.type!=='normal' || cell.definition.expression!==want.expression) invalid();
        } else if (cell.formula || cell.type!==want.type || cell.value!==want.value) invalid();
        checked.add(cell.ref);
      }
      for (const col of previous.keys()) if (!inBlock(row.r,col)) invalid();
    }
    if (before && oldIndex!==before.rows.length) invalid();
    if (inTarget && checked.size!==expected.size) invalid();
  }
  return verifiedFormulas;
}

module.exports=function rangeEdit(operation) {
  const filling=operation==='fill_range';
  function resolve(book,args,selection) {
    if (args.sourceChecksum!==book.checksum || selection?.sourceChecksum!==book.checksum || selection.fileId!==args.fileId)
      throw fail('XLSX_SOURCE_CHANGED');
    const fromName=filling?args.sheetName:args.fromSheet;
    if (!validSheetName(fromName) || !validSheetName(args.sheetName))
      throw fail(filling?'XLSX_FILL_RANGE_POSITION':'XLSX_COPY_RANGE_POSITION');
    const names=new Map(book.sheets.map(s=>[key(s.name),s]));
    if (names.size!==book.sheets.length || new Set(book.sheets.map(s=>s.name.toUpperCase())).size!==names.size ||
        new Set(book.sheets.map(s=>s.path)).size!==names.size) throw fail('XLSX_STRUCTURE_METADATA');
    const source=names.get(key(fromName)), target=names.get(key(args.sheetName));
    if (!source || !target) throw fail('XLSX_SHEET_NOT_FOUND');
    const bounds=filling?fillGeometry(args.fillRange,args.direction):geometry(args.sourceRange,args.destination);
    return {source,target,bounds};
  }
  const checkpoint=a=>JSON.stringify(filling
    ? [operation,a.fileId,a.sourceChecksum,a.sheetName,a.fillRange,a.direction]
    : [operation,a.fileId,a.sourceChecksum,a.fromSheet,a.sourceRange,a.sheetName,a.destination]);
  function* chunks(book,args,selection,cursor=0) {
    resolve(book,args,selection);
    if (cursor===1) return;
    if (cursor!==0) checkpointError();
    yield {cursor:0,processed:1,total:1,start:0,end:0,xml:checkpoint(args),matched:1,changed:1,formulaSkipped:0,nonNumericSkipped:0};
  }

  async function assemble(book,args,selection,records) {
    const {source,target,bounds}=resolve(book,args,selection), marker=checkpoint(args), record=records?.[0];
    if (records?.length!==1 || record?.cursor!==0 || record.processed!==1 || record.total!==1 ||
        record.start!==0 || record.end!==0 || record.matched!==1 || record.changed!==1 ||
        record.xml!==marker || record.hash!==engine.hash(marker)) checkpointError();
    const parts=new Map(book.parts);
    checkProtection(parts,metadata(engine.xmlOf(parts,'xl/workbook.xml'),main,'workbook'));
    const fromSheet=engine.sheetData(book,source.name,{readShared:true});
    const toSheet=source.path===target.path?fromSheet:engine.sheetData(book,target.name,{readShared:true});
    let destination, result;
    try {
      const original=layout(book,fromSheet,bounds.from,false);
      destination=layout(book,toSheet,bounds.to,true);
      result=paste(book,original,destination,bounds);
    } catch (error) {
      if (filling && error.fileError==='XLSX_COPY_RANGE_FEATURE') throw fail('XLSX_FILL_RANGE_FEATURE');
      throw error;
    }
    parts.set(target.path,result.updated);
    engine.removeCalcChain(parts);
    const plan=formulas.calculateCaches({...book,parts},true);
    if (result.sourceStrings || result.removedStrings.size)
      require('./gridDeleteStrings').reconcileSharedStrings(book,parts,result.removedStrings);
    const {buffer,verified}=await engine.writeVerified(parts);
    const verifiedFormulas=verify(book,verified,plan,destination,bounds.to,result.expected);
    const details=filling
      ? {fillRange:bounds.fillRange,direction:args.direction,filledCells:bounds.filledCells,filledFormulas:result.copiedFormulas}
      : {fromSheet:args.fromSheet,sourceRange:bounds.sourceRange,destination:bounds.destination,destinationRange:bounds.destinationRange,
        copiedCells:bounds.size,copiedFormulas:result.copiedFormulas};
    return {buffer,report:{version:1,operation,sheetName:args.sheetName,...details,
      verifiedFormulas,checkedSheets:1,rangeVerified:true,sourceChecksum:book.checksum,resultChecksum:engine.hash(buffer),
      chunks:1,matched:1,changed:1,structuralChecksPassed:true,otherPartsByteIdentical:true}};
  }
  return {load:engine.load,hash:engine.hash,chunks,assemble};
};
