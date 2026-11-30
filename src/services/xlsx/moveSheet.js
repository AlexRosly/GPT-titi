// Reorder the existing sheet entries. Worksheet parts, relationship IDs, tables,
// styles, shared strings and formula caches retain their original identities.
const engine = require('./engine');
const {fail} = require('../files/validation');
const {validSheetName} = require('../files/office');
const {main,key,one,attr,children,metadata,childTag,attribute,change,reorderNodes,invalid,
  updateAppProperties,checkProtection} = require('./structureXml');
const {checkOrderDependencies} = require('./moveDependencies');
const wbPath = 'xl/workbook.xml';
const badCheckpoint = () => { throw fail('DOCUMENT_CHECKPOINT_INVALID'); };

function placement(book,args,selection) {
  if (book.checksum!==args.sourceChecksum || selection?.sourceChecksum!==book.checksum || selection.fileId!==args.fileId)
    throw fail('XLSX_SOURCE_CHANGED');
  const {sheetName,position,relativeTo}=args, relative=position==='before' || position==='after';
  if (!validSheetName(sheetName) || !['first','last','before','after'].includes(position) ||
      (relative ? !validSheetName(relativeTo) : relativeTo!=null)) throw fail('XLSX_MOVE_POSITION');
  const names=book.sheets.map(s=>s.name), indices=new Map(names.map((name,i)=>[key(name),i]));
  if (indices.size!==names.length || new Set(book.sheets.map(s=>s.path)).size!==names.length) invalid();
  const from=indices.get(key(sheetName)), anchor=relative ? indices.get(key(relativeTo)) : undefined;
  if (from===undefined) throw fail('XLSX_SHEET_NOT_FOUND');
  if (relative && anchor===undefined) throw fail('XLSX_MOVE_ANCHOR_NOT_FOUND');
  if (anchor===from) throw fail('XLSX_MOVE_SAME_SHEET');
  const order=names.map((_,i)=>i).filter(i=>i!==from);
  const to=relative ? order.indexOf(anchor)+(position==='after'?1:0) : position==='first'?0:order.length;
  order.splice(to,0,from);
  return {order,from,to,anchor,names};
}
const checkpoint = args => JSON.stringify(['move_sheet',args.sourceChecksum,args.sheetName,args.position,args.relativeTo??null]);
function* chunks(book,args,selection,cursor=0) {
  const {from,to}=placement(book,args,selection);
  if (cursor===1) return;
  if (cursor!==0) badCheckpoint();
  yield {cursor:0,processed:1,total:1,start:0,end:0,xml:checkpoint(args),matched:1,changed:Number(from!==to),formulaSkipped:0,nonNumericSkipped:0};
}
function indexValue(raw,after) {
  if (!/^\d+$/.test(raw) || !after.has(Number(raw))) invalid();
  return after.get(Number(raw));
}
function workbookEdits(xml,wb,plan) {
  const sheets=one(wb,main,'sheets'), rows=children(sheets,main,'sheet');
  if (rows.length!==plan.names.length || rows.some((s,i)=>attr(s,'name')!==plan.names[i])) invalid();
  const ids=rows.map(s=>Number(attr(s,'sheetId')));
  if (new Set(ids).size!==ids.length || ids.some(id=>!Number.isSafeInteger(id) || id<1 || id>4294967295)) invalid();
  const after=new Map(plan.order.map((oldIndex,newIndex)=>[oldIndex,newIndex]));
  const edits=reorderNodes(xml,rows,plan.order);
  // localSheetId is a zero-based position; sheetId itself is a stable workbook ID.
  for (const group of children(wb,main,'definedNames')) for (const node of children(group,main,'definedName')) {
    const raw=attr(node,'localSheetId');
    if (raw===undefined) continue;
    const index=indexValue(raw,after);
    if (index!==Number(raw)) edits.push(attribute(xml,node.start,node.openEnd,'localSheetId',String(index)));
  }
  const views=children(wb,main,'bookViews');
  if (views.length>1) invalid();
  const visible=row=>!['hidden','veryHidden'].includes(attr(row,'state'));
  const firstVisible=rows.findIndex(visible);
  if (firstVisible<0) invalid();
  const newFirst=plan.order.find(i=>visible(rows[i]));
  const activeIndex=after.get(firstVisible);
  const setDefaultActive=firstVisible!==newFirst || activeIndex!==firstVisible && activeIndex!==0;
  if (!views.length) {
    // With no view Excel initially displays the first visible sheet. Preserve the old
    // active tab explicitly if a different tab would now open by default.
    if (setDefaultActive) {
      const group=childTag(wb,'bookViews'), view=childTag(wb,'workbookView');
      edits.push({start:sheets.start,end:sheets.start,value:'<'+group+'><'+view+' activeTab="'+activeIndex+'"/></'+group+'>'});
    }
  } else {
    const items=children(views[0],main,'workbookView');
    if (!items.length) invalid();
    for (const view of items) {
      const active=attr(view,'activeTab');
      if (active!==undefined) {
        const index=indexValue(active,after);
        if (index!==Number(active)) edits.push(attribute(xml,view.start,view.openEnd,'activeTab',String(index)));
      } else if (setDefaultActive) {
        const at=view.openEnd-(xml[view.openEnd-2]==='/'?2:1);
        edits.push({start:at,end:at,value:' activeTab="'+activeIndex+'"'});
      }
      const first=attr(view,'firstSheet');
      if (first!==undefined) {
        const index=indexValue(first,after);
        if (index!==Number(first)) edits.push(attribute(xml,view.start,view.openEnd,'firstSheet',String(index)));
      }
    }
  }
  return change(xml,edits);
}
async function assemble(book,args,selection,records) {
  const plan=placement(book,args,selection), {order,from,to,names,anchor}=plan;
  const expected=checkpoint(args), changed=Number(from!==to), saved=records?.[0];
  if (records?.length!==1 || saved?.cursor!==0 || saved.processed!==1 || saved.total!==1 ||
      saved.xml!==expected || saved.hash!==engine.hash(expected) || saved.matched!==1 || saved.changed!==changed) badCheckpoint();
  const parts=new Map(book.parts);
  let metadataChanges=new Set();
  if (changed) {
    const xml=engine.xmlOf(parts,wbPath), wb=metadata(xml,main,'workbook');
    checkProtection(parts,wb);
    checkOrderDependencies(book,order);
    parts.set(wbPath,workbookEdits(xml,wb,plan));
    metadataChanges=updateAppProperties(parts,names,{order});
    metadataChanges.add(wbPath);
  }
  const {buffer,verified}=await engine.writeVerified(parts);
  if (verified.sheets.length!==names.length || verified.parts.size!==book.parts.size ||
      verified.sheets.some((s,i)=>s.name!==names[order[i]] || s.path!==book.sheets[order[i]].path)) throw fail('XLSX_VERIFICATION_FAILED');
  for (const [part,original] of book.parts) {
    if (!verified.parts.has(part) || !metadataChanges.has(part) && !original.equals(verified.parts.get(part))) throw fail('XLSX_VERIFICATION_FAILED');
  }
  return {buffer,report:{version:1,operation:'move_sheet',sheetName:args.sheetName,sourceSheet:names[from],
    position:args.position,...(anchor!==undefined?{relativeTo:args.relativeTo,anchorPosition:order.indexOf(anchor)+1}:{}),
    previousPosition:from+1,newPosition:to+1,sheetCount:names.length,checkedSheets:1,movedSheets:changed,
    sourceChecksum:book.checksum,resultChecksum:engine.hash(buffer),matched:1,changed,chunks:1,
    originalSheetsByteIdentical:true,otherPartsByteIdentical:true,structuralChecksPassed:true}};
}
module.exports={load:engine.load,hash:engine.hash,chunks,assemble};
