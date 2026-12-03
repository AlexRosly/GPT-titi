const test = require('node:test');
const assert = require('node:assert/strict');
const {parse,evaluate,eachReference,colName} = require('../../src/services/xlsx/formula');
const {fail} = require('../../src/services/files/validation');

const result = (expression,read) => evaluate(parse(expression).tree,read);
const data = values => ({sheet,r,c}) => values[(sheet ? sheet+'!' : '')+colName(c)+r] ?? null;
const input = data({A2:0,A3:-2,A4:3,A5:3,B2:2,B3:2,B4:4.5,B5:7,
  D2:9,D3:-3,D4:13.5,D5:30,Z2:3,Z3:4.5});

test('conditional sums and counts align equal-shaped ranges and combine all criteria', () => {
  assert.equal(result('SUMIFS(D2:D5,A2:A5,">=3",B2:B5,"<=4.5")',input),13.5);
  assert.equal(result('COUNTIFS(A2:A5,Z2,B2:B5,Z3)',input),1);
  assert.equal(result('SUMIFS(D5:D2,A2:A5,Z2,B5:B2,">3")',input),43.5);
  assert.equal(result('COUNTIFS(A2:A5,"<>0",B2:B5,"=2")',input),1);
  assert.equal(result('COUNTIFS(A2:A5,"<0")',input),1);
  assert.equal(result('SUMIFS(D2:D5,A2:A5,"<0")',input),-3);
  assert.equal(result('SUMIFS(D2:D5,A2:A5,"<-2")',input),0);
  assert.equal(result('SUMIFS(D2:D5,A2:A5,-2)',input),-3);
  assert.equal(result('COUNTIFS(A2:A5,"3.00")',input),2);
  assert.equal(result('IF(COUNTIFS(A2:A5,3)>1,SUMIFS(D4,A4,3),0)',input),13.5);
});

test('rectangles can have different origins on different worksheets, including one-cell ranges', () => {
  const read = data({'Totals!G7':1,'Totals!H7':2,'Totals!G8':4,'Totals!H8':8,
    'Input Data!A3':0,'Input Data!B3':2,'Input Data!A4':1,'Input Data!B4':2,
    D5:1,E5:2,D6:0,E6:3});
  assert.equal(result('SUMIFS(Totals!G7:H8,\'Input Data\'!A3:B4,2,D5:E6,">=2")',read),10);
  assert.equal(result('COUNTIFS(\'Input Data\'!B4:A3,2,D5:E6,">=2")',read),2);
  assert.equal(result('SUMIFS(Totals!H7,\'Input Data\'!B3:B3,2)',read),2);
});

test('blank range cells, blank criterion cells and zero remain distinct', () => {
  const read = data({A2:0,A3:2,B1:1,B2:4,B3:16});
  assert.equal(result('SUMIFS(B1:B3,A1:A3,0)',read),4);
  assert.equal(result('SUMIFS(B1:B3,A1:A3,"<=0")',read),4);
  assert.equal(result('SUMIFS(B1:B3,A1:A3,"<>0")',read),17);
  assert.equal(result('SUMIFS(B1:B3,A1:A3,C1)',read),4);
  assert.equal(result('COUNTIFS(A1:A3,"<1")',read),1);
});

test('translation and dependency indexing keep relative, mixed and absolute references intact', () => {
  const source = 'sumifs(\'Копія листопада\'!$D$2:$D$5,$B2:$B5,C$3,$F2:$F5,">=-3.5")';
  const parsed = parse(source,1,2), dependencies=[];
  assert.equal(parsed.expression,'SUMIFS(\'Копія листопада\'!$D$2:$D$5,$B4:$B7,D$3,$F4:$F7,">=-3.5")');
  eachReference(parsed.tree,ref=>dependencies.push([ref.sheet,ref.c,ref.r]),
    ({from,to})=>dependencies.push([from.sheet,from.c,from.r,to.c,to.r]));
  assert.deepEqual(dependencies,[['Копія листопада',4,2,4,5],[undefined,2,4,2,7],
    [undefined,4,3],[undefined,6,4,6,7]]);
  const literals=parse('COUNTIFS(A2:A5,"A9""Q1",B2:B5,">2")',0,0,true);
  assert.equal(literals.calculable,false);
  const refs=[];
  eachReference(literals.tree,ref=>refs.push(ref),({from})=>refs.push(from.c));
  assert.deepEqual(refs,[1,2]);
});

test('criterion argument errors and matched sum errors propagate, unmatched sum errors are skipped', () => {
  const cells = data({A1:0,A2:1,B2:4});
  const read = ref => {
    if ((ref.c===2 && ref.r===1) || ref.c===3) throw fail('XLSX_FORMULA_INPUT_ERROR');
    return cells(ref);
  };
  assert.equal(result('SUMIFS(B1:B2,A1:A2,1)',read),4);
  assert.equal(result('IFERROR(SUMIFS(B1:B2,A1:A2,0),-1)',read),-1);
  assert.equal(result('IFERROR(COUNTIFS(A1:A2,99,A1:A2,C3),-1)',read),-1);
  assert.equal(result('IFERROR(SUMIFS(#REF!,A1:A2,1),-1)',read),-1);
  assert.equal(result('IFERROR(COUNTIFS(A1:A2,1,#REF!,0),-1)',read),-1);
  const mixedSum=data({A1:3,A2:3,A3:3,B1:true,B2:'3'});
  assert.equal(result('SUMIFS(B1:B3,A1:A3,3)',mixedSum),1);
  assert.throws(()=>result('IFERROR(COUNTIFS(C3,1),8)',read),/FORMULA_UNSUPPORTED/);
  for (const bad of ['2',true]) {
    assert.throws(()=>result('IFERROR(COUNTIFS(A1,1),8)',()=>bad),/FORMULA_NON_NUMERIC/);
    assert.throws(()=>result('IFERROR(COUNTIFS(A1,B1),8)',()=>bad),/FORMULA_NON_NUMERIC/);
  }
});

test('bounds, unsupported criteria and reference validation do not manufacture a numeric result', () => {
  for (const source of ['COUNTIFS(A1:A4)','COUNTIFS(5,0)','COUNTIFS(A1:A4,1+1)',
    'COUNTIFS(A1:A2,B1:B2)','COUNTIFS(A1:A2,"Z*")','COUNTIFS(A1:A2,"")',
    'COUNTIFS(A1:A2,">"&A1)','SUMIFS(B1:B3,A1:A2,1)','SUMIFS(B1:B2,A1:B1,1)',
    'COUNTIFS(A1:A2,2,B1:B2)','SUM(1,">=2")','SUMIFS(B1:B3,A1:A3,"1e999")']) {
    assert.throws(()=>parse(source),/FORMULA_UNSUPPORTED/,source);
  }
  const neverRead = () => assert.fail('Unexpected read');
  assert.equal(result('IF(0,COUNTIFS(A1:A1048576,1),7)',neverRead),7);
  assert.throws(()=>result('IFERROR(COUNTIFS(A1:A1048576,1),9)',neverRead),/FORMULA_LIMIT/);
  const read = data({A1:1});
  read.validateSheet = sheet => { if (sheet==='Lost') throw fail('XLSX_FORMULA_SHEET_NOT_FOUND'); };
  assert.throws(()=>result('IFERROR(SUMIFS(Lost!B1,A1,99),7)',read),/SHEET_NOT_FOUND/);
});

test('conditional aggregates accept up to 127 range and criterion pairs', () => {
  for (const prefix of ['COUNTIFS(', 'SUMIFS(A1,']) {
    for (const criterion of ['1','"1"']) {
      const pair = 'A1,'+criterion;
      assert.equal(result(prefix+Array(127).fill(pair).join(',')+')',()=>1),1);
    }
    const excessive = prefix+Array(128).fill('A1,"1"').join(',')+')';
    assert.throws(()=>parse(excessive),/FORMULA_UNSUPPORTED/);
    assert.equal(parse(excessive,0,0,true).calculable,false);
  }
});
