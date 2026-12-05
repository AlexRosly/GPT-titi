// Bind explicit edits of a previous or attached workbook to an immutable source at admission.
const store = require('../files/store');
const {safeErrorCode} = require('../files/validation');
const {languageForTurn, replyLanguage} = require('../documentJobs/responseLanguage');
const normalize = text => text.normalize('NFC').toLowerCase();
const isWorkbook = file => file?.storage === 'private' && file.fileId && /\.xlsx$/i.test(file.originalName);
const word = pattern => new RegExp(`(?<![\\p{L}\\p{N}_])(?:${pattern})(?![\\p{L}\\p{N}_])`, 'u');
const edit = word('зміни|змініть|заміни|замініть|виправ|виправте|онови|оновіть|відредагуй|измени|измените|замени|замените|исправь|обнови|change|edit|update|replace|correct|set|zmień|popraw|zaktualizuj');
// A source can be identified even when the proposed formula spelling or layout needs clarification.
const formulaAction = word('запиши|внеси|впиши|введи|enter|write|put|wpisz|wprowadź|wstaw|ändere|bearbeite|trage|schreibe|(?:ändern|tragen|schreiben|setzen)\\s+sie|عدّل|عدل|غيّر|غير|اكتب|أدخل|ضع');
const formulaLiteral = /=\s*(?:[\p{L}_][\p{L}\p{N}_.]*\s*\(|[\d$("'\-+]|[a-z]{1,3}\d)/iu;
const cellAddress = /(?<![\p{L}\p{N}_])\$?[a-z]{1,3}\$?[1-9]\d*(?![\p{L}\p{N}_])/iu;
const attachedQualifier = word('attached|прикріпленій|załączon(?:ym|ej)|angehängte[nrsm]?|beigefügte[nrsm]?|المرفق');
const guidance = /(?:поясни,? як |як (?:мені )?(?:змінити|замінити|виправити)|які зміни|про зміни|опиши зміни|покажи зміни|объясни|как (?:мне )?(?:изменить|заменить)|what (?:would|will) change|(?:describe|explain|summari[sz]e) (?:the |every |each )?change|how (?:do|can|would|to) (?:i |you )?(?:change|edit|update)|explain how|jak (?:mogę )?zmienić)/u;
const create = word('створи|створіть|создай|создайте|create|make|utwórz');
const workbook = word('книз[іе]|книг[аиуеою]+|таблиц[яіюеыау]+|workbook|spreadsheet|skoroszyt\\p{L}*|skoroszycie|arbeitsmappe|المصنف|excel|xlsx');
const copy = word('копію|копию|copy|kopię');
const otherFormat = word('pdf|docx|pptx|csv|zip|png|word|powerpoint');
const original = word('початковій|початкову|оригінальній|першій|исходной|первой|original|initial|first-ever');
const outputClause = /(?<![\p{L}\p{N}_])(?:поверни|поверніть|збережи|верни|сохрани|return|save|назви|назови|назвою|названием|named|name the copy|zapisz|zwróć|gib|speichere|speichern\s+sie|أعد|احفظ)\s/iu;

function bindOne(candidates, plan, error) {
  const ids = [...new Set(candidates.map(file => String(file.fileId)))];
  if (ids.length !== 1) return {error:ids.length ? 'XLSX_SOURCE_AMBIGUOUS' : 'XLSX_SOURCE_REQUIRED'};
  return error ? {error} : {sourceFileId:ids[0], ...plan};
}

function chooseSource(message, attached, prior) {
  if (typeof message !== 'string') return null;
  const text = normalize(message);
  const sheetRequest = require('./sheetRequest');
  const formulaRequest = require('./formulaRequest');
  const scope = formulaRequest.envelope(message);
  const groups = [attached, ...prior.slice().reverse().map(m => m.attachments || [])];
  if (scope && scope.body.includes('=') &&
      (scope.target || formulaRequest.instruction(formulaRequest.clauses(scope.body)[0] || '')?.op)) {
    // The scoped header names a worksheet. Sheet titles, formula literals and the output name
    // are not input filenames. A freshly attached copy takes priority on a follow-up turn.
    const group = scope.sourceKind === 'attached' ? attached : groups.find(items => items.some(isWorkbook));
    return bindOne((group || []).filter(isWorkbook), scope.filename && {requestedFilename:scope.filename});
  }
  const structure = sheetRequest.match(message);
  if (structure?.ignored) return null;
  const context = structure ? normalize(structure.sourceText) : text;
  if (guidance.test(context) || otherFormat.test(context)) return null;
  const hasFormula = !structure && formulaLiteral.test(text) && cellAddress.test(text);
  const action = structure?.action || sheetRequest.findEditInstruction(text,edit) ||
    (hasFormula && sheetRequest.findEditInstruction(text,formulaAction));
  if (!action) return null;
  const creating = text.match(create);
  const boundSheetCommand = ['find_replace','sort_range','filter_range'].includes(structure?.plan.operation) && !structure.error;
  if (!boundSheetCommand && creating && creating.index < action.index) {
    const initial = text.slice(creating.index, action.index);
    if (workbook.test(initial) && !copy.test(initial)) return null;
  }
  const latestAttachments = groups.find(group => group.length) || [];
  // An output basename after “save as” or “поверни” does not identify the input.
  const rest = text.slice(action.index + action[0].length);
  const sourceText = structure ? normalize(structure.sourceText) : text.slice(0, action.index + action[0].length) + rest.split(outputClause, 1)[0];
  const mentionsFilename = /\.xlsx(?![\p{L}\p{N}_])/u.test(sourceText);
  const attachmentContext = latestAttachments.length && latestAttachments.every(isWorkbook) && (attached.length || copy.test(text) || structure);
  const sheetInstruction=['rename_sheet','copy_sheet','move_sheet','copy_range','fill_range'].includes(structure?.plan.operation) ||
    (['find_replace','sort_range','filter_range'].includes(structure?.plan.operation) || require('./policy').structureFor(structure?.plan)?.field) && Boolean(structure.plan.sheetName);
  if (!sheetInstruction && !mentionsFilename && !workbook.test(text) && !attachmentContext) return null;
  // A new attachment takes precedence. An explicit older basename can select an earlier turn.
  const named = group => group.filter(f => {
    const name = normalize(f.originalName);
    let pos = sourceText.indexOf(name);
    while (pos >= 0) {
      const tail = sourceText.slice(pos + name.length);
      if ((!pos || !/[\p{L}\p{N}_.-]/u.test(sourceText[pos - 1])) && !/^(?:[\p{L}\p{N}_-]|\.[\p{L}\p{N}])/u.test(tail)) return true;
      pos = sourceText.indexOf(name, pos + name.length);
    }
    return false;
  });
  let candidates;
  if (mentionsFilename) {
    candidates = named(attached.filter(isWorkbook));
    if (!candidates.length) candidates = named(groups.flat().filter(isWorkbook));
  } else if (hasFormula && attachedQualifier.test(sourceText)) {
    candidates = attached.filter(isWorkbook);
  } else if (!attached.some(isWorkbook) && original.test(sourceText)) {
    candidates = groups.flat().filter(isWorkbook);
  } else {
    const group = groups.find(items => items.some(isWorkbook));
    candidates = group?.filter(isWorkbook) || [];
  }
  const requestedFilename = !structure && (sheetRequest.requestedCopyName(message) ||
    (hasFormula && formulaRequest.requestedOutput(message)?.filename));
  return bindOne(candidates, requestedFilename ? {requestedFilename} : structure?.plan, structure?.error);
}

async function atAdmission({message, attached, prior, model, user, session, outputFile, webPlan}) {
  if (webPlan || outputFile && !/\.xlsx$/i.test(outputFile.filename)) return null;
  const source = chooseSource(message, attached, prior);
  if (!source) return null;
  let error = source.error;
  if (!error && !require('./policy').enabled(model)) error = 'XLSX_EDIT_DISABLED';
  if (!error) {
    try {
      const file = await store.owned(user, source.sourceFileId, {session});
      const plan = {...source, sourceChecksum:file.checksum};
      if (!source.operation) plan.responseLanguage = replyLanguage(message, prior);
      return plan;
    } catch (e) {
      if (e.fileError !== 'FILE_NOT_FOUND') throw e;
      error = 'XLSX_SOURCE_REQUIRED';
    }
  }
  throw Object.assign(new Error(error), {protocolError:require('../chatDeliveryV2/protocol').errorFor(error)});
}

function unverified(turn, rawReason) {
  const reason = safeErrorCode(rawReason) || 'XLSX_COPY_UNVERIFIED';
  const state = turn.computeState || {};
  const structureMessages = {
    XLSX_SHEET_EXISTS:'У книзі вже є аркуш із такою назвою. Вкажіть іншу назву.',
    XLSX_WORKBOOK_PROTECTED:'Структура книги захищена або в ній ведеться журнал змін. Потрібна копія, у якій дозволено додавати аркуші.',
    XLSX_STRUCTURE_DEPENDENCY:'У книзі є формули, результат яких може змінитися від додавання аркуша. Редактор не зміг перевірити їх перерахунок.',
    XLSX_STRUCTURE_METADATA:'Редактор не зміг перевірити каталог аркушів у цій книзі.',
  };
  const renameMessages = {
    XLSX_SHEET_NOT_FOUND:'У книзі не знайдено аркуша з указаною початковою назвою.',
    XLSX_RENAME_UNCHANGED:'Аркуш уже має вказану назву.',
    XLSX_RENAME_DEPENDENCY:'У книзі є залежність від назви аркуша, яку редактор не може перевірити після перейменування.',
    XLSX_WORKBOOK_PROTECTED:'Структура книги захищена або в ній ведеться журнал змін. Для перейменування потрібна книга з доступною зміною структури.',
  };
  const copyMessages = {
    XLSX_SHEET_NOT_FOUND:'У книзі не знайдено аркуша, з якого потрібно зробити копію.',
    XLSX_COPY_RELATED:'Аркуш містить пов’язаний об’єкт, який редактор поки не може відтворити в окремій копії.',
    XLSX_COPY_DEPENDENCY:'Редактор не зміг перевірити залежності формул після створення копії аркуша.',
  };
  const moveMessages = {
    XLSX_SHEET_NOT_FOUND:'У книзі немає аркуша, який потрібно перемістити.',
    XLSX_MOVE_ANCHOR_NOT_FOUND:'У книзі немає аркуша, відносно якого потрібно виконати переміщення.',
    XLSX_MOVE_SAME_SHEET:'Для позиції «перед» або «після» вкажіть інший аркуш книги.',
    XLSX_MOVE_DEPENDENCY:'У книзі є формула, результат якої може залежати від порядку вкладок. Редактор не зміг перевірити її результат після переміщення.',
    XLSX_WORKBOOK_PROTECTED:'Структуру книги захищено або ввімкнено журнал змін. Для переміщення потрібна книга з доступною зміною структури.',
  };
  const insertMessages = {
    XLSX_SHEET_NOT_FOUND:'У книзі немає аркуша з указаною назвою.',
    XLSX_INSERT_OVERFLOW:'Після вставлення дані або посилання вийшли б за останній рядок Excel.',
    XLSX_INSERT_DEPENDENCY:'Книга містить формулу або пов’язаний об’єкт, для якого редактор поки не може перевірити вставлення рядків.',
    XLSX_WORKBOOK_PROTECTED:'Структуру книги або потрібний аркуш захищено від редагування.',
  };
  const columnMessages = {
    XLSX_SHEET_NOT_FOUND:'У книзі немає вказаного аркуша.',
    XLSX_WORKBOOK_PROTECTED:'Книга або аркуш захищені від структурних змін.',
    XLSX_COLUMN_OVERFLOW:'Вставлення посуває клітинки, формат або посилання за межу XFD.',
    XLSX_COLUMN_TABLE:'Вибраний стовпець усередині структурованої таблиці Excel. Для нового поля таблиці потрібен заголовок.',
    XLSX_INSERT_DEPENDENCY:'Книга містить формулу або об’єкт, для якого редактор не зміг перевірити зсув стовпців.',
  };
  const deleteMessages = {
    XLSX_SHEET_NOT_FOUND:'У книзі немає аркуша з указаною назвою.',
    XLSX_WORKBOOK_PROTECTED:'Книгу або вибраний аркуш захищено від редагування.',
    XLSX_DELETE_TABLE_BOUNDARY:'Виділення охоплює заголовок, підсумок або всі записи таблиці Excel. Редактор не змінив таблицю.',
    XLSX_DELETE_MERGE_ANCHOR:'Виділення стирає верхню клітинку об’єднання, частина якого залишається на аркуші.',
    XLSX_DELETE_DEPENDENCY:'Книга містить формулу або об’єкт, для якого редактор не зміг перевірити видалення рядків.',
  };
  const deleteColumnMessages = {
    XLSX_SHEET_NOT_FOUND:'У книзі немає вказаного аркуша.',
    XLSX_WORKBOOK_PROTECTED:'Книга або аркуш захищені від структурних змін.',
    XLSX_DELETE_ENTIRE_TABLE:'Вибрані стовпці охоплюють усю структуровану таблицю. Для видалення таблиці потрібна окрема операція.',
    XLSX_DELETE_MERGE_ANCHOR:'Вибрані стовпці містять основну клітинку об’єднання, частина якого залишається на аркуші.',
    XLSX_DELETE_DEPENDENCY:'Редактор не зміг перевірити зсув стовпців для однієї з формул або об’єктів книги.',
  };
  const copyRangeMessages = {
    XLSX_SHEET_NOT_FOUND:'У книзі немає одного з указаних аркушів.',
    XLSX_WORKBOOK_PROTECTED:'Книга або аркуш призначення захищені.',
    XLSX_COPY_RANGE_FEATURE:'Область копіювання перетинає об’єднання, таблицю або інший об’єкт із власними правилами.',
    XLSX_FORMULA_REFERENCE:'Після перенесення адреса у формулі виходить за межі аркуша.',
  };
  const fillRangeMessages = {
    XLSX_SHEET_NOT_FOUND:'У книзі немає вказаного аркуша.',
    XLSX_WORKBOOK_PROTECTED:'Книга або аркуш захищені.',
    XLSX_FILL_RANGE_POSITION:'Для протягування вкажіть прямокутник із вихідним рядком або стовпцем та клітинками для заповнення.',
    XLSX_FILL_RANGE_FEATURE:'Діапазон протягування перетинає об’єднання, таблицю або інший об’єкт із власними правилами.',
    XLSX_FORMULA_REFERENCE:'Після протягування посилання у формулі виходить за межі аркуша.',
  };
  const replaceMessages = {
    XLSX_SHEET_NOT_FOUND:'У книзі немає вказаного аркуша.',
    XLSX_WORKBOOK_PROTECTED:'Книгу або вибраний аркуш захищено від редагування.',
    XLSX_FIND_REPLACE_SCOPE:'Вкажіть аркуш та два точні тексти в лапках. За потреби додайте один діапазон клітинок.',
    XLSX_FIND_REPLACE_LIMIT:'Знайдено понад 50 000 клітинок. Уточніть діапазон пошуку.',
    XLSX_FIND_REPLACE_FEATURE:'Заміна торкається вмісту або об’єкта, оформлення якого редактор не зміг зберегти.',
  };
  const sortMessages = {
    XLSX_SHEET_NOT_FOUND:'У книзі немає вказаного аркуша.',
    XLSX_WORKBOOK_PROTECTED:'Книгу або вибраний аркуш захищено від редагування.',
    XLSX_SORT_RANGE_SCOPE:'Вкажіть аркуш, діапазон даних без заголовка, стовпець у цьому діапазоні та напрямок сортування.',
    XLSX_SORT_RANGE_LIMIT:'Виберіть діапазон розміром до 50 000 клітинок.',
    XLSX_SORT_RANGE_FEATURE:'У вибраному діапазоні є об’єкт або оформлення, яке редактор не зміг зберегти під час сортування.',
    XLSX_SORT_RANGE_KEY:'Редактор не зміг порівняти значення у вказаному стовпці сортування.',
  };
  const filterMessages = {
    XLSX_SHEET_NOT_FOUND:'У книзі немає вказаного аркуша.',
    XLSX_WORKBOOK_PROTECTED:'Книгу або вибраний аркуш захищено від редагування.',
    XLSX_FILTER_RANGE_SCOPE:'Вкажіть аркуш і діапазон із заголовком. Для застосування автофільтра вкажіть стовпець та умову.',
    XLSX_FILTER_RANGE_LIMIT:'Виберіть діапазон до 50 000 рядків даних.',
    XLSX_FILTER_RANGE_FEATURE:'Наявний фільтр, налаштування видимості рядків або об’єкт аркуша перешкоджають застосуванню цієї команди.',
    XLSX_FILTER_RANGE_KEY:'Редактор не зміг перевірити значення у стовпці фільтра.',
  };
  const editMessages = {
    XLSX_EDIT_NOT_SUBMITTED:'Книгу перевірено, але редагування не було запущено. Оновлену копію не створено.',
    XLSX_BLANK_NOT_CONFIRMED:'Редактор не зміг підтвердити, що клітинка, яку потрібно залишити порожньою, справді порожня. Копію не створено.',
    XLSX_FORMULA_UNSUPPORTED:'Редактор не підтримує одну із запитаних формул у цій книзі (XLSX_FORMULA_UNSUPPORTED).',
  };
  const text = reason === 'USER_CANCELLED' ? 'Редагування книги зупинено.' : turn.xlsxEditPlan?.operation==='filter_range'
    ? filterMessages[reason] || 'Редактор не зміг перевірити видимість рядків або результати формул у книзі.'
    : turn.xlsxEditPlan?.operation==='sort_range'
    ? sortMessages[reason] || 'Редактор не зміг перевірити порядок рядків або результати формул після сортування.'
    : turn.xlsxEditPlan?.operation==='find_replace'
    ? replaceMessages[reason] || 'Редактор не зміг перевірити результати заміни тексту та формули у книзі.'
    : turn.xlsxEditPlan?.operation==='fill_range'
    ? fillRangeMessages[reason] || 'Редактор не зміг перевірити протягування діапазону та залежні формули.'
    : turn.xlsxEditPlan?.operation==='copy_range'
    ? copyRangeMessages[reason] || 'Редактор не зміг перевірити копію діапазону та обчислити залежні формули.'
    : turn.xlsxEditPlan?.operation==='delete_rows'
    ? deleteMessages[reason] || 'Редактор не підтвердив результат видалення рядків. Оновлену копію не видано.'
    : turn.xlsxEditPlan?.operation === 'delete_columns'
    ? deleteColumnMessages[reason] || 'Редактор не підтвердив видалення стовпців у готовій копії.'
    : turn.xlsxEditPlan?.operation === 'insert_columns'
    ? columnMessages[reason] || 'Редактор не підтвердив вставлення стовпців і перерахунок книги. Оновлену копію не видано.'
    : turn.xlsxEditPlan?.operation === 'insert_rows'
    ? insertMessages[reason] || 'Редактор не підтвердив вставлення рядків і перерахунок книги. Оновлену копію не видано.'
    : turn.xlsxEditPlan?.operation === 'move_sheet'
    ? moveMessages[reason] || structureMessages[reason] || 'Редактор не підтвердив запитаний порядок аркушів. Оновлену книгу не видано.'
    : turn.xlsxEditPlan?.operation === 'copy_sheet'
    ? copyMessages[reason] || structureMessages[reason] || 'Редактор не підтвердив створення копії аркуша. Оновлену книгу не видано.'
    : turn.xlsxEditPlan?.operation === 'rename_sheet'
    ? renameMessages[reason] || structureMessages[reason] || 'Редактор не підтвердив перейменування аркуша. Копію не видано.'
    : turn.xlsxEditPlan?.operation === 'append_sheet'
    ? structureMessages[reason] || 'Редактор не підтвердив додавання порожнього аркуша. Копію не видано.' :
    editMessages[reason] || `Редактор не підтвердив збереження оновленої книги (${reason}).`;
  const clarification = require('../documentJobs/formulaFeedback').clarification(reason, languageForTurn(turn));
  return {assistantText:clarification || text, computation:{kind:'document', status:'partial', reason, files:[], runs:state.runs, executionMs:state.executionMs}};
}

function matchesStructure(plan, report) {
  if (plan?.operation==='filter_range') {
    let scope;
    try { scope=require('./filterGeometry').filterGeometry(plan); } catch { return false; }
    return report?.operation===plan.operation && report.sheetName===plan.sheetName &&
      report.filterMode===scope.filterMode && report.filterRange===scope.filterRange &&
      report.filterColumn===scope.filterColumn && report.filterOperator===scope.filterOperator && report.filterValue===scope.filterValue &&
      report.dataRows===scope.dataRows && Number.isSafeInteger(report.visibleRows) && report.visibleRows>=0 &&
      Number.isSafeInteger(report.hiddenRows) && report.hiddenRows>=0 && report.visibleRows+report.hiddenRows===report.dataRows &&
      report.checkedSheets===1 && report.matched===1 && (report.changed===0 || report.changed===1) &&
      report.rangeVerified===true && Number.isSafeInteger(report.verifiedFormulas) && report.verifiedFormulas>=0;
  }
  if (plan?.operation==='sort_range') {
    let bounds;
    try { bounds=require('./rangeGeometry').sortGeometry(plan.sortRange,plan.sortColumn,plan.direction); } catch { return false; }
    return report?.operation===plan.operation && report.sheetName===plan.sheetName &&
      report.sortRange===bounds.sortRange && report.sortColumn===bounds.sortColumn && report.direction===bounds.direction &&
      report.sortedRows===bounds.sortedRows && Number.isSafeInteger(report.movedRows) && report.movedRows>=0 &&
      report.movedRows!==1 && report.movedRows<=report.sortedRows && report.changed===Number(report.movedRows>0) &&
      report.checkedSheets===1 && report.matched===1 && report.rangeVerified===true &&
      Number.isSafeInteger(report.verifiedFormulas) && report.verifiedFormulas>=0;
  }
  if (plan?.operation==='find_replace') {
    if (report?.operation!==plan.operation || report.sheetName!==plan.sheetName || report.replaceRange!==plan.replaceRange ||
        typeof plan.findText!=='string' || !plan.findText.length || typeof plan.replaceText!=='string' ||
        report.findText!==plan.findText || report.replaceText!==plan.replaceText || report.rangeVerified!==true ||
        report.checkedSheets!==1 || report.matched!==1 || !Number.isSafeInteger(report.verifiedFormulas) || report.verifiedFormulas<0) return false;
    let area;
    try { area=require('./policy').range(plan.replaceRange??null); } catch { return false; }
    const cells=area?(area.r2-area.r1+1)*(area.c2-area.c1+1):Infinity;
    return Number.isSafeInteger(report.matchedCells) && report.matchedCells>=0 && report.matchedCells<=Math.min(cells,50000) &&
      report.changedCells===(plan.findText===plan.replaceText?0:report.matchedCells) && report.changed===Number(report.changedCells>0);
  }
  if (plan?.operation==='fill_range') {
    let bounds;
    try { bounds=require('./rangeGeometry').fillGeometry(plan.fillRange,plan.direction); } catch { return false; }
    return report?.operation===plan.operation && report.sheetName===plan.sheetName && report.direction===plan.direction &&
      report.fillRange===bounds.fillRange && report.checkedSheets===1 && report.changed===1 && report.rangeVerified===true &&
      report.filledCells===bounds.filledCells && Number.isSafeInteger(report.filledFormulas) && report.filledFormulas>=0 &&
      report.filledFormulas<=bounds.filledCells && Number.isSafeInteger(report.verifiedFormulas) && report.verifiedFormulas>=report.filledFormulas;
  }
  if (plan?.operation==='copy_range') {
    const {geometry}=require('./rangeGeometry');
    let bounds;
    try { bounds=geometry(plan.sourceRange,plan.destination); } catch { return false; }
    return report?.operation===plan.operation && report.fromSheet===plan.fromSheet && report.sheetName===plan.sheetName &&
      report.sourceRange===plan.sourceRange && report.destination===plan.destination && report.destinationRange===bounds.destinationRange &&
      report.checkedSheets===1 && report.changed===1 && report.rangeVerified===true && report.copiedCells===bounds.size &&
      Number.isSafeInteger(report.copiedFormulas) && report.copiedFormulas>=0 && report.copiedFormulas<=bounds.size &&
      Number.isSafeInteger(report.verifiedFormulas) && report.verifiedFormulas>=report.copiedFormulas;
  }
  if (plan?.operation==='delete_rows') return report?.operation===plan.operation && report.sheetName===plan.sheetName &&
    require('./rowReferences').validPosition(plan.firstRow,plan.count) && report.firstRow===plan.firstRow &&
    report.deletedRows===plan.count && Number.isSafeInteger(report.removedStoredRows) &&
    report.removedStoredRows>=0 && report.removedStoredRows<=plan.count && report.checkedSheets===1 && report.changed===1 &&
    report.rowMappingVerified===true && Number.isSafeInteger(report.verifiedFormulas) && report.verifiedFormulas>=0 &&
    Number.isSafeInteger(report.referenceErrorFormulas) && report.referenceErrorFormulas>=0 && report.referenceErrorFormulas<=report.verifiedFormulas;
  if (plan?.operation==='insert_columns' || plan?.operation==='delete_columns') {
    const {validPosition,lastColumn}=require('./rowReferences');
    const deleting=plan.operation==='delete_columns', field=deleting?'firstColumn':'beforeColumn';
    if (report?.operation!==plan.operation || report.sheetName!==plan.sheetName || !validPosition(plan[field],plan.count,lastColumn) ||
        report[field]!==plan[field] || report.checkedSheets!==1 || report.changed!==1 || report.columnMappingVerified!==true ||
        !Number.isSafeInteger(report.verifiedFormulas) || report.verifiedFormulas<0) return false;
    if (!deleting) return report.insertedColumns===plan.count;
    return report.deletedColumns===plan.count && Number.isSafeInteger(report.removedStoredCells) && report.removedStoredCells>=0 &&
      Number.isSafeInteger(report.referenceErrorFormulas) && report.referenceErrorFormulas>=0 && report.referenceErrorFormulas<=report.verifiedFormulas;
  }
  if (plan?.operation==='insert_rows') return report?.operation===plan.operation && report.sheetName===plan.sheetName &&
    require('./rowReferences').validPosition(plan.beforeRow,plan.count) && report.beforeRow===plan.beforeRow &&
    report.insertedRows===plan.count && report.checkedSheets===1 && report.changed===1 &&
    report.rowMappingVerified===true && Number.isSafeInteger(report.verifiedFormulas) && report.verifiedFormulas>=0;
  if (plan?.operation==='move_sheet') {
    if (report?.operation!==plan.operation || report.sheetName!==plan.sheetName || report.position!==plan.position ||
        report.relativeTo!==plan.relativeTo || report.checkedSheets!==1 || report.originalSheetsByteIdentical!==true) return false;
    const {newPosition,previousPosition,anchorPosition,sheetCount}=report;
    const inBook=n=>Number.isInteger(n) && n>=1 && n<=sheetCount;
    if (!Number.isInteger(sheetCount) || !inBook(newPosition) || !inBook(previousPosition) ||
        report.movedSheets!==Number(newPosition!==previousPosition) || report.changed!==report.movedSheets) return false;
    if (plan.position==='first') return newPosition===1 && anchorPosition===undefined;
    if (plan.position==='last') return newPosition===sheetCount && anchorPosition===undefined;
    return inBook(anchorPosition) && (plan.position==='before' && newPosition===anchorPosition-1 ||
      plan.position==='after' && newPosition===anchorPosition+1);
  }
  if (plan?.operation==='append_sheet') return report?.operation===plan.operation && report.sheetName===plan.sheetName &&
    report.addedSheets===1 && report.originalSheetsByteIdentical===true;
  if (plan?.operation==='copy_sheet') return report?.operation===plan.operation && report.sheetName===plan.sheetName &&
    report.fromSheet===plan.fromSheet && report.copiedSheets===1 && report.originalSheetsByteIdentical===true && report.copyVerified===true;
  if (plan?.operation==='rename_sheet') return report?.operation===plan.operation && report.sheetName===plan.sheetName &&
    report.fromSheet===plan.fromSheet && report.renamedSheets===1 && report.cellCachesPreserved===true;
  return !report?.operation;
}

function publication(turn) {
  if (!turn.xlsxEditPlan) return null;
  const state = turn.computeState || {}, job = state.documentJob, report = job?.report;
  const result = turn.providerResult?.computation;
  if (job?.active !== false || job.state !== 'completed' || !report?.structuralChecksPassed || !report.otherPartsByteIdentical ||
      !report.resultChecksum || report.sourceChecksum !== turn.xlsxEditPlan.sourceChecksum || state.pending !== false ||
      state.lastActionFailed || turn.responseState?.pending || turn.cancelRequestedAt || result?.status !== 'completed' ||
      state.files?.length !== 1 || result.files?.length !== 1 || state.files[0].fileId !== result.files[0].fileId) {
    let reason = safeErrorCode(result?.reason);
    if (!reason || reason === 'XLSX_EDIT_NOT_SUBMITTED' && state.lastActionFailed) {
      reason = safeErrorCode(state.lastActionError) || reason;
    }
    if (!reason && !job && result?.status === 'completed' && state.pending === false &&
        state.lastActionFailed === false && !turn.responseState?.pending && !turn.cancelRequestedAt &&
        !state.files?.length && !result.files?.length && (state.xlsxSelections || state.xlsxWorkbookInspection)) {
      reason = 'XLSX_EDIT_NOT_SUBMITTED';
    }
    return unverified(turn, reason);
  }
  if (!matchesStructure(turn.xlsxEditPlan,report)) return unverified(turn);
  const adapter = require('./policy').structureFor(turn.xlsxEditPlan)?.adapter || 'xlsx-v1';
  return {assistantText:require('../documentJobs/adapters').get(adapter).summary(report, languageForTurn(turn)),
    computation:{...result, files:state.files}};
}

function matchesFile(turn, file) {
  const edit = file?.documentEdit, report = turn.computeState.documentJob.report;
  const filename=turn.outputFile?.filename || turn.xlsxEditPlan?.requestedFilename;
  return Boolean(file && file.resultKey === `${turn.turnId}:${turn.attempt}:compute:document-job` &&
    file.mimetype === require('../files/office').mimes.xlsx && (!filename || file.originalName === filename) &&
    edit?.sourceFileId === turn.xlsxEditPlan.sourceFileId && edit.sourceChecksum === turn.xlsxEditPlan.sourceChecksum &&
    edit.structuralChecksPassed === true && edit.otherPartsByteIdentical === true &&
    matchesStructure(turn.xlsxEditPlan,edit) &&
    (turn.xlsxEditPlan.operation!=='filter_range' || edit.visibleRows===report.visibleRows && edit.hiddenRows===report.hiddenRows &&
      edit.changed===report.changed && edit.verifiedFormulas===report.verifiedFormulas) &&
    (turn.xlsxEditPlan.operation!=='sort_range' || edit.movedRows===report.movedRows && edit.verifiedFormulas===report.verifiedFormulas) &&
    (turn.xlsxEditPlan.operation!=='find_replace' || edit.matchedCells===report.matchedCells &&
      edit.changedCells===report.changedCells && edit.verifiedFormulas===report.verifiedFormulas) &&
    edit.resultChecksum === report.resultChecksum && file.checksum === report.resultChecksum);
}

module.exports = {chooseSource, atAdmission, unverified, publication, matchesFile, matchesStructure};
