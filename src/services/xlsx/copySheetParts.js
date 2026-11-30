// Clone worksheet-owned objects into their own package parts. Images are shared immutable
// media, while tables and printer settings must have independent identities in the copy.
const path = require('node:path').posix;
const engine = require('./engine');
const {main,rel,docRel,types,metadata,children,attr,attribute,childTag,change,key} = require('./structureXml');
const {insert} = require('./sheetRegistration');
const {rewritePart} = require('./partReferences');
const {lex} = require('./renameReferences');
const {fail} = require('../files/validation');
const unsupported = () => {throw fail('XLSX_COPY_RELATED');};
const relPath = part => path.join(path.dirname(part),'_rels',path.basename(part)+'.rels');
const tableType='application/vnd.openxmlformats-officedocument.spreadsheetml.table+xml';
const contentTypes='[Content_Types].xml';
function resolve(owner,target) {
  if (!target || /[%\\?#:]/u.test(target)) unsupported();
  const resolved=target.startsWith('/') ? path.normalize(target.slice(1)) : path.join(path.dirname(owner),target);
  if (!resolved.startsWith('xl/')) unsupported();
  return resolved;
}
function tablePlan(parts,manifest,names) {
  const pending=[], mapping=new Map(), occupied=new Set(names.map(key)), ids=new Set(), tables=new Map();
  const tableNames=new Set();
  for (const n of children(manifest,types,'Override')) {
    if (attr(n,'ContentType')!==tableType) continue;
    const part=attr(n,'PartName').slice(1), xml=engine.xmlOf(parts,part), table=metadata(xml,main,'table');
    const id=Number(attr(table,'id')), aliases=[...new Set([attr(table,'name'),attr(table,'displayName')].filter(Boolean).map(key))];
    if (!Number.isSafeInteger(id) || id<1 || id>4294967295 || ids.has(id) || !attr(table,'displayName') ||
        aliases.some(a=>tableNames.has(a)) || tables.has(part)) unsupported();
    ids.add(id);
    for (const alias of aliases) { occupied.add(alias); tableNames.add(alias); }
    tables.set(part,{table,aliases,xml});
  }
  function stage(source,dest) {
    const t=tables.get(source);
    if (!t || t.aliases.some(a=>mapping.has(a) || names.some(n=>key(n)===a)) ||
        attr(t.table,'connectionId') || !['worksheet',undefined].includes(attr(t.table,'tableType')) || parts.has(relPath(source))) unsupported();
    let id=1;
    while (ids.has(id)) id++;
    ids.add(id);
    let newName, n=2;
    const old=attr(t.table,'displayName');
    do {
      const suffix='_'+n++;
      newName=Array.from(old).slice(0,Math.max(1,255-suffix.length)).join('')+suffix;
    } while (occupied.has(key(newName)));
    occupied.add(key(newName));
    for (const alias of t.aliases) mapping.set(alias,newName);
    pending.push({...t,dest,id,newName});
  }
  function references(text) {
    if (!mapping.size || !text) return text;
    const tokens=lex(text);
    const localBindings=tokens.some(t=>/^(?:_xlfn\.)?(?:LET|LAMBDA)$/i.test(t));
    return tokens.map((token,i)=>{
      const name=mapping.get(key(token));
      if (!name || tokens[i+1]==='!' || tokens[i-1]?.startsWith('[')) return token;
      if (tokens[i-1]==='!') {
        if (tokens[i-2]?.includes('[') || tokens[i-3]?.startsWith('[')) return token;
        throw fail('XLSX_COPY_DEPENDENCY');
      }
      if (localBindings && !tokens[i+1]?.startsWith('[')) throw fail('XLSX_COPY_DEPENDENCY');
      return name;
    }).join('');
  }
  function write(settings,identityPatches) {
    for (const {table,xml,dest,id,newName} of pending) {
      const patches=[attribute(xml,table.start,table.openEnd,'id',String(id)),
        attribute(xml,table.start,table.openEnd,'displayName',newName)];
      if (attr(table,'name')) patches.push(attribute(xml,table.start,table.openEnd,'name',newName));
      identityPatches(xml,patches);
      parts.set(dest,rewritePart(xml,settings,patches));
    }
  }
  return {stage,references,write,count:()=>pending.length};
}

function relatedParts(book,parts,source,dest,definedNames) {
  const from=relPath(source), ids=new Set(), targets=new Set();
  if (!parts.has(from)) return {ids,tableCount:0,tableReferences:text=>text,write:()=>{}};
  const xml=engine.xmlOf(parts,from), relationships=metadata(xml,rel,'Relationships');
  const manifestXml=engine.xmlOf(parts,contentTypes), manifest=metadata(manifestXml,types,'Types');
  const overrides=new Map(children(manifest,types,'Override').map(n=>[attr(n,'PartName').slice(1),attr(n,'ContentType')]));
  const occupied=new Set([...parts.keys(),...overrides.keys()].map(key));
  const tables=tablePlan(parts,manifest,definedNames);
  const edits=[], addedTypes=[], localLinks=[];
  for (const relationship of relationships.children) {
    const id=attr(relationship,'Id'), type=attr(relationship,'Type'), target=attr(relationship,'Target');
    if (relationship.uri!==rel || relationship.local!=='Relationship' || !id || ids.has(id) || attr(relationship,'TargetMode')==='External') unsupported();
    ids.add(id);
    if (type===docRel+'/hyperlink' && target?.startsWith('#')) {
      localLinks.push({relationship,target});continue;
    }
    if (![docRel+'/table',docRel+'/printerSettings',docRel+'/image'].includes(type)) unsupported();
    const original=resolve(source,target);
    if (!book.parts.has(original)) unsupported();
    let output=original;
    if (type!==docRel+'/image') {
      if (targets.has(original) || parts.has(relPath(original))) unsupported();
      targets.add(original);
      const ext=path.extname(original), stem=type===docRel+'/table'?'table':'printerSettings';
      let number=1;
      do {
        output=path.join(path.dirname(original),stem+number+ext);
        number++;
      } while(occupied.has(key(output)) || occupied.has(key(relPath(output))));
      occupied.add(key(output));
      if (type===docRel+'/table') tables.stage(original,output);
      else parts.set(output,book.parts.get(original));
      const contentType=overrides.get(original);
      if (contentType) {
        const tag=childTag(manifest,'Override');
        addedTypes.push('<'+tag+' PartName="/'+engine.escape(output)+'" ContentType="'+engine.escape(contentType)+'"/>');
      }
    }
    const rebased=path.relative(path.dirname(dest),output);
    if (rebased!==target) edits.push(attribute(xml,relationship.start,relationship.openEnd,'Target',rebased));
  }
  if (addedTypes.length) parts.set(contentTypes,change(manifestXml,[insert(manifest,addedTypes.join(''))]));
  function write(settings,identityPatches) {
    tables.write(settings,identityPatches);
    for (const {relationship,target} of localLinks) {
      const value=settings.reference(target);
      if (value!==target) edits.push(attribute(xml,relationship.start,relationship.openEnd,'Target',value));
    }
    parts.set(relPath(dest),edits.length ? change(xml,edits) : parts.get(from));
  }
  return {ids,tableCount:tables.count(),tableReferences:tables.references,write};
}
module.exports={relatedParts};
