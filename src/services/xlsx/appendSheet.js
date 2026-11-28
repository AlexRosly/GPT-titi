// Append one visible blank worksheet. Keep each original worksheet part byte-for-byte.
const path = require('node:path').posix;
const engine = require('./engine');
const {validSheetName} = require('../files/office');
const {fail} = require('../files/validation');
const {parse, xmlOf, escape, hash} = engine;
const {main,rel,docRel,types,sheetType,key,childTag,metadata,children,one,attr,invalid,change,
  updateAppProperties,checkProtection} = require('./structureXml');
const blank = `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="${main}"><sheetData/></worksheet>`;
function insert(parent, value) {
  if (parent.closeStart === parent.end) invalid();
  return {start:parent.closeStart,end:parent.closeStart,value};
}
function positiveId(occupied, format) {
  let n = 1;
  while (occupied.has(format(n))) n++;
  return n;
}

function verifyRequest(book, args, selection) {
  if (book.checksum !== args.sourceChecksum || selection?.sourceChecksum !== book.checksum ||
      selection.fileId !== args.fileId) throw fail('XLSX_SOURCE_CHANGED');
  if (!validSheetName(args.sheetName)) throw fail('XLSX_APPEND_NAME_REQUIRED');
  if (book.sheets.some(s=>key(s.name)===key(args.sheetName))) throw fail('XLSX_SHEET_EXISTS');
  if (book.sheets.length >= 256) throw fail('XLSX_RESOURCE_LIMIT');
}
function* chunks(book,args,selection,cursor=0) {
  verifyRequest(book,args,selection);
  if (cursor === 1) return;
  if (cursor !== 0) throw fail('DOCUMENT_CHECKPOINT_INVALID');
  yield {cursor:0,processed:1,total:1,start:0,end:0,xml:blank,matched:1,changed:1,formulaSkipped:0,nonNumericSkipped:0};
}

// A static cross-sheet reference between existing tabs remains valid after an append.
// Do not publish stale cached results for formulas that inspect workbook structure.
function checkExpressions(book, workbook, newName) {
  const expressions = new Set(['f','formula','formula1','formula2','definedName','calculatedColumnFormula','totalsRowFormula']);
  const requested = key(newName);
  const tokens = /"(?:[^"]|"")*"|'((?:[^']|'')*)'!|([\p{L}\p{N}_.$]+)!|([\p{L}_][\p{L}\p{N}_.]*)\s*\(/gu;
  function check(text) {
    for (const token of text.matchAll(tokens)) {
      const ref = token[1]?.replace(/''/g,"'") ?? token[2];
      if (ref && key(ref) === requested || token[3] && /^(?:(?:_xlfn|_xlws)\.)*(?:sheets?|indirect|get\.workbook|evaluate)$/i.test(token[3]))
        throw fail('XLSX_STRUCTURE_DEPENDENCY');
    }
  }
  for (const defined of children(workbook,main,'definedNames')) for (const n of children(defined,main,'definedName')) check(n.text);
  for (const part of [...book.sheets.map(s=>s.path), ...[...book.parts.keys()].filter(n=>/^xl\/tables\/[^/]+\.xml$/i.test(n))]) {
    let formula, value;
    parse(xmlOf(book.parts,part), {
      open(n) { if (expressions.has(n.local)) {formula=n.name;value='';} },
      text(t) { if (formula) value+=t; },
      close(name) { if (formula===name) {check(value);formula=null;} },
    });
  }
}
async function assemble(book,args,selection,records) {
  verifyRequest(book,args,selection);
  const saved = records?.[0];
  if (records?.length !== 1 || saved.cursor !== 0 || saved.processed !== 1 || saved.total !== 1 ||
      saved.xml !== blank || saved.hash !== hash(blank) || saved.matched !== 1 || saved.changed !== 1) throw fail('DOCUMENT_CHECKPOINT_INVALID');
  const parts = new Map(book.parts);
  const wbPath = 'xl/workbook.xml', relPath = 'xl/_rels/workbook.xml.rels', typePath = '[Content_Types].xml';
  const wbXml=xmlOf(parts,wbPath), relXml=xmlOf(parts,relPath), typeXml=xmlOf(parts,typePath);
  const wb=metadata(wbXml,main,'workbook'), relationships=metadata(relXml,rel,'Relationships'), contentTypes=metadata(typeXml,types,'Types');
  checkProtection(parts,wb);
  checkExpressions(book,wb,args.sheetName);
  const sheets=one(wb,main,'sheets'), oldSheets=children(sheets,main,'sheet');
  const ids=new Set(oldSheets.map(s=>Number(attr(s,'sheetId'))));
  if (ids.size!==book.sheets.length || [...ids].some(id=>!Number.isSafeInteger(id)||id<1||id>4294967295)) invalid();
  const newId=positiveId(ids,n=>n);
  const rels=children(relationships,rel,'Relationship');
  const usedRels=new Set(rels.map(n=>attr(n,'Id')));
  const rid='rId'+positiveId(usedRels,n=>'rId'+n);
  const occupied=new Set([...parts.keys()].map(key));
  for (const name of parts.keys()) {
    const sheetRels = /^xl\/worksheets\/_rels\/(sheet\d+\.xml)\.rels$/i.exec(name);
    if (sheetRels) occupied.add('xl/worksheets/'+key(sheetRels[1]));
  }
  for (const n of children(contentTypes,types,'Override')) occupied.add(key((attr(n,'PartName')||'').replace(/^\//,'')));
  for (const n of rels) {
    const target=attr(n,'Target');
    occupied.add(key(target.startsWith('/')?target.slice(1):path.join('xl',target)));
  }
  const next=positiveId(occupied,n=>'xl/worksheets/sheet'+n+'.xml');
  const target='worksheets/sheet'+next+'.xml', part='xl/'+target;
  const sheetTag=childTag(sheets,'sheet'), relTag=childTag(relationships,'Relationship'), typeTag=childTag(contentTypes,'Override');
  const idPrefix=sheets.prefix==='r'?'relId':'r';
  parts.set(wbPath,change(wbXml,[insert(sheets,`<${sheetTag} name="${escape(args.sheetName)}" sheetId="${newId}" xmlns:${idPrefix}="${docRel}" ${idPrefix}:id="${rid}"/>`)]));
  parts.set(relPath,change(relXml,[insert(relationships,`<${relTag} Id="${rid}" Type="${docRel}/worksheet" Target="${target}"/>`)]));
  parts.set(typePath,change(typeXml,[insert(contentTypes,`<${typeTag} PartName="/${part}" ContentType="${sheetType}"/>`)]));
  parts.set(part,Buffer.from(saved.xml));
  updateAppProperties(parts,book.sheets.map(s=>s.name),args.sheetName);
  const {buffer,verified}=await engine.writeVerified(parts);
  const last=verified.sheets.at(-1);
  if (verified.sheets.length!==book.sheets.length+1 || last.name!==args.sheetName || last.path!==part ||
      book.sheets.some((s,i)=>verified.sheets[i].name!==s.name || verified.sheets[i].path!==s.path ||
        !verified.parts.get(s.path).equals(book.parts.get(s.path))) || engine.sheetData(verified,last.name).rows.length) throw fail('XLSX_VERIFICATION_FAILED');
  return {buffer,report:{version:1,operation:'append_sheet',sheetName:args.sheetName,sheetCount:verified.sheets.length,
    sourceChecksum:book.checksum,resultChecksum:hash(buffer),matched:1,changed:1,chunks:1,addedSheets:1,
    originalSheetsByteIdentical:true,otherPartsByteIdentical:true,structuralChecksPassed:true}};
}
module.exports = {load:engine.load,hash,chunks,assemble};
