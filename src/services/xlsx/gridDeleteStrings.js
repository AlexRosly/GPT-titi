// Shared-string indexes are workbook-wide. Remove entries orphaned by the deletion,
// preserve the rich XML of surviving entries, and reindex users on every worksheet.
const engine=require('./engine');
const {range}=require('./policy');
const {main,attr,attribute,change}=require('./structureXml');
const {fail}=require('../files/validation');
const invalid=()=>{throw fail('XLSX_STRUCTURE_METADATA');};
const part='xl/sharedStrings.xml';

function stringCells(xml,visit) {
  let row, ref, shared=false, value;
  engine.parse(xml,{
    open(node,start,end) {
      if (node.uri!==main) return;
      if (node.local==='row') row=Number(attr(node,'r'));
      if (node.local==='c') { shared=attr(node,'t')==='s'; ref=attr(node,'r'); }
      if (shared && node.local==='v') value={name:node.name,start:end,text:''};
    },
    text(t) { if (value) value.text+=t; },
    close(name,end) {
      if (name===value?.name) {
        if (!/^\d+$/.test(value.text)) invalid();
        visit(Number(value.text),row,value.start,xml.lastIndexOf('</',end-1),ref);
        value=null;
      }
      if (name.split(':').at(-1)==='c') shared=false;
    },
  });
}

function compactSharedStrings(book,parts,target,refs) {
  if (!parts.has(part)) return;
  const erased=new Set(), size=book.strings.length;
  stringCells(engine.xmlOf(book.parts,target.path),(id,row,start,end,ref)=>{
    const erasedCell=refs.columns?refs.column(range(ref).c1)===null:refs.row(row)===null;
    if (erasedCell) { if (id>=size) invalid(); erased.add(id); }
  });
  if (!erased.size) return;
  return reconcileSharedStrings(book,parts,erased);
}

function reconcileSharedStrings(book,parts,erased) {
  const size=book.strings.length;
  let count=0;
  for (const s of book.sheets) stringCells(engine.xmlOf(parts,s.path),id=>{
    if (id>=size) invalid();
    erased.delete(id);
    count++;
  });
  const xml=engine.xmlOf(parts,part), edits=[], indexMap=[];
  let at=0, start=0, next=0;
  engine.parse(xml,{
    open(node,left,end,depth) {
      if (depth===1) {
        if (node.uri!==main || node.local!=='sst') invalid();
        for (const [field,n] of [['count',count],['uniqueCount',size-erased.size]]) {
          if (attr(node,field)!==undefined && attr(node,field)!==String(n))
            edits.push(attribute(xml,left,end,field,String(n)));
        }
      }
      if (node.uri===main && node.local==='si') start=left;
    },
    close(name,end) {
      if (name.split(':').at(-1)!=='si') return;
      if (erased.has(at)) edits.push({start,end,value:''});
      else indexMap[at]=next++;
      at++;
    },
  });
  if (at!==size) invalid();
  if (edits.length) parts.set(part,change(xml,edits));
  if (!erased.size) return;
  for (const sheet of book.sheets) {
    const source=engine.xmlOf(parts,sheet.path), updates=[];
    stringCells(source,(id,row,start,end)=>{
      if (!Number.isInteger(indexMap[id])) invalid();
      if (indexMap[id]!==id) updates.push({start,end,value:String(indexMap[id])});
    });
    if (updates.length) parts.set(sheet.path,change(source,updates));
  }
}
module.exports={compactSharedStrings,reconcileSharedStrings};
