const test = require('node:test');
const assert = require('node:assert/strict');
const {chooseSource} = require('../../src/services/xlsx/sourceCopy');

const workbook = {storage:'private',fileId:'111111111111111111111111',originalName:'Бюджет.xlsx'};
const other = {storage:'private',fileId:'222222222222222222222222',originalName:'notes.xlsx'};
const filename = 'GPTiti_find_replace_test.xlsx';
const prompt = 'На аркуші «Контроль» заміни в діапазоні B4:B6 усі клітинки з текстом «Зошит» на «Блокнот» і поверни файл під назвою GPTiti_find_replace_test.xlsx.';
const expected = {sourceFileId:workbook.fileId,operation:'find_replace',sheetName:'Контроль',
  replaceRange:'B4:B6',findText:'Зошит',replaceText:'Блокнот',requestedFilename:filename};
const bound = text => chooseSource(text,[workbook],[]);

test('binds the replacement, its scope and output name to the selected XLSX', () => {
  assert.deepEqual(bound(prompt),expected);
  assert.deepEqual(chooseSource(prompt,[],[{attachments:[other]},{attachments:[workbook]}]),expected);
  assert.deepEqual(chooseSource('У файлі «Бюджет.xlsx» '+prompt,[other],[{attachments:[workbook]}]),expected);
  assert.deepEqual(chooseSource(prompt,[workbook,other],[]),{error:'XLSX_SOURCE_AMBIGUOUS'});
  assert.deepEqual(chooseSource(prompt,[],[]),{error:'XLSX_SOURCE_REQUIRED'});
});

test('recognizes a whole sheet or a canonical A1 rectangle before or after the literals', () => {
  const base = {sourceFileId:workbook.fileId,operation:'find_replace',sheetName:'Контроль',findText:'a',replaceText:'b'};
  for (const text of [
    'На аркуші Контроль знайди й заміни «a» на «b».',
    'На аркуші Контроль знайди «a» і заміни його на «b».',
    'Заміни текст «a» на «b» на аркуші Контроль.',
    'Please find and replace "a" with "b" on worksheet "Контроль".',
    'On sheet Контроль find "a" and replace it with "b".',
    'On sheet Контроль replace all "a" with "b".',
    'На листе Контроль замени все ячейки с текстом «a» на «b».',
    'Na arkuszu Контроль zamień wszystkie komórki z tekstem «a» na «b».',
  ]) assert.deepEqual(bound(text),base,text);
  for (const text of [
    'У діапазоні $b$4:$b$6 на аркуші Контроль заміни «a» на «b».',
    'On sheet Контроль replace "a" with "b" in the range b4 : b6.',
    'Замініть на аркуші Контроль «a» на «b» в діапазоні B4:B6.',
    'На аркуші Контроль заміни в діапазоні B4:B6, усі клітинки з текстом «a» на «b».',
  ]) assert.deepEqual(bound(text),{...base,replaceRange:'B4:B6'},text);
});

test('keeps literal values exact and excludes them and the output filename from workbook selection', () => {
  const value = "e\u0301 «старе»"; // The first character is a decomposed accented e.
  const literal = bound('On sheet "replace all" replace "'+value+'" with " notes.xlsx ".');
  assert.equal(literal.findText,value);
  assert.equal(literal.replaceText,' notes.xlsx ');
  assert.equal(literal.sheetName,'replace all');
  assert.equal(bound('On sheet "Create workbook" replace "a" with "b".').sheetName,'Create workbook');
  assert.deepEqual(chooseSource('On sheet Data replace "notes.xlsx" with "PDF" and return file as notes.xlsx.',
    [workbook],[{attachments:[other]}]),{sourceFileId:workbook.fileId,operation:'find_replace',sheetName:'Data',
    findText:'notes.xlsx',replaceText:'PDF',requestedFilename:'notes.xlsx'});
  assert.equal(bound("On sheet Data replace 'O''Brien' with ''.").findText,"O'Brien");
  assert.equal(bound("On sheet Data replace 'O''Brien' with ''.").replaceText,'');
});

test('refuses incomplete and compound replacements rather than broadening them', () => {
  for (const text of [
    'Replace "old" with "new".',
    'On sheet Data replace "" with "x".',
    'On sheet Data replace "a" with "b" and delete row 2.',
    'In visible rows only, on sheet Data replace "a" with "b".',
    'On sheet Data replace "a" with "b" ignoring case.',
    'On sheet Data replace "a" with "b" on another sheet.',
    'On sheet Data replace all cells with text old with new.',
    'On sheet Data replace "a" with "b" on sheet Other.',
    'On sheet Data replace "a" with "b" in range A1:C4 in range B1:B2.',
    prompt.replace('B4:B6','XFE2:XFE4'),
    prompt.replace('B4:B6','C4:A2'),
    prompt.replace('B4:B6','0:A2'),
    prompt.replace('B4:B6','B4:B6,D1:D5'),
    prompt.replace(filename,'«../bad.xlsx»'),
    prompt.replace('Зошит','\u0000'),
    prompt.replace('Блокнот','x'.repeat(32768)),
  ]) assert.deepEqual(bound(text),{error:'XLSX_FIND_REPLACE_SCOPE'},text.slice(0,120));
});

test('leaves explanations, negatives, searches and ordinary numeric or cell edits on their existing routes', () => {
  for (const text of ["On sheet Data, don't replace 'yes' with 'no'.",
    'Як мені на аркуші Data заміни «a» на «b»?',
    'На аркуші Data не заміни «a» на «b».',
    'If approved, on sheet Data replace "a" with "b".',
    'Знайди текст «a» на аркуші Data.']) assert.equal(bound(text),null,text);
  for (const text of ['На аркуші Data заміни в клітинці C3 3 на 4.',
    'На аркуші Data заміни «a» на «b» в комірці C4.',
    'На аркуші Data заміни текст «a» на «b» в комірці C4.',
    'On sheet Data replace "a" with "b" in cell A3.',
    'У книзі заміни всі ціни на 7 та поверни копію.']) assert.deepEqual(bound(text),{sourceFileId:workbook.fileId},text);
  assert.equal(bound('На аркуші Data протягни B2:B4 вниз.').operation,'fill_range');
  assert.equal(chooseSource('Replace "yes" with "no".',[],[]),null);
});
