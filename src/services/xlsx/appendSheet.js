// Append one visible blank worksheet. Keep each original worksheet part byte-for-byte.
const path = require('node:path').posix;
const engine = require('./engine');
const {validSheetName} = require('../files/office');
const {fail} = require('../files/validation');
const {parse, xmlOf, escape, hash} = engine;
const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const rel = 'http://schemas.openxmlformats.org/package/2006/relationships';
const docRel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const types = 'http://schemas.openxmlformats.org/package/2006/content-types';
const props = 'http://schemas.openxmlformats.org/officeDocument/2006/extended-properties';
const vt = 'http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes';
const sheetType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml';
const blank = `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="${main}"><sheetData/></worksheet>`;
const invalid = () => { throw fail('XLSX_STRUCTURE_METADATA'); };
const key = name => name.normalize('NFC').toLowerCase();
const childTag = (parent, local) => parent.prefix ? parent.prefix + ':' + local : local;

// Index the small package directories, retaining locations so edits preserve unrelated XML.
function metadata(xml, uri, local) {
  const stack = [];
  let root, count = 0;
  parse(xml, {
    open(node,start,openEnd) {
      if (++count > 100000) throw fail('XLSX_RESOURCE_LIMIT');
      const item = {uri:node.uri,local:node.local,prefix:node.prefix,attributes:node.attributes,
        start,openEnd,children:[],text:''};
      if (stack.length) stack.at(-1).children.push(item);
      else root = item;
      stack.push(item);
    },
    text(value) { if (stack.length) stack.at(-1).text += value; },
    close(_,end) {
      const item = stack.pop();
      item.end = end;
      item.closeStart = end === item.openEnd ? end : xml.lastIndexOf('</',end-1);
    },
  });
  if (root?.uri !== uri || root.local !== local) invalid();
  return root;
}
const children = (parent,uri,local) => parent.children.filter(n => n.uri === uri && n.local === local);
function one(parent,uri,local) {
  const nodes = children(parent,uri,local);
  if (nodes.length !== 1) invalid();
  return nodes[0];
}
const attr = (node,name) => node.attributes[name]?.value;
function change(xml, patches) {
  let previous = xml.length;
  for (const {start,end,value} of patches.sort((a,b)=>b.start-a.start)) {
    if (start < 0 || start > end || end > previous) invalid();
    xml = xml.slice(0,start) + value + xml.slice(end);
    previous = start;
  }
  return Buffer.from(xml);
}
function insert(parent, value) {
  if (parent.closeStart === parent.end) invalid();
  return {start:parent.closeStart,end:parent.closeStart,value};
}
function positiveId(occupied, format) {
  let n = 1;
  while (occupied.has(format(n))) n++;
  return n;
}

function updateTitles(xml, names, sheetName) {
  const root = metadata(xml,props,'Properties');
  const headings = children(root,props,'HeadingPairs'), titles = children(root,props,'TitlesOfParts');
  if (!headings.length && !titles.length) return null;  // e.g. openpyxl stores only application metadata.
  const vector = one(one(root,props,'TitlesOfParts'),vt,'vector');
  const entries = vector.children;
  if (Number(attr(vector,'size')) !== entries.length || !['lpstr','lpwstr'].includes(attr(vector,'baseType')) ||
      entries.some(n=>n.uri!==vt || n.local!==attr(vector,'baseType'))) invalid();
  const edits = [];
  let at = names.length;
  if (headings.length) {
    const pairs = one(one(root,props,'HeadingPairs'),vt,'vector');
    const variants = pairs.children;
    if (attr(pairs,'baseType') !== 'variant' || Number(attr(pairs,'size')) !== variants.length || variants.length % 2) invalid();
    let offset = 0;
    const groups = [];
    for (let i=0;i<variants.length;i+=2) {
      const number = one(variants[i+1],vt,'i4'), count = Number(number.text);
      if (!Number.isSafeInteger(count) || count < 0 || offset + count > entries.length) invalid();
      if (count === names.length && names.every((name,j)=>entries[offset+j].text===name)) groups.push({number,at:offset+count});
      offset += count;
    }
    if (offset !== entries.length || groups.length !== 1) invalid();
    const group = groups[0];
    at = group.at;
    edits.push({start:group.number.openEnd,end:group.number.closeStart,value:String(names.length+1)});
  } else if (entries.length !== names.length || !names.every((name,j)=>entries[j].text===name)) invalid();
  const tag = xml.slice(vector.start,vector.openEnd);
  const newTag = tag.replace(/(\s+size\s*=\s*)(["'])\d+\2/, (_,lead,q)=>lead+q+(entries.length+1)+q);
  if (newTag === tag) invalid();
  edits.push({start:vector.start,end:vector.openEnd,value:newTag});
  const after = entries[at-1].end;
  edits.push({start:after,end:after,value:`<v:${attr(vector,'baseType')} xmlns:v="${vt}">${escape(sheetName)}</v:${attr(vector,'baseType')}>`});
  return change(xml,edits);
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
  if (children(wb,main,'workbookProtection').some(n=>/^(1|true|on)$/i.test(attr(n,'lockStructure'))) ||
      [...parts.keys()].some(n=>/^xl\/revisions\//i.test(n))) throw fail('XLSX_WORKBOOK_PROTECTED');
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
  const packageRels=metadata(xmlOf(parts,'_rels/.rels'),rel,'Relationships');
  for (const n of children(packageRels,rel,'Relationship')) {
    if (attr(n,'Type')!==docRel+'/extended-properties') continue;
    const appPath=path.normalize(attr(n,'Target').replace(/^\//,''));
    const app=updateTitles(xmlOf(parts,appPath),book.sheets.map(s=>s.name),args.sheetName);
    if (app) parts.set(appPath,app);
  }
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
