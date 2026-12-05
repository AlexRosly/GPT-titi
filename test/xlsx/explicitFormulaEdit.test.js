const test = require('node:test');
const assert = require('node:assert/strict');
const ExcelJS = require('exceljs');
const explicit = require('../../src/services/xlsx/explicitFormulaEdit');
const engine = require('../../src/services/xlsx/engine');
const {range} = require('../../src/services/xlsx/policy');

const fileId='1234567890abcdef12345678', sourceChecksum='ab'.repeat(32);
const turn = (body, target='I2:K3') => ({
  message:'У попередній книзі на аркуші «Витрати» зміни клітинки '+target+'. '+body+'. Поверни файл під назвою edited.xlsx.',
  xlsxEditPlan:{sourceFileId:fileId,sourceChecksum,requestedFilename:'edited.xlsx'},
});
const writes = 'В I2 запиши `=VLOOKUP(A2,$A$2:$D$3,3,0)`, у J2 запиши =XLOOKUP(A2,$A$2:$A$3,$D$2:$D$3,-1). '+
  'У I3 та J3 повтори ці формули з відносним посиланням на A3. У K2 запиши =XLOOKUP("Маркер. У K3 ""запиши"", інше",$A$2:$A$3,$D$2:$D$3,-1), K3 залиш порожньою';
function selection(overrides={}) {
  return {fileId,sourceChecksum,sheet:'Витрати',range:range('I2:K3'),where:null,matchingRows:2,...overrides};
}

test('binds explicit formula assignments and only their stated relative repetitions',()=>{
  const plan=explicit.intent(turn(writes));
  assert.deepEqual(plan.operations.map(o=>o.range),['I2:I3','J2:J3','K2']);
  assert.match(plan.operations[2].formula,/Маркер\. У K3 ""запиши"", інше/);
  assert.deepEqual(plan.blanks,['K3']);
  const vertical='Для E2:E3 запиши формулу =IF(B2>=3,D2,0), для F2:F3 запиши формулу =IFERROR(D2/(B2-2),-1). '+
    'Формули наведено для рядка 2. У рядку 3 змісти відносні посилання на один рядок вниз';
  const short='У E2 запиши =B2*C2, у F2 запиши =D2+1. У рядку 3 змісти відносні посилання на один рядок вниз';
  for(const form of [vertical,short]) {
    assert.deepEqual(explicit.intent(turn(form,'E2:F3')).operations.map(o=>o.range),['E2:E3','F2:F3']);
  }
  const multiline=turn(writes.replace('запиши `=VLOOKUP','запиши\n`=VLOOKUP').replace('У I3 та J3','У I3\nта J3'));
  assert.deepEqual(explicit.intent(multiline),plan);
});

test('other instructions, invalid scopes and ambiguities keep the ordinary edit route',()=>{
  const base=turn(writes);
  const messages=[ 'Як виконати таке? '+base.message,base.message+' Потім видали рядок.',
    base.message.replace('«Витрати»','«Витрати» та «Продажі»'),
    base.message.replace('запиши `=VLOOKUP','не запиши `=VLOOKUP'),
    base.message.replace('на A3.','на Z3.'), base.message.replace('K3 залиш','I2 залиш'),
    base.message.replace('у J2 запиши','у X2 запиши'),base.message.replace('В I2 запиши','В I2 та I3 запиши'),
    base.message.replace('у J2 запиши','у I2 запиши'),base.message.replace('edited.xlsx','different.xlsx'),
    base.message.replace('=VLOOKUP','=?UNKNOWN'),base.message.replace('з відносним посиланням','або з абсолютним посиланням')];
  for(const message of messages) assert.equal(explicit.intent({...base,message}),undefined,message);
  assert.equal(explicit.nextTool({...base,xlsxEditPlan:{...base.xlsxEditPlan,operation:'copy_range'}}),null);
});
test('requires verified source, containing unfiltered selection and evidence of requested blank',()=>{
  const t=turn(writes); const next=sel=>explicit.nextTool({...t,computeState:{xlsxSelections:{id:sel}}});
  assert.equal(explicit.nextTool(t),'inspect_xlsx');
  const ok=selection({requestedBlanksVerified:true});
  for(const other of [{range:range('A1:H3')},{sheet:'Інший'},{fileId:'bad'},{sourceChecksum:'stale'},
    {where:{column:'A'}},{requestedBlanksVerified:false},{matchingRows:0}]) {
    assert.equal(next({...ok,...other}),'inspect_xlsx');
  }
  assert.equal(next({...ok,range:range('A1:K3')}),'edit_xlsx');
  for(const state of [{lastActionFailed:true},{documentJob:{active:true}}]) {
    assert.equal(explicit.nextTool({...t,computeState:state}),null);
  }
  assert.equal(explicit.nextTool({...t,cancelRequestedAt:new Date()}),null);
  const plan=explicit.intent(t);
  const args={operations:[{type:'set_formula',range:'I2',formula:'=0'}]};
  explicit.bind(t,plan,args,ok);
  assert.deepEqual(args.operations,plan.operations);
  for(const op of [{type:'set_formula',range:'K3',formula:'=0'},{type:'set_formula',range:'A1',formula:'=0'},
    {type:'set_value',column:'I',value:0}]) assert.throws(()=>explicit.bind(t,plan,{operations:[op]},ok),/XLSX_/);
  assert.throws(()=>explicit.bind(t,plan,args,{...ok,sheet:'Інший'}),/SELECTION_MISMATCH/);
});

test('inspects the actual blank outside the used width and rejects occupied or merged protected cells',async()=>{
  const plan=explicit.intent(turn(writes));
  const args={sheet:'Витрати',range:'I2:K3',where:null,offset:0,requestedBlanks:plan.blanks};
  for(const scenario of ['empty','occupied','formula','merged','noRows']) {
    const wb=new ExcelJS.Workbook(), ws=wb.addWorksheet('Витрати');
    if(scenario!=='noRows') {ws.getCell('A2').value='Зошит';ws.getCell('A3').value='Папка';}
    if(scenario==='occupied') ws.getCell('K3').value=0;
    if(scenario==='formula') ws.getCell('K3').value={formula:'1-1',result:0};
    if(scenario==='merged') ws.mergeCells('K3:L3');
    const data=engine.inspect(engine.load(Buffer.from(await wb.xlsx.writeBuffer())),args);
    if(scenario==='empty') {
      assert.deepEqual(data.items.map(row=>row.cells),[[],[]]);
      assert.deepEqual(explicit.noteBlankState(plan,{...data,items:[]}),{requestedBlanksVerified:true});
    } else {
      assert.throws(()=>explicit.noteBlankState(plan,data),scenario==='noRows'?/ROW_MISSING/:/BLANK_NOT_CONFIRMED/);
    }
  }
});

test('binds the Ukrainian INDEX/MATCH acceptance prompt to five formulas and one blank', () => {
  const position = '=MATCH(A2,$A$2:$A$3,0)';
  const amount = '=INDEX($D$2:$D$3,MATCH(A2,$A$2:$A$3,0))';
  const fallback = '=IFERROR(INDEX($D$2:$D$3,MATCH("Маркер",$A$2:$A$3,0)),-1)';
  const body = `У L2 запиши ${position}, у M2 запиши ${amount}. ` +
    `У L3 та M3 повтори ці формули з відносним посиланням на A3. У N2 запиши ${fallback}, N3 залиш порожньою`;
  const request = turn(body,'L2:N3');
  const plan = explicit.intent(request);
  assert.deepEqual(plan.operations,[
    {type:'set_formula',range:'L2:L3',formula:position},
    {type:'set_formula',range:'M2:M3',formula:amount},
    {type:'set_formula',range:'N2',formula:fallback},
  ]);
  assert.deepEqual(plan.blanks,['N3']);
  assert.equal(explicit.nextTool(request),'inspect_xlsx');
  const verified = selection({range:range('L2:N3'),requestedBlanksVerified:true});
  assert.equal(explicit.nextTool({...request,computeState:{xlsxSelections:{id:verified}}}),'edit_xlsx');
});

test('the Ukrainian dates prompt binds four formulas to two rows and shifts their relative inputs', () => {
  const body = 'У O2 запиши =DATE(2024,B2,0), у P2 запиши =YEAR(O2), у Q2 запиши =MONTH(O2), у R2 запиши =DAY(O2). ' +
    'У рядку 3 змісти відносні посилання на один рядок вниз';
  const request = turn(body, 'O2:R3');
  const plan = explicit.intent(request);
  assert.deepEqual(plan.operations.map(({range,formula}) => [range,formula]), [
    ['O2:O3','=DATE(2024,B2,0)'], ['P2:P3','=YEAR(O2)'], ['Q2:Q3','=MONTH(O2)'], ['R2:R3','=DAY(O2)'],
  ]);
  assert.equal(explicit.nextTool(request), 'inspect_xlsx');
  const verified = selection({range:range('O2:R3')});
  assert.equal(explicit.nextTool({...request,computeState:{xlsxSelections:{id:verified}}}), 'edit_xlsx');
});
