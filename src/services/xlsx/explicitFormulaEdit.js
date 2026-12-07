// Bind a fully specified formula edit without treating other prose as write permission.
const policy = require('./policy');
const formula = require('./formula');
const request = require('./formulaRequest');
const {fail} = require('../files/validation');
const {address} = request;
const repeatCells = new RegExp('^[ув]\\s+('+address+'(?:\\s+та\\s+'+address+')*)\\s+повтори\\s+ці\\s+формули\\s+з\\s+відносним\\s+посиланням\\s+на\\s+('+address+')$','iu');
const overlaps = (a,b) => a.c1<=b.c2 && b.c1<=a.c2 && a.r1<=b.r2 && b.r1<=a.r2;
const contains = (outer,inner) => outer.c1<=inner.c1 && outer.r1<=inner.r1 && outer.c2>=inner.c2 && outer.r2>=inner.r2;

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

function boundingRange(refs) {
  const coordinates=refs.map(ref=>policy.range(ref));
  const col1=Math.min(...coordinates.map(b=>b.c1)), row1=Math.min(...coordinates.map(b=>b.r1));
  const col2=Math.max(...coordinates.map(b=>b.c2)), row2=Math.max(...coordinates.map(b=>b.r2));
  const start=formula.colName(col1)+row1, end=formula.colName(col2)+row2;
  return start===end?start:start+':'+end;
}

function parse(message,filename) {
  const command=request.envelope(message);
  if(!command || (command.filename && filename && command.filename!==filename)) return;
  const operations=[],blanks=[],preserved=[];
  for(const part of request.clauses(command.body)) {
    const step=request.instruction(part);
    if(step?.op) {
      if(operations.length>=policy.limits.operations) return;
      formula.parse(step.op.formula);
      operations.push(step.op);
      continue;
    }
    if(step?.blank) {
      // Inspection provides per-address proof, never a blanket proof for a range.
      if(step.blank.includes(':')) return;
      blanks.push(step.blank);
      continue;
    }
    if(step?.preserve) { preserved.push(step.preserve); continue; }
    // Permission remains exactly the explicit targets; a request to preserve
    // everything else adds no write operations and no extra target cells.
    if(step?.preserveRest) continue;
    if(step?.shift && operations.length && operations.every(op=>extendColumn(op,step.shift))) continue;
    const sourceRow=/^Формули\s+наведено\s+для\s+рядка\s+(\d+)$/iu.exec(part);
    if(sourceRow && operations.length && operations.every(op=>policy.range(op.range).r1===Number(sourceRow[1]))) continue;
    const m=repeatCells.exec(part);
    if(!m) return;
    for(const name of m[1].toUpperCase().split(/\s+ТА\s+/u)) {
      const dest=policy.range(name);
      const sources=operations.filter(op=>policy.range(op.range).c1===dest.c1 && policy.range(op.range).r1===dest.r1-1);
      if(sources.length!==1 || !extendColumn(sources[0],dest.r1,m[2].toUpperCase())) return;
    }
  }
  if(!operations.length) return;
  // A point edit without an explicit outer rectangle needs only its addressed cells.
  const excluded=[...blanks,...preserved];
  const target=command.target||boundingRange([...operations.map(op=>op.range),...excluded]);
  const bounds=policy.range(target);
  require('./formulaEdit').targets(operations,{range:bounds,where:null});
  const writes=operations.map(op=>policy.range(op.range));
  if(excluded.map(ref=>policy.range(ref)).some(area=>!contains(bounds,area) || writes.some(write=>overlaps(write,area)))) return;
  return {sheet:command.sheet,target,bounds,operations,blanks};
}
function intent(turn) {
  if(!turn?.xlsxEditPlan?.sourceFileId || turn.xlsxEditPlan.operation) return;
  try { return parse(turn.message,turn.xlsxEditPlan.requestedFilename); }
  catch(error) { if(!error.fileError) throw error; }
}
// A descriptive reference to an existing formula supplies a protection, not a write.
const preservedFormula = new RegExp('(?:^|(?<=[.!?;]\\s))the\\s+formula\\s+=([^\\n]+?)\\s+in\\s+(?:cell\\s+)?('+address+')\\s+must\\s+remain\\s+(?:untouched|unchanged)(?=[.!?;]|$)','giu');
function formulaEvidence(turn) {
  const text=turn?.message;
  if(typeof text!=='string') return {code:'',protectedCells:[]};
  const protectedCells=[];
  const body=(request.scope(text)?.body||text).replace(preservedFormula, (match,literal,ref)=>{
    try { formula.parse(literal); } catch { return match; }
    protectedCells.push(policy.range(ref.toUpperCase()));
    return ' ';
  });
  // A quoted expression immediately beginning with "=" may itself be the requested
  // formula. Quotes around a sheet, a literal value or prose supply no authority.
  const code=body.replace(/"(?:""|[^"])*"|'(?:''|[^'])*'|«[^»]*»|„[^“”]*[“”]|“[^”]*”/gu,
    value=>value[1]==='='?' '+value.slice(1,-1)+' ':' ');
  return {code,protectedCells};
}
function localizedExpression(code) {
  if(/=\s*SUMME\s*\(/iu.test(code)) return true;
  // Only semicolons inside Excel parentheses denote a localized argument list.
  let depth=0;
  for(const token of code.matchAll(/=\s*[\p{L}_][\p{L}\p{N}_.]*\s*\(|[();]/gu)) {
    if(token[0].startsWith('=')) depth=1;
    else if(depth && token[0]==='(') depth++;
    else if(depth && token[0]===')') depth--;
    else if(depth && token[0]===';') return true;
  }
  return false;
}
function guardReason(turn, plan=intent(turn)) {
  if(plan || turn?.xlsxEditPlan?.operation) return null;
  const {code}=formulaEvidence(turn);
  if(localizedExpression(code)) return 'XLSX_FORMULA_LOCALE_UNSUPPORTED';
  const command=request.envelope(turn?.message);
  if(command && request.clauses(command.body).some(part=>request.instruction(part)?.op)) return 'XLSX_FORMULA_SCOPE_REQUIRED';
  // A1=3.5 (or "A1 = 3,5") can describe a literal value. Distinguish it
  // from explicit formulas such as "enter =3.5" and spreadsheet expressions.
  for(const match of code.matchAll(/=\s*(?:!|[\p{L}_][\p{L}\p{N}_.]*\s*\(|\$?[A-Z]{1,3}\$?[1-9]\d*|[-+\d.(])/giu)) {
    const before=code.slice(0,match.index), after=code.slice(match.index+1);
    if(/(?:^|[^\p{L}\p{N}_=])\$?[A-Z]{1,3}\$?[1-9]\d*\s*$/iu.test(before) &&
      /^\s*[+-]?(?:\d+(?:[.,]\d+)?|[.,]\d+)(?=$|[.,;!]?\s|[.!]$)/u.test(after)) continue;
    return 'XLSX_FORMULA_SCOPE_REQUIRED';
  }
  return null;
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
  plan=plan||intent(turn);
  if(!plan) {
    const reason=guardReason(turn,null);
    if(reason) throw fail(reason);
    const {protectedCells}=formulaEvidence(turn);
    if(protectedCells.length) {
      for(const op of args.operations) {
        const col=op.column && policy.column(op.column);
        const area=op.range?policy.range(op.range):{...selection.range,c1:col,c2:col};
        if(protectedCells.some(cell=>overlaps(area,cell))) throw fail('XLSX_INVALID_RANGE');
      }
    }
    return;
  }
  if(!selectionFor(turn,plan,selection)) throw fail('XLSX_SELECTION_MISMATCH');
  if(plan.blanks.length && selection.requestedBlanksVerified!==true) throw fail('XLSX_BLANK_NOT_CONFIRMED');
  const allowed=require('./formulaEdit').targets(plan.operations,{range:plan.bounds,where:null});
  const proposed=require('./formulaEdit').targets(args.operations,{range:plan.bounds,where:null});
  for(const ref of proposed.keys()) if(!allowed.has(ref)) throw fail('XLSX_INVALID_RANGE');
  args.operations=plan.operations;
}
module.exports={intent,guardReason,nextTool,instructions,noteBlankState,bind};
