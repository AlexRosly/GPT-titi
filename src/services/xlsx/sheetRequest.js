// Bind explicit sheet titles to a single structural edit before a model call.
// Cell edits and creating a new workbook keep their existing routes.
const {validSheetName} = require('../files/office');
const appendCommand = /(?<![\p{L}\p{N}_])(?:додай|додайте|створи|створіть|добавь|добавьте|создай|создайте|add|append|create|dodaj|utwórz)\s+(?:(?:[ву] кінець книги|в конец книги|a|an|one|new|blank|empty|один|новий|порожній|пустий|новый|пустой|nowy|pusty)\s+)*(?:аркуш|лист|worksheet|sheet|arkusz)(?![\p{L}\p{N}_])/iu;
const label = /^\s*(?:(?:із назвою|з назвою|під назвою|назвою|с названием|под названием|named|called|o nazwie)\s+)?/iu;
const title = /^(?:«([^»]+)»|“([^”]+)”|„([^”]+)”|"([^"]+)"|'((?:[^']|'')+)'|([\p{L}\p{N}_-]+))/u;
const endPosition = /^(?:\s+(?:[ву] (?:кінець|кінці)|наприкінці|в конец|в конце|at the end(?: of)?|to the end(?: of)?|na ko[nń](?:cu|iec))(?:\s+(?:цієї книги|книги|the workbook|the spreadsheet|skoroszytu))?)/iu;
const inWorkbook = /^\s+(?:у|в|до|in|to|w)\s+(?:(?:файлі|файл|книзі|книгу|книге|the file|the workbook|pliku)\s+)?(?:«[^»]+\.xlsx»|"[^"]+\.xlsx"|[\p{L}\p{N}_().-]+\.xlsx)(?=\s|[,.!?]|$)/iu;
const copyRequest = /^(?:[\s,.!?—-]*(?:(?:і|й|та|и|and|i)\s+)?(?:поверни|поверніть|збережи|верни|верните|сохрани|return|save|zwróć|zapisz)\s+(?:(?:мені|мне|the|a|an|updated|edited|оновлену|оновлений|обновлённую|обновленную|нову|новый|excel|xlsx|zaktualizowaną)\s+)*(?:копію|копию|книгу|файл|copy|workbook|file|kopię)(?:\s+xlsx)?(?:\s+(?:as|named|під назвою|з назвою|как|jako)\s+(?:«[^»]+\.xlsx»|"[^"]+\.xlsx"|[\p{L}\p{N}_().-]+\.xlsx))?[\s.!?]*)?$/iu;

const renameCommand = /(?<![\p{L}\p{N}_])(?:перейменуй(?:те)?\s+(?:аркуш|лист)|змін(?:и|іть)\s+назву\s+аркуша|переименуй(?:те)?\s+лист|rename\s+(?:the\s+)?(?:worksheet|sheet|tab)|change\s+the\s+name\s+of\s+(?:the\s+)?(?:worksheet|sheet|tab)|zmień\s+nazwę\s+arkusza)(?![\p{L}\p{N}_])\s*/iu;
const duplicateCommand = /(?<![\p{L}\p{N}_])(?:скопіюй(?:те)?\s+(?:аркуш|лист)|продублюй(?:те)?\s+(?:аркуш|лист)|(?:створи|створіть)\s+копію\s+аркуша|скопируй(?:те)?\s+лист|(?:copy|duplicate)\s+(?:the\s+)?(?:entire\s+)?(?:worksheet|sheet|tab)|(?:zduplikuj|skopiuj)\s+arkusz)(?![\p{L}\p{N}_])\s*/iu;
const copyAs = /^\s+(?:під\s+назвою|з\s+назвою|як|с\s+названием|под\s+названием|как|as|to|named|jako|pod\s+nazwą)\s+/iu;
const unsupportedPosition = /(?<![\p{L}\p{N}_])(?:перед|між|після|на початк[уи]|спочатку|после|между|в начал[ое]|before|between|after|at the beginning|at the start|przed|pomiędzy)(?=\s|$)/iu;
const otherWorkbook = /(?:інш(?:у|ій|ої)|нов(?:у|ій|ої)|друг(?:ую|ой)|нов(?:ую|ой))\s+(?:книг[ауие]|книзі)|(?:інш(?:ому|ий)|друг(?:ом|ой))\s+файл|(?:another|different|new)\s+(?:workbook|spreadsheet|file)|(?:innego|nowego|innym|nowym)\s+skoroszy/iu;
// A filename introduced as the destination describes a second workbook.
const workbookDestination = /^\s+(?:to|into|do|до|[ву](?!\s+(?:файлі|книзі|файле|книге)\s))\s+(?:(?:файл|книгу|the file|the workbook|pliku)\s+)?(?:«[^»]+\.xlsx»|"[^"]+\.xlsx"|[\p{L}\p{N}_().-]+\.xlsx)(?=$|[\s,.!?])/iu;
const separator = /^\s+(?:на|в|у|to|as|na)\s+/iu;
const extraEdit = /(?:^|\s)(?:зміни|заміни|видали|перейменуй|заповни|додай|измени|измените|удали|добавь|change|delete|remove|rename|fill|set|insert|replace|add|zmień|usuń)\s/iu;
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
function match(message) {
  const action = appendCommand.exec(message);
  const rename = renameCommand.exec(message);
  const duplicate = duplicateCommand.exec(message);
  const first = [action,rename,duplicate].filter(Boolean).sort((a,b)=>a.index-b.index)[0];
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

module.exports = {match};
