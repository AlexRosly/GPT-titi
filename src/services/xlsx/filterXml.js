const path=require('node:path').posix;
const engine=require('./engine');
const {range}=require('./policy');
const {overlaps}=require('./rangeGeometry');
const {colName}=require('./formula');
const {main,rel,docRel,attr,metadata,children,change,attribute,childTag,checkProtection}=require('./structureXml');
const {fail}=require('../files/validation');

const feature=()=>{throw fail('XLSX_FILTER_RANGE_FEATURE');};
const flag=value=>/^(1|true|on)$/iu.test(value||'');
const numericOperators={eq:'equal',gt:'greaterThan',gte:'greaterThanOrEqual',lt:'lessThan',lte:'lessThanOrEqual'};

function setAttribute(xml,tag,name,value) {
  if (attr(tag,name)!==undefined) return attribute(xml,tag.start,tag.openEnd,name,value);
  const at=tag.openEnd-(xml[tag.openEnd-2]==='/'?2:1);
  return {start:at,end:at,value:' '+name+'="'+value+'"'};
}

// Record only the sheet-level elements and row start tags. The worksheet may contain millions of XML nodes.
function indexSheet(sheet,area) {
  const direct=[],rows=new Map(),stack=[];
  engine.parse(sheet.xml,{
    open(n,start,openEnd,depth) {
      const tag={...n,start,openEnd};
      if (depth===1 || depth===2) direct.push(tag);
      if (n.uri===main && n.local==='row' && stack.at(-1)?.local==='sheetData') {
        const r=Number(attr(n,'r'));
        if (r>=area.r1 && r<=area.r2) rows.set(r,tag);
      }
      stack.push(tag);
    },
    close(_,end) {const tag=stack.pop();tag.end=end;tag.closeStart=tag.openEnd===end?end:sheet.xml.lastIndexOf('</',end-1);}
  });
  const tags=direct.filter(n=>n.uri===main);
  const get=name=>{
    const found=tags.filter(n=>n.local===name);
    if (found.length>1) feature();
    return found[0];
  };
  const root=direct[0],data=get('sheetData'),filter=get('autoFilter'),props=get('sheetPr');
  if (!data || data.openEnd===data.end || flag(attr(get('sheetFormatPr')||{attributes:{}},'zeroHeight'))) feature();
  return {root,direct,data,filter,props,rows,protection:get('sheetProtection')};
}

function checkTables(book,sheet,area,changeCriteria) {
  const file=path.join(path.dirname(sheet.path),'_rels',path.basename(sheet.path)+'.rels');
  if (!book.parts.has(file)) return;
  const relationships=metadata(engine.xmlOf(book.parts,file),rel,'Relationships');
  for (const entry of children(relationships,rel,'Relationship')) {
    if (attr(entry,'Type')!==docRel+'/table') continue;
    const target=attr(entry,'Target');
    const table=metadata(engine.xmlOf(book.parts,target.startsWith('/')?target.slice(1):path.join(path.dirname(sheet.path),target)),main,'table');
    if (overlaps(range(attr(table,'ref')),area)) feature();
    // The sheet-level filterMode is shared by all filters. A separate active table may hide the same physical rows.
    if (changeCriteria && children(table,main,'autoFilter').some(f=>children(f,main,'filterColumn').length)) feature();
  }
}

function databaseName(book,sheet,scope,make) {
  const part='xl/workbook.xml',xml=engine.xmlOf(book.parts,part);
  const root=metadata(xml,main,'workbook');
  checkProtection(book.parts,root);
  const catalog=children(root,main,'definedNames');
  if(catalog.length>1) feature();
  const parent=catalog[0],index=book.sheets.findIndex(s=>s.path===sheet.path);
  const reserved=(parent?children(parent,main,'definedName'):[]).filter(n=>
    attr(n,'name')?.toLowerCase()==='_xlnm._filterdatabase' && Number(attr(n,'localSheetId'))===index && attr(n,'localSheetId')!==undefined);
  const {c1,c2,r1,r2}=scope.area;
  const addr='$'+colName(c1)+'$'+r1+':$'+colName(c2)+'$'+r2;
  const formula="'"+sheet.name.replace(/'/gu,"''")+"'!"+addr;
  if (reserved.length) {
    if (reserved.length!==1 || ![formula,sheet.name+'!'+addr].includes(reserved[0].text)) feature();
    return;
  }
  if (!make) return;
  const tag=childTag(root,'definedName'),names=childTag(root,'definedNames');
  const entry='<'+tag+' name="_xlnm._FilterDatabase" localSheetId="'+index+'" hidden="1">'+engine.escape(formula)+'</'+tag+'>';
  let start,end,value;
  if (parent && parent.end!==parent.openEnd) {
    start=end=parent.closeStart;value=entry;
  } else if (parent) {
    start=parent.openEnd-2;end=parent.end;value='>'+entry+'</'+names+'>';
  } else {
    const later=new Set(['calcPr','oleSize','customWorkbookViews','pivotCaches','smartTagPr','smartTagTypes','webPublishing','fileRecoveryPr','webPublishObjects','extLst']);
    start=end=root.children.find(n=>n.uri===main && later.has(n.local))?.start??root.closeStart;
    value='<'+names+'>'+entry+'</'+names+'>';
  }
  return change(xml,[{start,end,value}]);
}

function criterion(scope) {
  const id=scope.keyColumn-scope.area.c1,v=scope.filterValue;
  const body=typeof v==='number'
    ? '<customFilters><customFilter operator="'+numericOperators[scope.filterOperator]+'" val="'+v+'"/></customFilters>'
    : '<filters><filter val="'+engine.escape(engine.encodeCellText(v)).replace(/\n/g,'&#10;').replace(/\t/g,'&#9;')+'"/></filters>';
  return '<filterColumn colId="'+id+'">'+body+'</filterColumn>';
}

const marker=/<!--gptiti-filter-v1:([0-9a-f]{64}):([A-Za-z0-9+/]*={0,2})-->/u;
function readFilter(xml,tag,scope) {
  const empty=Buffer.alloc(Math.ceil(scope.dataRows/8));
  if (!tag) return {owned:empty,active:false};
  const raw=xml.slice(tag.start,tag.end);
  if (attr(tag,'ref')!==scope.filterRange) feature();
  // Only plain dropdowns and our single, audited criterion can be replaced. A native filter
  // does not distinguish manual and automatic row hiding after a third-party re-save.
  if (Object.values(tag.attributes).some(a=>a.name!=='ref')) feature();
  const body=tag.openEnd===tag.end?'':xml.slice(tag.openEnd,tag.closeStart);
  if (!body.trim()) return {owned:empty,active:false};
  const hit=marker.exec(body);
  if (!hit) feature();
  const native=body.slice(0,hit.index),bits=Buffer.from(hit[2],'base64');
  if (body.slice(hit.index)!==hit[0] || bits.length!==empty.length ||
      engine.hash(scope.filterRange+'|'+native+'|'+hit[2])!==hit[1] ||
      !/^<filterColumn colId="\d+">(?:<customFilters><customFilter operator="(?:equal|lessThan|lessThanOrEqual|greaterThan|greaterThanOrEqual)" val="[^"]*"\/><\/customFilters>|<filters><filter val="[^"]*"\/><\/filters>)<\/filterColumn>$/u.test(native)) feature();
  const node=metadata('<autoFilter xmlns="'+main+'">'+native+'</autoFilter>',main,'autoFilter');
  const col=node.children[0], condition=col.children[0].children[0];
  const keyColumn=scope.area.c1+Number(attr(col,'colId'));
  let value=attr(condition,'val'),operator='eq';
  if (condition.local==='customFilter') {
    operator=Object.keys(numericOperators).find(k=>numericOperators[k]===attr(condition,'operator'));
    value=Number(value);
    if (!Number.isFinite(value)) feature();
  } else {
    value=value.replace(/_x([0-9a-f]{4})_/giu,(_,hex)=>String.fromCharCode(parseInt(hex,16)));
  }
  if (!Number.isInteger(keyColumn) || keyColumn>scope.area.c2 || keyColumn<scope.area.c1 || !operator) feature();
  return {owned:bits,active:true,keyColumn,operator,value};
}

function renderFilter(scope,bits) {
  if (scope.filterMode==='clear') return '<autoFilter ref="'+scope.filterRange+'"/>';
  const native=criterion(scope),encoded=bits.toString('base64');
  const signature=engine.hash(scope.filterRange+'|'+native+'|'+encoded);
  return '<autoFilter ref="'+scope.filterRange+'">'+native+'<!--gptiti-filter-v1:'+signature+':'+encoded+'--></autoFilter>';
}

function patchMetadata(xml,idx,scope,owned,oldActive,edits) {
  const apply=scope.filterMode==='apply';
  if (!apply && !oldActive) return;
  const value=renderFilter(scope,owned);
  if (idx.filter) {
    const {start,end}=idx.filter;
    if (xml.slice(start,end)!==value) edits.push({start,end,value});
  } else {
    // autoFilter follows sheetData, sheetCalcPr, sheetProtection, protectedRanges and scenarios.
    const before=new Set(['worksheet','sheetPr','dimension','sheetViews','sheetFormatPr','cols','sheetData','sheetCalcPr','sheetProtection','protectedRanges','scenarios']);
    const at=idx.direct.find(n=>n.start>idx.data.start && !before.has(n.local))?.start??idx.root.closeStart;
    edits.push({start:at,end:at,value});
  }
  const prop=idx.props;
  if (prop) {
    if (flag(attr(prop,'filterMode'))!==apply) edits.push(setAttribute(xml,prop,'filterMode',apply?'1':null));
  } else if (apply) {
    edits.push({start:idx.root.openEnd,end:idx.root.openEnd,value:'<sheetPr filterMode="1"/>'});
  }
}

module.exports={feature,flag,indexSheet,databaseName,checkTables,readFilter,patchMetadata,setAttribute};
