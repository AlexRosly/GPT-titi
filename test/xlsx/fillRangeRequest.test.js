const test=require('node:test');
const assert=require('node:assert/strict');
const {chooseSource,matchesStructure,matchesFile,publication,unverified}=require('../../src/services/xlsx/sourceCopy');
const policy=require('../../src/services/xlsx/policy');
const registry=require('../../src/services/documentJobs/adapters');
const {errorFor}=require('../../src/services/chatDeliveryV2/protocol');
const {mimes}=require('../../src/services/files/office');

const sourceFileId='0123456789abcdef01234567', otherId='0123456789abcdef01234566', checksum='a'.repeat(64);
const file={fileId:sourceFileId,storage:'private',originalName:'Витрати листопада.xlsx'};
const other={fileId:otherId,storage:'private',originalName:'other.xlsx'};
const requestedFilename='GPTiti_fill_range_test.xlsx';
const prompt='На аркуші «Контроль» протягни діапазон B4:E6 вниз і поверни файл під назвою GPTiti_fill_range_test.xlsx.';
const plan={sourceFileId,operation:'fill_range',sheetName:'Контроль',fillRange:'B4:E6',direction:'down',requestedFilename};
const base={operation:plan.operation,sheetName:plan.sheetName,fillRange:plan.fillRange,direction:plan.direction,
  filledCells:8,filledFormulas:2,verifiedFormulas:7,checkedSheets:1,changed:1,rangeVerified:true};

test('binds a seed-based fill to the correct attached or historic XLSX and the exact output filename',()=>{
  assert.deepEqual(chooseSource(prompt,[file],[]),plan);
  assert.deepEqual(chooseSource(prompt,[],[{attachments:[other]},{attachments:[file]}]),plan);
  assert.deepEqual(chooseSource('У файлі «Витрати листопада.xlsx» '+prompt,[other],[{attachments:[file]}]),plan);
  assert.deepEqual(chooseSource(prompt,[],[]),{error:'XLSX_SOURCE_REQUIRED'});
  assert.deepEqual(chooseSource(prompt,[file,other],[]),{error:'XLSX_SOURCE_AMBIGUOUS'});
  assert.deepEqual(chooseSource(prompt.replace(requestedFilename,'«Bad/name.xlsx»'),[file],[]),{error:'XLSX_FILL_RANGE_SCOPE'});
});

test('recognizes a direction before or after the range, and sheet titles on either side, in four languages',()=>{
  const sheetName='Дані за 11', expected={sourceFileId,operation:'fill_range',sheetName,fillRange:'E4:G4',direction:'right'};
  for (const text of [
    'На аркуші «Дані за 11» протягни діапазон E4:G4 вправо.',
    'Протягніть діапазон $E$4 : $G$4 праворуч на аркуші «Дані за 11».',
    'Протяни диапазон E4:G4 вправо на листе «Дані за 11».',
    'On sheet "Дані за 11", fill right the range e4:g4.',
    'Please fill E4:G4 to the right on worksheet "Дані за 11".',
    'Please fill E4:G4 to  the   right on worksheet "Дані за 11".',
    'Wypełnij zakres E4:G4 w prawo na arkuszu «Дані за 11».',
    'Przeciągnij w prawo zakres E4:G4 na arkuszu «Дані за 11».',
  ]) assert.deepEqual(chooseSource(text,[file],[]),expected,text);
  for (const text of ['Fill down A1:D5 on sheet Data.','Na arkuszu Data wypełnij A1:D5 w dół.',
    'На аркуші Data заповни A1:D5 донизу.','На листе Data заполни A1:D5 вниз.'])
    assert.equal(chooseSource(text,[file],[]).direction,'down',text);
  assert.equal(chooseSource('On sheet "Fill down" fill B2:B4 down.',[file],[]).sheetName,'Fill down');
});

test('isolates seed-based fills from explicit literals, formulas and existing operations',()=>{
  for (const text of [
    'На аркуші Контроль заповни B4:B6 значенням 3.',
    'Fill B4:B6 on sheet Data with the formula =C4*D4.',
    'Fill the range B4:B6 with 7 on worksheet Data.',
    'On sheet Data fill down B4:B6 with 7.',
    'На аркуші Контроль протягни формулу =C4*D4 від E4 до E8.',
  ]) assert.equal(chooseSource(text,[file],[])?.operation,undefined,text);
  assert.deepEqual(chooseSource('У прикріпленій книзі зміни всі ціни на 7 і поверни копію.',[file],[]),{sourceFileId});
  assert.equal(chooseSource('На аркуші Data скопіюй діапазон B4:E6 у A1.',[file],[]).operation,'copy_range');
  for (const text of ['How can I fill down A1:A8 on sheet Data?',
    'На аркуші Data не протягни A1:A8 вниз.','Поясни, як на аркуші Data протягни A1:A8 вниз.',
    'If the labels match, on sheet Data fill down range A1:B5.',
    'Nie wypełnij na arkuszu Data zakresu A1:A8 w dół.'])
    assert.equal(chooseSource(text,[file],[])?.operation,undefined,text);
});

test('requires one rectangular area, one sheet and one direction and rejects partial interpretation of compound requests',()=>{
  for (const text of ['Fill down B4:E6.','On sheet Data fill A1:A5 up.','На аркуші Data протягни діапазон B4:E6.',
    'На аркуші Data протягни діапазон A4:A9 вниз та видали рядок 4.',
    'Протягни A1:C4 вниз на аркуші Data і на аркуші Other.',
    'На аркуші Data протягни вниз A1:B9 праворуч.',
    'On sheet Data fill range A1:B2 down if all values are positive.',
    'Only visible cells, on sheet Data fill down range A1:B6.',
    'З кроком 2 на аркуші Data протягни A1:A5 вниз.',
    'На аркуші Data протягни A1:B2, D2:E5 вниз.'])
    assert.equal(chooseSource(text,[file],[])?.error,'XLSX_FILL_RANGE_SCOPE',text);
  for (const text of ['Fill down B4:E4 on sheet Data.','On sheet Data fill right B4:B6.',
    'On sheet Data fill down A2:A1.','On sheet Data fill A1:A50002 down.','On sheet Data fill A1:XFE2 down.'])
    assert.equal(chooseSource(text,[file],[])?.error,'XLSX_FILL_RANGE_POSITION',text);
});

test('the terminal tool accepts verified file identity and cannot choose the sheet, direction or rectangle',()=>{
  const adapter=policy.structureFor(plan);
  assert.equal(adapter.adapter,'xlsx-fill-range-v1');
  assert.equal(adapter.tool.function.name,'fill_xlsx_range');
  assert.deepEqual(policy.toolsForTurn({xlsxEditPlan:plan}).map(t=>t.function.name),['inspect_xlsx','fill_xlsx_range']);
  const args={fileId:sourceFileId,sourceChecksum:checksum,filename:'suggested.xlsx'};
  assert.deepEqual(policy.parse('fill_xlsx_range',JSON.stringify(args)),args);
  for (const forged of [{sheetName:'Other'},{direction:'right'},{fillRange:'Z1:Z100'}]) {
    assert.throws(()=>policy.parse('fill_xlsx_range',JSON.stringify({...args,...forged})),{fileError:'XLSX_INVALID_ACTION'});
  }
  assert.equal(registry.isSheetStructure(adapter.adapter),true);
});

test('publication verifies the filled cell count and refuses a result from a different direction, range, sheet or filename',()=>{
  const bound={...plan,sourceChecksum:checksum};
  const report={...base,sourceFileId,sourceChecksum:checksum,resultChecksum:'b'.repeat(64),structuralChecksPassed:true,otherPartsByteIdentical:true};
  const ref={fileId:otherId}, turn={turnId:'fill',attempt:1,xlsxEditPlan:bound,
    computeState:{pending:false,files:[ref],documentJob:{active:false,state:'completed',report}},
    providerResult:{computation:{status:'completed',files:[ref]}}};
  const record={resultKey:'fill:1:compute:document-job',mimetype:mimes.xlsx,originalName:requestedFilename,documentEdit:report,checksum:report.resultChecksum};
  assert.equal(matchesFile(turn,record),true);
  assert.match(publication(turn).assistantText,/B4:E6 протягнуто вниз/);
  for (const forged of [{operation:'copy_range'},{direction:'right'},{sheetName:'Other'},{fillRange:'A1:A9'},
    {filledCells:12},{filledFormulas:9},{verifiedFormulas:1},{rangeVerified:false},{checkedSheets:3}]) {
    assert.equal(matchesStructure(bound,{...report,...forged}),false);
    assert.equal(matchesFile(turn,{...record,documentEdit:{...report,...forged}}),false);
  }
  assert.equal(matchesFile(turn,{...record,originalName:'different.xlsx'}),false);
  assert.match(unverified(turn,'XLSX_FILL_RANGE_FEATURE').assistantText,/об’єкт/);
  assert.equal(errorFor('XLSX_FILL_RANGE_POSITION').code,'XLSX_FILL_RANGE_POSITION');
});
