const path = require('node:path').posix;
const {parse, xmlOf, escape} = require('./engine');
const {fail} = require('../files/validation');
const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const rel = 'http://schemas.openxmlformats.org/package/2006/relationships';
const docRel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const types = 'http://schemas.openxmlformats.org/package/2006/content-types';
const props = 'http://schemas.openxmlformats.org/officeDocument/2006/extended-properties';
const vt = 'http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes';
const sheetType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml';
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
  const parts = [];
  let position = 0;
  for (const patch of patches.sort((a,b) => a.start-b.start)) {
    if (patch.start < position || patch.end < patch.start || patch.end > xml.length) invalid();
    parts.push(xml.slice(position,patch.start),patch.value);
    position = patch.end;
  }
  parts.push(xml.slice(position));
  return Buffer.from(parts.join(''));
}
// Only replace the value of the requested attribute. A similar string inside another
// attribute, or an attribute in another namespace, does not identify the sheet.
function attribute(xml,start,end,name,value) {
  const tag=xml.slice(start,end);
  const pattern=/([^\s=<>/]+)\s*=\s*("([^"]*)"|'([^']*)')/gu;
  for (const hit of tag.matchAll(pattern)) {
    if (hit[1]!==name) continue;
    if (value===null) return {start:start+hit.index,end:start+hit.index+hit[0].length,value:''};
    const left=start+hit.index+hit[0].length-hit[2].length;
    return {start:left,end:left+hit[2].length,value:'"'+escape(value)+'"'};
  }
  throw fail('XLSX_STRUCTURE_METADATA');
}
function reorderNodes(xml, nodes, order) {
  return nodes.flatMap((node,i) => {
    const old=order[i];
    if (old===i) return [];
    const source=nodes[old];
    return [{start:node.start,end:node.end,value:xml.slice(source.start,source.end)}];
  });
}
function updateTitles(xml, names, {sheetName,rename,copyTitle,order}) {
  const root = metadata(xml,props,'Properties');
  const headings = children(root,props,'HeadingPairs'), titles = children(root,props,'TitlesOfParts');
  if (!headings.length && !titles.length) return null;  // e.g. openpyxl stores only application metadata.
  const vector = one(one(root,props,'TitlesOfParts'),vt,'vector');
  const entries = vector.children;
  if (Number(attr(vector,'size')) !== entries.length || !['lpstr','lpwstr'].includes(attr(vector,'baseType')) ||
      entries.some(n=>n.uri!==vt || n.local!==attr(vector,'baseType'))) invalid();
  const edits = [];
  let at = names.length, extra = 0;
  if (headings.length) {
    const pairs = one(one(root,props,'HeadingPairs'),vt,'vector');
    const variants = pairs.children;
    if (attr(pairs,'baseType') !== 'variant' || Number(attr(pairs,'size')) !== variants.length || variants.length % 2) invalid();
    let offset = 0;
    const groups = [], otherGroups = [];
    for (let i=0;i<variants.length;i+=2) {
      const number = one(variants[i+1],vt,'i4'), count = Number(number.text);
      if (!Number.isSafeInteger(count) || count < 0 || offset + count > entries.length) invalid();
      if (count === names.length && names.every((name,j)=>entries[offset+j].text===name)) groups.push({number,at:offset+count});
      else if (copyTitle && count) otherGroups.push({number,from:offset,to:offset+count});
      offset += count;
    }
    if (offset !== entries.length || groups.length !== 1) invalid();
    for (const {number,from,to} of otherGroups) {
      const added = entries.slice(from,to).map(n=>copyTitle(n.text)).filter(value=>value!=null);
      if (!added.length) continue;
      const end = entries[to-1].end, tag = attr(vector,'baseType');
      edits.push({start:end,end,value:added.map(v=>'<v:'+tag+' xmlns:v="'+vt+'">'+escape(v)+'</v:'+tag+'>').join('')});
      edits.push({start:number.openEnd,end:number.closeStart,value:String(to-from+added.length)});
      extra += added.length;
    }
    const group = groups[0];
    at = group.at;
    if (!rename && !order) edits.push({start:group.number.openEnd,end:group.number.closeStart,value:String(names.length+1)});
  } else if (entries.length !== names.length || !names.every((name,j)=>entries[j].text===name)) invalid();
  if (order) return change(xml,reorderNodes(xml,entries.slice(at-names.length,at),order));
  if (rename) {
    const first = at - names.length;
    for (const [i,entry] of entries.entries()) {
      const value = i === first + rename.index ? sheetName :
        i < first || i >= at ? rename.reference(entry.text) : entry.text;
      if (value !== entry.text) edits.push({start:entry.openEnd,end:entry.closeStart,value:escape(value)});
    }
    return change(xml,edits);
  }
  const tag = xml.slice(vector.start,vector.openEnd);
  const newTag = tag.replace(/(\s+size\s*=\s*)(["'])\d+\2/, (_,lead,q)=>lead+q+(entries.length+1+extra)+q);
  if (newTag === tag) invalid();
  edits.push({start:vector.start,end:vector.openEnd,value:newTag});
  const after = entries[at-1].end;
  edits.push({start:after,end:after,value:`<v:${attr(vector,'baseType')} xmlns:v="${vt}">${escape(sheetName)}</v:${attr(vector,'baseType')}>`});
  return change(xml,edits);
}

function updateAppProperties(parts,names,action) {
  const packageRels=metadata(xmlOf(parts,'_rels/.rels'),rel,'Relationships');
  const updated=new Set();
  for (const n of children(packageRels,rel,'Relationship')) {
    if (attr(n,'Type')!==docRel+'/extended-properties') continue;
    const appPath=path.normalize(attr(n,'Target').replace(/^\//,''));
    const app=updateTitles(xmlOf(parts,appPath),names,action);
    if (app) { parts.set(appPath,app); updated.add(appPath); }
  }
  return updated;
}
function checkProtection(parts,wb) {
  if (children(wb,main,'workbookProtection').some(n=>/^(1|true|on)$/i.test(attr(n,'lockStructure'))) ||
      [...parts.keys()].some(n=>/^xl\/revisions\//i.test(n))) throw fail('XLSX_WORKBOOK_PROTECTED');
}

module.exports = {main,rel,docRel,types,sheetType,key,childTag,metadata,children,one,attr,invalid,change,attribute,reorderNodes,updateAppProperties,checkProtection};
