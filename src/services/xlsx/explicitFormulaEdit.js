// Bind a fully specified formula edit without treating other prose as write permission.
const policy = require('./policy');
const formula = require('./formula');
const {validSheetName} = require('../files/office');
const {fail} = require('../files/validation');
const address = '[A-Z]{1,3}[1-9]\\d{0,6}';
const area = address+'(?::'+address+')?';
const pattern = source => new RegExp(source.replace(/ /g,'\\s+'),'iu');
const header = pattern('^(?:[ув] (?:попередній|прикріпленій) книзі )?на аркуші «([^»]+)» зміни клітинки ('+area+')\\.\\s+');
const assignment = pattern('^(?:[ву]|для) ('+area+') запиши (?:формулу )?(.+)$');
const repeatCells = pattern('^[ув] ('+address+'(?: та '+address+')*) повтори ці формули з відносним посиланням на ('+address+')$');
const leaveBlank = pattern('^('+address+') залиш порожньою$');
const contains = (outer,inner) => outer.c1<=inner.c1 && outer.r1<=inner.r1 && outer.c2>=inner.c2 && outer.r2>=inner.r2;

// Split only prose punctuation outside function calls and quoted Excel tokens.
function clauses(text) {
  const parts = [];
  let start=0, quote='', depth=0;
  for(let i=0;i<text.length;i++) {
    const ch=text[i];
    if(quote) {
      if(ch===quote) {
        if(text[i+1]===quote) i++;
        else quote='';
      }
    } else if(ch==='"' || ch==="'") quote=ch;
    else if(ch==='(') depth++;
    else if(ch===')') { if(--depth<0) return []; }
    else if(!depth && (ch==='.' || ch===',') && /\s/u.test(text[i+1]||'')) {
      parts.push(text.slice(start,i).trim());
      start=i+1;
    }
  }
  if(quote || depth) return [];
  parts.push(text.slice(start).trim());
  return parts;
}

function extendColumn(op, row, relativeCell) {
  const old = policy.range(op.range);
  if(old.c1!==old.c2 || old.r1!==row-1 || old.r2>row) return false;
  if(relativeCell) {
    const wanted=policy.range(relativeCell);
    let relative=false;
    formula.parse(op.formula,0,1,false,(sheet,r,at,n,start,end,column)=>{
      if(!sheet && r===wanted.r1 && column.number===wanted.c1 && op.formula[at-1]!=='$') relative=true;
    });
    if(!relative) return false;
  }
  op.range=formula.colName(old.c1)+old.r1+':'+formula.colName(old.c2)+row;
  return true;
}

function parse(message, filename) {
  if(typeof message!=='string' || message.length>8192 || !filename) return;
  const text=message.trim();
  const first=header.exec(text);
  const last=/\.\s+Поверни файл під назвою ([^\s"«»/\\]+\.xlsx)\.?$/iu.exec(text);
  if(!first || !last || last.index<first[0].length || last[1]!==filename || !validSheetName(first[1])) return;
  const target=first[2].toUpperCase(), bounds=policy.range(target), operations=[], blanks=[];
  const items=clauses(text.slice(first[0].length,last.index));
  for(const part of items) {
    let m=assignment.exec(part);
    if(m) {
      const expression=m[2].replace(/^`([\s\S]*)`$/u,'$1');
      if(!expression.startsWith('=') || operations.length>=policy.limits.operations) return;
      formula.parse(expression);
      operations.push({type:'set_formula',range:m[1].toUpperCase(),formula:expression});
      continue;
    }
    m=leaveBlank.exec(part);
    if(m) {blanks.push(m[1].toUpperCase());continue;}
    m=/^Формули\s+наведено\s+для\s+рядка\s+(\d+)$/iu.exec(part);
    if(m && operations.length && operations.every(op=>policy.range(op.range).r1===Number(m[1]))) continue;
    m=/^[УВ]\s+рядку\s+(\d+)\s+змісти\s+відносні\s+посилання\s+на\s+один\s+рядок\s+вниз$/iu.exec(part);
    if(m && operations.length && operations.every(op=>extendColumn(op,Number(m[1])))) continue;
    m=repeatCells.exec(part);
    if(!m) return;
    for(const name of m[1].toUpperCase().split(/\s+ТА\s+/u)) {
      const dest=policy.range(name);
      const sources=operations.filter(op=>policy.range(op.range).c1===dest.c1 && policy.range(op.range).r1===dest.r1-1);
      if(sources.length!==1 || !extendColumn(sources[0],dest.r1,m[2].toUpperCase())) return;
    }
  }
  if(!operations.length || blanks.some(cell=>!contains(bounds,policy.range(cell)))) return;
  // Existing validation checks overlap, the rectangle, and the workbook edit limit.
  const targets=require('./formulaEdit').targets(operations,{range:bounds,where:null});
  if(blanks.some(cell=>targets.has(cell))) return;
  return {sheet:first[1],target,bounds,operations,blanks};
}
function intent(turn) {
  if(!turn?.xlsxEditPlan?.sourceFileId || turn.xlsxEditPlan.operation) return;
  try { return parse(turn.message,turn.xlsxEditPlan.requestedFilename); }
  catch(error) { if(!error.fileError) throw error; }
}
function includesTarget(plan,selection) {
  return selection && selection.sheet===plan.sheet && !selection.where &&
    contains(selection.range,plan.bounds);
}
function selectionFor(turn,plan,selection) {
  const bound=turn.xlsxEditPlan;
  return includesTarget(plan,selection) && selection.matchingRows>0 && selection.fileId===bound.sourceFileId && selection.sourceChecksum===bound.sourceChecksum;
}
function nextTool(turn) {
  const plan=intent(turn), state=turn.computeState;
  if(!plan || turn.cancelRequestedAt || state?.lastActionFailed || state?.documentJob || state?.files?.length) return null;
  const ready=Object.values(state?.xlsxSelections||{}).some(s=>selectionFor(turn,plan,s) &&
    (!plan.blanks.length || s.requestedBlanksVerified===true));
  return ready?'edit_xlsx':'inspect_xlsx';
}
function instructions(turn) {
  const plan=intent(turn);
  if(!plan) return '';
  return ' The message specifies complete formula writes. Inspect sheet '+JSON.stringify(plan.sheet)+
    ', range '+plan.target+', where=null and offset=0. A row with cells=[] exists and can receive formula targets. '+
    'Use the saved selection with its matchingRows and call edit_xlsx alone. Only supply requested set_formula ranges. '+
    'Leave cells requested blank out of operations.';
}
function noteBlankState(plan,inspection) {
  if(!plan || !includesTarget(plan,inspection.selection)) return {};
  if(!inspection.selection.matchingRows) throw fail('XLSX_FORMULA_ROW_MISSING');
  if(!plan.blanks.length) return {};
  if(inspection.requestedBlanksVerified!==true) throw fail('XLSX_BLANK_NOT_CONFIRMED');
  return {requestedBlanksVerified:true};
}
function bind(turn,plan,args,selection) {
  if(!plan) return;
  if(!selectionFor(turn,plan,selection)) throw fail('XLSX_SELECTION_MISMATCH');
  if(plan.blanks.length && selection.requestedBlanksVerified!==true) throw fail('XLSX_BLANK_NOT_CONFIRMED');
  const allowed=require('./formulaEdit').targets(plan.operations,{range:plan.bounds,where:null});
  const proposed=require('./formulaEdit').targets(args.operations,{range:plan.bounds,where:null});
  for(const ref of proposed.keys()) if(!allowed.has(ref)) throw fail('XLSX_INVALID_RANGE');
  args.operations=plan.operations;
}
module.exports={intent,nextTool,instructions,noteBlankState,bind};
