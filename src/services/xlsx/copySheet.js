// Duplicate a worksheet in its original workbook. Formulas and cell styles continue to
// use the workbook's original shared resources. Editable objects receive new identities.
const {randomUUID}=require('node:crypto');
const engine=require('./engine');
const {validSheetName}=require('../files/office');
const {fail}=require('../files/validation');
const {main,docRel,key,metadata,children,attr,attribute,change,childTag,updateAppProperties}=require('./structureXml');
const {registerSheet,verifySheets,insert}=require('./sheetRegistration');
const {rewritePart}=require('./partReferences');
const {rewriter}=require('./renameReferences');
const {relatedParts}=require('./copySheetParts');
const wbPath='xl/workbook.xml';
const unsupported=()=>{throw fail('XLSX_COPY_RELATED');};
const dependent=()=>{throw fail('XLSX_COPY_DEPENDENCY');};
const invalid=()=>{throw fail('XLSX_VERIFICATION_FAILED');};

function sourceIndex(book,args,selection) {
  if (book.checksum!==args.sourceChecksum || selection?.sourceChecksum!==book.checksum || selection.fileId!==args.fileId)
    throw fail('XLSX_SOURCE_CHANGED');
  if (!validSheetName(args.fromSheet) || !validSheetName(args.sheetName)) throw fail('XLSX_COPY_NAMES_REQUIRED');
  const from=key(args.fromSheet), index=book.sheets.findIndex(s=>key(s.name)===from);
  if (index<0 || book.sheets.findLastIndex(s=>key(s.name)===from)!==index) throw fail('XLSX_SHEET_NOT_FOUND');
  if (book.sheets.some(s=>key(s.name)===key(args.sheetName))) throw fail('XLSX_SHEET_EXISTS');
  if (book.sheets.length>=256) throw fail('XLSX_RESOURCE_LIMIT');
  return index;
}
const checkpoint=args=>JSON.stringify(['copy_sheet',args.sourceChecksum,args.fromSheet,args.sheetName]);
function* chunks(book,args,selection,cursor=0) {
  sourceIndex(book,args,selection);
  if (cursor===1) return;
  if (cursor!==0) throw fail('DOCUMENT_CHECKPOINT_INVALID');
  yield {cursor:0,processed:1,total:1,start:0,end:0,xml:checkpoint(args),matched:1,changed:1,formulaSkipped:0,nonNumericSkipped:0};
}

function copyNames(parts,index,newIndex,reference) {
  const xml=engine.xmlOf(parts,wbPath);
  const wb=metadata(xml,main,'workbook'), groups=children(wb,main,'definedNames');
  if (groups.length>1) unsupported();
  if (!groups.length) return;
  const added=[];
  for (const n of children(groups[0],main,'definedName')) {
    const scope=attr(n,'localSheetId');
    if (scope===undefined || Number(scope)!==index) continue;
    if (n.children.length || !n.text) unsupported();
    const fragment=xml.slice(n.start,n.end), open=n.openEnd-n.start;
    const edits=[attribute(fragment,0,open,'localSheetId',String(newIndex))];
    const value=reference(n.text);
    if (value!==n.text) edits.push({start:open,end:n.closeStart-n.start,value:engine.escape(value)});
    added.push(change(fragment,edits).toString());
  }
  if (added.length) parts.set(wbPath,change(xml,[insert(groups[0],added.join(''))]));
}
function updateStringCount(book,parts,additional) {
  if (!additional) return;
  const part='xl/sharedStrings.xml', xml=engine.xmlOf(parts,part);
  let root;
  engine.parse(xml,{open(n,start,end,depth){if(depth===1) root={n,start,end};}});
  if (root.n.uri!==main || root.n.local!=='sst') invalid();
  if (attr(root.n,'count')===undefined) return;
  let count=additional;
  for (const sheet of book.sheets) engine.parse(engine.xmlOf(parts,sheet.path),{open(n){
    if (n.uri===main && n.local==='c' && attr(n,'t')==='s') count++;
  }});
  if (count>4294967295) throw fail('XLSX_RESOURCE_LIMIT');
  parts.set(part,change(xml,[attribute(xml,root.start,root.end,'count',String(count))]));
}
function refreshCalculation(parts) {
  if (!engine.removeCalcChain(parts)) return;
  const xml=engine.xmlOf(parts,wbPath), wb=metadata(xml,main,'workbook');
  const calc=children(wb,main,'calcPr')[0];
  let patch;
  if (calc) {
    const end=calc.openEnd-(xml[calc.openEnd-2]==='/'?2:1);
    patch=attr(calc,'fullCalcOnLoad')===undefined ? {start:end,end,value:' fullCalcOnLoad="1"'} :
      attribute(xml,calc.start,calc.openEnd,'fullCalcOnLoad','1');
  } else {
    const later=new Set(['oleSize','customWorkbookViews','pivotCaches','smartTagPr','smartTagTypes','webPublishing','fileRecoveryPr','webPublishObjects','extLst']);
    const at=wb.children.find(n=>n.uri===main && later.has(n.local))?.start ?? wb.closeStart;
    patch={start:at,end:at,value:'<'+childTag(wb,'calcPr')+' fullCalcOnLoad="1"/>'};
  }
  parts.set(wbPath,change(xml,[patch]));
}
function verifyCells(book,verified,source,dest,reference) {
  if (book.parts.get(source.path).equals(verified.parts.get(dest.path))) return;
  const original=engine.sheetData(book,source.name,{readShared:true});
  const copy=engine.sheetData(verified,dest.name,{readShared:true});
  if (original.rows.length!==copy.rows.length) invalid();
  for (const [i,row] of original.rows.entries()) {
    const other=copy.rows[i];
    if (row.r!==other.r) invalid();
    const a=original.xml.slice(row.start,row.end), b=copy.xml.slice(other.start,other.end);
    if (a===b) continue;
    const old=engine.cells(book,a,row.r,original.shared), next=engine.cells(verified,b,other.r,copy.shared);
    if (old.size!==next.size) invalid();
    for (const [column,c] of old) {
      const d=next.get(column);
      if (!d || c.ref!==d.ref || c.type!==d.type || c.style!==d.style || c.value!==d.value || c.formula!==d.formula ||
          c.definition?.type!==d.definition?.type || c.definition?.range!==d.definition?.range ||
          (c.definition?.expression ? reference(c.definition.expression) : undefined)!==d.definition?.expression) invalid();
    }
  }
}
async function assemble(book,args,selection,records) {
  const index=sourceIndex(book,args,selection), saved=records?.[0], expected=checkpoint(args);
  if (records?.length!==1 || saved.cursor!==0 || saved.processed!==1 || saved.total!==1 ||
      saved.xml!==expected || saved.hash!==engine.hash(expected) || saved.matched!==1 || saved.changed!==1)
    throw fail('DOCUMENT_CHECKPOINT_INVALID');
  const source=book.sheets[index], names=book.sheets.map(s=>s.name);
  const {parts,part,wb}=registerSheet(book,args.sheetName,index);
  const defined=children(wb,main,'definedNames').flatMap(group=>children(group,main,'definedName').map(n=>attr(n,'name')));
  const related=relatedParts(book,parts,source.path,part,defined), ids=new Map();
  const rename=rewriter(source.name,args.sheetName,names,dependent);
  function reference(text) {
    try { return related.tableReferences(rename(text)); }
    catch (e) { if (e.fileError==='XLSX_RENAME_DEPENDENCY') dependent(); throw e; }
  }
  let strings=0;
  function identityPatches(xml,patches,isWorksheet=false) {
    engine.parse(xml,{open(n,start,end){
      if (n.uri===main && ['ext','oleObject','control','customSheetView','webPublishItem'].includes(n.local)) unsupported();
      for (const a of Object.values(n.attributes)) {
        if (isWorksheet && a.uri===docRel && !related.ids.has(a.value)) unsupported();
        if (a.local==='uid' && /^http:\/\/schemas\.microsoft\.com\/office\/spreadsheetml\/.+\/revision\d*$/u.test(a.uri)) {
          if (!ids.has(a.value)) ids.set(a.value,'{'+randomUUID().toUpperCase()+'}');
          patches.push(attribute(xml,start,end,a.name,ids.get(a.value)));
        }
      }
      if (!isWorksheet || n.uri!==main) return;
      if (n.local==='f' && attr(n,'t')==='dataTable' || n.local==='c' && (attr(n,'cm')!==undefined || attr(n,'vm')!==undefined)) unsupported();
      if (n.local==='c' && attr(n,'t')==='s') strings++;
      if (n.local==='sheetView' && /^(1|true|on)$/i.test(attr(n,'tabSelected'))) patches.push(attribute(xml,start,end,'tabSelected','0'));
      if (n.local==='sheetPr' && attr(n,'codeName')) patches.push(attribute(xml,start,end,'codeName',null));
    }});
  }
  const xml=engine.xmlOf(parts,source.path), patches=[];
  identityPatches(xml,patches,true);
  const settings={reference,oldName:source.name,newName:args.sheetName,stats:{cells:0,links:0}};
  parts.set(part,rewritePart(xml,settings,patches) || book.parts.get(source.path));
  related.write(settings,identityPatches);
  copyNames(parts,index,names.length,reference);
  updateStringCount(book,parts,strings);
  updateAppProperties(parts,names,{sheetName:args.sheetName,copyTitle:text=>{
    if (!text.includes('!')) return null;
    const updated=rename(text);
    return updated===text ? null : updated;
  }});
  refreshCalculation(parts);
  const {buffer,verified}=await engine.writeVerified(parts);
  verifySheets(book,verified,args.sheetName,part);
  verifyCells(book,verified,source,verified.sheets.at(-1),reference);
  return {buffer,report:{version:1,operation:'copy_sheet',fromSheet:args.fromSheet,sourceSheet:source.name,sheetName:args.sheetName,
    sheetCount:verified.sheets.length,copiedSheets:1,copiedTables:related.tableCount,sourceChecksum:book.checksum,resultChecksum:engine.hash(buffer),
    chunks:1,matched:1,changed:1,originalSheetsByteIdentical:true,otherPartsByteIdentical:true,copyVerified:true,structuralChecksPassed:true}};
}
module.exports={load:engine.load,hash:engine.hash,chunks,assemble};
