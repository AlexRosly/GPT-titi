const test = require('node:test');
const assert = require('node:assert/strict');
const explicit = require('../../src/services/xlsx/explicitFormulaEdit');
const {range} = require('../../src/services/xlsx/policy');
const {scope, requestedOutput} = require('../../src/services/xlsx/formulaRequest');

const fileId='1234567890abcdef12345678', sourceChecksum='ab'.repeat(32);
const turn = (message,requestedFilename) => ({message,xlsxEditPlan:{sourceFileId:fileId,sourceChecksum,requestedFilename}});
const selected = {fileId,sourceChecksum,sheet:'Дані',range:range('B2:C3'),where:null,matchingRows:2};
const operation = (range,formula) => ({type:'set_formula',range,formula});

test('a point edit without a range header is constrained to the user formula and cell',()=>{
  const t=turn('On sheet “Дані”, enter =SUM(A2,1.5) into B2; leave B3 unchanged.');
  const plan=explicit.intent(t);
  assert.deepEqual(plan.operations,[operation('B2','=SUM(A2,1.5)')]);
  assert.equal(plan.target,'B2:B3');
  assert.throws(()=>explicit.bind(t,plan,{operations:[operation('B2:B3','=SUM(A2,1,5)')]},selected),/XLSX_INVALID_RANGE/);
  const args={operations:[operation('B2','=SUM(A2,1,5)')]};
  explicit.bind(t,plan,args,selected);
  assert.deepEqual(args.operations,plan.operations);
});

test('a qualified address, escaped sheet name and explicit response language remain independent',()=>{
  const t=turn("'O''Brien'!B2: =YEAR(A2). Return the file named “річний звіт.xlsx”. Reply in English.",'річний звіт.xlsx');
  const plan=explicit.intent(t);
  assert.equal(plan.sheet,"O'Brien");
  assert.equal(plan.target,'B2');
  assert.deepEqual(plan.operations,[operation('B2','=YEAR(A2)')]);
});

test('overlap with a preserved range and an unverified range of blanks require clarification',()=>{
  for(const instruction of ['Leave B2:B3 unchanged','Leave B2:B3 blank','Keep B3:C3 unchanged']) {
    const t=turn('On sheet “Дані”, change cells B2:C3. In B2:B3 enter =A2. '+instruction+'.');
    assert.equal(explicit.intent(t),undefined);
    assert.equal(explicit.guardReason(t),'XLSX_FORMULA_SCOPE_REQUIRED');
    assert.throws(()=>explicit.bind(t,undefined,{operations:[operation('B2:B3','=A2')]},selected),/SCOPE_REQUIRED/);
  }
  const valid=turn('On sheet “Дані”, change cells B2:C3. In B2 enter =A2. Leave B3:C3 unchanged.');
  assert.deepEqual(explicit.intent(valid).operations,[operation('B2','=A2')]);
});

test('a formula mentioned solely for preservation does not prevent an ordinary value edit',()=>{
  const t=turn('In the attached workbook change B2 to 3. The formula =SUM(B2:B4) in C2 must remain untouched.');
  assert.equal(explicit.intent(t),undefined);
  assert.equal(explicit.guardReason(t),null);
  const args={operations:[{type:'set_value',column:'B',value:3,expected:null}]};
  assert.doesNotThrow(()=>explicit.bind(t,undefined,args,selected));
  assert.throws(()=>explicit.bind(t,undefined,{operations:[operation('C2','=4')]},selected),/XLSX_INVALID_RANGE/);
  assert.throws(()=>explicit.bind(t,undefined,{operations:[{type:'set_value',column:'C',value:3,expected:null}]},selected),/XLSX_INVALID_RANGE/);
  assert.equal(explicit.guardReason(turn('Multiply all numeric amounts by 2.')),null);
});

test('the localized literal and an unknown qualified destination cannot be rewritten through a fallback',()=>{
  for(const expression of ['=SUMME(A2; 1,5)','“=SUMME(A2; 1,5)”','"=SUMME(A2; 1,5)"','`=SUMME(A2; 1,5)`']) {
    const t=turn('Please put '+expression+' somewhere in the workbook.');
    assert.equal(explicit.guardReason(t),'XLSX_FORMULA_LOCALE_UNSUPPORTED');
    assert.throws(()=>explicit.bind(t,undefined,{operations:[operation('B2','=SUM(A2,1,5)')]},selected),/LOCALE_UNSUPPORTED/);
  }
  const unknown=turn("Put ='Дані'!A2 in whichever cell seems suitable.");
  assert.equal(explicit.guardReason(unknown),'XLSX_FORMULA_SCOPE_REQUIRED');
  assert.equal(explicit.guardReason(turn('In B2 enter =SUM(A2); leave B3 unchanged.')),'XLSX_FORMULA_SCOPE_REQUIRED');
});

test('unknown output instructions and conflicting filenames do not authorize an arbitrary copy',()=>{
  const base='On sheet “Дані”, enter =SUM(A2,1.5) into B2.';
  assert.equal(explicit.intent(turn(base+' Return the file named ../out.xlsx.')),undefined);
  assert.equal(explicit.intent(turn(base+' Return the file named real.xlsx.','unrelated.xlsx')),undefined);
  assert.deepEqual(requestedOutput('Speichern Sie sie als „Meine Kopie.xlsx“.'),{filename:'Meine Kopie.xlsx',index:0});
  const de=scope('Bitte ändere in der vorherigen Arbeitsmappe auf dem Blatt „Дані“ die Zelle B2. Trage in B2 =A2 ein.');
  assert.equal(de.sourceKind,'previous');
  const ar=scope('رجاءً في المصنف المرفق، عدّل الخلية B2 في ورقة «Дані». اكتب في B2 الصيغة =A2.');
  assert.equal(ar.sourceKind,'attached');
});

test('plain numeric assignments remain ordinary value edits while a number entered as a formula stays a formula',()=>{
  for(const text of ['On sheet “Дані”, B2=3.5.', "'Дані'!B2 = 3,5.",'Enter B2 = 3 in the attached workbook.']) {
    assert.equal(explicit.intent(turn(text)),undefined,text);
    assert.equal(explicit.guardReason(turn(text)),null,text);
  }
  assert.deepEqual(explicit.intent(turn('On sheet “Дані”, in B2 enter =3.5.')).operations,[operation('B2','=3.5')]);
});

test('the write boundary uses the request even if the caller supplies no precomputed plan',()=>{
  const t=turn('On sheet “Дані”, in B2 enter =A2. Leave B3 unchanged.');
  assert.throws(()=>explicit.bind(t,undefined,{operations:[operation('B3','=1')]},selected),/XLSX_INVALID_RANGE/);
});

test('newlines separate exact writes while quoted instruction-like text supplies no extra write permission',()=>{
  const formula='=VLOOKUP("In C3 enter =0",$A$2:$D$3,3,0)';
  const message='On sheet “Дані”, change cells B2:C3.\nIn B2 enter '+formula+'\n'+
    'In C2 enter =A2+1\nLeave B3 unchanged\nKeep the rest of the workbook unchanged. Return the file named copy.xlsx.';
  const t=turn(message,'copy.xlsx'),plan=explicit.intent(t);
  assert.equal(explicit.guardReason(t),null);
  assert.deepEqual(plan.operations,[operation('B2',formula),operation('C2','=A2+1')]);
  assert.throws(()=>explicit.bind(t,plan,{operations:[operation('B3','=0')]},selected),/XLSX_INVALID_RANGE/);
  assert.throws(()=>explicit.bind(t,plan,{operations:[operation('C3','=0')]},selected),/XLSX_INVALID_RANGE/);
});

test('clause splitting preserves wrapped expressions, embedded newlines in literals and blank lines',()=>{
  const {clauses}=require('../../src/services/xlsx/formulaRequest');
  const first='In B2 enter =VLOOKUP("In C3 enter =0\nLeave B3 unchanged",$A$2:$D$3,3,0)';
  const second='In C2 enter =SUM(\nA2,\n1.5)\n+1';
  assert.deepEqual(clauses(first+'\r\n\r\n'+second+'\n\nLeave B3 unchanged'),[first,second,'Leave B3 unchanged']);
});

test('unknown or conflicting prose after a newline is never discarded as a preservation directive',()=>{
  for(const tail of ['Also write a formula somewhere else','Keep the rest of the workbook unchanged and delete column A',
    'Решту книги залиш без змін і видали аркуш','Leave B2 unchanged']) {
    const t=turn('On sheet “Дані”, change cells B2:C3.\nIn B2 enter =A2\nIn C2 enter =B2\n'+tail+'.');
    assert.equal(explicit.intent(t),undefined,tail);
    assert.equal(explicit.guardReason(t),'XLSX_FORMULA_SCOPE_REQUIRED',tail);
  }
});
