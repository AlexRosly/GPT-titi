const {ChatTurn}=require('../../models');
const accounting=require('./accounting');const policy=require('./policy');
const docxContinuation=require('../docx/continuation');
const store=require('../files/store');
const partial=(turn,reason)=>({assistantText:`Calculation stopped (${reason}). Only successfully completed computations and attached files are available; the task may be incomplete.`,usage:turn.computeState.usage,computation:{status:'partial',kind:turn.computeState.kind,reason,files:turn.computeState.files||[],runs:turn.computeState.runs,executionMs:turn.computeState.executionMs}});
async function run(turn,token,model,messages,firstCall,usage,available,client,parentSignal){
 if(!usage||![usage.promptTokens,usage.completionTokens,usage.totalTokens].every(n=>Number.isSafeInteger(n)&&n>=0))throw policy.fail('COMPUTE_USAGE_UNKNOWN');
 const l=policy.limits(),deadline=Date.now()+l.durationMs;let release, cleanupUnconfirmed=false;
 const controller=new AbortController(),abort=()=>controller.abort();
 const timer=setTimeout(abort,l.durationMs);parentSignal?.addEventListener('abort',abort,{once:true});if(parentSignal?.aborted)abort();
 const save=async state=>{const r=await ChatTurn.updateOne(accounting.guard(turn,token),{$set:{computeState:state}});if(!r.matchedCount)throw Object.assign(Error('Stale lease'),{staleLease:true});turn.computeState=state;};
 try{
  await save({...(require('../docx/policy').isTool(firstCall.function?.name)?{kind:'document'}:{}),calls:0,pending:false,usage,initialUsage:usage,runs:0,executionMs:0,files:[],stage:'preparing'});
  if(!policy.enabled(model))throw policy.fail('COMPUTE_DISABLED');
  release=await require('./leases').acquire(turn.user);
  let transcript=messages.map(m=>({...m}));let call=firstCall;
  while(call){
   if(controller.signal.aborted)throw policy.fail('COMPUTE_ABORTED');
   const executed=await require('./execute').run({turn,token,model,call,available,transcript,initialUsage:usage,save,signal:controller.signal,completionAllowed:!turn.outputFile||Boolean(turn.xlsxEditPlan)});
   if(executed.deferred)return executed;
   const {result,next}=executed;
   controller.signal.throwIfAborted();
   if(turn.docxQualityPlan && !result.ok && result.text.startsWith('DOCX_QUALITY_'))return partial(turn,result.text);
   if(turn.pdfCellPlan && !result.ok)return partial(turn,result.text);
   const completed=require('../pdfCell').completion(turn) || docxContinuation.completion(turn);
   if(completed)return completed;
   transcript=docxContinuation.compact(transcript,next);
   transcript.push({role:'assistant',content:null,tool_calls:[call]},{role:'tool',tool_call_id:call.id,content:JSON.stringify(docxContinuation.toolResult(call,result,next))});
   if(controller.signal.aborted||Date.now()>deadline-1000)throw policy.fail('COMPUTE_TIMEOUT');
   const tools=turn.xlsxEditPlan?require('../xlsx/policy').toolsForTurn(turn):turn.docxQualityPlan?require('../docx/policy').tools:policy.toolsFor(model);
   const allowTools=next.runs<l.runs&&next.executionMs<l.totalMs&&next.calls<l.calls-1;
   const required=allowTools&&turn.xlsxEditPlan?require('../xlsx/explicitFormulaEdit').nextTool(turn):null;
   const choiceOfTool=required?{type:'function',function:{name:required}}:'auto';
   const options=allowTools?{tools,tool_choice:choiceOfTool,parallel_tool_calls:false}:{};
   await accounting.begin(turn,token,transcript,options.tools);
   let response;
   try{response=await client.chat.completions.create({model:turn.modelId,messages:transcript,stream:false,max_completion_tokens:l.outputTokens,...options},{signal:controller.signal,timeout:Math.min(45000,deadline-Date.now())});}
   catch(e){if([400,401,403,404,422,429].includes(e.status))await accounting.rejected(turn,token);throw e;}
   await accounting.received(turn,token,response.usage);
   const choice=response.choices?.[0];
   if(!choice||response.choices.length!==1)throw policy.fail('COMPUTE_INVALID_ACTION');
   if(required && (choice.message?.tool_calls?.length!==1 || choice.message.tool_calls[0].function?.name!==required))
    return partial(turn,'XLSX_EDIT_NOT_SUBMITTED');
   if(choice.message?.tool_calls?.length){
    if(!options.tools||choice.finish_reason!=='tool_calls'||choice.message.tool_calls.length!==1||!policy.accepts(choice.message.tool_calls[0].function?.name,model))throw policy.fail('COMPUTE_INVALID_ACTION');
    call=choice.message.tool_calls[0];if(typeof call.id!=='string'||!call.id||call.id.length>200)throw policy.fail('COMPUTE_INVALID_ACTION');
   }else{
    const text=choice.message?.content;
    if(typeof text!=='string'||!text)throw policy.fail('COMPUTE_INVALID_RESULT');
    return {assistantText:text+(choice.finish_reason==='length'?'\n\n[Response reached its output limit.]':''),usage:turn.computeState.usage,computation:{status:result.ok?'completed':'partial',kind:next.kind,reason:next.lastActionError,files:next.files,runs:next.runs,executionMs:next.executionMs}};
   }
  }
 }catch(e){
  if(e.cleanupUnconfirmed)cleanupUnconfirmed=true;
  policy.diagnose(e,turn,'agent');
  if(e.staleLease||!turn.computeState||turn.computeState.pending)throw e;
  return partial(turn,e.fileError||e.protocolError?.code||'PROVIDER_UNAVAILABLE');
 }finally{clearTimeout(timer);parentSignal?.removeEventListener('abort',abort);controller.abort();if(release&&!cleanupUnconfirmed)await release().catch(()=>console.warn('COMPUTE_LEASE_RELEASE_FAILED',{turnId:turn.turnId,attempt:turn.attempt}));}
}
module.exports={run,partial};
