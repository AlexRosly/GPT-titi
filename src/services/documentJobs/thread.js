const {parentPort,workerData}=require('node:worker_threads');
const batch=workerData.adapter==='docx-text-v1';
const engines=new Map([
 ['xlsx-filter-range-v1','../xlsx/filterRange'],
 ['xlsx-sort-range-v1','../xlsx/sortRange'],
 ['xlsx-find-replace-v1','../xlsx/findReplace'],
 ['xlsx-fill-range-v1','../xlsx/fillRange'],
 ['xlsx-copy-range-v1','../xlsx/copyRange'],
 ['xlsx-delete-columns-v1','../xlsx/deleteColumns'],
 ['xlsx-insert-columns-v1','../xlsx/insertColumns'],
 ['xlsx-delete-rows-v1','../xlsx/deleteRows'],
 ['xlsx-insert-rows-v1','../xlsx/insertRows'],
 ['docx-text-v1','../docxBatch/engine'],['xlsx-v1','../xlsx/engine'],
 ['xlsx-add-sheet-v1','../xlsx/appendSheet'],['xlsx-copy-sheet-v1','../xlsx/copySheet'],
 ['xlsx-rename-sheet-v1','../xlsx/renameSheet'],['xlsx-move-sheet-v1','../xlsx/moveSheet'],
]);
const engine=require(engines.get(workerData.adapter) || '../xlsx/engine');
let ack;
parentPort.on('message',m=>{if(m.type==='ack'&&ack){const resolve=ack;ack=null;resolve();}});
(async()=>{
 const find=workerData.selection?.find ?? workerData.args.find ?? null;
 const buffer=Buffer.from(workerData.buffer);
 if(workerData.action==='inspect' && workerData.adapter==='xlsx-v1') return {inspection:engine.inspectBuffer(buffer,workerData.args)};
 const book=engine.load(buffer,find);
 if(workerData.action==='inspect')return {inspection:engine.inspect(book,batch?find:workerData.args)};
 if(workerData.action==='assemble')return engine.assemble(book,workerData.args,workerData.selection,workerData.records);
 if(workerData.action!=='chunks')throw Error('Unknown adapter action');
 for(const chunk of engine.chunks(book,workerData.args,workerData.selection,workerData.cursor)){
  // Backpressure: at most one unsaved chunk exists in the parser worker.
  const wait=new Promise(resolve=>{ack=resolve;});parentPort.postMessage({type:'chunk',chunk:{...chunk,hash:engine.hash(chunk.xml)}});await wait;
 }
 return {done:true};
})().then(value=>parentPort.postMessage({type:'done',value})).catch(e=>parentPort.postMessage({type:'error',code:e.fileError||(batch?'DOCX_BATCH_INVALID_DOCUMENT':'XLSX_INVALID_DOCUMENT')}));
