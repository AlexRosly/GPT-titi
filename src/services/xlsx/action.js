const policy=require('./policy'),store=require('../files/store'),{fail}=require('../files/validation');
const explicit=require('./explicitFormulaEdit');
async function run({turn,token,model,call,available,signal,completionAllowed}){
 if(!policy.enabled(model))throw fail('XLSX_EDIT_DISABLED');
 const args=policy.parse(call.function.name,call.function.arguments),prior=turn.computeState.files||[];
 const structure=policy.structureFor(turn.xlsxEditPlan), formulaPlan=explicit.intent(turn);
 if(!policy.toolsForTurn(turn).some(t=>t.function.name===call.function.name))throw fail('XLSX_INVALID_ACTION');
 if(turn.xlsxEditPlan && args.fileId!==turn.xlsxEditPlan.sourceFileId)throw fail('XLSX_SOURCE_MISMATCH');
 if(!available.some(f=>f.fileId===args.fileId)&&!prior.some(f=>f.fileId===args.fileId))throw fail('COMPUTE_FILE_FORBIDDEN');
 const file=await store.owned(turn.user,args.fileId);if(!/\.xlsx$/i.test(file.originalName)||file.size>policy.limits.inputBytes)throw fail('XLSX_FILE_LIMIT');
 if(turn.xlsxEditPlan && file.checksum!==turn.xlsxEditPlan.sourceChecksum)throw fail('XLSX_SOURCE_CHANGED');
 if(call.function.name!=='inspect_xlsx'){
  if(turn.xlsxEditPlan) args.filename=turn.outputFile?.filename || turn.xlsxEditPlan.requestedFilename || args.filename;
  if(!completionAllowed)throw fail('XLSX_TERMINAL_ACTION_REQUIRED');
  const selection=structure?turn.computeState.xlsxWorkbookInspection:turn.computeState.xlsxSelections?.[args.selectionId];
  if(!selection||selection.fileId!==args.fileId||selection.sourceChecksum!==args.sourceChecksum||file.checksum!==args.sourceChecksum)throw fail('XLSX_INSPECTION_REQUIRED');
  if(args.filename.normalize('NFC').toLowerCase()===file.originalName.normalize('NFC').toLowerCase())throw fail('XLSX_NEW_FILENAME_REQUIRED');
  if(structure){
   args.sheetName=turn.xlsxEditPlan.sheetName;
   if(turn.xlsxEditPlan.operation==='filter_range'){
    const plan=turn.xlsxEditPlan;
    args.filterRange=plan.filterRange;
    args.filterMode=plan.filterMode;
    if(plan.filterMode==='apply'){
     args.filterColumn=plan.filterColumn;
     args.filterOperator=plan.filterOperator;
     args.filterValue=plan.filterValue;
    }
   }
   if(turn.xlsxEditPlan.fromSheet!==undefined)args.fromSheet=turn.xlsxEditPlan.fromSheet;
   if(turn.xlsxEditPlan.operation==='sort_range'){
    args.sortRange=turn.xlsxEditPlan.sortRange;
    args.sortColumn=turn.xlsxEditPlan.sortColumn;
    args.direction=turn.xlsxEditPlan.direction;
   }
   if(turn.xlsxEditPlan.operation==='find_replace'){
    args.findText=turn.xlsxEditPlan.findText;
    args.replaceText=turn.xlsxEditPlan.replaceText;
    if(turn.xlsxEditPlan.replaceRange!==undefined)args.replaceRange=turn.xlsxEditPlan.replaceRange;
   }
   if(turn.xlsxEditPlan.operation==='fill_range'){
    args.fillRange=turn.xlsxEditPlan.fillRange;
    args.direction=turn.xlsxEditPlan.direction;
   }
   if(turn.xlsxEditPlan.operation==='copy_range'){
    args.sourceRange=turn.xlsxEditPlan.sourceRange;
    args.destination=turn.xlsxEditPlan.destination;
   }
   if(structure.field){
    args[structure.field]=turn.xlsxEditPlan[structure.field];
    args.count=turn.xlsxEditPlan.count;
   }
   if(turn.xlsxEditPlan.operation==='move_sheet'){
    args.position=turn.xlsxEditPlan.position;
    if(turn.xlsxEditPlan.relativeTo!==undefined)args.relativeTo=turn.xlsxEditPlan.relativeTo;
   }
   signal?.throwIfAborted();
   return require('../documentJobs/queue').enqueue({turn,token,args,selection,adapter:structure.adapter});
  }
  explicit.bind(turn,formulaPlan,args,selection);
  if(require('./formulaEdit').isPlan(args.operations))require('./formulaEdit').targets(args.operations,selection);
  else args.operations=policy.valueOperations(args.operations,selection);
  if(selection.matchingRows!==args.expectedRows)throw fail('XLSX_SELECTION_MISMATCH');
  signal?.throwIfAborted();return require('../documentJobs/queue').enqueue({turn,token,args,selection});
 }
 const {buffer}=await store.read(turn.user,args.fileId);
 const computeLimits=require('../computation/policy').limits();
 const remainingMs=computeLimits.totalMs-(turn.computeState.executionMs||0);
 if(remainingMs<=0)throw fail('COMPUTE_RUN_LIMIT');
 if(formulaPlan?.blanks.length && args.sheet===formulaPlan.sheet) args.requestedBlanks=formulaPlan.blanks;
 const {inspection}=await require('./process').run(buffer,'inspect',args,{signal,timeoutMs:Math.min(60000,computeLimits.runMs,remainingMs)});
 if(structure && args.sheet===null){
  const evidence={fileId:args.fileId,sourceChecksum:inspection.checksum};
  return {result:{ok:true,text:JSON.stringify(inspection),truncated:false},prepared:[],statePatch:{xlsxWorkbookInspection:evidence}};
 }
 const selections={...turn.computeState.xlsxSelections};
 if(inspection.selection){if(Object.keys(selections).length>=20&&!selections[inspection.selection.id])throw fail('XLSX_SELECTION_LIMIT');
  selections[inspection.selection.id]={...inspection.selection,fileId:args.fileId,scannedRows:inspection.coverage.scannedRows,...explicit.noteBlankState(formulaPlan,inspection)};}
 return {result:{ok:true,text:JSON.stringify(inspection),truncated:inspection.nextOffset!=null},prepared:[],statePatch:{xlsxSelections:selections}};
}
module.exports={run};
