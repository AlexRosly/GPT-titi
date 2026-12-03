const test = require('node:test');
const assert = require('node:assert/strict');
const {parse,evaluate,eachReference,atCell} = require('../../src/services/xlsx/formula');
const {fail} = require('../../src/services/files/validation');

const result = (expression, read = () => { throw Error('Unexpected reference'); }) =>
  evaluate(parse(expression).tree,read);

test('numeric IF honors comparisons after arithmetic, parentheses, numeric truth and blanks', () => {
  for (const [operator,equal,less] of [
    ['=',true,false], ['<>',false,true], ['<',false,true],
    ['<=',true,true], ['>',false,false], ['>=',true,false],
  ]) {
    assert.equal(result('IF(-2+3*4'+operator+'(5+5),7,-1)'),equal ? 7 : -1);
    assert.equal(result('IF(2'+operator+'3,7,-1)'),less ? 7 : -1);
  }
  assert.equal(result('IF(-3,8,4)'),8);
  assert.equal(result('IF(A1=-0,IF(A1,9,4),0)',()=>null),4);
  assert.equal(result('IF(1,A1,7)',()=>null),0);
  assert.equal(result('IF((SUM(A1:A2)>1),7,2)',()=>1),7);
});

test('decimal comparisons use spreadsheet precision without treating small numbers as zero', () => {
  assert.equal(result('IF(0.1+0.2=0.3,1,0)'),1);
  assert.equal(result('IF(0.1+0.2>0.3,1,0)'),0);
  assert.equal(result('IF(0.1+0.2-0.3=0,1,0)'),1);
  assert.equal(result('IFERROR(1/(0.3-0.2-0.1),-1)'),-1);
  assert.equal(result('IF(1E-15>0,1,0)'),1);
  assert.equal(result('IF(1+1E-15>1,1,0)'),0);
  assert.equal(result('IF(1+1E-14>1,1,0)'),1);
  assert.equal(result('IF(0.30000000000001>0.3,1,0)'),1);
});

test('IF and IFERROR read only the selected branch and scalar results stay numeric', () => {
  const read = () => { throw Error('Inactive reference was read'); };
  assert.equal(result('IF(0,A1/0,9)',read),9);
  assert.equal(result('IF(2,9,1/A1)',read),9);
  assert.equal(result('IFERROR(7,A1)',read),7);
  assert.equal(result('IFERROR(6/0,IF(1,4,A1))',read),4);
  assert.equal(result("IFERROR('Q1'!#REF!,5)"),5);
  assert.equal(result('IFERROR(IFERROR(1/0,1/0),-2)'),-2);
  assert.equal(result('SUM(2,IFERROR(1E308*10,7))'),9);
  assert.throws(()=>result('IFERROR(1/0,1/0)'),/FORMULA_DIV_ZERO/);
  assert.throws(()=>result('IFERROR(A1*2,8)',()=>'3'),/FORMULA_NON_NUMERIC/);
  assert.throws(()=>result('IF(A1>1,8,0)',()=>'3'),/FORMULA_NON_NUMERIC/);
});

test('IFERROR distinguishes cell calculation errors from unsupported inputs and resource limits', () => {
  for (const suffix of ['DIV_ZERO','REF_ERROR','INPUT_ERROR','NUMERIC_ERROR']) {
    const read = () => atCell('Sheet A','B2',()=>{throw fail('XLSX_FORMULA_'+suffix);});
    assert.equal(result('IFERROR(A1,17)',read),17);
  }
  for (const code of ['XLSX_FORMULA_LIMIT','XLSX_FORMULA_CYCLE','XLSX_FORMULA_NON_NUMERIC',
    'XLSX_FORMULA_UNSUPPORTED','XLSX_FORMULA_SHEET_NOT_FOUND','DOCUMENT_CHECKPOINT_INVALID']) {
    const read = () => atCell('Sheet A','B2',()=>{throw fail(code);});
    assert.throws(()=>result('IFERROR(A1,17)',read),err=>err.fileError===code+' (Sheet A!B2)');
  }
  assert.throws(()=>result('IFERROR(A1,17)',()=>{throw Error('internal');}),/internal/);
  const neverRead = () => assert.fail('Oversized range consumed reference budget');
  assert.equal(result('IF(1,5,SUM(B1048576:B1))',neverRead),5);
  assert.throws(()=>result('IFERROR(SUM(B1048576:B1),5)',neverRead),/FORMULA_LIMIT/);
});

test('parsing retains every dependency and translates both conditional branches', () => {
  const input = "if(B2>=3,$D2,iferror('Price List'!A$1/C2,$D$1))";
  const {tree,expression,calculable} = parse(input,1,3);
  assert.equal(expression,"IF(C5>=3,$D5,IFERROR('Price List'!B$1/D5,$D$1))");
  assert.equal(calculable,true);
  const addresses = [];
  eachReference(tree,ref=>addresses.push([ref.sheet,ref.c,ref.r]),()=>assert.fail('Unexpected range'));
  assert.deepEqual(addresses,[[undefined,3,5],[undefined,4,5],['Price List',2,1],[undefined,4,5],[undefined,4,1]]);
  assert.equal(parse('IF(1,2,ABS(A1))',0,0,true).calculable,false);
  assert.equal(parse('IF(1,2)',0,0,true).calculable,false);
});

test('rejects unsupported expressions in inactive arms and non-scalar or non-numeric result shapes', () => {
  for (const input of ['IF(1,2,ABS(A1))','IFERROR(1,INDIRECT(A1))','IF(0,A1:A3,1)',
    'IF(A1:A3>0,3,2)','IFERROR(A1:A3,1)','IF(1,0,ROUND(A1:A3,2))','IF(A1,3)',
    'IFERROR(1,2,3)','IF(1,2,3,4)','A1=B1','SUM(A1>3)','IF(2,"yes",3)','#REF!']) {
    assert.throws(()=>parse(input),/FORMULA_UNSUPPORTED/,input);
  }
});
