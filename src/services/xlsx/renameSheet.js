// Rename one worksheet in place in a copy, with stable sheet IDs and cached cell values.
const engine = require('./engine');
const {validSheetName} = require('../files/office');
const {fail} = require('../files/validation');
const {main,rel,docRel,key,metadata,one,children,attr,change,updateAppProperties,checkProtection} = require('./structureXml');
const {rewriter} = require('./renameReferences');
const workbook = 'xl/workbook.xml';
const chart = 'http://schemas.openxmlformats.org/drawingml/2006/chart';
const xm = 'http://schemas.microsoft.com/office/excel/2006/main';
const expressions = new Set(['f','formula','formula1','formula2','definedName','calculatedColumnFormula','totalsRowFormula']);
const sheetExpressions = new Set(['formula','f']);
const dependency = () => { throw fail('XLSX_RENAME_DEPENDENCY'); };

function sourceIndex(book,args,selection) {
  if (book.checksum!==args.sourceChecksum || selection?.sourceChecksum!==book.checksum || selection.fileId!==args.fileId)
    throw fail('XLSX_SOURCE_CHANGED');
  if (!validSheetName(args.fromSheet) || !validSheetName(args.sheetName)) throw fail('XLSX_RENAME_NAMES_REQUIRED');
  const matches=book.sheets.filter(s=>key(s.name)===key(args.fromSheet));
  if (matches.length!==1) throw fail('XLSX_SHEET_NOT_FOUND');
  const source=matches[0];
  if (source.name===args.sheetName) throw fail('XLSX_RENAME_UNCHANGED');
  if (book.sheets.some(sheet=>sheet!==source && key(sheet.name)===key(args.sheetName))) throw fail('XLSX_SHEET_EXISTS');
  return book.sheets.indexOf(source);
}
const checkpoint = args => JSON.stringify([args.sourceChecksum,args.fromSheet,args.sheetName]);
function* chunks(book,args,selection,cursor=0) {
  sourceIndex(book,args,selection);
  if (cursor===1) return;
  if (cursor!==0) throw fail('DOCUMENT_CHECKPOINT_INVALID');
  yield {cursor:0,processed:1,total:1,start:0,end:0,xml:checkpoint(args),matched:1,changed:1,formulaSkipped:0,nonNumericSkipped:0};
}
// Only replace the value of the requested attribute. A similar string inside another
// attribute, or an attribute in another namespace, does not identify the sheet.
function attribute(xml,start,end,name,value) {
  const tag=xml.slice(start,end);
  const pattern=/([^\s=<>/]+)\s*=\s*("([^"]*)"|'([^']*)')/gu;
  for (const hit of tag.matchAll(pattern)) {
    if (hit[1]!==name) continue;
    const left=start+hit.index+hit[0].length-hit[2].length;
    return {start:left,end:left+hit[2].length,value:'"'+engine.escape(value)+'"'};
  }
  throw fail('XLSX_STRUCTURE_METADATA');
}
function isExpression(node) {
  if (node.uri===main) return expressions.has(node.local);
  if (node.uri===chart || node.uri===xm) return node.local==='f';
  return /^(?:http:\/\/schemas\.microsoft\.com\/office\/(?:spreadsheetml|drawing)\/)/u.test(node.uri) && sheetExpressions.has(node.local);
}

// Processing is streaming within each part. Capture only formula bodies and hyperlink/source attributes.
// Everything outside changed spans, including formula caches, stays byte-for-byte identical.
function rewritePart(xml,settings,patches=[]) {
  const {reference,oldName,newName,stats}=settings;
  let formula=null;
  engine.parse(xml,{
    open(node,start,end) {
      if (formula) dependency(); // Nested markup is not a plain formula expression.
      if (isExpression(node)) {
        formula={name:node.name,start:end,text:'',cell:node.uri===main && node.local==='f'};
        return;
      }
      let name, value;
      if (node.uri===main && node.local==='hyperlink') {
        name='location';
        const original=attr(node,name);
        if (!original) return;
        value=reference(original);
        if (value!==original) stats.links++;
      } else if (node.uri===rel && node.local==='Relationship' && attr(node,'Type')===docRel+'/hyperlink') {
        name='Target';
        const original=attr(node,name);
        if (!original?.startsWith('#')) return;
        value=reference(original);
        if (value!==original) stats.links++;
      } else if (node.uri===main && ['worksheetSource','dataRef'].includes(node.local)) {
        name='sheet';
        const original=attr(node,name);
        if (!original || key(original)!==key(oldName)) return;
        if (Object.values(node.attributes).some(a=>a.local==='id' && a.uri.endsWith('/relationships'))) dependency();
        value=newName;
        stats.links++;
      }
      if (name && value!==attr(node,name)) patches.push(attribute(xml,start,end,name,value));
    },
    text(value) { if (formula) formula.text+=value; },
    close(name,end) {
      if (!formula || formula.name!==name) return;
      const updated=reference(formula.text);
      if (updated!==formula.text) {
        const close=xml.lastIndexOf('</',end-1);
        if (close<formula.start) dependency();
        patches.push({start:formula.start,end:close,value:engine.escape(updated)});
        if (formula.cell) stats.cells++;
        else stats.links++;
      }
      formula=null;
    }
  });
  return patches.length ? change(xml,patches) : null;
}
async function assemble(book,args,selection,records) {
  const index=sourceIndex(book,args,selection), saved=records?.[0];
  const expected=checkpoint(args);
  if (records?.length!==1 || saved.cursor!==0 || saved.processed!==1 || saved.total!==1 ||
      saved.xml!==expected || saved.hash!==engine.hash(expected) || saved.matched!==1 || saved.changed!==1)
    throw fail('DOCUMENT_CHECKPOINT_INVALID');
  const parts=new Map(book.parts), names=book.sheets.map(s=>s.name), oldName=names[index], newName=args.sheetName;
  const xml=engine.xmlOf(parts,workbook), wb=metadata(xml,main,'workbook');
  checkProtection(parts,wb);
  const rows=children(one(wb,main,'sheets'),main,'sheet');
  if (rows.length!==names.length || rows.some((s,i)=>attr(s,'name')!==names[i])) throw fail('XLSX_STRUCTURE_METADATA');
  const target=rows[index], title=attribute(xml,target.start,target.openEnd,'name',newName);
  const reference=rewriter(oldName,newName,names), stats={cells:0,links:0};
  const settings={reference,oldName,newName,stats};
  // External data definitions can carry sheet names in provider-specific commands.
  for (const part of parts.keys()) {
    if (/^xl\/(?:externalLinks\/|queryTables\/|connections\.xml$|model\/|embeddings\/)/i.test(part)) dependency();
    if (!part.startsWith('xl/') || !(/\.(?:xml|rels)$/i.test(part)) || /^xl\/(?:sharedStrings\.xml$|styles\.xml$|theme\/)/i.test(part)) continue;
    const edited=rewritePart(engine.xmlOf(parts,part),settings,part===workbook ? [title] : []);
    if (edited) parts.set(part,edited);
  }
  updateAppProperties(parts,names,newName,{index,reference});
  const {buffer,verified}=await engine.writeVerified(parts);
  if (verified.sheets.length!==names.length || verified.sheets.some((s,i)=>s.name!==(i===index?newName:names[i]) || s.path!==book.sheets[i].path))
    throw fail('XLSX_VERIFICATION_FAILED');
  return {buffer,report:{version:1,operation:'rename_sheet',fromSheet:args.fromSheet,previousName:oldName,sheetName:newName,
    sheetCount:names.length,renamedSheets:1,updatedCellFormulas:stats.cells,updatedOtherReferences:stats.links,
    sourceChecksum:book.checksum,resultChecksum:engine.hash(buffer),matched:1,changed:1,chunks:1,
    cellCachesPreserved:true,otherPartsByteIdentical:true,structuralChecksPassed:true}};
}
module.exports = {load:engine.load,hash:engine.hash,chunks,assemble};
