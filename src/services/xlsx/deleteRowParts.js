// Remove erased records and empty worksheet structures before rebasing surviving references.
const engine=require('./engine');
const {range}=require('./policy');
const {main,attr,attribute,change,children}=require('./structureXml');
const {fail}=require('../files/validation');

const groups=new Map([['mergeCells','mergeCell'],['dataValidations','dataValidation'],['hyperlinks','hyperlink'],
  ['ignoredErrors','ignoredError'],['protectedRanges','protectedRange'],['sortState','sortCondition']]);
const scope=new Map([['mergeCell','ref'],['conditionalFormatting','sqref'],['dataValidation','sqref'],['hyperlink','ref'],
  ['autoFilter','ref'],['sortCondition','ref'],['sortState','ref'],['ignoredError','sqref'],['protectedRange','sqref']]);

function checkTable(node,refs) {
  const b=range(attr(node,'ref')), header=Number(attr(node,'headerRowCount')??1), total=Number(attr(node,'totalsRowCount')??0);
  if (!b || ![0,1].includes(header) || ![0,1].includes(total)) throw fail('XLSX_DELETE_TABLE_BOUNDARY');
  const firstData=b.r1+header, lastData=b.r2-total;
  if ((header && refs.row(b.r1)===null) || (total && refs.row(b.r2)===null) ||
      (firstData<=lastData && refs.row(firstData)===null && refs.row(lastData)===null))
    throw fail('XLSX_DELETE_TABLE_BOUNDARY');
}

function prune(xml,owner,refs) {
  const patches=[], stack=[];
  engine.parse(xml,{
    open(node,start,end) {
      const parent=stack.at(-1), name=node.local;
      const frame={node,name,start,end,begin:patches.length,children:0,removed:0,drop:parent?.drop||false,view:parent?.view};
      if (parent && groups.get(parent.name)===name) parent.children++;
      stack.push(frame);
      if (node.uri!==main) throw fail('XLSX_DELETE_DEPENDENCY');
      // An array or shared master in a deleted row may cover cells outside the deletion.
      if (name==='f' && (![undefined,'normal'].includes(attr(node,'t')) || attr(node,'ref') || attr(node,'si')!==undefined))
        throw fail('XLSX_DELETE_DEPENDENCY');
      if (frame.drop) return;
      if (name==='sheetView') frame.view=frame;
      if (name==='row') frame.drop=refs.row(Number(attr(node,'r')))===null;
      const attributeName=scope.get(name), original=attributeName && attr(node,attributeName);
      if (original) {
        const surviving=refs.areas(original,owner,{local:true});
        if (!surviving) frame.drop=true;
        else if (name==='autoFilter') frame.drop=refs.row(range(original).r1)===null;
        else if (name==='mergeCell') {
          const before=range(original), after=range(surviving);
          // The top-left cell owns a merged value. Partial deletion of its anchor
          // requires an explicit unmerge/migration, beyond simple row shifting.
          if (refs.row(before.r1)===null) throw fail('XLSX_DELETE_MERGE_ANCHOR');
          frame.drop=after.r1===after.r2 && after.c1===after.c2;
        }
      }
      if (name==='table') checkTable(node,refs);
      if (name==='pane' && ['frozen','frozenSplit'].includes(attr(node,'state'))) {
        const split=Number(attr(node,'ySplit')||0);
        if (split>0 && refs.frozenBoundary(split)===0 && frame.view) {
          frame.view.resetSelections=true;
          if (!Number(attr(node,'xSplit')||0)) frame.drop=true;
          else {
            const active=attr(node,'activePane'), projected={bottomLeft:'topLeft',bottomRight:'topRight'}[active];
            if (projected) patches.push(attribute(xml,start,end,'activePane',projected));
          }
        }
      }
      if (name==='selection' && frame.view?.resetSelections && attr(node,'pane')) frame.drop=true;
    },
    close(_,end) {
      const frame=stack.pop(),parent=stack.at(-1);
      if (frame.removed) {
        if (frame.removed===frame.children) frame.drop=true;
        else if (attr(frame.node,'count')!==undefined)
          patches.push(attribute(xml,frame.start,frame.end,'count',String(frame.children-frame.removed)));
      }
      if (frame.drop) {
        patches.length=frame.begin;
        if (!parent?.drop) patches.push({start:frame.start,end,value:''});
        if (parent && groups.get(parent.name)===frame.name) parent.removed++;
      }
    },
  });
  return patches.length?change(xml,patches).toString('utf8'):xml;
}
function workbookNames(xml,wb,book,target,refs) {
  const patches=[], targetIndex=book.sheets.indexOf(target);
  let filter;
  for (const group of children(wb,main,'definedNames')) {
    const names=children(group,main,'definedName'), drops=[];
    for (const node of names) {
      const name=attr(node,'name')||'', local=attr(node,'localSheetId');
      if (!/^_xlnm\.(Print_Area|Print_Titles|_FilterDatabase)$/iu.test(name)) continue;
      const owner=local===undefined?undefined:book.sheets[Number(local)]?.name;
      if (/FilterDatabase$/iu.test(name) && local!==undefined && Number(local)===targetIndex) {
        if (filter===undefined) filter=engine.sheetData(book,target.name).autoFilterRef;
        if (filter && refs.row(range(filter).r1)===null) { drops.push(node); continue; }
      }
      if (!refs.areas(node.text,owner,{defined:true,builtin:true})) drops.push(node);
    }
    for (const n of drops.length && drops.length===names.length?[group]:drops)
      patches.push({start:n.start,end:n.end,value:''});
  }
  return patches.length?change(xml,patches):null;
}
module.exports={prune,workbookNames};
