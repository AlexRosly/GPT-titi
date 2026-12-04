const test = require('node:test');
const assert = require('node:assert/strict');
const {parse, evaluate, eachReference, colName} = require('../../src/services/xlsx/formula');
const {fail} = require('../../src/services/files/validation');

const result = (formula, read) => evaluate(parse(formula).tree, read);
const cells = values => ({sheet, r, c}) => values[(sheet ? sheet + '!' : '') + colName(c) + r] ?? null;

test('MATCH returns a one-based first position in exact vertical and horizontal searches', () => {
  const read = cells({A2: 'Папка', A3: 'папка', A4: 7, A5: '7', B1: 12, C1: 8, D1: 5});
  assert.equal(result('MATCH("ПАПКА",A2:A5,0)', read), 1);
  assert.equal(result('MATCH(7,A2:A5,0)', read), 3);
  assert.equal(result('MATCH("7",A5:A5,0)', read), 1);
  assert.throws(() => result('IFERROR(MATCH("7",A2:A5,0),-1)', read), /FORMULA_UNSUPPORTED/);
  // A number format can display 3 as 003 or even as the literal Зошит.
  for (const key of ['003', 'Зошит']) {
    assert.throws(() => result(`IFERROR(MATCH("${key}",A1:A2,0),-1)`, cells({A1: 3, A2: key})), /FORMULA_UNSUPPORTED/);
  }
  assert.throws(() => result('IFERROR(MATCH("0.0000001",A1,0),-1)', cells({A1: 1e-7})), /FORMULA_UNSUPPORTED/);
  assert.equal(result('MATCH(0.1+0.2,B1,0)', cells({B1: 0.3})), 1);
  assert.equal(result('IFERROR(MATCH(1.00000000000002,B1,0),-1)', cells({B1: 1})), -1);
  const close = 0.0999999999999998;
  const borderline = cells({A1: close, B1: 0.1, B2: close});
  for (const range of ['B1', 'B1:B2']) {
    assert.throws(() => result(`IFERROR(MATCH(A1,${range},0),-1)`, borderline), /FORMULA_UNSUPPORTED/);
  }
  assert.equal(result('MATCH(8,B1:D1,0)', read), 2);
  assert.equal(result('MATCH(5,D1,0)', read), 1);
  assert.throws(() => result('MATCH("Папка ",A2:A3,0)', read), /FORMULA_NOT_FOUND/);
  assert.equal(result('IFERROR(MATCH("Маркер",A2:A3,0),-1)', read), -1);
});

test('INDEX addresses one scalar in a vector or matrix and propagates only selected cell errors', () => {
  const values = cells({A2: 0, B2: 8, C2: 9, A3: 11, B3: 12, C3: 13});
  const read = ref => {
    if (ref.r === 2 && ref.c === 2) throw fail('XLSX_FORMULA_DIV_ZERO');
    return values(ref);
  };
  assert.equal(result('INDEX(A2:A3,1)', read), 0);
  assert.equal(result('INDEX(A2:C2,3)', read), 9);
  assert.equal(result('INDEX(A2:C3,2,2)', read), 12);
  assert.equal(result('INDEX(A3:C3,1,3)', read), 13);
  assert.equal(result('INDEX(C4,1)', read), 0);
  assert.equal(result('IFERROR(INDEX(A2:C3,1,2),-5)', read), -5);
  assert.throws(() => result('INDEX(A2:C3,3,1)', read), /FORMULA_REF_ERROR/);
  assert.equal(result('IFERROR(INDEX(A2:C3,2,4),-9)', read), -9);
  assert.throws(() => result('IFERROR(INDEX(A2:A3,1),-9)', cells({A2: '007'})), /FORMULA_NON_NUMERIC/);
});

test('translated nested expressions retain anchors, quoted cell-like keys and all referenced regions', () => {
  const expression = `INDEX('Суми 2'!$D$2:$E$4,MATCH(A2,'Ключі 1'!$A$2:$A$4,0),MATCH("A2",'Суми 2'!$D$1:$E$1,0))`;
  const parsed = parse(expression, 1, 1);
  const expected = expression.replace('MATCH(A2,', 'MATCH(B3,');
  assert.equal(parsed.expression, expected);
  const refs = [];
  eachReference(parsed.tree, ref => refs.push([ref.sheet,ref.r,ref.c]),
    ({from,to}) => refs.push([from.sheet,from.r,from.c,to.r,to.c]));
  assert.deepEqual(refs, [['Суми 2',2,4,4,5],[undefined,3,2],['Ключі 1',2,1,4,1],['Суми 2',1,4,1,5]]);
  const read = cells({B3: 'папка','Ключі 1!A2': 'Зошит','Ключі 1!A3': 'Папка',
    'Суми 2!D1': 'Обсяг','Суми 2!E1': 'A2','Суми 2!E3': 20.5});
  assert.equal(evaluate(parsed.tree, read), 20.5);
});

test('approximate MATCH, wildcard matching and array results cannot pass verification through IFERROR', () => {
  const read = cells({A1:'A',A2:'B',B1:12,B2:11});
  for (const formula of ['MATCH(2,A1:A2)', 'MATCH(2,A1:A2,1)', 'MATCH(2,A1:A2,-1)',
    'MATCH(2,A1:B2,0)', 'MATCH("*",A1:A2,0)', 'INDEX(A1:B2,0,2)', 'INDEX(A1:B2,1,0)']) {
    assert.throws(() => result('IFERROR(' + formula + ',-7)', read), /FORMULA_UNSUPPORTED/, formula);
  }
  const noReads = () => assert.fail('Range limit must be checked before scanning');
  assert.throws(() => result('IFERROR(MATCH(2,A1:A1048576,0),-7)', noReads), /FORMULA_LIMIT/);
  const missing = () => { throw fail('XLSX_FORMULA_SHEET_NOT_FOUND'); };
  missing.validateSheet = missing;
  assert.throws(() => result('IFERROR(INDEX(Missing!A1:A3,1),-7)', missing), /SHEET_NOT_FOUND/);
  assert.throws(() => result('IFERROR(MATCH(1,A1:A2,0),-7)', () => { throw fail('XLSX_FORMULA_CYCLE'); }), /FORMULA_CYCLE/);
});
