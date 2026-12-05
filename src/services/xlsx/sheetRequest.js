// Bind explicit sheet titles to a single structural edit before a model call.
// Cell edits and creating a new workbook keep their existing routes.
const {validSheetName} = require('../files/office');
const {validCellText} = require('./policy');
const appendCommand = /(?<![\p{L}\p{N}_])(?:додай|додайте|створи|створіть|добавь|добавьте|создай|создайте|add|append|create|dodaj|utwórz)\s+(?:(?:[ву] кінець книги|в конец книги|a|an|one|new|blank|empty|один|новий|порожній|пустий|новый|пустой|nowy|pusty)\s+)*(?:аркуш|лист|worksheet|sheet|arkusz)(?![\p{L}\p{N}_])/iu;
const label = /^\s*(?:(?:із назвою|з назвою|під назвою|назвою|с названием|под названием|named|called|o nazwie)\s+)?/iu;
const title = /^(?:«([^»]+)»|“([^”]+)”|„([^”]+)”|"([^"]+)"|'((?:[^']|'')+)'|([\p{L}\p{N}_-]+))/u;
const endPosition = /^(?:\s+(?:[ву] (?:кінець|кінці)|наприкінці|в конец|в конце|at the end(?: of)?|to the end(?: of)?|na ko[nń](?:cu|iec))(?:\s+(?:цієї книги|книги|the workbook|the spreadsheet|skoroszytu))?)/iu;
const inWorkbook = /^\s+(?:у|в|до|in|to|w)\s+(?:(?:файлі|файл|книзі|книгу|книге|the file|the workbook|pliku)\s+)?(?:«[^»]+\.xlsx»|"[^"]+\.xlsx"|[\p{L}\p{N}_().-]+\.xlsx)(?=\s|[,.!?]|$)/iu;
const copyRequest = /^(?:[\s,.!?—-]*(?:(?:і|й|та|и|and|i)\s+)?(?:поверни|поверніть|збережи|верни|верните|сохрани|return|save|zwróć|zapisz)\s+(?:(?:мені|мне|the|a|an|updated|edited|оновлену|оновлений|обновлённую|обновленную|нову|новый|excel|xlsx|zaktualizowaną)\s+)*(?:копію|копию|книгу|файл|copy|workbook|file|kopię)(?:\s+xlsx)?(?:\s+(?:as|named|під назвою|з назвою|как|jako)\s+(?<filename>«[^»]+\.xlsx»|"[^"]+\.xlsx"|[\p{L}\p{N}_().-]+\.xlsx))?[\s.!?]*)?$/iu;

const renameCommand = /(?<![\p{L}\p{N}_])(?:перейменуй(?:те)?\s+(?:аркуш|лист)|змін(?:и|іть)\s+назву\s+аркуша|переименуй(?:те)?\s+лист|rename\s+(?:the\s+)?(?:worksheet|sheet|tab)|change\s+the\s+name\s+of\s+(?:the\s+)?(?:worksheet|sheet|tab)|zmień\s+nazwę\s+arkusza)(?![\p{L}\p{N}_])\s*/iu;
const duplicateCommand = /(?<![\p{L}\p{N}_])(?:скопіюй(?:те)?\s+(?:аркуш|лист)|продублюй(?:те)?\s+(?:аркуш|лист)|(?:створи|створіть)\s+копію\s+аркуша|скопируй(?:те)?\s+лист|(?:copy|duplicate)\s+(?:the\s+)?(?:entire\s+)?(?:worksheet|sheet|tab)|(?:zduplikuj|skopiuj)\s+arkusz)(?![\p{L}\p{N}_])\s*/iu;
const copyAs = /^\s+(?:під\s+назвою|з\s+назвою|як|с\s+названием|под\s+названием|как|as|to|named|jako|pod\s+nazwą)\s+/iu;
const moveCommand = /(?<![\p{L}\p{N}_])(?:перемісти|перемістіть|перенеси|перенесіть|перестав|переставте|перемести|переместите|перенесите|move|przenieś|przesuń)\s+(?:the\s+)?(?:аркуш|лист|вкладку|worksheet|sheet|tab|arkusz)(?![\p{L}\p{N}_])\s*/iu;
const relativePosition = /^\s+(перед|після|после|before|after|przed|za|po)\s+(?:(?:the\s+)?(?:аркушем|аркуша|листом|листа|вкладкою|вкладки|вкладкой|worksheet|sheet|tab|arkuszem|arkuszu)\s+)?/iu;
const startPosition = /^\s+(?:на початок|на перше місце|на начало|в начало|на первое место|(?:to |at )?the (?:beginning|start|front)(?: of)?|to (?:the )?first position|na początek)(?:\s+(?:цієї книги|книги|the workbook|the spreadsheet|skoroszytu))?(?=$|[\s,.!?])/iu;
const unsupportedPosition = /(?<![\p{L}\p{N}_])(?:перед|між|після|на початк[уи]|спочатку|после|между|в начал[ое]|before|between|after|at the beginning|at the start|przed|pomiędzy)(?=\s|$)/iu;
const otherWorkbook = /(?:інш(?:у|ій|ої)|нов(?:у|ій|ої)|друг(?:ую|ой)|нов(?:ую|ой))\s+(?:книг[ауие]|книзі)|(?:інш(?:ому|ий)|друг(?:ом|ой))\s+файл|(?:another|different|new)\s+(?:workbook|spreadsheet|file)|(?:innego|nowego|innym|nowym)\s+skoroszy/iu;
// A filename introduced as the destination describes a second workbook.
const workbookDestination = /^\s+(?:to|into|do|до|[ву](?!\s+(?:файлі|книзі|файле|книге)\s))\s+(?:(?:файл|книгу|the file|the workbook|pliku)\s+)?(?:«[^»]+\.xlsx»|"[^"]+\.xlsx"|[\p{L}\p{N}_().-]+\.xlsx)(?=$|[\s,.!?])/iu;
const insertCommand = /(?<![\p{L}\p{N}_])(?:встав(?:те|ь|ьте)?|insert|wstaw)\s+(?:(-?\d+(?:[.,]\d+)?|один|два|три|one|two|three|a|an|jeden|dwa|trzy)\s+)?(?:(?:порожн(?:ій|і|іх)|пуст(?:ой|ых|ые)|blank|empty|пустий|пусті|pusty|puste)\s+)?(?:рядок|рядки|рядків|строк[уиа]?|строк|rows?|wiersz(?:e|y)?)(?![\p{L}\p{N}_])/iu;
const insertColumnsCommand = /(?<![\p{L}\p{N}_])(?:встав(?:те|ь|ьте)?|insert|wstaw)\s+(?:(-?\d+(?:[.,]\d+)?|один|одну|два|дві|две|три|one|two|three|a|an|jeden|jedną|dwie|dwa|trzy)\s+)?(?:(?:порожн(?:ій|ю|і|іх)|пуст(?:ий|у|і|их|ой|ую|ые|ых)|blank|empty|pustą|puste)\s+)?(?:стовп(?:ець|ці|ців|чик(?:и|ів)?)|колон(?:к[уи]|ок)|столб(?:ец|ца|цы|цов)|columns?|kolumn(?:ę|y)?)(?![\p{L}\p{N}_])/iu;
const beforeColumn = /^\s+(?:перед\s+(?:стовпцем|стовпчиком|колонкою|столбцом|колонкой)|before\s+(?:the\s+)?column|przed\s+kolumną)\s+(?:«([A-Z]{1,3})»|"([A-Z]{1,3})"|(\$?[A-Z]{1,3}|\d+))(?=$|[\s,.!?])(?![.,]\d)/iu;
const sheetLocation = /(?<![\p{L}\p{N}_])(?:на\s+(?:аркуші|листі|листе|arkuszu)|(?:on|in)\s+(?:the\s+)?(?:sheet|worksheet|tab)|w\s+arkuszu|na\s+arkuszu)\s+/iu;
const beforeRow = /^\s+(?:(?:перед|над)\s+(?:рядком|строкой)|(?:before|above)\s+row|przed\s+wierszem)\s+(\d+)(?![\p{L}\p{N}_]|\.\d)/iu;
const deleteCommand = /(?<![\p{L}\p{N}_])(?:видали|видаліть|вилучи|вилучіть|удали(?:те)?|delete|remove|usuń)\s+(?:(?:the|entire|цілі|цілий|całe)\s+)*(?:рядок|рядки|рядків|строки|строку|rows?|wiersze|wiersz)(?![\p{L}\p{N}_])/iu;
const deleteColumnsCommand = /(?<![\p{L}\p{N}_])(?:видали|видаліть|вилучи|вилучіть|удали(?:те)?|delete|remove|usuń)\s+(?:(?:the|entire|цілі|цілий|całe)\s+)*(?:стовп(?:ець|ці|ців|чик(?:и|ів)?)|колон(?:к[уи]|ок)|столб(?:ец|ца|цы|цов)|columns?|kolumn(?:ę|y)?)(?![\p{L}\p{N}_])/iu;
const deletedColumnRange = /^\s+(?:(?:з|від|с|from|od)\s+)?(\$?[a-z]{1,3}|\d+)(?:\s*(?:[-:–—]|по|до|through|to|do)\s*(\$?[a-z]{1,3}|\d+))?(?:\s+(?:включно|включительно|inclusive|włącznie))?(?=$|[\s,.!?])(?![.,]\d)/iu;
const deletedRange = /^\s+(?:(?:з|від|с|from|od)\s+)?(?:№\s*)?(\d+)(?:\s*(?:[-:–—]|по|до|through|to|do)\s*(\d+))?(?:\s+(?:включно|включительно|inclusive|włącznie))?(?=$|[\s,.!?])(?![.,]\d)/iu;
const separator = /^\s+(?:на|в|у|to|as|na)\s+/iu;
const extraEdit = /(?:^|\s)(?:зміни|заміни|видали|видаліть|вилучи|вилучіть|перейменуй|заповни|додай|измени|измените|удали(?:те)?|добавь|change|delete|remove|rename|fill|set|insert|replace|add|zmień|usuń)\s/iu;
const returnVerb = /(?<![\p{L}\p{N}_])(?:поверни|поверніть|збережи|верни|верните|сохрани|return|save|zwróć|zapisz)\s/iu;
const updateLinks = /^[\s,]*(?:(?:і|й|та|и|and|i)\s+)?(?:онови(?:ти|ть)?|обнови(?:те)?|update|zaktualizuj)\s+(?:(?:всі|усі|все|all|the|wszystkie)\s+)?(?:посилання|ссылки|references|odwołania)(?:\s+(?:у формулах|в формулах|на (?:цей|нього) аркуш|in (?:the )?formulas|w formułach))?(?=$|[\s,.!?])/iu;
function isInstruction(prefix) {
  return !/(?:^|\s)(?:не|ніколи не|никогда не|never|do not|don't|don’t|not to|can i|should i|if i)\s*$/iu.test(prefix) &&
    !/(?:як|как|how|jak)\s+(?:(?:do|can|would|to|i|you|we|мені|мне|можна|могу|mogę)\s+)*$/iu.test(prefix);
}
function readTitle(tail) {
  const hit = title.exec(tail);
  if (!hit) return {rest:tail};
  const value = hit[5] === undefined ? hit.slice(1).find(v=>v!==undefined) : hit[5].replace(/''/g,"'");
  return {value,rest:tail.slice(hit[0].length)};
}
function columnIndex(label) {
  if (!label || /^\d+$/u.test(label)) return Number(label);
  try { return require('./policy').column(label.toUpperCase()); }
  catch { return NaN; }
}

function matchGrid(message,action,operation) {
  const field=require('./policy').structureFor({operation}).field;
  const deleting=field.startsWith('first'), columns=field.endsWith('Column');
  let prefix=message.slice(0,action.index), tail=message.slice(action.index+action[0].length);
  if (!isInstruction(prefix)) return {ignored:true};
  const location=deleting?(columns?deletedColumnRange:deletedRange):(columns?beforeColumn:beforeRow);
  const position=location.exec(tail);
  if (position) tail=tail.slice(position[0].length);
  const invalidScope=columns && deleting?'XLSX_DELETE_COLUMN_SCOPE':columns?'XLSX_COLUMN_SCOPE':deleting?'XLSX_DELETE_SCOPE':'XLSX_INSERT_SCOPE';
  const leading=sheetLocation.exec(prefix), trailing=sheetLocation.exec(tail);
  let sheetName, error;
  if (leading) {
    const title=readTitle(prefix.slice(leading.index+leading[0].length));
    if (!/^[\s,]*$/u.test(title.rest) || trailing) error=invalidScope;
    prefix=prefix.slice(0,leading.index);
    sheetName=title.value;
  } else if (trailing && !tail.slice(0,trailing.index).trim()) {
    const title=readTitle(tail.slice(trailing.index+trailing[0].length));
    tail=title.rest;
    sheetName=title.value;
  }
  const numbers={один:1,одну:1,два:2,дві:2,две:2,три:3,jedną:1,dwie:2,one:1,two:2,three:3,a:1,an:1,jeden:1,dwa:2,trzy:3};
  if (!isInstruction(prefix)) return {ignored:true};
  const suffix=tail.replace(inWorkbook,'').trim();
  // A structural tool has no predicate or preview step for a hypothetical deletion.
  if ((columns || deleting) && /(?<![\p{L}\p{N}_])(?:якщо|якби|поясни|опиши|приклад|змоделюй|если|объясни|пример|if|unless|explain|example|simulate|jeśli|gdyby|przykład)(?![\p{L}\p{N}_])/iu.test(prefix)) return {ignored:true};
  const raw=(action[1]||'1').toLowerCase();
  const {validPosition,lastColumn}=require('./rowReferences');
  const parseIndex=columns?columnIndex:Number;
  const label=columns && !deleting?position?.slice(1).find(value=>value!==undefined):position?.[1];
  const first=parseIndex(label);
  const count=deleting?parseIndex(position?.[2]??label)-first+1:numbers[raw]??Number(raw);
  if (!validSheetName(sheetName) || !validPosition(first,count,columns?lastColumn:undefined))
    error=columns && deleting?'XLSX_DELETE_COLUMN_POSITION':columns?'XLSX_COLUMN_POSITION':deleting?'XLSX_DELETE_POSITION':'XLSX_INSERT_POSITION';
  else if (extraEdit.test(prefix) || otherWorkbook.test(prefix) || !copyRequest.test(suffix) && !/^[.!?]*$/u.test(suffix)) error=invalidScope;
  const plan={operation,sheetName,[field]:first,count};
  if (!error && operation==='delete_columns') {
    const name=copyRequest.exec(suffix)?.groups?.filename;
    if (name) {
      try { plan.requestedFilename=require('../files/validation').safeName(name.replace(/^[«"]|[»"]$/gu,'')); }
      catch { error=invalidScope; }
    }
  }
  return {action,plan,sourceText:prefix+' '+tail.split(returnVerb,1)[0],error};
}
const rangeCommand = /(?<![\p{L}\p{N}_])(?:скопіюй(?:те)?|скопируй(?:те)?|copy|skopiuj)\s+(?:(?:the\s+)?(?:діапазон|клітинк[уи]|комірк[уи]|диапазон|ячейк[уи]|range|cells?|zakres|komórk[ęi])\s+|(?=\$?[a-z]{1,3}\$?\d))/iu;
const rangeAddress = /^\$?[a-z]{1,3}\$?[1-9]\d{0,6}(?:\s*:\s*\$?[a-z]{1,3}\$?[1-9]\d{0,6})?(?![\p{L}\p{N}_:$])/iu;
const rangeSheet = /^\s*(?:(?:з|із|зі|с)\s+(?:аркуша|листа)|на\s+(?:аркуш(?:і)?|лист[еі]?)|(?:from|on|in|to)\s+(?:the\s+)?(?:sheet|worksheet|tab)|(?:z|na)\s+arkusz(?:a|u)?)\s+/iu;
const pasteAt = /^\s*,?\s*(?:(?:починаючи\s+з|начиная\s+с|starting\s+(?:at|in)|zaczynając\s+od)|(?:у|в|до|to|into|at|do))\s+(?:(?:the\s+)?(?:клітинк[уи]|комірк[уи]|діапазон|ячейк[уи]|диапазон|cell|range|komórki|zakresu)\s+)?/iu;
const hypothetical = /(?<![\p{L}\p{N}_])(?:якщо|якби|поясни|опиши|приклад|змоделюй|если|объясни|пример|if|unless|explain|example|simulate|jeśli|gdyby|przykład)(?![\p{L}\p{N}_])/iu;

const fillCommand = /(?<![\p{L}\p{N}_])(?:протягни|протягніть|протяни(?:те)?|протяните|przeciągnij(?:cie)?|заповни|заповніть|заполни(?:те)?|wypełnij(?:cie)?|fill)\s+/iu;
const fillDirection = /^(вниз|униз|донизу|down(?:ward(?:s)?)?|w\s+dół|праворуч|вправо|управо|(?:to\s+the\s+)?right(?:ward(?:s)?)?|w\s+prawo|вгору|угору|вверх|up(?:wards?)?|w\s+górę|ліворуч|влево|наліво|налево|left(?:wards?)?|w\s+lewo)(?![\p{L}\p{N}_])/iu;
const fillRangeLabel = /^(?:(?:the\s+)?(?:діапазон|диапазон|range|zakres)\s+)/iu;
const fillAssignment = /^(?:=|(?:with|using|formuł[ąę]|wartoś(?:ć|cią)|формул(?:ою|ой|у)|значенням|значением|числом|текстом)(?=\s|[=:"«]))/iu;
// The command itself binds all coordinates. Allow a filename, workbook context
// and politeness before it, so an unrelated filter or series modifier cannot
// be dropped by interpreting only the rest of the sentence.
const workbookLeadWords=new Set([
  'будь ласка добрий прошу у в цій же останній попередній прикріпленій поточній щойно створеній завантаженій книзі цьому останньому попередньому прикріпленому поточному створеному файлі',
  'пожалуйста тебя этой предыдущей прикрепленной прикреплённой текущей книге этом предыдущем текущем прикрепленном прикреплённом файле',
  'please could can you in the this original previous current attached workbook file',
  'proszę w tym poprzednim załączonym skoroszycie pliku',
].join(' ').split(' '));
function validWorkbookLead(prefix) {
  const words=prefix.toLowerCase().replace(/«[^»]+\.xlsx»|"[^"]+\.xlsx"|[\p{L}\p{N}_().-]+\.xlsx(?=$|[\s,])/gu,'').split(/[\s,]+/u);
  return words.every(word=>!word || workbookLeadWords.has(word));
}

function matchFill(message) {
  const location=sheetLocation.exec(message);
  let action=fillCommand.exec(message);
  if (!action) return;
  // A sheet name can itself resemble a fill instruction.
  if (location && location.index<action.index) {
    const labelStart=location.index+location[0].length;
    const labelEnd=message.length-readTitle(message.slice(labelStart)).rest.length;
    if (action.index>=labelStart && action.index<labelEnd) {
      action=fillCommand.exec(message.slice(labelEnd));
      if (!action) return;
      action.index+=labelEnd;
    }
  }
  let prefix=message.slice(0,action.index), tail=message.slice(action.index+action[0].length);
  const scope='XLSX_FILL_RANGE_SCOPE';
  let sheetName, error;
  const instruction=isInstruction(prefix) && !/(?:^|\s)nie\s*$/iu.test(prefix);
  if (location && location.index<action.index) {
    const title=readTitle(prefix.slice(location.index+location[0].length));
    if (!/^[\s,]*$/u.test(title.rest)) error=scope;
    sheetName=title.value;
    prefix=prefix.slice(0,location.index);
  }
  function takeDirection() {
    const dir=fillDirection.exec(tail);
    if (!dir) return;
    tail=tail.slice(dir[0].length).trimStart();
    if (/^(?:вниз|униз|донизу|down|w\s+dół)/iu.test(dir[0])) return 'down';
    if (/^(?:праворуч|вправо|управо|(?:to\s+the\s+)?right|w\s+prawo)/iu.test(dir[0])) return 'right';
    return 'unsupported';
  }
  let direction=takeDirection();
  const noun=fillRangeLabel.exec(tail);
  if (noun) tail=tail.slice(noun[0].length);
  const range=rangeAddress.exec(tail);
  if (range) tail=tail.slice(range[0].length).trimStart();
  const after=takeDirection();
  if (direction && after) error=scope;
  direction??=after;
  const trailingSheet=sheetLocation.exec(tail);
  if (trailingSheet?.index===0) {
    if (sheetName) error=scope;
    const title=readTitle(tail.slice(trailingSheet[0].length));
    sheetName=title.value;
    tail=title.rest.trimStart();
    const last=takeDirection();
    if (direction && last) error=scope;
    direction??=last;
  }

  // Only directional fills draw their values from an existing edge.
  // Leave an explicit value or formula to the normal cell-edit path.
  if (fillAssignment.test(tail) || !direction && !/^(?:протяг|протян|przeciąg)/iu.test(action[0])) return;
  if (!range && !direction && !noun) return;
  const lead=prefix.trim();
  if (!instruction) return {action,ignored:true};
  if (!validWorkbookLead(lead)) {
    if (!isInstruction(lead) || hypothetical.test(lead) ||
        /(?<![\p{L}\p{N}_])(?:не|ні|nie|not|never|don't|don’t|should|would|як|как|how|jak|покажи|покажите|describe|demonstrate|pokaż)(?![\p{L}\p{N}_])/iu.test(lead))
      return {action,ignored:true};
    error=scope;
  }
  const suffix=(' '+tail).replace(inWorkbook,'').trim();
  const output=copyRequest.exec(/^[.!?]*$/u.test(suffix)?'':suffix);
  const plan={operation:'fill_range',sheetName,direction};
  if (!output || !validSheetName(sheetName) || !range || !direction || direction==='unsupported') error=scope;
  if (!error) {
    try { plan.fillRange=require('./rangeGeometry').fillGeometry(range[0].replace(/\s/gu,''),direction).fillRange; }
    catch { error='XLSX_FILL_RANGE_POSITION'; }
    if (output.groups?.filename) {
      try { plan.requestedFilename=require('../files/validation').safeName(output.groups.filename.replace(/^[«"]|[»"]$/gu,'')); }
      catch { error=scope; }
    }
  }
  return {action,plan,error,sourceText:prefix+' '+tail.split(returnVerb,1)[0]};
}

function matchRange(message,action) {
  let prefix=message.slice(0,action.index), tail=message.slice(action.index+action[0].length);
  if (!isInstruction(prefix) || hypothetical.test(prefix)) return {ignored:true};
  let fromSheet, sheetName, error;
  const scope='XLSX_COPY_RANGE_SCOPE';
  const location=sheetLocation.exec(prefix);
  if (location) {
    const found=readTitle(prefix.slice(location.index+location[0].length));
    if (!/^[\s,]*$/u.test(found.rest)) error=scope;
    fromSheet=found.value;
    prefix=prefix.slice(0,location.index);
  }
  if (!isInstruction(prefix)) return {ignored:true};
  function takeAddress() {
    const match=rangeAddress.exec(tail);
    if (!match) return;
    tail=tail.slice(match[0].length);
    return match[0].replace(/\s/gu,'');
  }
  function takeSheet() {
    const match=rangeSheet.exec(tail);
    if (!match) return;
    const result=readTitle(tail.slice(match[0].length));
    tail=result.rest;
    if (!result.value) error=scope;
    return {value:result.value, source:/^\s*(?:(?:з|із|зі|с|from|z)\s)/iu.test(match[0]), destination:/^\s*(?:на\s+аркуш\s|to\s|na\s+arkusz\s)/iu.test(match[0])};
  }
  const source=takeAddress(), firstSheet=takeSheet();
  if (firstSheet) {
    if (fromSheet && firstSheet.source) error=scope;
    if (fromSheet || firstSheet.destination) sheetName=firstSheet.value;
    else fromSheet=firstSheet.value;
  }
  const secondSheet=takeSheet();
  if (secondSheet) {
    if (sheetName || secondSheet.source) error=scope;
    sheetName=secondSheet.value;
  }
  const introducer=pasteAt.exec(tail);
  if (introducer) tail=tail.slice(introducer[0].length);
  const target=introducer && takeAddress(), after=takeSheet();
  if (after) {
    if (sheetName || after.source) error=scope;
    sheetName=after.value;
  }
  fromSheet??=sheetName;
  sheetName??=fromSheet;
  const plan={operation:'copy_range',fromSheet,sheetName};
  const suffix=tail.replace(inWorkbook,'').trim(), output=copyRequest.exec(/^[.!?]*$/u.test(suffix)?'':suffix);
  if (!validSheetName(fromSheet) || !validSheetName(sheetName) || !source || !target) error=scope;
  else if (!output || otherWorkbook.test(prefix) || extraEdit.test(prefix) ||
      /(?:лише|тільки|только|only|tylko|транспон|transpos)/iu.test(prefix)) error=scope;
  if (!error) {
    try {
      const bounds=require('./rangeGeometry').geometry(source,target);
      plan.sourceRange=bounds.sourceRange;
      plan.destination=bounds.destination;
    } catch { error='XLSX_COPY_RANGE_POSITION'; }
    if (output.groups?.filename) {
      try { plan.requestedFilename=require('../files/validation').safeName(output.groups.filename.replace(/^[«"]|[»"]$/gu,'')); }
      catch { error=scope; }
    }
  }
  return {action,plan,error,sourceText:prefix+' '+tail.split(returnVerb,1)[0]};
}
function matchMove(message,action) {
  const prefix=message.slice(0,action.index);
  if (!isInstruction(prefix)) return {ignored:true};
  const source=readTitle(message.slice(action.index+action[0].length).trimStart());
  let rest=source.rest, position, relativeTo, error;
  const relative=relativePosition.exec(rest), start=startPosition.exec(rest), end=endPosition.exec(rest);
  if (relative) {
    position=/^(перед|before|przed)$/iu.test(relative[1])?'before':'after';
    const anchor=readTitle(rest.slice(relative[0].length));
    relativeTo=anchor.value;
    rest=anchor.rest;
    if (!validSheetName(relativeTo)) error='XLSX_MOVE_POSITION';
  } else if (start || end) {
    position=start?'first':'last';
    rest=rest.slice((start||end)[0].length);
  } else error='XLSX_MOVE_POSITION';
  if (!validSheetName(source.value)) error='XLSX_MOVE_POSITION';
  const suffix=rest.replace(inWorkbook,'').trim();
  if (otherWorkbook.test(prefix) || otherWorkbook.test(rest.split(returnVerb,1)[0]) || workbookDestination.test(rest) || extraEdit.test(prefix) ||
      !error && !copyRequest.test(suffix) && !/^[.!?]*$/.test(suffix)) error='XLSX_MOVE_SCOPE';
  return {action,plan:{operation:'move_sheet',sheetName:source.value,position,...(relativeTo?{relativeTo}:{})},
    sourceText:prefix+' '+rest.split(returnVerb,1)[0],error};
}
function matchNamedEdit(message,action,operation) {
  const prefix = message.slice(0,action.index);
  if (!isInstruction(prefix)) return {ignored:true};
  const old = readTitle(message.slice(action.index+action[0].length).trimStart());
  const copying = operation==='copy_sheet';
  const rest = copying ? old.rest.replace(endPosition,'') : old.rest;
  const join = (copying ? copyAs : separator).exec(rest);
  const next = join ? readTitle(rest.slice(join[0].length)) : {rest:old.rest};
  const remainder = next.rest.replace(inWorkbook,'');
  const suffix = (copying ? remainder.replace(endPosition,'').replace(inWorkbook,'') : remainder.replace(updateLinks,'')).trim();
  let error;
  if (!validSheetName(old.value) || !validSheetName(next.value)) error = copying ? 'XLSX_COPY_NAMES_REQUIRED' : 'XLSX_RENAME_NAMES_REQUIRED';
  else if (extraEdit.test(prefix) || copying && (unsupportedPosition.test(prefix) || otherWorkbook.test(prefix) || workbookDestination.test(next.rest.replace(endPosition,''))) || !copyRequest.test(suffix) && !/^[.!?]*$/.test(suffix))
    error = copying ? 'XLSX_COPY_SCOPE' : 'XLSX_RENAME_SCOPE';
  return {action,plan:{operation,fromSheet:old.value,sheetName:next.value},sourceText:prefix+' '+next.rest.split(returnVerb,1)[0],error};
}
const replaceCommand = /(?<![\p{L}\p{N}_])(?:(?:знайди|знайдіть|найди|найдите|find|znajdź)\s+(?:і|й|та|и|and|i)\s+)?(?:заміни|замініть|замени|замените|replace|zamień)(?![\p{L}\p{N}_])/iu;
const findCommand = /(?<![\p{L}\p{N}_])(?:знайди|знайдіть|найди|найдите|find|znajdź)(?![\p{L}\p{N}_])/iu;
const replaceFoundWith = /^\s*,?\s*(?:(?:і|й|та|и|and|i)\s+)?(?:заміни|замініть|замени|замените|replace|zamień)\s+(?:(?:його|їх|цей\s+текст|его|их|it|them|je)\s+)?(?:на|with|to|na)\s+/iu;
const quotedText = /«([^«»]*)»|“([^“”]*)”|„([^„“”]*)[“”]|"([^"]*)"|(?<![\p{L}\p{N}_])'((?:[^']|'')*)'/gu;
const rangeLocation = /(?<![\p{L}\p{N}_])(?:(?:у|в)\s+(?:діапазоні|диапазоне)|(?:in|within)\s+(?:the\s+)?range|w\s+zakresie)\s+/iu;
const textLabel = /^(?:(?:усі|всі|все|all|wszystkie)\s+)?(?:клітинки\s+з\s+(?:точним\s+)?текстом|комірки\s+з\s+текстом|ячейки\s+с\s+текстом|cells\s+(?:with|equal\s+to)(?:\s+(?:the\s+)?(?:exact\s+)?text)?|komórki\s+z\s+tekstem|текст|text|tekst)\s+/iu;
const replaceWith = /^\s+(?:на|with|to|na)\s+/iu;
const allQuoted = /^(?:усі|всі|все|all|wszystkie)\s+(?=[«“„"'])/iu;
const quoteAtStart = new RegExp('^(?:' + quotedText.source + ')', 'u');
const outsideQuotes = text => text.replace(quotedText, span => '#'.repeat(span.length));

// The first verb of a generic edit can also occur in quoted text or an example.
function findEditInstruction(text, verbs) {
  const unquoted = outsideQuotes(text);
  const action = verbs.exec(unquoted);
  if (!action) return null;
  const prefix = unquoted.slice(0, action.index);
  if (!isInstruction(prefix) || /(?:^|\s)(?:nie|nicht|لا|wie|wie kann ich|soll ich|kann ich|كيف|هل يمكنني)\s*$/iu.test(prefix)) return null;
  const discussion = /(?<![\p{L}\p{N}_])(?:поясни|проаналізуй|аналізуй|переклади|опиши|покажи|analy[sz]e|describe|show|translate|explain|wyjaśnij|opisz|pokaż|przeanalizuj|przetłumacz|erkläre|beschreibe|analysiere|übersetze|اشرح|فسّر|حلّل|ترجم)(?![\p{L}\p{N}_])/iu;
  // An explanation of an imperative is read-only. An explicit second action still counts.
  const thenEdit = /(?:^|\s)(?:then|and|потім|тоді|і|й|та|następnie|potem|dann|danach|ثم)\s*$/iu;
  if (/^(?:ändere|bearbeite|trage|schreibe|ändern|tragen|schreiben|setzen)(?:\s|$)/iu.test(action[0])) {
    const clause=unquoted.slice(action.index+action[0].length).split(/[.;!?\n]/u,1)[0];
    if (/(?:^|\s)(?:nicht|keine[nmsr]?)(?:\s|$)/iu.test(clause)) return null;
  }
  return discussion.test(prefix) && !thenEdit.test(prefix) ? null : action;
}

// For ordinary cell edits, bind a filename only from a separate, explicit output instruction.
function requestedCopyName(message) {
  const unquoted = outsideQuotes(message);
  const returning = returnVerb.exec(unquoted);
  if (!returning || !/[.!]\s*$/u.test(unquoted.slice(0, returning.index))) return;
  const name = copyRequest.exec(message.slice(returning.index))?.groups?.filename;
  if (!name) return;
  try { return require('../files/validation').safeName(name.replace(/^[«"]|[»"]$/gu, '')); }
  catch { return; }
}

function matchFindReplace(message) {
  if (!replaceCommand.test(message)) return;
  const unquoted = outsideQuotes(message);
  const replace = replaceCommand.exec(unquoted);
  if (!replace) return;
  const priorFind = findCommand.exec(unquoted.slice(0,replace.index));
  const action = priorFind || replace;
  const plan = {operation:'find_replace'};
  const scope = 'XLSX_FIND_REPLACE_SCOPE';
  let error;

  // Read scope outside quoted literals so a title or cell value may itself contain a command, filename or range.
  function takeScopes(text) {
    for (const location of [sheetLocation, rangeLocation]) {
      const hit = location.exec(outsideQuotes(text));
      if (!hit) continue;
      const tail = text.slice(hit.index + hit[0].length);
      let rest;
      if (location === sheetLocation) {
        const sheet = readTitle(tail);
        if (plan.sheetName !== undefined || !validSheetName(sheet.value)) error = scope;
        plan.sheetName = sheet.value;
        rest = sheet.rest;
      } else {
        const ref = rangeAddress.exec(tail);
        if (plan.replaceRange || !ref) error = scope;
        if (ref) {
          try {
            const area = require('./policy').range(ref[0].replace(/\s/gu,'').toUpperCase());
            plan.replaceRange = require('./rangeGeometry').address(area);
          } catch { error = scope; }
        }
        rest = tail.slice(ref?.[0].length || 0);
        if (/^\s*[,;]\s*\$?[a-z]{1,3}\$?\d/iu.test(rest)) error = scope;
      }
      text = text.slice(0,hit.index) + ' ' + rest.replace(/^\s*,\s*/u,'');
      if (location.test(outsideQuotes(text))) error = scope;
    }
    return text;
  }

  const prefix = takeScopes(message.slice(0,action.index)).trim();
  let tail = takeScopes(message.slice(action.index + action[0].length)).trimStart();
  const label = textLabel.exec(tail) || allQuoted.exec(tail);
  const explicit = Boolean(priorFind) || /\s/u.test(action[0]);
  const quoted = /^[«“„"']/u.test(tail);
  if (!label && !quoted && !explicit && !error) return;
  // A direct cell assignment still belongs to the existing cell-edit tool.
  if (!explicit && !plan.replaceRange && /(?:^|\s)(?:[ву]\s+(?:клітинці|комірці|ячейке)|in\s+(?:the\s+)?cell|w\s+komórce)\s+\$?[a-z]{1,3}\$?\d/iu.test(outsideQuotes(tail))) return;
  if (!isInstruction(prefix) || hypothetical.test(prefix) ||
      /(?:^|[\s,])(?:як|как|how|jak|не|nie|not|never|покажи|покажите|describe|покажіть|show|pokaż)(?=$|[\s,])/iu.test(prefix)) return {action,ignored:true};
  if (!validWorkbookLead(prefix) || !plan.sheetName) error = scope;
  if (label) tail = tail.slice(label[0].length);
  function takeLiteral() {
    const hit = quoteAtStart.exec(tail);
    if (!hit) return;
    tail = tail.slice(hit[0].length);
    return hit[5] === undefined ? hit.slice(1).find(value=>value!==undefined) : hit[5].replace(/''/gu,"'");
  }
  plan.findText = takeLiteral();
  const join = (priorFind ? replaceFoundWith : replaceWith).exec(tail);
  if (join) tail = tail.slice(join[0].length);
  plan.replaceText = join ? takeLiteral() : undefined;
  if (!plan.findText || !validCellText(plan.findText) || !validCellText(plan.replaceText)) error = scope;
  const suffix = tail.replace(inWorkbook,'').trim();
  const output = copyRequest.exec(/^[.!?]*$/u.test(suffix) ? '' : suffix);
  if (!output) error = scope;
  if (output?.groups.filename) {
    try { plan.requestedFilename = require('../files/validation').safeName(output.groups.filename.replace(/^[«"]|[»"]$/gu,'')); }
    catch { error = scope; }
  }
  return {action,plan,error,sourceText:prefix+' '+tail.split(returnVerb,1)[0]};
}

const sortCommand = /(?<![\p{L}\p{N}_.-])(?:відсортуй(?:те)?|сортуй(?:те)?|отсортируй(?:те)?|sort|posortuj(?:cie)?)(?=\s|$)/iu;
const sortRangeLabel = /^(?:(?:усі|всі|все|all|the|wszystkie)\s+)?(?:(?:рядки(?:\s+даних)?|строки|(?:data\s+)?rows|wiersze)(?:\s+(?:у|в|з|із|in|of|from|w|z))?\s+)?(?:(?:the\s+)?(?:діапазон(?:у|і)?|диапазон(?:а|е)?|range|zakres(?:ie|u)?)\s+)?/iu;
const sortKey = /^\s*,?\s*(?:за\s+(?:стовпцем|стовпчиком|колонкою|значеннями\s+(?:стовпця|колонки))|по\s+(?:стовпцю|столбцу|колонке)|by(?:\s+(?:the\s+)?column)?|według\s+kolumny)\s+\$?([A-Z]{1,3})(?![\p{L}\p{N}_$:])/iu;
const sortOrder = /^\s*,?\s*(?:(?<ascending>за\s+зростанням|[ув]\s+порядку\s+зростання|по\s+возрастанию|(?:in\s+)?ascending(?:\s+order)?|asc|від\s+меншого\s+до\s+більшого|(?:from\s+)?smallest\s+to\s+largest|rosnąco)|за\s+спаданням|[ув]\s+порядку\s+спадання|по\s+убыванию|(?:in\s+)?descending(?:\s+order)?|desc|від\s+більшого\s+до\s+меншого|(?:from\s+)?largest\s+to\s+smallest|malejąco)(?=$|[\s,.!?])/iu;

function sheetCommandContext(message, command) {
  if (!command.test(message)) return;
  const unquoted = outsideQuotes(message);
  const returning = returnVerb.exec(unquoted);
  const location = sheetLocation.exec(returning ? unquoted.slice(0,returning.index) : unquoted);
  let body = message, scan = unquoted, sheetName;
  // Keep offsets while removing the sheet title, which can itself be "Sort" or a filename.
  if (location) {
    const sheet = readTitle(message.slice(location.index + location[0].length));
    sheetName = sheet.value;
    const end = message.length - sheet.rest.length;
    const space = ' '.repeat(end-location.index);
    body = message.slice(0,location.index) + space + sheet.rest;
    scan = unquoted.slice(0,location.index) + space + unquoted.slice(end);
  }
  const action = command.exec(scan);
  if (!action) return;
  const prefix = body.slice(0,action.index).trim();
  const tail = body.slice(action.index + action[0].length).trimStart();
  return {action,prefix,tail,sheetName,location,returning};
}

function readOnlyRangeCommand({prefix,tail,returning}) {
  if (!isInstruction(prefix) || hypothetical.test(prefix) ||
      /(?<![\p{L}\p{N}_])(?:як|как|how|why|what|whether|jak|не|ні|nie|not|never|don't|don’t|should|would|покажи|покажіть|покажите|show|describe|demonstrate|pokaż)(?![\p{L}\p{N}_])/iu.test(outsideQuotes(prefix)))
    return true;
  if (!returning && /(?:\b(?:show|list|display)\b.*\bin (?:the )?chat\b|(?:покажи|виведи)\s+.*?[ув]\s+чаті|без\s+зміни\s+(?:файлу|книги)|without\s+(?:editing|modifying)\s+(?:the\s+)?(?:file|workbook))/iu.test(outsideQuotes(tail)))
    return true;
  return false;
}

function matchSort(message) {
  const ctx=sheetCommandContext(message,sortCommand);
  if (!ctx) return;
  const {action,prefix,tail,sheetName,location}=ctx;
  const rangeLabel = sortRangeLabel.exec(tail)[0];
  const ref = rangeAddress.exec(tail.slice(rangeLabel.length));
  if (!location && !ref && !/(?:рядк|стовп|діапазон|строк|столб|диапазон|rows?|column|range|wiersz|zakres)/iu.test(tail)) return;
  if (readOnlyRangeCommand(ctx)) return {action,ignored:true};
  const plan = {operation:'sort_range',sheetName};
  const afterRange = tail.slice(rangeLabel.length + (ref?.[0].length || 0));
  const firstOrder = sortOrder.exec(afterRange);
  const beforeKey = afterRange.slice(firstOrder?.[0].length || 0);
  const key = sortKey.exec(beforeKey);
  const afterKey = beforeKey.slice(key?.[0].length || 0);
  const order = firstOrder || sortOrder.exec(afterKey);
  const rest = firstOrder ? afterKey : afterKey.slice(order?.[0].length || 0);
  const suffix = rest.replace(inWorkbook,'').trim();
  const output = copyRequest.exec(/^[.!?]*$/u.test(suffix) ? '' : suffix);
  let error;
  if (!validWorkbookLead(prefix) || !validSheetName(sheetName) || !ref || !key || !order || !output) {
    error='XLSX_SORT_RANGE_SCOPE';
  } else {
    try {
      const shape=require('./rangeGeometry').sortGeometry(ref[0].replace(/\s/gu,'').toUpperCase(),key[1].toUpperCase(),order.groups.ascending?'asc':'desc');
      Object.assign(plan,{sortRange:shape.sortRange,sortColumn:shape.sortColumn,direction:shape.direction});
      if (output.groups?.filename)
        plan.requestedFilename=require('../files/validation').safeName(output.groups.filename.replace(/^[«"]|[»"]$/gu,''));
    } catch (cause) { error=cause.fileError==='XLSX_SORT_RANGE_LIMIT'?cause.fileError:'XLSX_SORT_RANGE_SCOPE'; }
  }
  return {action,plan,error,sourceText:prefix+' '+rest.split(returnVerb,1)[0]};
}

const filterCommand = /(?<![\p{L}\p{N}_.-])(?:(?<clear>очисти|очистіть|скинь|скиньте|clear|reset)\s+(?:(?:the|цей)\s+)?(?:автофільтр|фільтр|autofilter|filter)|(?:застосуй(?:те)?|увімкни|apply)\s+(?:(?:an?|the)\s+)?(?:автофільтр|фільтр|autofilter|filter)|(?<bare>відфільтруй(?:те)?|filter))(?=\s|$)/iu;
const filterRangeLabel = /^(?:(?:до|у|в|на|to|in|on|from|for)\s+)?(?:the\s+)?(?:(?:діапазон(?:у|і)?|range)\s+)?/iu;
const filterKey = /^[\s,]*(?:(?:і|й|та|and|to)\s+)?(?:(?:покажи|покажіть|показати|показуй|відобрази|залиш|show|display|keep)\s+(?:(?:лише|тільки|only|the)\s+)*(?:рядки|rows)[,\s]+)?(?:(?:де|за|where|with|by)\s+)?(?:(?:значення|(?:the\s+)?values?)\s+)?(?:(?:[ву]|in)\s+)?(?:(?:стовпці|стовпцем|стовпчику|стовпчиком|стовпець|колонці|колонкою|колонка|column)\s+)?\$?([a-z]{1,3})(?![\p{L}\p{N}_$])/iu;
const filterOperators = [
  ['gte',/^(?:>=|≥|більш(?:е|ий)\s+(?:або|чи)\s+дорівнює\s+|не\s+менше(?:\s+(?:за|ніж))?\s+|(?:greater\s+than\s+or\s+equal\s+to|at\s+least)\s+)/iu],
  ['lte',/^(?:<=|≤|менш(?:е|ий)\s+(?:або|чи)\s+дорівнює\s+|не\s+більше(?:\s+(?:за|ніж))?\s+|(?:less\s+than\s+or\s+equal\s+to|at\s+most)\s+)/iu],
  ['eq',/^(?:=|дорівнює\s+|is\s+|equals?\s+(?:to\s+)?)/iu],
  ['gt',/^(?:>|більш(?:е|ий)(?:\s+(?:за|ніж))?\s+|greater\s+than\s+)/iu],
  ['lt',/^(?:<|менш(?:е|ий)(?:\s+(?:за|ніж))?\s+|less\s+than\s+)/iu],
];

function filterCondition(tail, english) {
  const column=filterKey.exec(tail);
  if (!column) return;
  const comparison=tail.slice(column[0].length).trimStart().replace(/^is\s+(?=(?:at|less|greater|equal)\s)/iu,'');
  for (const [filterOperator,pattern] of filterOperators) {
    const operator=pattern.exec(comparison);
    if (!operator) continue;
    const literal=comparison.slice(operator[0].length).trimStart();
    const quoted=quoteAtStart.exec(literal);
    const number=english ? /^[+-]?\d+(?:\.\d+)?(?:e[+-]?\d+)?/iu : /^[+-]?\d+(?:[.,]\d+)?(?:e[+-]?\d+)?/iu;
    const value=quoted || number.exec(literal);
    if (!value) return;
    const filterValue=quoted ? (quoted[5]===undefined ? quoted.slice(1).find(v=>v!==undefined) : quoted[5].replace(/''/gu,"'"))
      : Number(value[0].replace(',','.'));
    return {condition:{filterColumn:column[1].toUpperCase(),filterOperator,filterValue},rest:literal.slice(value[0].length)};
  }
}

function matchFilter(message) {
  const ctx=sheetCommandContext(message,filterCommand);
  if (!ctx) return;
  const {action,prefix,tail,sheetName,location,returning}=ctx;
  const label=filterRangeLabel.exec(tail)[0];
  const ref=rangeAddress.exec(tail.slice(label.length));
  // General requests to filter/search/extract records for an answer keep their analysis path.
  if (action.groups.bare && (!ref || !location && !returning)) return;
  if (!ref && !location && !/діапазон|\brange\b/iu.test(tail)) return;
  if (readOnlyRangeCommand(ctx)) return {action,ignored:true};
  const plan={operation:'filter_range',sheetName,filterMode:action.groups.clear?'clear':'apply'};
  let rest=tail.slice(label.length+(ref?.[0].length||0)), error;
  if (plan.filterMode==='apply') {
    const parsed=filterCondition(rest,/^[a-z]/iu.test(action[0]));
    if (parsed) {
      Object.assign(plan,parsed.condition);
      rest=parsed.rest;
    } else error='XLSX_FILTER_RANGE_SCOPE';
  }
  const suffix=rest.replace(inWorkbook,'').trim();
  const output=copyRequest.exec(/^[.!?]*$/u.test(suffix)?'':suffix);
  if (!validWorkbookLead(prefix) || !validSheetName(sheetName) || !ref || !output) error='XLSX_FILTER_RANGE_SCOPE';
  if (!error) {
    try {
      const input=ref[0].replace(/\s/gu,'').toUpperCase();
      const shape=require('./filterGeometry').filterGeometry({...plan,filterRange:input});
      plan.filterRange=shape.filterRange;
      if (output.groups?.filename)
        plan.requestedFilename=require('../files/validation').safeName(output.groups.filename.replace(/^[«"]|[»"]$/gu,''));
    } catch (cause) { error=cause.fileError==='XLSX_FILTER_RANGE_LIMIT'?cause.fileError:'XLSX_FILTER_RANGE_SCOPE'; }
  }
  return {action,plan,error,sourceText:prefix+' '+rest.split(returnVerb,1)[0]};
}

function match(message) {
  // The two cell literals are case sensitive and must retain their original Unicode representation.
  const replace = matchFindReplace(message);
  if (replace) return replace;
  const filter=matchFilter(message);
  if (filter) return filter;
  message = message.normalize('NFC');
  const sort = matchSort(message);
  if (sort) return sort;
  const action = appendCommand.exec(message);
  const rename = renameCommand.exec(message);
  const duplicate = duplicateCommand.exec(message);
  const move = moveCommand.exec(message);
  const insert = insertCommand.exec(message);
  const columns = insertColumnsCommand.exec(message);
  const remove = deleteCommand.exec(message);
  const rangeCopy = rangeCommand.exec(message);
  const fill=matchFill(message);
  const removeColumns = deleteColumnsCommand.exec(message);
  const first = [action,rename,duplicate,move,insert,columns,removeColumns,rangeCopy,fill?.action].filter(Boolean).sort((a,b)=>a.index-b.index)[0];
  // Without a row number a preceding verb may be part of a compound request
  // already handled by an existing action's scope check.
  if (remove && (!first || remove.index<first.index && deletedRange.test(message.slice(remove.index+remove[0].length))))
    return matchGrid(message,remove,'delete_rows');
  if (fill && first===fill.action) return fill;
  if (rangeCopy && first===rangeCopy) return matchRange(message,rangeCopy);
  if (removeColumns && first===removeColumns) return matchGrid(message,removeColumns,'delete_columns');
  if (columns && first===columns) return matchGrid(message,columns,'insert_columns');
  if (insert && first===insert) return matchGrid(message,insert,'insert_rows');
  if (move && first===move) return matchMove(message,move);
  if (duplicate && first===duplicate) return matchNamedEdit(message,duplicate,'copy_sheet');
  if (rename && first===rename) return matchNamedEdit(message,rename,'rename_sheet');
  if (!action) return null;
  const prefix = message.slice(0,action.index);
  if (!isInstruction(prefix)) return {ignored:true};
  const tail = message.slice(action.index + action[0].length).replace(label,'');
  const {value:sheetName,rest:afterTitle} = readTitle(tail);
  let error;
  if (!sheetName || !validSheetName(sheetName)) error = 'XLSX_APPEND_NAME_REQUIRED';
  else {
    const suffix = afterTitle.replace(inWorkbook,'').replace(endPosition,'').replace(inWorkbook,'').trim();
    if (!copyRequest.test(suffix) && !/^[.!?]*$/.test(suffix)) error = 'XLSX_APPEND_SCOPE';
  }
  // Before/after another tab or an additional data operation needs a different editing plan.
  if (unsupportedPosition.test(prefix)) error = 'XLSX_APPEND_SCOPE';
  if (extraEdit.test(prefix)) error = 'XLSX_APPEND_SCOPE';
  // A quoted sheet name can itself contain “.xlsx”; only source mentions outside that title count.
  const sourceText = prefix + ' ' + afterTitle.split(returnVerb,1)[0];
  return {action,plan:{operation:'append_sheet',sheetName},sourceText,error};
}

module.exports = {match, requestedCopyName, findEditInstruction};
