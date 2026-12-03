const test=require('node:test');
const assert=require('node:assert/strict');
const {chooseSource}=require('../../src/services/xlsx/sourceCopy');
const source={fileId:'1'.repeat(24),storage:'private',originalName:'GPTiti_sort_range_test.xlsx'};
const other={...source,fileId:'2'.repeat(24),originalName:'Other.xlsx'};
const prompt='На аркуші «Копія листопада» застосуй автофільтр до діапазону A1:D3 і покажи лише рядки, де значення у стовпці B більше або дорівнює 3. Поверни файл під назвою GPTiti_filter_range_test.xlsx.';
const clear='На аркуші «Копія листопада» очисти фільтр у діапазоні A1:D3 і поверни файл під назвою GPTiti_clear_filter_test.xlsx.';
const base={sourceFileId:source.fileId,operation:'filter_range',sheetName:'Копія листопада',filterRange:'A1:D3'};
const apply={...base,filterMode:'apply',filterColumn:'B',filterOperator:'gte',filterValue:3,requestedFilename:'GPTiti_filter_range_test.xlsx'};
const reset={...base,filterMode:'clear',requestedFilename:'GPTiti_clear_filter_test.xlsx'};
const bound=text=>chooseSource(text,[source],[]);

test('binds native filter apply and clear to current, named, and prior workbook',()=>{
  for (const [message,plan] of [[prompt,apply],[clear,reset]]) {
    assert.deepEqual(bound(message),plan);
    assert.deepEqual(chooseSource(message,[],[{attachments:[other]},{attachments:[source]}]),plan);
    assert.deepEqual(chooseSource('У файлі «GPTiti_sort_range_test.xlsx» '+message,[other],[{attachments:[source]}]),plan);
    assert.deepEqual(chooseSource(message,[source,other],[]),{error:'XLSX_SOURCE_AMBIGUOUS'});
    assert.deepEqual(chooseSource(message,[],[]),{error:'XLSX_SOURCE_REQUIRED'});
  }
});

test('parses one explicit column with typed numeric or quoted text criterion',()=>{
  const expected={...base,sheetName:'Data',filterMode:'apply',filterColumn:'B'};
  for (const [message,op,value] of [
    ['On sheet Data, apply a filter to range $a$1 : $d$3 where column B >= 3.','gte',3],
    ['Apply an autofilter to range A1:D3 on sheet Data and show only rows where the value in column B is less than 5.','lt',5],
    ['На аркуші Data застосуй фільтр до діапазону A1:D3, де стовпець B більше за 3,50.','gt',3.5],
    ['На аркуші Data застосуй фільтр до A1:D3, де B ≤ -1,25.','lte',-1.25],
    ['На аркуші Data застосуй автофільтр у діапазоні A1:D3, де B дорівнює «Каштан».','eq','Каштан'],
    ['On sheet Data filter range A1:D3 by column B is 3.','eq',3],
    ['На аркуші Data відфільтруй A1:D3 за стовпцем B менше ніж 3.','lt',3],
    ['On sheet Data apply a filter to range A1:D3 where B equals "Other.xlsx".','eq','Other.xlsx'],
    ['На аркуші Data відфільтруй діапазон A1:D3, де B = «03» і поверни копію.','eq','03'],
  ]) assert.deepEqual(bound(message),{...expected,filterOperator:op,filterValue:value},message);
  assert.deepEqual(bound('Clear the filter from range A1:D3 on sheet Data.'),{...base,sheetName:'Data',filterMode:'clear'});
});

test('rejects incomplete, incompatible, multiple conditions and unsafe output names',()=>{
  for (const message of [
    'Apply a filter to range A1:D3 where B >= 3.',
    'On sheet Data apply a filter to range A1:D3.',
    'On sheet Data apply a filter to range A1:D3 where F >= 3.',
    'On sheet Data apply a filter to range A1:D3 where B < "3".',
    'On sheet Data apply a filter to range A1:D3 where B = 2 or C >= 5.',
    'On sheet Data apply a filter to range A1:D3 and delete rows where B >= 3.',
    'On sheet Data apply a filter to range A1:D3 where B contains "abc".',
    'On sheet Data apply a filter to range A1:D3 where B >= 1,000.',
    'On sheet Data reset the filter from A1:D3 where B >= 3.',
    'On sheet Data clear the filter in A1:D3 and sort by B.',
    'On sheet Data apply a filter to range A1:D3 where B >= 3 on sheet Other.',
    prompt.replace('GPTiti_filter_range_test.xlsx','«../bad.xlsx»'),
  ]) assert.deepEqual(bound(message),{error:'XLSX_FILTER_RANGE_SCOPE'},message);
});

test('keeps guidance, display-only queries and other workbook tools on their original routes',()=>{
  for (const message of [
    'How do I apply a filter to range A1:D3 where B >= 3 on sheet Data?',
    'On sheet Data do not clear the filter from range A1:D3.',
    'Filter the rows where quantity is three and show the results in chat.',
    'On sheet Data apply a filter to range A1:D3 where B >= 3 and display the results in chat.',
    'На аркуші Data покажи рядки діапазону A1:D3, де B >= 3.',
    'Filter A1:D3 on sheet Data where B = 3 and list the records in chat.',
    'Apply a filter to this photograph.',
  ]) assert.equal(bound(message),null,message);
  assert.equal(bound('On sheet Data replace "apply a filter" with "clear the filter".').operation,'find_replace');
  assert.equal(bound('On sheet "apply a filter" sort A1:D3 by B ascending.').operation,'sort_range');
});
