const {isDeepStrictEqual}=require('node:util');
const path=require('node:path').posix;
const engine=require('./engine');
const {range,limits,validCellText}=require('./policy');
const {calculateCaches}=require('./formulaEdit');
const {reconcileSharedStrings}=require('./gridDeleteStrings');
const {main,rel,docRel,key,attr,attribute,change,metadata,children,checkProtection}=require('./structureXml');
const {validSheetName}=require('../files/office');
const {fail}=require('../files/validation');

const maxMatches=50000;
const feature=()=>{throw fail('XLSX_FIND_REPLACE_FEATURE');};
const limit=()=>{throw fail('XLSX_FIND_REPLACE_LIMIT');};
const scope=()=>{throw fail('XLSX_FIND_REPLACE_SCOPE');};
const invalid=()=>{throw fail('XLSX_VERIFICATION_FAILED');};
const badRecord=()=>{throw fail('DOCUMENT_CHECKPOINT_INVALID');};
const textTypes=new Set(['s','inlineStr','str']);

function load(buffer) {
  return {...engine.load(buffer),sourceBuffer:buffer};
}

function resolve(book,args,selection) {
  if (args.sourceChecksum!==book.checksum || selection?.sourceChecksum!==book.checksum || selection.fileId!==args.fileId)
    throw fail('XLSX_SOURCE_CHANGED');
  if (!validSheetName(args.sheetName) || !validCellText(args.findText) || !args.findText || !validCellText(args.replaceText)) scope();
  let bounds=null;
  if (args.replaceRange!=null) {
    try { bounds=range(args.replaceRange); } catch { scope(); }
  }
  const names=new Set(book.sheets.map(s=>key(s.name)));
  if (names.size!==book.sheets.length || new Set(book.sheets.map(s=>s.name.toUpperCase())).size!==names.size ||
      new Set(book.sheets.map(s=>s.path)).size!==names.size) throw fail('XLSX_STRUCTURE_METADATA');
  const info=book.sheets.find(s=>key(s.name)===key(args.sheetName));
  if (!info) throw fail('XLSX_SHEET_NOT_FOUND');
  return {sheet:engine.sheetData(book,info.name,{readShared:true}),bounds};
}

function* matches(book,sheet,bounds,text) {
  let count=0;
  for (const row of sheet.rows) {
    if (bounds && (row.r<bounds.r1 || row.r>bounds.r2)) continue;
    const raw=sheet.xml.slice(row.start,row.end);
    for (const cell of engine.cells(book,raw,row.r,sheet.shared).values()) {
      if (bounds && (cell.col<bounds.c1 || cell.col>bounds.c2)) continue;
      if (!cell.formula && textTypes.has(cell.type) && cell.value===text) {
        if (++count>maxMatches) limit();
        yield {row,raw,cell};
      }
    }
  }
}

function checkpoint(args) {
  return JSON.stringify(['find_replace',args.fileId,args.sourceChecksum,args.sheetName,args.replaceRange??null,args.findText,args.replaceText]);
}

function* chunks(book,args,selection,cursor=0) {
  const {sheet,bounds}=resolve(book,args,selection);
  if (cursor===1) return;
  if (cursor!==0) badRecord();
  const changed=args.findText!==args.replaceText && !matches(book,sheet,bounds,args.findText).next().done;
  yield {cursor:0,processed:1,total:1,start:0,end:0,xml:checkpoint(args),matched:1,changed:Number(changed),formulaSkipped:0,nonNumericSkipped:0};
}

function checkTargetFeatures(book,sheet,points,sharedIds) {
  checkProtection(book.parts,metadata(engine.xmlOf(book.parts,'xl/workbook.xml'),main,'workbook'));
  let inspected=0;
  function block(area) {
    let lo=0,hi=points.length;
    while (lo<hi) {
      const mid=(lo+hi)>>>1;
      if (points[mid].r<area.r1) lo=mid+1; else hi=mid;
    }
    for (let i=lo;i<points.length && points[i].r<=area.r2;i++) {
      if (++inspected>2000000) throw fail('XLSX_RESOURCE_LIMIT');
      if (points[i].c>=area.c1 && points[i].c<=area.c2) feature();
    }
  }
  engine.parse(sheet.xml,{open(n){
    if (n.local==='sheetProtection' && !/^(false|0|off)$/iu.test(attr(n,'sheet')??'1')) throw fail('XLSX_WORKBOOK_PROTECTED');
    if (n.uri!==main) return;
    const field={mergeCell:'ref',hyperlink:'ref',dataValidation:'sqref',f:'ref'}[n.local];
    if (field && attr(n,field)) for (const value of attr(n,field).trim().split(/\s+/u)) block(range(value));
  }});
  // Structured tables also describe their column names and formulas in the linked table part.
  const relsPath=path.join(path.dirname(sheet.path),'_rels',path.basename(sheet.path)+'.rels');
  if (book.parts.has(relsPath)) {
    const relationships=metadata(engine.xmlOf(book.parts,relsPath),rel,'Relationships');
    for (const entry of children(relationships,rel,'Relationship')) {
      if (attr(entry,'Type')!==docRel+'/table') continue;
      const target=attr(entry,'Target');
      const tablePath=target.startsWith('/')?target.slice(1):path.join(path.dirname(sheet.path),target);
      const table=metadata(engine.xmlOf(book.parts,tablePath),main,'table');
      block(range(attr(table,'ref')));
    }
  }
  if (!sharedIds.size) return;
  let id=-1,inside=false;
  engine.parse(engine.xmlOf(book.parts,'xl/sharedStrings.xml'),{
    open(n,start,end,depth) {
      if (depth===2) {inside=n.uri===main && n.local==='si';if (inside) id++;return;}
      if (inside && sharedIds.has(id) && (depth!==3 || n.uri!==main || n.local!=='t')) feature();
    },
    close(name) {if (name.split(':').at(-1)==='si') inside=false;},
  });
}

function verify(book,plan,info,expected,value) {
  let verifiedFormulas=0,checked=0;
  for (const s of book.sheets) {
    const output=engine.sheetData(book,s.name,{readShared:true});
    const state=plan.sheets.get(s.name.toUpperCase());
    for (const row of output.rows) {
      const raw=output.xml.slice(row.start,row.end);
      for (const cell of engine.cells(book,raw,row.r,output.shared).values()) {
        if (s.path===info.path && expected.has(cell.ref)) {
          if (cell.type!=='inlineStr' || cell.formula || cell.value!==value || cell.style!==expected.get(cell.ref)) invalid();
          checked++;
        }
        if (cell.formula) {
          const original=state.cells.get(cell.ref);
          if (!original?.formula || !isDeepStrictEqual(original.cell.definition,cell.definition) ||
              original.result!==cell.value || cell.value==='#REF!' && cell.type!=='e') invalid();
          verifiedFormulas++;
        }
      }
    }
  }
  if (checked!==expected.size) invalid();
  return verifiedFormulas;
}

async function assemble(book,args,selection,records) {
  const {sheet,bounds}=resolve(book,args,selection);
  const marker=checkpoint(args),saved=records?.[0];
  if (records?.length!==1 || saved.cursor!==0 || saved.processed!==1 || saved.total!==1 || saved.start!==0 || saved.end!==0 ||
      saved.matched!==1 || saved.xml!==marker || saved.hash!==engine.hash(marker)) badRecord();
  const values='<is><t xml:space="preserve">'+engine.escape(engine.encodeCellText(args.replaceText))+'</t></is>';
  const valueBytes=Buffer.byteLength(values);
  const edits=[],expected=new Map(),points=[],sharedIds=new Set();
  let bytes=book.parts.get(sheet.path).length,matchedCells=0;
  for (const {row,raw,cell} of matches(book,sheet,bounds,args.findText)) {
    matchedCells++;
    if (args.findText===args.replaceText) continue;
    const original=raw.slice(cell.start,cell.end);
    const opening=raw.slice(cell.start,cell.openEnd);
    if (!/^<c\s/u.test(opening) || /\s(?:cm|vm|ph|[\w.-]+:[\w.-]+)\s*=/u.test(opening) ||
        /<(?!\/?(?:c|is|t|v)(?:[\s/>]))/u.test(original) || cell.cacheStart==null || cell.cacheEnd==null) feature();
    if (cell.type==='s') sharedIds.add(Number(cell.raw));
    const type=attribute(raw,cell.start,cell.openEnd,'t','inlineStr');
    edits.push({start:row.start+type.start,end:row.start+type.end,value:type.value});
    edits.push({start:row.start+cell.cacheStart,end:row.start+cell.cacheEnd,value:values});
    bytes+=valueBytes-Buffer.byteLength(raw.slice(cell.cacheStart,cell.cacheEnd))+Buffer.byteLength(type.value)-Buffer.byteLength(raw.slice(type.start,type.end));
    if (bytes>limits.partBytes) throw fail('XLSX_RESOURCE_LIMIT');
    expected.set(cell.ref,cell.style);
    points.push({r:row.r,c:cell.col});
  }
  const changedCells=expected.size,changed=Number(changedCells>0);
  if (saved.changed!==changed) badRecord();
  let buffer=book.sourceBuffer,verifiedFormulas=0;
  if (changed) {
    checkTargetFeatures(book,sheet,points,sharedIds);
    const parts=new Map(book.parts);
    parts.set(sheet.path,change(sheet.xml,edits));
    engine.removeCalcChain(parts);
    // Recalculate before compacting the shared-string table, whose indices the source reader knows.
    const plan=calculateCaches({...book,parts},true);
    if (sharedIds.size) reconcileSharedStrings(book,parts,sharedIds);
    const output=await engine.writeVerified(parts);
    buffer=output.buffer;
    verifiedFormulas=verify(output.verified,plan,sheet,expected,args.replaceText);
  } else if (!buffer) {
    buffer=(await engine.writeVerified(book.parts)).buffer;
  }
  return {buffer,report:{version:1,operation:'find_replace',sheetName:args.sheetName,...(args.replaceRange?{replaceRange:args.replaceRange}:{}),
    findText:args.findText,replaceText:args.replaceText,matchedCells,changedCells,verifiedFormulas,
    checkedSheets:1,rangeVerified:true,sourceChecksum:book.checksum,resultChecksum:engine.hash(buffer),
    matched:1,changed,chunks:1,structuralChecksPassed:true,otherPartsByteIdentical:true}};
}

module.exports={load,hash:engine.hash,chunks,assemble};
