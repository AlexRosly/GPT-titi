const test = require('node:test');
const assert = require('node:assert/strict');
const {chooseSource, publication, matchesFile} = require('../../src/services/xlsx/sourceCopy');
const workbook = (fileId, originalName) => ({storage:'private', fileId, originalName});
const earlier = workbook('a', 'budget.xlsx'), latest = workbook('b', 'updated.xlsx');
const history = [earlier, latest].map(f => ({role:'assistant', attachments:[f]}));
const request = 'У попередній книзі зміни кількість папок із 3 на 2 та поверни оновлену копію.';

test('binds a previous or attached workbook, preserving the original filename for source selection', () => {
  assert.deepEqual(chooseSource(request, [], history), {sourceFileId:'b'});
  assert.deepEqual(chooseSource('Зміни кількість папок на 2 і поверни оновлену копію', [], history), {sourceFileId:'b'});
  assert.deepEqual(chooseSource(request, [earlier], history), {sourceFileId:'a'});
  assert.deepEqual(chooseSource('У BUDGET.xlsx зміни B2. Поверни updated.xlsx', [], history), {sourceFileId:'a'});
  assert.deepEqual(chooseSource('Change B2 in the previous workbook and save as budget.xlsx', [], history), {sourceFileId:'b'});
  assert.deepEqual(chooseSource('Change B2 and return a copy', [], [...history,{attachments:[workbook('c','note.docx')]}]),null);
  assert.deepEqual(chooseSource("Change B2 in the previous workbook. Don't create a new workbook.", [], history), {sourceFileId:'b'});
  assert.deepEqual(chooseSource('Set B2 to 2', [earlier], []), {sourceFileId:'a'});
});
test('missing and ambiguous source requests do not select a workbook by guesswork', () => {
  assert.equal(chooseSource(request, [], []).error, 'XLSX_SOURCE_REQUIRED');
  assert.equal(chooseSource(request, [], [{attachments:[earlier, latest]}]).error, 'XLSX_SOURCE_AMBIGUOUS');
  assert.equal(chooseSource('Edit missing.xlsx', [], history).error, 'XLSX_SOURCE_REQUIRED');
  assert.equal(chooseSource('Edit budget.xlsx.xlsx', [], history).error, 'XLSX_SOURCE_REQUIRED');
  assert.equal(chooseSource('Edit the original workbook', [], history).error, 'XLSX_SOURCE_AMBIGUOUS');
  assert.equal(chooseSource('Edit my-budget.xlsx', [], history).error, 'XLSX_SOURCE_REQUIRED');
  assert.equal(chooseSource('Edit budget.xlsx', [], [...history,{attachments:[workbook('c','budget.xlsx')]}]).error, 'XLSX_SOURCE_AMBIGUOUS');
});
test('explicit formula requests bind the same source, workbook version and output name across languages', () => {
  const {requests,filename} = require('./multilingualDateCases');
  const sourceTerms = {
    uk:['прикріпленій','попередній'], en:['attached','previous'], pl:['załączonym','poprzednim'],
    de:['angehängten','vorherigen'], ar:['المرفق','السابق'], mixed:['прикріпленій','попередній'],
  };
  const output = 'Ergebnis_Łódź_٢.xlsx';
  const olderOutput = workbook('c',output);
  const prior = [{attachments:[olderOutput]}, ...history];
  for (const [language,request] of Object.entries(requests)) {
    const message = request.replace(filename,output);
    const previous = message.replace(...sourceTerms[language]);
    assert.deepEqual(chooseSource(message,[earlier],prior), {sourceFileId:'a',requestedFilename:output}, language);
    assert.deepEqual(chooseSource(message,[],prior), {error:'XLSX_SOURCE_REQUIRED'}, language);
    assert.deepEqual(chooseSource(previous,[],prior), {sourceFileId:'b',requestedFilename:output}, language);
    assert.deepEqual(chooseSource(previous,[earlier],prior), {sourceFileId:'a',requestedFilename:output}, language);
    assert.deepEqual(chooseSource(message,[earlier,latest],prior), {error:'XLSX_SOURCE_AMBIGUOUS'}, language);
    assert.deepEqual(chooseSource(previous,[],[{attachments:[earlier,latest]}]), {error:'XLSX_SOURCE_AMBIGUOUS'}, language);
  }
});
test('quoting or asking about a formula edit does not bind a source for a write', () => {
  const {requests} = require('./multilingualDateCases');
  for (const [language,lead] of Object.entries({
    uk:'Поясни цей приклад. ', en:'Explain the following example. ', pl:'Wyjaśnij ten przykład. ',
    de:'Erkläre dieses Beispiel. ', ar:'اشرح هذا المثال. ', mixed:'Опиши цей приклад. ',
  })) {
    assert.equal(chooseSource(lead+requests[language],[earlier],[]), null, language);
  }
  for (const message of ['Do not change cell B2 to =SUM(1,2) in the attached workbook.',
    'On sheet “Data”: explain what =SUM(B2:B3) does.',
    'На аркуші «Дані»: поясни, як працює =DATE(2024,B2,0).',
    'Nie zmień B2 na =SUM(1,2) w tym skoroszycie.']) {
    assert.equal(chooseSource(message,[earlier],[]), null, message);
  }
  for (const message of ['If the attached workbook has any negative numeric values in column B, change them to 0.',
    'Analyze the attached workbook, then change A2 to 4.',
    'Analyze “change B3 to 10”, then change A2 to 4.']) {
    assert.deepEqual(chooseSource(message,[earlier],[]), {sourceFileId:'a'}, message);
  }
});
test('a free-form edit binds the workbook before a localized formula can be rewritten by a model', () => {
  const explicit = require('../../src/services/xlsx/explicitFormulaEdit');
  const prompt = 'Die angehängte Excel-Datei: Bitte tragen Sie auf dem Blatt „Sheet1“ in B2 die Formel =SUMME(A2; 1,5) ein. Speichern Sie sie als output.xlsx.';
  const plan = chooseSource(prompt,[earlier],history);
  assert.deepEqual(plan,{sourceFileId:'a',requestedFilename:'output.xlsx'});
  assert.equal(explicit.guardReason({message:prompt,xlsxEditPlan:plan}), 'XLSX_FORMULA_LOCALE_UNSUPPORTED');
  assert.deepEqual(chooseSource(prompt,[],history), {error:'XLSX_SOURCE_REQUIRED'});
  assert.equal(chooseSource('Wie trage ich in der angehängten Excel-Datei die Formel =SUMME(A2; 1,5) in B2 ein?',[earlier],history), null);
  assert.equal(chooseSource(prompt.replace('die Formel','keine Formel'),[earlier],history), null);
  const typo = require('./multilingualDateCases').requests.de.replace('auf dem Blatt','auf dem Blat');
  const source = chooseSource(typo,[earlier],history);
  assert.equal(source.sourceFileId,'a');
  assert.equal(explicit.guardReason({message:typo,xlsxEditPlan:source}), 'XLSX_FORMULA_SCOPE_REQUIRED');
});
test('conditional formula edits bind the original workbook and the explicitly named output copy', () => {
  const policy = require('../../src/services/xlsx/policy');
  const artifacts = require('../../src/services/files/artifacts');
  const edit = 'У попередній книзі на аркуші «Копія листопада» зміни клітинки E2:F3. Для E2:E3 запиши формулу =IF(B2>=3,D2,0), для F2:F3 запиши формулу =IFERROR(D2/(B2-2),-1). Формули наведено для рядка 2. У рядку 3 змісти відносні посилання на один рядок вниз.';
  const filename = 'GPTiti_if_iferror_test.xlsx';
  const message = edit + ' Поверни файл під назвою ' + filename + '.';
  for (const [attached, source] of [[[],latest], [[earlier],earlier]]) {
    const plan = chooseSource(message, attached, history);
    assert.deepEqual(plan, {sourceFileId:source.fileId, requestedFilename:filename});
  }
  const tools = policy.toolsForTurn({xlsxEditPlan:chooseSource(message, [], history)});
  assert.deepEqual(tools.map(t => t.function.name), ['inspect_xlsx','edit_xlsx']);
  for (const tool of [tools[1], artifacts.toolOptions({filename}).tools[0], artifacts.autoToolOptions().tools[0]]) {
    assert.match(tool.function.description, /IF\(test,/);
    assert.match(tool.function.description, /IFERROR\(expression,/);
  }
  const operations = [
    {type:'set_formula',range:'E2:E3',formula:'=IF(B2>=3,D2,0)'},
    {type:'set_formula',range:'F2:F3',formula:'=IFERROR(D2/(B2-2),-1)'},
  ];
  const action = {fileId:'a'.repeat(24),sourceChecksum:'b'.repeat(64),selectionId:'c'.repeat(64),filename,expectedRows:2,operations};
  assert.deepEqual(policy.parse('edit_xlsx', JSON.stringify(action)), action);
  for (const suffix of [' Не поверни файл під назвою old.xlsx.', ' «Поверни файл під назвою old.xlsx».', ' Якщо можеш, поверни файл під назвою old.xlsx.']) {
    assert.deepEqual(chooseSource(edit + suffix, [], history), {sourceFileId:latest.fileId});
  }
});
test('new workbooks, analysis questions and requests for other output formats keep their existing routes', () => {
  for (const message of ['Створи Excel з формулами', 'У попередній книзі поясни формулу в B2.',
    'Як мені змінити кількість у попередній книзі?', 'How can I change this workbook?', 'Explain the change in the spreadsheet.',
    'Create a new workbook and change the header to Title.', 'Створи Excel і зміни кількість у щойно створеній книзі.',
    'Зміни заголовок у звіті DOCX і поверни копію.', 'Які зміни в попередній книзі?']) {
    assert.equal(chooseSource(message, [], history), null, message);
  }
});
test('publication requires a completed job, matching reference, source identity and the checksum of the output bytes', () => {
  const report = {sourceChecksum:'abc',resultChecksum:'def',structuralChecksPassed:true,otherPartsByteIdentical:true,processedRows:3,changed:1};
  const files = [{fileId:'f',name:'copy.xlsx'}];
  const turn = {turnId:'t',attempt:2,xlsxEditPlan:{sourceFileId:'b',sourceChecksum:'abc'},
    providerResult:{computation:{status:'completed',kind:'document',files}},computeState:{files,pending:false,documentJob:{active:false,state:'completed',report}}};
  const file = {resultKey:'t:2:compute:document-job',checksum:'def',originalName:'copy.xlsx',
    mimetype:require('../../src/services/files/office').mimes.xlsx,documentEdit:{sourceFileId:'b',...report}};
  assert.equal(publication(turn).computation.status,'completed');
  assert.equal(matchesFile(turn,file),true);
  for (const altered of [{resultKey:'t:1:compute:document-job'}, {checksum:'different'},
    {documentEdit:{...file.documentEdit,sourceFileId:'a'}}, {documentEdit:{...file.documentEdit,otherPartsByteIdentical:false}}, {documentEdit:null}]) {
    assert.equal(matchesFile(turn,{...file,...altered}), false);
  }
  for (const altered of [{providerResult:{artifact:{filename:'regenerated.xlsx'}}}, {responseState:{pending:true}},
    {xlsxEditPlan:{sourceFileId:'b',sourceChecksum:'old'}}, {computeState:{}}, {cancelRequestedAt:new Date()},
    {providerResult:{computation:{status:'completed',files:[{fileId:'other'}]}}}]) {
    const result = publication({...turn,...altered}).computation;
    assert.equal(result.status,'partial');
    assert.deepEqual(result.files,[]);
  }
  assert.equal(publication({}),null);
});

test('the action rejects another available workbook or changed source bytes before inspection', async t => {
  const policy = require('../../src/services/xlsx/policy');
  const store = require('../../src/services/files/store');
  t.mock.method(policy,'enabled',() => true);
  const source = '1234567890abcdef12345678', other = 'abcdef1234567890abcdef12';
  const turn = {xlsxEditPlan:{sourceFileId:source,sourceChecksum:'old'}, computeState:{files:[]}};
  const available = [source, other].map(fileId => ({fileId}));
  function inspect(fileId) {
    const call = {function:{name:'inspect_xlsx',arguments:JSON.stringify({fileId,sheet:null,range:null,where:null,offset:0})}};
    return require('../../src/services/xlsx/action').run({turn,model:{},call,available});
  }
  const owned = t.mock.method(store,'owned',async () => ({originalName:'source.xlsx',size:100,checksum:'different'}));
  await assert.rejects(inspect(other), {fileError:'XLSX_SOURCE_MISMATCH'});
  assert.equal(owned.mock.callCount(),0);
  await assert.rejects(inspect(source), {fileError:'XLSX_SOURCE_CHANGED'});
});
