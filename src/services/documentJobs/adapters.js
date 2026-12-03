// Adapter identity is stored with the job and survives a worker deployment.
const {fail}=require('../files/validation');
function excelSummary(r) {
  if (r.formulaTargets != null)
    return `Edited Excel copy attached. Wrote ${r.formulaTargets} formula cells. Reopened the copy and verified the expressions and numeric results of ${r.verifiedFormulas} cells.`;
  const changed = `Edited Excel copy attached. Processed ${r.processedRows} source rows and changed ${r.changed} cells.`;
  const skipped = ` Preserved ${r.formulaSkipped} targeted formula cells and skipped ${r.nonNumericSkipped} non-numeric or blank cells in numeric operations.`;
  const calculation = r.valueRecalculation;
  if (!calculation) return changed + skipped + ' Open the workbook in Excel for full recalculation.';
  const addresses = entries => entries.map(entry=>entry.sheet+'!'+entry.cell).join(', ');
  const examples = calculation.verifiedSample.length ? ' ('+addresses(calculation.verifiedSample)+')' : '';
  const verified = ` Reopened the workbook and verified ${calculation.verifiedCount} dependent formula results${examples}.`;
  if (!calculation.unverifiedCount) return changed + skipped + verified;
  const pending = addresses(calculation.unverifiedSample);
  return changed + skipped + verified + ` Cleared cached results for ${calculation.unverifiedCount} formulas requiring native calculation, including ${pending}. Open the copy in Excel, run a full recalculation and save it to refresh these results.`;
}
const sheetSummaries = new Map([
  ['xlsx-filter-range-v1',{count:'checkedSheets',text:r=>{
    const scope='На аркуші «'+r.sheetName+'» у діапазоні '+r.filterRange;
    const action=r.filterMode==='clear'?' активних умов автофільтра немає.':' діє автофільтр за стовпцем '+r.filterColumn+'.';
    const rows=' Рядків даних — '+r.dataRows+', видимих — '+r.visibleRows+', прихованих — '+r.hiddenRows+'.';
    return scope+action+rows+(r.verifiedFormulas?' Перевірено результатів формул у книзі — '+r.verifiedFormulas+'.':'');
  }}],
  ['xlsx-sort-range-v1',{count:'checkedSheets',text:r=>{
    const order=r.direction==='asc'?'за зростанням':'за спаданням';
    const scope='На аркуші «'+r.sheetName+'» рядки '+r.sortRange;
    const key='за стовпцем '+r.sortColumn+' '+order+'.';
    const result=r.movedRows?scope+' відсортовано '+key:scope+' уже впорядковані '+key;
    const counts=' Рядків у діапазоні — '+r.sortedRows+', змінили позицію — '+r.movedRows+'.';
    return result+counts+(r.movedRows || r.verifiedFormulas?' Перевірено результатів формул у книзі — '+r.verifiedFormulas+'.':'');
  }}],
  ['xlsx-find-replace-v1',{count:'checkedSheets',text:r=>{
    const scope='На аркуші «'+r.sheetName+'»'+(r.replaceRange?' у діапазоні '+r.replaceRange:'');
    const counts=scope+' знайдено точних збігів — '+r.matchedCells+', замінено клітинок — '+r.changedCells+'.';
    return r.changedCells ? counts+' Перевірено результатів формул у книзі — '+r.verifiedFormulas+'.' : counts;
  }}],
  ['xlsx-fill-range-v1',{count:'checkedSheets',text:r=>
    'На аркуші «'+r.sheetName+'» діапазон '+r.fillRange+' протягнуто '+(r.direction==='down'?'вниз':'праворуч')+
    '. Заповнено клітинок — '+r.filledCells+', з них із формулами — '+r.filledFormulas+
    '. Перевірено результатів формул у книзі — '+r.verifiedFormulas+'.'}],
  ['xlsx-copy-range-v1',{count:'checkedSheets',text:r=>
    'Діапазон '+r.sourceRange+' з аркуша «'+r.fromSheet+'» скопійовано в '+r.destinationRange+' на аркуші «'+r.sheetName+'». '+
    'Скопійовано клітинок — '+r.copiedCells+', з них із формулами — '+r.copiedFormulas+'. Перевірено результатів формул у книзі — '+r.verifiedFormulas+'.'}],
  ['xlsx-delete-columns-v1',{count:'checkedSheets',text:r=>{
    const {colName}=require('../xlsx/formula');
    const first=colName(r.firstColumn), last=colName(r.firstColumn+r.deletedColumns-1);
    const scope=r.deletedColumns===1?'стовпець '+first:'стовпці '+first+'–'+last;
    const errors=r.referenceErrorFormulas?' Формул із результатом #REF! — '+r.referenceErrorFormulas+'.':'';
    return 'На аркуші «'+r.sheetName+'» видалено '+scope+'. Перевірено результатів формул у книзі — '+r.verifiedFormulas+'.'+errors;
  }}],
  ['xlsx-insert-columns-v1',{count:'checkedSheets',text:r=>{
    const column=require('../xlsx/formula').colName(r.beforeColumn);
    return 'На аркуші «'+r.sheetName+'» перед стовпцем '+column+' вставлено порожніх стовпців — '+r.insertedColumns+
      '. Перевірено результатів формул у книзі — '+r.verifiedFormulas+'.';
  }}],
  ['xlsx-delete-rows-v1',{count:'checkedSheets',text:r=>{
    const last=r.firstRow+r.deletedRows-1;
    const range=r.deletedRows===1?'рядок '+r.firstRow:'рядки '+r.firstRow+'–'+last;
    const errors=r.referenceErrorFormulas?' Формул із результатом #REF! у копії — '+r.referenceErrorFormulas+'.':'';
    return 'На аркуші «'+r.sheetName+'» видалено '+range+'. Перевірено результатів формул у книзі — '+r.verifiedFormulas+'.'+errors;
  }}],
  ['xlsx-insert-rows-v1',{count:'checkedSheets',text:r=>'На аркуші «'+r.sheetName+'» перед рядком '+r.beforeRow+' вставлено порожніх рядків — '+r.insertedRows+'. Перевірено результатів формул у книзі — '+r.verifiedFormulas+'.'}],
  ['xlsx-move-sheet-v1',{count:'checkedSheets',text:r=>r.movedSheets
    ? 'Аркуш «'+r.sourceSheet+'» переміщено з позиції '+r.previousPosition+' на позицію '+r.newPosition+'. Аркушів у книзі — '+r.sheetCount+'.'
    : 'Аркуш «'+r.sourceSheet+'» уже на запитаній позиції '+r.newPosition+'. Додано перевірену копію книги.'}],
  ['xlsx-add-sheet-v1',{count:'addedSheets',text:r=>'Додано порожній аркуш «'+r.sheetName+'» у кінець книги. Аркушів у копії — '+r.sheetCount+'.'}],
  ['xlsx-rename-sheet-v1',{count:'renamedSheets',text:r=>'Аркуш «'+r.previousName+'» перейменовано на «'+r.sheetName+'». Формул у клітинках з оновленим посиланням — '+r.updatedCellFormulas+'.'}],
  ['xlsx-copy-sheet-v1',{count:'copiedSheets',text:r=>'Аркуш «'+r.sourceSheet+'» скопійовано в кінець книги під назвою «'+r.sheetName+'». Аркушів у копії — '+r.sheetCount+'.'}],
]);
function get(name) {
  if(name==='docx-text-v1'){
    const engine=require('../docxBatch/engine');
    return {limits:engine.limits, unitsPerChunk:engine.limits.unitsPerChunk, hash:engine.hash, extension:'docx',
      sourceChanged:'DOCX_SOURCE_CHANGED', verificationFailed:'DOCX_BATCH_VERIFICATION_FAILED',
      total:s=>s.total, expected:p=>p.expectedMatches, processed:r=>r.processedParagraphs,
      summary:r=>'Edited DOCX attached. Checked '+r.processedParagraphs+' body paragraphs and replaced '+r.changed+' matching paragraphs. Structural checks passed.',
      run:(buffer,action,plan,options)=>require('./process').run(buffer,action,plan,{...options,adapter:name})};
  }
  const summary=sheetSummaries.get(name);
  if(summary){
    return {limits:require('../xlsx/policy').limits,unitsPerChunk:1,hash:require('../xlsx/engine').hash,extension:'xlsx',
      sourceChanged:'XLSX_SOURCE_CHANGED',verificationFailed:'XLSX_VERIFICATION_FAILED',
      total:()=>1,expected:()=>1,processed:r=>r[summary.count],summary:summary.text,
      run:(buffer,action,plan,options)=>require('./process').run(buffer,action,plan,{...options,adapter:name})};
  }
  if(name!=='xlsx-v1')throw fail('DOCUMENT_ADAPTER_UNSUPPORTED');
  const limits=require('../xlsx/policy').limits;
  return {limits,unitsPerChunk:limits.rowsPerChunk,hash:require('../xlsx/engine').hash,extension:'xlsx',
    sourceChanged:'XLSX_SOURCE_CHANGED',verificationFailed:'XLSX_VERIFICATION_FAILED',
    total:s=>s.scannedRows,expected:p=>p.expectedRows,processed:r=>r.processedRows,
    summary:excelSummary,
    run:(...args)=>require('../xlsx/process').run(...args)};
}
module.exports={get,isSheetStructure:name=>sheetSummaries.has(name)};
