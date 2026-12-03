const test=require('node:test');
const assert=require('node:assert/strict');
const {chooseSource}=require('../../src/services/xlsx/sourceCopy');

const book={storage:'private',fileId:'111111111111111111111111',originalName:'Кошторис.xlsx'};
const other={storage:'private',fileId:'222222222222222222222222',originalName:'Other.xlsx'};
const prompt='На аркуші «Копія листопада» відсортуй рядки діапазону A2:D3 за стовпцем B за спаданням і поверни файл під назвою GPTiti_sort_range_test.xlsx.';
const bound=text=>chooseSource(text,[book],[]);
const expected={sourceFileId:book.fileId,operation:'sort_range',sheetName:'Копія листопада',sortRange:'A2:D3',sortColumn:'B',direction:'desc',requestedFilename:'GPTiti_sort_range_test.xlsx'};

test('binds sort scope and filename to current, named or previous XLSX',()=>{
  assert.deepEqual(bound(prompt),expected);
  assert.deepEqual(chooseSource(prompt,[],[{attachments:[other]},{attachments:[book]}]),expected);
  assert.deepEqual(chooseSource('У файлі «Кошторис.xlsx» '+prompt,[other],[{attachments:[book]}]),expected);
  assert.deepEqual(chooseSource(prompt,[book,other],[]),{error:'XLSX_SOURCE_AMBIGUOUS'});
  assert.deepEqual(chooseSource(prompt,[],[]),{error:'XLSX_SOURCE_REQUIRED'});
});

test('binds a numeric or text column to the same absolute A1 rectangle, with an explicit direction',()=>{
  const base={sourceFileId:book.fileId,operation:'sort_range',sheetName:'Data',sortRange:'AA2:AD12',sortColumn:'AB',direction:'asc'};
  for (const text of [
    'На аркуші Data відсортуйте діапазон $aa$2 : $ad$12 за колонкою $ab за зростанням.',
    'Відсортуй рядки в діапазоні AA2:AD12 на аркуші Data за стовпчиком AB у порядку зростання.',
    'Please sort the rows in the range AA2:AD12 by column AB in ascending order on sheet Data.',
    'On sheet Data, sort AA2:AD12 by AB, ascending.',
    'Please sort AA2:AD12 ascending by column AB on sheet Data.',
    'На аркуші Data відсортуй AA2:AD12 за зростанням за значеннями стовпця AB.',
    'На листе Data отсортируй строки диапазона AA2:AD12 по столбцу AB по возрастанию.',
    'Na arkuszu Data posortuj wiersze z zakresu AA2:AD12 według kolumny AB rosnąco.',
  ]) assert.deepEqual(bound(text),base,text);
  assert.deepEqual(bound('Sort AA2:AD12 by AB desc on sheet "Create workbook".'),{...base,sheetName:'Create workbook',direction:'desc'});
  assert.deepEqual(bound('On sheet Sort sort AA2:AD12 by AB asc.'),{...base,sheetName:'Sort'});
  assert.deepEqual(chooseSource('On sheet "Other.xlsx" sort AA2:AD12 by AB asc and return the file as Other.xlsx.',
    [book],[{attachments:[other]}]),{...base,sheetName:'Other.xlsx',requestedFilename:'Other.xlsx'});
});

test('rejects malformed, ambiguous and compound sort commands before editing',()=>{
  for (const text of [
    'Sort range A2:D3 by B descending.',
    'On sheet Data sort all rows by B descending.',
    'On sheet Data sort A2:D3 by B.',
    'On sheet Data sort A2:D3 descending.',
    'On sheet Data sort A2:D3 by B ascending then by C descending.',
    'On sheet Data sort A2:D3 by B ascending and filter out blanks.',
    'On sheet Data sort A2:D3 by B ascending on sheet Other.',
    'On sheet Data sort only visible rows in range A2:D3 by B descending.',
    'On sheet Data sort range A1:D5 by B descending, excluding the header.',
    'On sheet Data sort range A1:D3,A9:D11 by B descending.',
    'On sheet Data sort range A1:D4 by column B3 descending.',
    'On sheet Data sort range A2:D4 by column E descending.',
    'On sheet Data sort range D3:A2 by column B descending.',
    'On sheet Data sort range XFD2:XFE3 by column XFD descending.',
    prompt.replace('GPTiti_sort_range_test.xlsx','«../escape.xlsx»'),
  ]) assert.deepEqual(bound(text),{error:'XLSX_SORT_RANGE_SCOPE'},text);
});

test('preserves explanations, negations, non-spreadsheet sorts and unrelated structural routes',()=>{
  for (const text of [
    'On sheet Data, do not sort A2:C4 by column B ascending.',
    "Please don't sort rows by column B on sheet Data.",
    'How can I sort range A2:C4 by B descending on sheet Data?',
    'What happens when I sort A2:C4 by B descending on sheet Data?',
    'On sheet Data sort A2:C4 by B descending and display the result in chat.',
    'If the rows are stale, sort A2:C4 on sheet Data by B descending.',
    'Покажи, як на аркуші Data відсортуй рядки A2:C4 за стовпцем B за зростанням.',
    'Sort these groceries alphabetically.',
    'On sheet Data list rows in ascending order.',
  ]) assert.equal(bound(text),null,text);
  assert.equal(bound('On sheet Data replace "sort rows" with "sort again".').operation,'find_replace');
  assert.equal(bound('On sheet "Sort items" fill range A2:A4 down.').operation,'fill_range');
});
