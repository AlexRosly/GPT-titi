const path = require('node:path').posix;
const engine = require('./engine');
const {fail} = require('../files/validation');
const {parse, xmlOf, escape} = engine;
const {main,rel,docRel,types,sheetType,key,childTag,metadata,children,one,attr,invalid,change,
  checkProtection} = require('./structureXml');
function insert(parent, value) {
  if (parent.closeStart === parent.end) invalid();
  return {start:parent.closeStart,end:parent.closeStart,value};
}
function positiveId(occupied, format) {
  let n = 1;
  while (occupied.has(format(n))) n++;
  return n;
}

// A static cross-sheet reference between existing tabs remains valid after an append.
// Do not publish stale cached results for formulas that inspect workbook structure.
function checkExpressions(book, workbook, newName) {
  const expressions = new Set(['f','formula','formula1','formula2','definedName','calculatedColumnFormula','totalsRowFormula']);
  const requested = key(newName);
  const tokens = /"(?:[^"]|"")*"|'((?:[^']|'')*)'!|([\p{L}\p{N}_.$]+(?::[\p{L}\p{N}_.$]+)?)!|([\p{L}_][\p{L}\p{N}_.]*)\s*\(/gu;
  function check(text) {
    for (const token of text.matchAll(tokens)) {
      const ref = token[1]?.replace(/''/g,"'") ?? token[2];
      if (ref && ref.split(':').some(name=>key(name)===requested) || token[3] && /^(?:(?:_xlfn|_xlws)\.)*(?:sheets?|indirect|get\.workbook|evaluate)$/i.test(token[3]))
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
function registerSheet(book,sheetName,sourceIndex) {
  const parts = new Map(book.parts);
  const wbPath = 'xl/workbook.xml', relPath = 'xl/_rels/workbook.xml.rels', typePath = '[Content_Types].xml';
  const wbXml=xmlOf(parts,wbPath), relXml=xmlOf(parts,relPath), typeXml=xmlOf(parts,typePath);
  const wb=metadata(wbXml,main,'workbook'), relationships=metadata(relXml,rel,'Relationships'), contentTypes=metadata(typeXml,types,'Types');
  checkProtection(parts,wb);
  checkExpressions(book,wb,sheetName);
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
  const source=oldSheets[sourceIndex];
  const state=source && attr(source,'state');
  if (state && !['hidden','veryHidden','visible'].includes(state)) invalid();
  const visibility=state && state!=='visible' ? ' state="'+state+'"' : '';
  parts.set(wbPath,change(wbXml,[insert(sheets,`<${sheetTag} name="${escape(sheetName)}" sheetId="${newId}"${visibility} xmlns:${idPrefix}="${docRel}" ${idPrefix}:id="${rid}"/>`)]));
  parts.set(relPath,change(relXml,[insert(relationships,`<${relTag} Id="${rid}" Type="${docRel}/worksheet" Target="${target}"/>`)]));
  parts.set(typePath,change(typeXml,[insert(contentTypes,`<${typeTag} PartName="/${part}" ContentType="${sheetType}"/>`)]));
  return {parts,part,newId,wb};
}
function verifySheets(book,verified,sheetName,part) {
  const last=verified.sheets.at(-1);
  if (verified.sheets.length!==book.sheets.length+1 || last.name!==sheetName || last.path!==part ||
      book.sheets.some((s,i)=>verified.sheets[i].name!==s.name || verified.sheets[i].path!==s.path ||
        !verified.parts.get(s.path).equals(book.parts.get(s.path)))) throw fail('XLSX_VERIFICATION_FAILED');
}
module.exports = {registerSheet,verifySheets,insert};
