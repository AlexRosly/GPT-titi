const test = require('node:test');
const assert = require('node:assert/strict');
const {parse,evaluate,eachReference,colName} = require('../../src/services/xlsx/formula');
const {fail} = require('../../src/services/files/validation');

const result = (source,read) => evaluate(parse(source).tree,read);
const cells = values => ({sheet,r,c}) => values[(sheet ? sheet+'!' : '')+colName(c)+r] ?? null;

test('exact vertical lookup returns the first matching numeric result and respects key types', () => {
  const read = cells({A1:'зОшИт',B1:13.5,A2:'Зошит',B2:55,A3:3,B3:9,A4:'3',B4:11});
  for (const match of ['0','FALSE','FALSE()']) {
    assert.equal(result('VLOOKUP("ЗОШИТ",A1:B4,2,'+match+')',read),13.5);
  }
  assert.equal(result('VLOOKUP(3,A1:B4,2,0)',read),9);
  assert.equal(result('VLOOKUP("3",A1:B4,2,0)',read),11);
  assert.equal(result('XLOOKUP(A2,A1:A4,B1:B4)',read),13.5);
  assert.equal(result('XLOOKUP("3",A1:A4,B1:B4)',read),11);
  assert.throws(()=>result('XLOOKUP("Зошит ",A1:A4,B1:B4)',read),/FORMULA_NOT_FOUND/);
  assert.equal(result('IFERROR(VLOOKUP("X",A1:B4,2,0),-1)',read),-1);
});

test('XLOOKUP emits the standard file spelling and preserves quotes, anchored and cross-sheet references', () => {
  const formula = '=xlookup(B2,\'Звіт А\'!$A$2:$A$4,\'Ціна Б\'!C$7:C$9,-1)';
  const parsed = parse(formula,1,3);
  assert.equal(parsed.expression,"_xlfn.XLOOKUP(C5,'Звіт А'!$A$2:$A$4,'Ціна Б'!D$7:D$9,-1)");
  assert.equal(parse(parsed.expression).expression,parsed.expression);
  const dependencies = [];
  eachReference(parsed.tree,ref=>dependencies.push([ref.sheet,ref.r,ref.c]),
    ({from,to})=>dependencies.push([from.sheet,from.r,to.r]));
  assert.deepEqual(dependencies,[[undefined,5,3],['Звіт А',2,4],['Ціна Б',7,9]]);
  const key = 'Назва "А1", (B2)';
  const literal = 'XLOOKUP("Назва ""А1"", (B2)",$A2:$B2,$A3:$B3,-1,0,1)';
  assert.equal(parse(literal,1,0).expression,'_xlfn.'+literal);
  assert.equal(result(literal,cells({A2:'other',B2:key,B3:22})),22);
  assert.equal(result('XLOOKUP(3,List!C1:A1,Prices!B5:D5,-1)',cells({'List!C1':3,'Prices!D5':9})),9);
});

test('only a missing XLOOKUP key evaluates its fallback; an omitted fallback reports #N/A', () => {
  let reads = 0;
  const read = ref => {
    if (ref.c === 3) throw fail('XLSX_FORMULA_DIV_ZERO');
    reads++;
    return ref.c === 1 ? 7 : 17;
  };
  assert.equal(result('XLOOKUP(7,A1:A3,B1:B3,C1)',read),17);
  assert.equal(reads,2);
  assert.equal(result('XLOOKUP(7,A1:A3,B1:B3,,0,1)',read),17);
  assert.equal(result('XLOOKUP(8,A1:A3,B1:B3,-1,0,1)',read),-1);
  assert.throws(()=>result('XLOOKUP(8,A1:A3,B1:B3,C1)',read),/FORMULA_DIV_ZERO/);
  assert.throws(()=>result('XLOOKUP(8,A1:A3,B1:B3,,0,1)',read),/FORMULA_NOT_FOUND/);
  assert.throws(()=>result('XLOOKUP(7,A1:A3,C1:C3,-9)',read),/FORMULA_DIV_ZERO/);
  assert.equal(result('IFERROR(XLOOKUP(7,A1:A3,C1:C3,-9),-10)',read),-10);
  assert.equal(result('IFERROR(VLOOKUP(7,A1:B3,3,0),-5)',read),-5);
  assert.equal(result('XLOOKUP(7,A1,B1)',cells({A1:7})),0);
});

test('lookup exact keys retain trailing spaces, literal XLOOKUP wildcards and distinct Unicode text', () => {
  const read = cells({A1:'*',B1:3,A2:'ß',B2:4,A3:'İ',B3:5,A4:'a ',B4:6,A5:'é',B5:7});
  assert.equal(result('XLOOKUP("*",A1:A5,B1:B5,-1)',read),3);
  for (const key of ['ss','i','a','e\u0301']) assert.equal(result('XLOOKUP("'+key+'",A1:A5,B1:B5,-1)',read),-1);
  assert.throws(()=>result('IFERROR(VLOOKUP("*",A1:B5,2,0),-3)',read),/FORMULA_UNSUPPORTED/);
  assert.throws(()=>result('IFERROR(XLOOKUP("*",A1:A5,A1:A5,-9),-3)',read),/FORMULA_NON_NUMERIC/);
});

test('approximation, binary/reverse searches and multi-cell result shapes stay outside the subset', () => {
  for (const formula of ['VLOOKUP(2,A1:B2,2)','VLOOKUP(2,A1:B2,2,1)','VLOOKUP(2,A1:B2,1.5,0)',
    'XLOOKUP(2,A1:A2,B1:C2)', 'XLOOKUP(2,A1:B1,C1:C2)','XLOOKUP(2,A1:A2,B1:B2,3,-1)',
    'XLOOKUP(2,A1:A2,B1:B2,,0,-1)','XLOOKUP(2,A1:A2,B1:B2,,0,2)', 'XLOOKUP(2,A1:A2,B1:B2,B1:B2)']) {
    assert.throws(()=>parse(formula),/FORMULA_UNSUPPORTED/,formula);
    assert.equal(parse(formula,0,0,true).calculable,false,formula);
  }
});

test('unverifiable data or reference limits never become false lookup successes via IFERROR', () => {
  for (const [length,expected] of [[255,17],[256,-1]]) {
    const key = 'z'.repeat(length);
    const read = cells({A1:key,B1:17,C1:key});
    assert.equal(result('IFERROR(VLOOKUP(C1,A1:B1,2,0),-1)',read),expected);
    assert.equal(result('XLOOKUP(C1,A1,B1,-1)',read),17);
  }
  assert.throws(()=>parse('XLOOKUP("'+ 'z'.repeat(256) +'",A1,B1,5)'),/FORMULA_UNSUPPORTED/);
  const noReads = () => assert.fail('Did not expect a cell read');
  assert.throws(()=>result('IFERROR(XLOOKUP(1,A1:A1048576,B1:B1048576,8),9)',noReads),/FORMULA_LIMIT/);
  const read = cells({A1:3});
  read.validateSheet = name=>{assert.equal(name,'Missing');throw fail('XLSX_FORMULA_SHEET_NOT_FOUND');};
  assert.throws(()=>result('IFERROR(XLOOKUP(99,A1:A2,Missing!B1:B2,8),9)',read),/SHEET_NOT_FOUND/);
  assert.throws(()=>result('IFERROR(XLOOKUP(1,A1:A3,B1:B3,8),9)',()=>{throw fail('XLSX_FORMULA_INPUT_ERROR');}),/UNSUPPORTED/);
  assert.throws(()=>result('IFERROR(XLOOKUP(0,A1:A3,B1:B3,8),9)',()=>null),/FORMULA_UNSUPPORTED/);
  assert.throws(()=>result('IFERROR(XLOOKUP(1,A1:A3,B1:B3,8),9)',()=>true),/FORMULA_UNSUPPORTED/);
  assert.throws(()=>result('IFERROR(XLOOKUP(1,A1:A3,B1:B3,8),9)',()=>{throw fail('XLSX_FORMULA_CYCLE');}),/FORMULA_CYCLE/);
  assert.equal(result("IFERROR(XLOOKUP(2,'Gone'!#REF!,B1:B3,8),9)",noReads),9);
});
