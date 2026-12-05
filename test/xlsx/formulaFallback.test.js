const test = require('node:test');
const assert = require('node:assert/strict');
const {chooseSource} = require('../../src/services/xlsx/sourceCopy');
const explicit = require('../../src/services/xlsx/explicitFormulaEdit');

const file = {storage:'private', fileId:'1234567890abcdef12345678', originalName:'input.xlsx'};
const header = 'Please update the attached workbook. ';
const write = 'Write =DATE(2024,B2,0) to O2 on the “Копія листопада” sheet.';
const output = ' Save the copy as GPTiti_dates_test.xlsx.';

function makeTurn(message) {
  return {message, xlsxEditPlan:chooseSource(message, [file], [])};
}

test('a formula-first instruction binds its attached workbook, sheet, cell and filename', () => {
  const turn = makeTurn(header + write + output);
  assert.equal(turn.xlsxEditPlan.sourceFileId, file.fileId);
  assert.equal(turn.xlsxEditPlan.requestedFilename, 'GPTiti_dates_test.xlsx');
  const plan = explicit.intent(turn);
  assert.equal(plan.sheet, 'Копія листопада');
  assert.equal(plan.target, 'O2');
  assert.deepEqual(plan.operations, [{type:'set_formula', range:'O2', formula:'=DATE(2024,B2,0)'}]);
  assert.equal(explicit.guardReason(turn), null);
});

test('a following blank restriction reaches inspection and stays outside formula targets', () => {
  const turn = makeTurn(header + write + ' Leave O3 blank.' + output);
  const plan = explicit.intent(turn);
  assert.deepEqual(plan.blanks, ['O3']);
  assert.equal(plan.target, 'O2:O3');
  assert.deepEqual(plan.operations.map(operation => operation.range), ['O2']);
});

test('a cell-first instruction with the workbook at the end keeps its blank and output name', () => {
  const writeCell = 'Please set cell B2 on the sheet “Sheet1” to =DATE(2024,2,29) in the attached workbook.';
  const turn = makeTurn(writeCell + ' Leave B3 blank. Return the file named output.xlsx.');
  assert.equal(turn.xlsxEditPlan.sourceFileId, file.fileId);
  assert.equal(turn.xlsxEditPlan.requestedFilename, 'output.xlsx');
  const plan = explicit.intent(turn);
  assert.equal(plan.sheet, 'Sheet1');
  assert.equal(plan.target, 'B2:B3');
  assert.deepEqual(plan.operations, [{type:'set_formula', range:'B2', formula:'=DATE(2024,2,29)'}]);
  assert.deepEqual(plan.blanks, ['B3']);
  assert.equal(explicit.guardReason(turn), null);
  for (const suffix of [' Leave B2 blank.', ' Only if B3 is blank.']) {
    const restricted = makeTurn(writeCell + suffix);
    assert.equal(explicit.intent(restricted), undefined);
    assert.equal(explicit.guardReason(restricted), 'XLSX_FORMULA_SCOPE_REQUIRED');
  }
});

test('a reordered edit keeps unknown qualifiers, negation and conflicting restrictions from becoming writes', () => {
  for (const request of [
    'Do not ' + write,
    'If B2 is positive, ' + write,
    write.replace('sheet.', 'sheet only if B2 is positive.'),
    write + ' Only do this if B2 is positive.',
    write + ' Leave O2 unchanged.',
    write.replace('to O2', 'to O2 or O3'),
  ]) {
    const turn = makeTurn(header + request + output);
    assert.equal(explicit.intent(turn), undefined, request);
    assert.equal(explicit.guardReason(turn), 'XLSX_FORMULA_SCOPE_REQUIRED', request);
  }
});
