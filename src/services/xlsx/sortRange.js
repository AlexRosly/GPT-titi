const engine=require('./engine');
const formulas=require('./formulaEdit');
const {layout,paste}=require('./copyRangeXml');
const verify=require('./rangeVerification');
const {sortGeometry,cellAt,overlaps}=require('./rangeGeometry');
const {range}=require('./policy');
const {key,main,metadata,checkProtection,attr}=require('./structureXml');
const {validSheetName}=require('../files/office');
const {fail}=require('../files/validation');

const collator=new Intl.Collator('uk',{usage:'sort',sensitivity:'accent'});
const badRecord=()=>{throw fail('DOCUMENT_CHECKPOINT_INVALID');};
const badKey=()=>{throw fail('XLSX_SORT_RANGE_KEY');};
const feature=()=>{throw fail('XLSX_SORT_RANGE_FEATURE');};

function load(buffer) {
  return {...engine.load(buffer),sourceBuffer:buffer};
}

function resolve(book,args,selection) {
  if (args.sourceChecksum!==book.checksum || selection?.sourceChecksum!==book.checksum || selection.fileId!==args.fileId)
    throw fail('XLSX_SOURCE_CHANGED');
  if (!validSheetName(args.sheetName)) throw fail('XLSX_SORT_RANGE_SCOPE');
  const names=new Map(book.sheets.map(sheet=>[key(sheet.name),sheet]));
  if (names.size!==book.sheets.length || new Set(book.sheets.map(s=>s.name.toUpperCase())).size!==names.size ||
      new Set(book.sheets.map(s=>s.path)).size!==names.size) throw fail('XLSX_STRUCTURE_METADATA');
  const info=names.get(key(args.sheetName));
  if (!info) throw fail('XLSX_SHEET_NOT_FOUND');
  return {info,...sortGeometry(args.sortRange,args.sortColumn,args.direction)};
}

function compare(a,b,sign) {
  if (a===b) return 0;
  if (a===null) return 1;
  if (b===null) return -1;
  if (typeof a!==typeof b) return (typeof a==='number'?-1:1)*sign;
  return (typeof a==='number' ? a-b : collator.compare(a,b))*sign;
}

function orderRows(book,scope) {
  const {info,area,keyColumn,sortedRows,direction}=scope;
  const sheet=engine.sheetData(book,info.name,{readShared:true});
  const ordered=Array.from({length:sortedRows},(_,i)=>({row:area.r1+i,value:null}));
  let formulaStates, staleKey=false;
  for (const row of sheet.rows) {
    if (row.r<area.r1) continue;
    if (row.r>area.r2) break;
    const cells=engine.cells(book,sheet.xml.slice(row.start,row.end),row.r,sheet.shared);
    const cell=cells.get(keyColumn);
    if (!cell) continue;
    const record=ordered[row.r-area.r1];
    if (cell.formula) {
      // A source workbook may contain missing or stale caches. Calculate sort keys before moving records.
      if (!formulaStates) formulaStates=formulas.build(book,new Map(),{sheet:null},{allowRefError:true}).sheets.get(info.name.toUpperCase()).cells;
      const result=formulaStates.get(cell.ref)?.result;
      if (!Number.isFinite(result)) badKey();
      record.value=result;
      record.formula=true;
      if (result!==cell.value) staleKey=true;
    } else {
      if (cell.type==='d' || cell.type==='e' || typeof cell.value==='boolean') badKey();
      record.value=cell.value===''?null:cell.value;
    }
  }
  const sign=direction==='asc'?1:-1;
  ordered.sort((a,b)=>compare(a.value,b.value,sign) || a.row-b.row);
  const movedRows=ordered.reduce((count,record,i)=>count+Number(record.row!==area.r1+i),0);
  return {sheet,ordered,movedRows,staleKey};
}

function checkpoint(args) {
  return JSON.stringify(['sort_range',args.fileId,args.sourceChecksum,args.sheetName,args.sortRange,args.sortColumn,args.direction]);
}

function* chunks(book,args,selection,cursor=0) {
  const scope=resolve(book,args,selection);
  if (cursor===1) return;
  if (cursor!==0) badRecord();
  const {movedRows}=orderRows(book,scope);
  yield {cursor:0,processed:1,total:1,start:0,end:0,xml:checkpoint(args),matched:1,changed:Number(movedRows>0),
    formulaSkipped:0,nonNumericSkipped:0};
}

function sortedLayout(book,sheet,area) {
  checkProtection(book.parts,metadata(engine.xmlOf(book.parts,'xl/workbook.xml'),main,'workbook'));
  // Filter criteria are paired with row visibility and existing sort-state metadata.
  // A plain filter with no criteria can keep its drop-downs on the same header.
  if (sheet.autoFilterRef) {
    const filtered=range(sheet.autoFilterRef);
    if (overlaps(filtered,area)) {
      if (area.r1<=filtered.r1) feature();
      engine.parse(sheet.xml,{open(n){if(n.uri===main && n.local==='filterColumn') feature();}});
    }
  }
  if (sheet.xml.includes('sortState')) engine.parse(sheet.xml,{open(n){
    if (n.uri===main && n.local==='sortState' && overlaps(range(attr(n,'ref')),area)) feature();
  }});
  return layout(book,sheet,area,true);
}

async function assemble(book,args,selection,records) {
  const scope=resolve(book,args,selection), {area,info,sortRange,sortColumn,direction,sortedRows}=scope;
  const marker=checkpoint(args), saved=records?.[0];
  if (records?.length!==1 || saved?.cursor!==0 || saved.processed!==1 || saved.total!==1 || saved.start!==0 || saved.end!==0 ||
      saved.matched!==1 || saved.xml!==marker || saved.hash!==engine.hash(marker)) badRecord();
  const {sheet,ordered,movedRows,staleKey}=orderRows(book,scope), changed=Number(movedRows>0);
  if (saved.changed!==changed) badRecord();
  let buffer=book.sourceBuffer, verifiedFormulas=0;
  if (changed || staleKey) {
    const parts=new Map(book.parts);
    let target=sheet, expected=new Map();
    if (changed) {
      try {
        target=sortedLayout(book,sheet,area);
        const result=paste(book,target,target,{from:area,to:area},ordered.map(record=>record.row));
        parts.set(info.path,result.updated);
        expected=result.expected;
      } catch (err) {
        if (err.fileError==='XLSX_COPY_RANGE_FEATURE') feature();
        throw err;
      }
    }
    engine.removeCalcChain(parts);
    const plan=formulas.calculateCaches({...book,parts},true);
    const states=plan.sheets.get(info.name.toUpperCase()).cells;
    // A key depending on a fixed position outside the sorted block can change after the move.
    // In that case the final workbook would no longer represent the requested sorted records.
    for (const [i,record] of ordered.entries()) {
      if (record.formula && states.get(cellAt(scope.keyColumn,area.r1+i))?.result!==record.value) badKey();
    }
    const output=await engine.writeVerified(parts);
    verifiedFormulas=verify(book,output.verified,plan,target,changed?area:null,expected);
    buffer=output.buffer;
  }
  return {buffer,report:{version:1,operation:'sort_range',sheetName:args.sheetName,sortRange,sortColumn,direction,sortedRows,
    movedRows,verifiedFormulas,checkedSheets:1,rangeVerified:true,sourceChecksum:book.checksum,resultChecksum:engine.hash(buffer),
    matched:1,changed,chunks:1,structuralChecksPassed:true,otherPartsByteIdentical:true}};
}

module.exports={load,hash:engine.hash,chunks,assemble};
