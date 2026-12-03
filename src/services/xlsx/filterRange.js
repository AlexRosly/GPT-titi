const engine=require('./engine');
const formulas=require('./formulaEdit');
const {key,attr,change}=require('./structureXml');
const {filterGeometry}=require('./filterGeometry');
const {overlaps}=require('./rangeGeometry');
const {feature,flag,indexSheet,databaseName,checkTables,readFilter,patchMetadata,setAttribute}=require('./filterXml');
const {validSheetName}=require('../files/office');
const {fail}=require('../files/validation');

const badRecord=()=>{throw fail('DOCUMENT_CHECKPOINT_INVALID');};
const invalid=()=>{throw fail('XLSX_VERIFICATION_FAILED');};
const load=buffer=>({...engine.load(buffer),sourceBuffer:buffer});
const bit=(bits,i)=>Boolean(bits[i>>3] & (1<<(i%8)));
const setBit=(bits,i)=>{bits[i>>3]|=1<<(i%8);};

function matches(v,operator,w) {
  if (v===null || v===undefined || v==='') return false;
  // Native value lists operate on displayed text; custom number filters operate on numbers.
  // For a heterogeneous key column the native application's coercion depends on formatting.
  if (typeof v!==typeof w || !['string','number'].includes(typeof v)) throw fail('XLSX_FILTER_RANGE_KEY');
  if (typeof w==='string') return v.toUpperCase()===w.toUpperCase();
  switch (operator) {
    case 'eq': return v===w;
    case 'lt': return v<w;
    case 'lte': return v<=w;
    case 'gt': return v>w;
    case 'gte': return v>=w;
  }
  throw fail('XLSX_FILTER_RANGE_SCOPE');
}

function prepare(book,args,selection) {
  if (args.sourceChecksum!==book.checksum || selection?.sourceChecksum!==book.checksum || selection.fileId!==args.fileId)
    throw fail('XLSX_SOURCE_CHANGED');
  if (!validSheetName(args.sheetName)) throw fail('XLSX_FILTER_RANGE_SCOPE');
  const scope=filterGeometry(args),names=new Map(book.sheets.map(s=>[key(s.name),s]));
  if (names.size!==book.sheets.length || new Set(book.sheets.map(s=>s.name.toUpperCase())).size!==names.size ||
      new Set(book.sheets.map(s=>s.path)).size!==names.size) throw fail('XLSX_STRUCTURE_METADATA');
  const info=names.get(key(args.sheetName));
  if (!info) throw fail('XLSX_SHEET_NOT_FOUND');
  const sheet=engine.sheetData(book,info.name,{readShared:true}),{area}=scope,idx=indexSheet(sheet,area);
  const apply=scope.filterMode==='apply';
  if (idx.protection && flag(attr(idx.protection,'sheet')??'1')) throw fail('XLSX_WORKBOOK_PROTECTED');
  if (sheet.merges.some(m=>overlaps(area,m))) feature();
  const namePart=databaseName(book,sheet,scope,apply);
  const old=readFilter(sheet.xml,idx.filter,scope);
  if (apply && idx.props && flag(attr(idx.props,'filterMode')) && !old.active) feature();
  checkTables(book,sheet,area,apply || old.active);
  const header=idx.rows.get(area.r1);
  if (!header || flag(attr(header,'hidden'))) feature();
  const cells=engine.cells(book,sheet.xml.slice(header.start,header.end),area.r1,sheet.shared);
  if ([...cells.values()].every(c=>c.col<area.c1 || c.col>area.c2 || c.value==null || c.value==='')) feature();

  const edits=[],owned=Buffer.alloc(old.owned.length),hidden=new Set();
  let calculated,staleKey=false;
  let nextIndex=0;
  for (let r=area.r1+1;r<=area.r2;r++) {
    const i=r-area.r1-1,tag=idx.rows.get(r),wasHidden=tag && flag(attr(tag,'hidden'));
    const manual=wasHidden && !bit(old.owned,i);
    let hide=Boolean(manual);
    if (apply && !manual) {
      const c=tag && engine.cells(book,sheet.xml.slice(tag.start,tag.end),r,sheet.shared).get(scope.keyColumn);
      let v=c?.value;
      if (c?.formula) {
        if (!calculated) calculated=formulas.build(book,new Map(),{sheet:null},{allowRefError:true}).sheets.get(info.name.toUpperCase()).cells;
        v=calculated.get(c.ref)?.result;
        if (!Number.isFinite(v)) throw fail('XLSX_FILTER_RANGE_KEY');
        if (v!==c.value) staleKey=true;
      } else if (c && ['d','e','b'].includes(c.type)) throw fail('XLSX_FILTER_RANGE_KEY');
      hide=!matches(v,scope.filterOperator,scope.filterValue);
      if (hide) setBit(owned,i);
    }
    if (hide) hidden.add(r);
    if (Boolean(wasHidden)===hide) continue;
    if (tag) edits.push(setAttribute(sheet.xml,tag,'hidden',hide?'1':null));
    else {
      while (nextIndex<sheet.rows.length && sheet.rows[nextIndex].r<r) nextIndex++;
      const at=sheet.rows[nextIndex]?.start??idx.data.closeStart;
      edits.push({start:at,end:at,value:'<row r="'+r+'" hidden="1"/>'});
    }
  }
  patchMetadata(sheet.xml,idx,scope,owned,old.active,edits);
  const changed=Number(Boolean(edits.length || namePart || staleKey));
  return {scope,info,hidden,edits,namePart,sheet,changed};
}

const checkpoint=args=>JSON.stringify(['filter_range',args.fileId,args.sourceChecksum,args.sheetName,
  args.filterMode,args.filterRange,args.filterColumn,args.filterOperator,args.filterValue]);
function* chunks(book,args,selection,cursor=0) {
  if (cursor===1) return;
  if (cursor!==0) badRecord();
  const {changed}=prepare(book,args,selection);
  yield {cursor:0,processed:1,total:1,start:0,end:0,xml:checkpoint(args),matched:1,changed,formulaSkipped:0,nonNumericSkipped:0};
}

function verify(output,info,scope,hidden,plan,expectDropdown) {
  const sheet=engine.sheetData(output,info.name),idx=indexSheet(sheet,scope.area);
  const old=readFilter(sheet.xml,idx.filter,scope);
  const applied=scope.filterMode==='apply';
  if (Boolean(idx.filter)!==expectDropdown || old.active!==applied ||
      Boolean(idx.props && flag(attr(idx.props,'filterMode')))!==applied) invalid();
  if (applied && (old.keyColumn!==scope.keyColumn || old.operator!==scope.filterOperator ||
      old.value!==scope.filterValue)) invalid();
  for(let r=scope.area.r1+1;r<=scope.area.r2;r++) {
    const node=idx.rows.get(r);
    if (Boolean(node && flag(attr(node,'hidden')))!==hidden.has(r)) invalid();
  }
  if (scope.filterMode==='apply' && databaseName(output,sheet,scope,true)) invalid();
  formulas.verify(output,plan);
  let count=0;
  for (const state of plan.sheets.values()) {
    const tab=engine.sheetData(output,state.sheet.name,{readShared:true});
    for(const row of tab.rows) {
      for(const c of engine.cells(output,tab.xml.slice(row.start,row.end),row.r,tab.shared).values()) {
        if(!c.formula) continue;
        const expected=state.cells.get(c.ref);
        if (!expected?.formula || expected.result!==c.value) invalid();
        count++;
      }
    }
  }
  return count;
}

async function assemble(book,args,selection,records) {
  const marker=checkpoint(args),saved=records?.[0];
  if (records?.length!==1 || saved?.cursor!==0 || saved.processed!==1 || saved.total!==1 ||
      saved.start!==0 || saved.end!==0 || saved.matched!==1 || saved.xml!==marker || saved.hash!==engine.hash(marker)) badRecord();
  const {scope,info,hidden,edits,namePart,sheet,changed}=prepare(book,args,selection);
  if (saved.changed!==changed) badRecord();
  let buffer=book.sourceBuffer,verifiedFormulas=0;
  if (changed) {
    const parts=new Map(book.parts);
    if (edits.length) parts.set(info.path,change(sheet.xml,edits));
    if (namePart) parts.set('xl/workbook.xml',namePart);
    // The numeric evaluator rejects unsupported (including visibility-dependent) functions.
    const plan=formulas.calculateCaches({...book,parts},true);
    const {buffer:out,verified}=await engine.writeVerified(parts);
    verifiedFormulas=verify(verified,info,scope,hidden,plan,scope.filterMode==='apply' || Boolean(sheet.autoFilterRef));
    buffer=out;
  }
  const {area,keyColumn,...userScope}=scope;
  return {buffer,report:{version:1,operation:'filter_range',sheetName:args.sheetName,...userScope,
    visibleRows:scope.dataRows-hidden.size,hiddenRows:hidden.size,verifiedFormulas,checkedSheets:1,rangeVerified:true,
    sourceChecksum:book.checksum,resultChecksum:engine.hash(buffer),matched:1,changed,chunks:1,
    structuralChecksPassed:true,otherPartsByteIdentical:true}};
}

module.exports={load,hash:engine.hash,chunks,assemble};
