const path = require('node:path').posix;
const engine = require('./engine');
const {main,rel,docRel,attr,metadata,children,attribute,change,checkProtection} = require('./structureXml');
const {unsupported} = require('./rowReferences');
const {fail} = require('../files/validation');
const deletion = require('./deleteRowParts');

const wbPath='xl/workbook.xml';
const relPath=part=>path.join(path.dirname(part),'_rels',path.basename(part)+'.rels');
const protectedEdit=()=>{throw fail('XLSX_WORKBOOK_PROTECTED');};
const literal=text=>/^(?:[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:E[+-]?\d+)?|"(?:[^"]|"")*"|TRUE|FALSE)$/iu.test(text);
const features=new Set(['extLst','customSheetViews','customWorkbookViews','externalReferences','pivotCaches',
  'dataConsolidate','scenarios','rowBreaks','colBreaks','cellWatches','smartTags','controls','oleObjects','drawing',
  'legacyDrawing','legacyDrawingHF','webPublishItems','webPublishObjects','inputCells','dataTable']);
const localAttributes=new Map([
  ['dimension',['ref']],['mergeCell',['ref']],['autoFilter',['ref']],['sortState',['ref']],['sortCondition',['ref']],
  ['table',['ref']],['conditionalFormatting',['sqref']],['dataValidation',['sqref']],['ignoredError',['sqref']],
  ['protectedRange',['sqref']],['hyperlink',['ref']],['selection',['activeCell','sqref']],
  ['sheetView',['topLeftCell']],['sheetPr',['syncRef']],
]);

function packageParts(book) {
  const sheets=new Map(book.sheets.map(s=>[s.path,s.name])), tables=new Map(), sheetLinks=new Map();
  const known=new Set([wbPath,relPath(wbPath),...sheets.keys()]);
  const wbRels=metadata(engine.xmlOf(book.parts,relPath(wbPath)),rel,'Relationships');
  function resolve(owner,n) {
    const t=attr(n,'Target');
    if (!t || /[%\\?#:]/u.test(t)) unsupported();
    const part=t.startsWith('/')?path.normalize(t.slice(1)):path.join(path.dirname(owner),t);
    if (!part.startsWith('xl/') || !book.parts.has(part)) unsupported();
    return part;
  }
  for (const n of children(wbRels,rel,'Relationship')) {
    const type=attr(n,'Type');
    if (!['worksheet','styles','theme','sharedStrings','calcChain'].some(t=>type===docRel+'/'+t)) unsupported();
    const part=resolve(wbPath,n);
    if (type===docRel+'/worksheet' && !sheets.has(part)) unsupported();
    known.add(part);
  }
  for (const [sheet,owner] of sheets) {
    const part=relPath(sheet);
    if (!book.parts.has(part)) continue;
    known.add(part);
    const xml=engine.xmlOf(book.parts,part), rels=metadata(xml,rel,'Relationships');
    for (const n of children(rels,rel,'Relationship')) {
      const type=attr(n,'Type');
      if (type===docRel+'/hyperlink' && attr(n,'Target')?.startsWith('#')) {
        sheetLinks.set(part,{xml,rels,owner});
        continue;
      }
      if (type!==docRel+'/table' && type!==docRel+'/printerSettings') unsupported();
      const linked=resolve(sheet,n);
      if (type===docRel+'/table') {
        if (tables.has(linked)) unsupported();
        tables.set(linked,owner);
      }
      known.add(linked);
    }
  }
  // A chart, pivot cache or drawing on another tab can refer back to the edited sheet.
  for (const part of book.parts.keys()) if (part.startsWith('xl/') && !part.endsWith('/') && !known.has(part)) unsupported();
  return {tables,sheetLinks};
}

function rewriteXml(xml,owner,active,refs,args,stats,kind,sheets) {
  const patches=[];
  let capture=null;
  engine.parse(xml,{
    open(node,start,end,depth) {
      if (capture) unsupported();
      if (depth===1 && (node.uri!==main || node.local!==kind)) unsupported();
      if (node.uri!==main) unsupported();
      if (features.has(node.local)) unsupported();
      const set=(name,value)=>{
        if (value!==attr(node,name)) patches.push(attribute(xml,start,end,name,value));
      };
      if (node.local==='sheetProtection' && active && !/^(0|false|off)$/i.test(attr(node,'sheet')??'1')) protectedEdit();
      if (node.local==='calcPr' && (attr(node,'refMode')==='R1C1' || /^(0|false)$/i.test(attr(node,'fullPrecision')))) unsupported();
      if (active) {
        for (const name of localAttributes.get(node.local)||[]) {
          if (attr(node,name)===undefined) continue;
          const anchor=['selection','sheetView','sheetPr'].includes(node.local);
          const mapped=refs.areas(attr(node,name),owner,{local:true,anchor});
          if (!mapped && node.local!=='dimension') unsupported();
          set(name,mapped||'A1');
        }
        if (node.local==='row') set('r',String(refs.row(Number(attr(node,'r')))));
        if (node.local==='c') set('r',refs.areas(attr(node,'r'),owner,{local:true}));
        if (node.local==='pane') {
          const top=attr(node,'topLeftCell'), split=Number(attr(node,'ySplit')||0);
          const frozen=['frozen','frozenSplit'].includes(attr(node,'state'));
          if (frozen && (!Number.isInteger(split) || split<0)) unsupported();
          const frozenRows=frozen?refs.frozenRows(split):split;
          if (frozenRows!==split) set('ySplit',frozenRows?String(frozenRows):null);
          // The first scrollable row immediately below a frozen block still shows the new blank row.
          if (top && !(frozen && args.beforeRow===split+1 && /\d+$/.exec(top)?.[0]===String(split+1)))
            set('topLeftCell',refs.areas(top,owner,{local:true,anchor:true}));
        }
      }
      if (node.local==='hyperlink' && attr(node,'location')) {
        const next=refs.areas(attr(node,'location'),owner);
        if (!next) unsupported();
        set('location',next);
      }
      if (node.local==='table' && (attr(node,'connectionId') || ![undefined,'worksheet'].includes(attr(node,'tableType')))) unsupported();
      if (['calculatedColumnFormula','totalsRowFormula'].includes(node.local) ||
          (node.local==='tableColumn' && ![undefined,'none'].includes(attr(node,'totalsRowFunction')))) unsupported();
      if (node.local==='f') {
        if (![undefined,'normal'].includes(attr(node,'t')) || attr(node,'ref') || attr(node,'si')!==undefined) unsupported();
        capture={tag:node.name,start:end,text:'',map:text=>refs.expression(text,owner),cell:true};
      } else if (node.local==='definedName') {
        const local=attr(node,'localSheetId'), context=local===undefined?undefined:sheets[Number(local)]?.name;
        if (local!==undefined && (!/^\d+$/u.test(local) || !context)) unsupported();
        const builtin=/^_xlnm\.(Print_Area|Print_Titles|_FilterDatabase)$/iu.test(attr(node,'name')||'');
        capture={tag:node.name,start:end,text:'',map:text=>literal(text) || refs.deleting && /^(?:(?:'(?:[^']|'')+'|[\p{L}_][\p{L}\p{N}_.]*)!)?#REF!$/iu.test(text) ? text
          :refs.areas(text,context,{defined:true,builtin})||refs.lostReference};
      } else if (['formula','formula1','formula2'].includes(node.local)) {
        // Relative CF/validation expressions depend on the top-left cell of each applied area.
        capture={tag:node.name,start:end,text:'',map:text=>literal(text)?text:unsupported()};
      } else if (node.local==='cfvo' && attr(node,'type')==='formula') unsupported();
    },
    text(value) { if (capture) capture.text+=value; },
    close(name,end) {
      if (capture?.tag!==name) return;
      const next=capture.map(capture.text);
      if (next!==capture.text) {
        patches.push({start:capture.start,end:xml.lastIndexOf('</',end-1),value:engine.escape(next)});
        if (capture.cell) stats.updatedCellFormulas++;
      }
      capture=null;
    },
  });
  return patches.length?change(xml,patches):null;
}

function adjustParts(book,target,args,refs,stats) {
  const parts=new Map(book.parts), {tables,sheetLinks}=packageParts(book);
  const workbook=engine.xmlOf(parts,wbPath);
  const wb=metadata(workbook,main,'workbook');
  checkProtection(parts,wb);
  if (refs.deleting) {
    const output=deletion.workbookNames(workbook,wb,book,target,refs);
    if (output) parts.set(wbPath,output);
  }
  const apply=(part,owner,kind)=>{
    let xml=engine.xmlOf(parts,part);
    if (refs.deleting && owner===target.name) {
      const pruned=deletion.prune(xml,owner,refs);
      if (pruned!==xml) { xml=pruned; parts.set(part,Buffer.from(xml)); }
    }
    const result=rewriteXml(xml,owner,owner===target.name,refs,args,stats,kind,book.sheets);
    if (result) parts.set(part,result);
  };
  apply(wbPath,undefined,'workbook');
  for (const sheet of book.sheets) apply(sheet.path,sheet.name,'worksheet');
  for (const [part,owner] of tables) apply(part,owner,'table');
  for (const [part,{xml,rels,owner}] of sheetLinks) {
    const patches=[];
    for (const n of children(rels,rel,'Relationship')) if (attr(n,'Type')===docRel+'/hyperlink') {
      const old=attr(n,'Target'), area=refs.areas(old.slice(1),owner);
      if (!area) unsupported();
      const next='#'+area;
      if (next!==old) patches.push(attribute(xml,n.start,n.openEnd,'Target',next));
    }
    if (patches.length) parts.set(part,change(xml,patches));
  }
  engine.removeCalcChain(parts);
  return parts;
}
module.exports={adjustParts};
