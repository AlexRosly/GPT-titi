const test = require('node:test');
const assert = require('node:assert/strict');
const {parse, evaluate} = require('../../src/services/xlsx/formula');

function result(expression, date1904 = false) {
  const read = () => assert.fail('This expression has no cell references');
  read.date1904 = date1904;
  return evaluate(parse(expression).tree, read);
}

test('DATE handles Gregorian leap years, rollover, truncated arguments and legacy two-digit years', () => {
  const dates = [
    ['DATE(2024,2,29)', 45351],
    ['DATE(2024,3,0)', 45351],
    ['DATE(2023,2,29)', 44986],
    ['DATE(2024,0,31)', 45291],
    ['DATE(2024,13,1)', 45658],
    ['DATE(2100,2,29)', 73110],
    ['DATE(100,2,29)', 36585],
    ['DATE(2024.9,2.9,29.9)', 45351],
  ];
  for (const [expression, serial] of dates) {
    assert.equal(result(expression), serial, expression);
    assert.equal(result(expression, true), serial - 1462, expression);
  }
});

test('date parts use the workbook epoch, including Excel 1900 day zero and fictitious leap day', () => {
  function parts(serial, date1904 = false) {
    return ['YEAR','MONTH','DAY'].map(name => result(name + '(' + serial + ')', date1904));
  }
  assert.deepEqual(parts(0), [1900, 1, 0]);
  assert.deepEqual(parts(1), [1900, 1, 1]);
  assert.deepEqual(parts(59.75), [1900, 2, 28]);
  assert.deepEqual(parts(60.5), [1900, 2, 29]);
  assert.deepEqual(parts(61), [1900, 3, 1]);
  assert.equal(result('DATE(1900,2,29)'), 60);
  assert.equal(result('DATE(1900,3,1)'), 61);
  assert.deepEqual(parts(0, true), [1904, 1, 1]);
  assert.deepEqual(parts(59.75, true), [1904, 2, 29]);
  assert.deepEqual(parts(60, true), [1904, 3, 1]);
  assert.deepEqual(parts(2958465.5), [9999, 12, 31]);
  assert.deepEqual(parts(2957003.5, true), [9999, 12, 31]);
  assert.equal(result('DATE(9999,12,31)', true), 2957003);
});

test('IFERROR handles invalid serials and dates while unsupported date expressions stay unverified', () => {
  for (const [expression, date1904] of [
    ['DATE(-1,1,1)', false], ['DATE(10000,1,1)', false], ['DATE(9999,12,32)', false],
    ['YEAR(-1)', false], ['MONTH(2958466)', false], ['DAY(2957004)', true],
    ['DATE(1903,12,31)', true],
  ]) {
    assert.equal(result('IFERROR(' + expression + ',-7)', date1904), -7, expression);
  }
  for (const expression of [
    'DATE(2024,2)', 'YEAR(45351,1)', 'MONTH(A1:A2)', 'DAY("2024-02-29")', 'TODAY()', 'NOW()',
    'DATE(2024,1,32768)', 'DATE(2024,-32768,5)', 'DATE(2024,1,0.9999999999999999)', 'DAY(45292.99999999999)',
  ]) {
    assert.throws(() => result('IFERROR(' + expression + ',-7)'), /FORMULA_UNSUPPORTED/, expression);
  }
});
