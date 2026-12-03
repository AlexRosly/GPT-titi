// Work on the original cell fragments. This preserves rich text and number formats
// and lets overlapping rectangles read from the same immutable snapshot.
const path=require('node:path').posix;
const engine=require('./engine');
const {main,rel,docRel,metadata,children,attr,attribute,change}=require('./structureXml');
const {range,limits}=require('./policy');
const {cellAt,address,overlaps}=require('./rangeGeometry');
const {fail}=require('../files/validation');
const {parse,colName}=require('./formula');
const feature=()=>{throw fail('XLSX_COPY_RANGE_FEATURE');};

function checkRelated(book,sheet,area) {
  const part=path.join(path.dirname(sheet.path),'_rels',path.basename(sheet.path)+'.rels');
  if (!book.parts.has(part)) return;
  const rels=metadata(engine.xmlOf(book.parts,part),rel,'Relationships');
  for (const entry of children(rels,rel,'Relationship')) {
    const type=attr(entry,'Type'), dest=attr(entry,'Target')||'';
    const threaded=type?.endsWith('/threadedComment');
    if (![docRel+'/table',docRel+'/comments'].includes(type) && !threaded) continue;
    const linked=dest.startsWith('/')?dest.slice(1):path.join(path.dirname(sheet.path),dest);
    engine.parse(engine.xmlOf(book.parts,linked),{open(n){
      if ((n.uri===main && ['table','comment'].includes(n.local) || threaded && n.local==='threadedComment') &&
          overlaps(range(attr(n,'ref')),area)) feature();
    }});
  }
}

function layout(book,sheet,area,writing) {
  const rowStyles=new Map(), columnStyles=new Map();
  let data, dimension;
  engine.parse(sheet.xml,{open(n,start,end,depth){
    if (n.uri!==main) {
      if (writing && n.local==='sheetProtection') feature();
      if (['dataValidation','conditionalFormatting','sparklineGroup','dynamicArrayProperties'].includes(n.local)) feature();
      return;
    }
    if (n.local==='sheetProtection' && writing && !/^(?:false|0|off)$/iu.test(attr(n,'sheet')??'1'))
      throw fail('XLSX_WORKBOOK_PROTECTED');
    if (n.local==='sheetData' && depth===2) data={start,end,empty:sheet.xml[end-2]==='/'};
    if (n.local==='dimension' && depth===2) dimension={start,end};
    if (n.local==='row' && /^(1|true|on)$/iu.test(attr(n,'customFormat')||'') && attr(n,'s')!==undefined)
      rowStyles.set(Number(attr(n,'r')),attr(n,'s'));
    if (n.local==='col' && attr(n,'style')!==undefined) {
      const first=Math.max(area.c1,Number(attr(n,'min'))), last=Math.min(area.c2,Number(attr(n,'max')));
      for (let c=first;c<=last;c++) columnStyles.set(c,attr(n,'style'));
    }
    const field={mergeCell:'ref',hyperlink:'ref',dataValidation:'sqref',conditionalFormatting:'sqref'}[n.local];
    if (field && (attr(n,field)||'').trim().split(/\s+/u).filter(Boolean).some(s=>overlaps(range(s),area))) feature();
    if (n.local==='f' && attr(n,'ref') && overlaps(range(attr(n,'ref')),area) && (writing || attr(n,'t')!=='shared')) feature();
  },close(name,end){
    if (name==='sheetData' && data) data.close=data.empty?data.end:sheet.xml.lastIndexOf('</sheetData',end-1);
  }});
  if (!data || data.close===undefined) feature();
  checkRelated(book,sheet,area);
  return {...sheet,rowsByIndex:new Map(sheet.rows.map(r=>[r.r,r])),data,dimensionTag:dimension,
    inherited:(r,c)=>rowStyles.get(r)??columnStyles.get(c)??'0'};
}

function rowData(book,sheet,r) {
  const row=sheet.rowsByIndex.get(r);
  if (!row) return {raw:'',cells:new Map()};
  const raw=sheet.xml.slice(row.start,row.end);
  return {row,raw,cells:engine.cells(book,raw,r,sheet.shared)};
}
function supportedCell(xml,cell) {
  if (!/^<c[\s/>]/u.test(xml) || /\s(?:cm|vm|ph|[\w.-]+:[\w.-]+)\s*=/u.test(xml.slice(0,cell.openEnd-cell.start)) ||
      /<(?:\/?[\w.-]+:|extLst\b)/u.test(xml)) feature();
}

// Only change address tokens so spaces, sheet quoting and function spelling survive the copy.
function translate(expression,dc,dr) {
  const edits=[];
  parse(expression,dc,dr,false,(_sheet,row,at,length,_start,_end,col)=>{
    if (Number(expression.slice(at,at+length))!==row) edits.push({start:at,end:at+length,value:String(row)});
    const letters=colName(col.number);
    if (letters!==col.letters.toUpperCase())
      edits.push({start:col.at,end:col.at+col.letters.length,value:col.letters===col.letters.toLowerCase()?letters.toLowerCase():letters});
  },true);
  return edits.length?change(expression,edits).toString('utf8'):expression;
}
function copiedCell(source,cell,fromStyle,toStyle,r,c,dc,dr) {
  const ref=cellAt(c,r), style=cell?.style??fromStyle;
  if (!/^\d+$/u.test(style) || !/^\d+$/u.test(toStyle)) feature();
  if (!cell && style===toStyle) return null;
  if (!cell) return {xml:'<c r="'+ref+'" s="'+style+'"/>',style,value:null};
  let xml=source.slice(cell.start,cell.end);
  supportedCell(xml,cell);
  const end=cell.openEnd-cell.start, edits=[attribute(xml,0,end,'r',ref)];
  if (cell.style===undefined && style!==toStyle) {
    const at=xml[end-2]==='/'?end-2:end-1;
    edits.push({start:at,end:at,value:' s="'+style+'"'});
  }
  let expression;
  if (cell.formula) {
    const def=cell.definition;
    let original=def.expression, x=dc, y=dr;
    if (def.type==='shared' && def.master) {
      const origin=range(def.master.cell), group=range(def.master.range), position=range(cell.ref);
      if (!overlaps(position,group)) feature();
      original=def.master.expression;
      x=c-origin.c1; y=r-origin.r1;
    } else if (def.type!=='normal' || def.range) feature();
    expression=translate(original,x,y);
    const f=/<f(?:\s[^>]*?)?(?:\s*\/>|>[\s\S]*?<\/f>)/u.exec(xml);
    if (!f) feature();
    edits.push({start:f.index,end:f.index+f[0].length,value:'<f>'+engine.escape(expression)+'</f>'});
  }
  return {xml:change(xml,edits).toString('utf8'),style,type:cell.type,value:cell.value,expression};
}

function patchRow(raw,cells,from,to,xml) {
  const existing=[...cells.values()], replaced=existing.filter(c=>c.col>=from && c.col<=to);
  for (const cell of replaced) supportedCell(raw.slice(cell.start,cell.end),cell);
  if (!xml && !replaced.length) return raw;
  const end=raw.indexOf('>')+1;
  const tag=raw.slice(0,end).replace(/\s+spans\s*=\s*(?:"[^"]*"|'[^']*')/u,'');
  if (tag.endsWith('/>')) return tag.slice(0,-2)+'>'+xml+'</row>';
  const at=replaced[0]?.start??existing.find(c=>c.col>to)?.start??existing.at(-1)?.end??end;
  return tag+raw.slice(end,at)+xml+raw.slice(replaced.at(-1)?.end??at);
}

function paste(book,source,target,bounds,sourceRows) {
  const {from,to}=bounds, expected=new Map(), removedStrings=new Set(), patches=[], lastRows=[];
  const width=from.c2-from.c1+1, height=from.r2-from.r1+1;
  const repeats=((to.r2-to.r1+1)*(to.c2-to.c1+1))/(height*width);
  let otherBytes=0;
  for (const [name,data] of book.parts) if (name!==target.path) otherBytes+=data.length;
  const maxSheetBytes=Math.min(limits.partBytes,limits.expandedBytes-otherBytes);
  let sourceStrings=false, copiedFormulas=0, next=0, occupied;
  let sourceRow, src, literalBytes=0, cellBytes=0;

  for (let r=to.r1;r<=to.r2;r++) {
    while (next<target.rows.length && target.rows[next].r<r) next++;
    // Equal-sized rectangles map one to one. A one-row or one-column seed tiles
    // the destination; read it from the original even when the areas touch.
    const seedRow=sourceRows ? sourceRows[r-to.r1] : from.r1+(r-to.r1)%height;
    if (sourceRow!==seedRow) {
      sourceRow=seedRow;
      src=rowData(book,source,seedRow);
      // Literal XML bodies are reused verbatim. Reject a highly amplified inline
      // string before generating a worksheet-sized series of identical strings.
      if (repeats>1) for (const cell of src.cells.values()) {
        if (cell.col<from.c1 || cell.col>from.c2 || cell.formula) continue;
        literalBytes+=Buffer.byteLength(src.raw.slice(cell.openEnd,cell.end))*repeats;
        if (literalBytes>maxSheetBytes) throw fail('XLSX_RESOURCE_LIMIT');
      }
    }
    const dest=source.path===target.path && seedRow===r?src:rowData(book,target,r), cells=[];
    for (let c=to.c1;c<=to.c2;c++) {
      const seedCol=from.c1+(c-to.c1)%width, cell=src.cells.get(seedCol), old=dest.cells.get(c);
      if (old?.type==='s') removedStrings.add(Number(old.raw));
      const copied=copiedCell(src.raw,cell,source.inherited(seedRow,seedCol),target.inherited(r,c),r,c,c-seedCol,r-seedRow);
      if (!copied) continue;
      const {xml,...expectedCell}=copied;
      cellBytes+=Buffer.byteLength(xml);
      if (cellBytes>maxSheetBytes) throw fail('XLSX_RESOURCE_LIMIT');
      expected.set(cellAt(c,r),expectedCell);
      cells.push(xml);
      if (copied.expression!==undefined) copiedFormulas++;
      if (cell?.type==='s') sourceStrings=true;
      if (!occupied) occupied={c1:c,c2:c,r1:r,r2:r};
      else {occupied.c1=Math.min(occupied.c1,c);occupied.c2=Math.max(occupied.c2,c);occupied.r2=r;}
    }
    if (dest.row) {
      const updated=patchRow(dest.raw,dest.cells,to.c1,to.c2,cells.join(''));
      if (updated!==dest.raw) patches.push({start:dest.row.start,end:dest.row.end,value:updated});
    } else if (cells.length) {
      const xml='<row r="'+r+'">'+cells.join('')+'</row>';
      if (target.data.empty) lastRows.push(xml);
      else {
        const at=target.rows[next]?.start??target.data.close;
        patches.push({start:at,end:at,value:xml});
      }
    }
  }
  if (lastRows.length) patches.push({start:target.data.start,end:target.data.end,
    value:target.xml.slice(target.data.start,target.data.end-2)+'>'+lastRows.join('')+'</sheetData>'});
  if (occupied && target.dimensionTag) {
    const old=range(target.dimension), expanded={c1:Math.min(old.c1,occupied.c1),r1:Math.min(old.r1,occupied.r1),
      c2:Math.max(old.c2,occupied.c2),r2:Math.max(old.r2,occupied.r2)};
    if (address(old)!==address(expanded)) patches.push(attribute(target.xml,target.dimensionTag.start,target.dimensionTag.end,'ref',address(expanded)));
  }
  let resultBytes=book.parts.get(target.path).length;
  for (const p of patches) resultBytes+=Buffer.byteLength(p.value)-Buffer.byteLength(target.xml.slice(p.start,p.end));
  if (resultBytes>maxSheetBytes) throw fail('XLSX_RESOURCE_LIMIT');
  return {updated:change(target.xml,patches),expected,removedStrings,sourceStrings,copiedFormulas};
}

module.exports={layout,paste};
