// Bind a single explicit append command to the requested title before a model call.
// Cell edits and creating a new workbook keep their existing routes.
const {validSheetName} = require('../files/office');
const command = /(?<![\p{L}\p{N}_])(?:додай|додайте|створи|створіть|добавь|добавьте|создай|создайте|add|append|create|dodaj|utwórz)\s+(?:(?:[ву] кінець книги|в конец книги|a|an|one|new|blank|empty|один|новий|порожній|пустий|новый|пустой|nowy|pusty)\s+)*(?:аркуш|лист|worksheet|sheet|arkusz)(?![\p{L}\p{N}_])/iu;
const label = /^\s*(?:(?:із назвою|з назвою|під назвою|назвою|с названием|под названием|named|called|o nazwie)\s+)?/iu;
const title = /^(?:«([^»]+)»|“([^”]+)”|„([^”]+)”|"([^"]+)"|'([^']+)'|([\p{L}\p{N}_-]+))/u;
const endPosition = /^(?:\s+(?:[ву] (?:кінець|кінці)|наприкінці|в конец|в конце|at the end(?: of)?|to the end(?: of)?|na ko[nń](?:cu|iec))(?:\s+(?:цієї книги|книги|the workbook|the spreadsheet|skoroszytu))?)/iu;
const inWorkbook = /^\s+(?:у|в|до|in|to|w)\s+(?:(?:файлі|файл|книзі|книгу|книге|the file|the workbook|pliku)\s+)?(?:«[^»]+\.xlsx»|"[^"]+\.xlsx"|[\p{L}\p{N}_().-]+\.xlsx)(?=\s|[,.!?]|$)/iu;
const copyRequest = /^(?:[\s,.!?—-]*(?:(?:і|й|та|и|and|i)\s+)?(?:поверни|поверніть|збережи|верни|верните|сохрани|return|save|zwróć|zapisz)\s+(?:(?:мені|мне|the|a|an|updated|edited|оновлену|оновлений|обновлённую|обновленную|нову|новый|excel|xlsx|zaktualizowaną)\s+)*(?:копію|копию|книгу|файл|copy|workbook|file|kopię)(?:\s+xlsx)?(?:\s+(?:as|named|під назвою|з назвою|как|jako)\s+(?:«[^»]+\.xlsx»|"[^"]+\.xlsx"|[\p{L}\p{N}_().-]+\.xlsx))?[\s.!?]*)?$/iu;

function match(message) {
  const action = command.exec(message);
  if (!action) return null;
  const prefix = message.slice(0,action.index);
  if (/(?:^|\s)(?:не|ніколи не|никогда не|never|do not|don't|don’t|not to|can i|should i|if i)\s*$/iu.test(prefix)) return null;
  if (/(?:як|как|how|jak)\s+(?:(?:do|can|would|to|i|you|we|мені|мне|можна|могу|mogę)\s+)*$/iu.test(prefix)) return null;
  const tail = message.slice(action.index + action[0].length).replace(label,'');
  const name = title.exec(tail);
  const sheetName = name?.slice(1).find(value => value !== undefined);
  let error;
  if (!sheetName || !validSheetName(sheetName)) error = 'XLSX_APPEND_NAME_REQUIRED';
  else {
    const suffix = tail.slice(name[0].length).replace(inWorkbook,'').replace(endPosition,'').replace(inWorkbook,'').trim();
    if (!copyRequest.test(suffix) && !/^[.!?]*$/.test(suffix)) error = 'XLSX_APPEND_SCOPE';
  }
  // Before/after another tab or an additional data operation needs a different editing plan.
  if (/(?<![\p{L}\p{N}_])(?:перед|між|після|на початк[уи]|спочатку|после|между|в начал[ое]|before|between|after|at the beginning|at the start|przed|pomiędzy)(?=\s|$)/iu.test(prefix)) error = 'XLSX_APPEND_SCOPE';
  if (/(?:^|\s)(?:зміни|заміни|видали|перейменуй|заповни|измени|измените|удали|change|delete|remove|rename|fill|set|insert|replace|zmień|usuń)\s/iu.test(prefix)) error = 'XLSX_APPEND_SCOPE';
  // A quoted sheet name can itself contain “.xlsx”; only source mentions outside that title count.
  const afterTitle = name ? tail.slice(name[0].length) : '';
  const sourceText = prefix + ' ' + afterTitle.split(/(?<![\p{L}\p{N}_])(?:поверни|поверніть|збережи|верни|верните|сохрани|return|save|zwróć|zapisz)\s/iu,1)[0];
  return {action,sheetName,sourceText,error};
}

module.exports = {match};
