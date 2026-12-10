const {replyLanguage, stripResponseDirective} = require('../documentJobs/responseLanguage');
const {
  marker, decimal, commonSlots, compileClause, contextClauses, deliveryClauses,
  rowOrColumn, namedPdf, pageIndex, protect, parseClauses,
} = require('./requestClauses');

const number = '-?' + decimal + '(?:[0-9٠-٩۰-۹.,/٫٬-]{0,21}' + decimal + ')?';
const key = '[\\p{L}\\p{M}\\p{N}_-]{1,100}';
const names = {
  ...commonSlots,
  row:'(?:' + marker + '|' + key + ')', column:'(?:' + marker + '|' + key + ')',
  old:'(?:' + marker + '|' + number + ')', new:'(?:' + marker + '|' + number + ')',
};

// Clauses are independent of language and of each other's order. A leftover
// instruction or repeated address makes the proposed write ambiguous.
const rules = [
  ...contextClauses,
  '(?:(?:у |в )?ряд(?:ку|ок)(?: (?:із|з|за) кодом)?|(?:(?:in|of) (?:the )?)?row(?: (?:with (?:the )?)?(?:code|key))?|(?:w )?wiersz(?:u)?(?: (?:o kodzie|z kodem))?|(?:(?:in )?(?:der )?)?Zeile(?: mit (?:dem )?Code)?|(?:في )?الصف(?: ذي الرمز| بالرمز)?)(?:\\s*[:=]\\s*| ){row}',
  '(?:(?:у |в )?(?:колонці|колонка|стовпці)|(?:in (?:the )?)?column|(?:w )?kolumn(?:ie|a)|(?:(?:in )?(?:der )?)?Spalte|(?:و?في )?(?:العمود|عمود))(?:\\s*[:=]\\s*| ){column}',
  '(?:in (?:the )?){column} column',
  '(?:update|edit|set) (?:only )?(?:the |this )?(?:numeric |table )?(?:cell|field|value)',
  '(?:old value|початкове значення|старе значення|stara wartość|alter Wert|القيمة القديمة)(?:\\s*[:=]\\s*| ){old}',
  '(?:new value|нове значення|nowa wartość|neuer Wert|القيمة الجديدة)(?:\\s*[:=]\\s*| ){new}',
  '(?:заміни|змінити|зміни|replace|change|zamień|zmień|ersetze|ändere|استبدل|غيّر) (?:значення |the value |wartość |den Wert |القيمة )?{old} (?:на |with |by |to |na |durch |in |auf |إلى |ب[ـ]?\\s*){new}',
  '(?:change (?:the )?(?:amount|value) from|зміни (?:суму|значення) з|zmień (?:kwotę|wartość) z|ändere den Wert von|غيّر (?:القيمة|المبلغ) من) {old} (?:to|на|na|auf|إلى) {new}',
  '{old}\\s*(?:→|->)\\s*{new}',
  '(?:зміни (?:тільки|лише) цю клітинку|збережи (?:решту тексту й оформлення|решту без змін)|change only (?:this|that) cell|keep (?:everything else|the rest of the text and (?:formatting|layout)|all other (?:cells|text) and (?:formatting|layout)) unchanged|zmień tylko tę komórkę|zachowaj pozostały tekst i (?:układ|formatowanie)|ändere nur diese Zelle|behalte (?:das übrige Layout|den übrigen Text und die Formatierung) bei|عدّل هذه الخلية فقط|غيّر هذه الخلية فقط|اترك (?:بقية النص والتنسيق|باقي المستند) (?:كما (?:هما|هو)|دون تغيير))',
  ...deliveryClauses,
].map(pattern => compileClause(pattern, names));

const amountWord = /(?:сум(?:у|а|и)|числове поле|(?<!\p{L})(?:amount|numeric field|betrag|kwot[ęa])(?!\p{L})|المبلغ|الحقل الرقمي)/u;
const action = /замін|змін|(?<!\p{L})(?:replace|change|edit|update|set|zamień|zmień|ersetze|ändere|setze)(?!\p{L})|استبدل|غيّر|عدّل|→|->/u;
const literalNumber = /^(?=[^\n]*[0-9٠-٩۰-۹])[0-9٠-٩۰-۹.,/٫٬-]{1,24}$/u;

function read(message, prior) {
  const {prose, values, forgedMarker} = protect(message);
  const rest = stripResponseDirective(prose).trim();
  const words = rest.toLowerCase();
  if (!action.test(words) || (!rowOrColumn.test(words) && !amountWord.test(words))) return null;
  const language = replyLanguage(prose, prior);
  const invalid = {responseLanguage:language, error:'PDF_CELL_ADDRESS'};
  if (message.length > 20000 || forgedMarker) return invalid;
  const slots = parseClauses(rest, rules, values);
  if (!slots) return invalid;
  const {page,row,column,old,filename} = slots;
  const page_number = pageIndex(page || '');
  if (!page_number || !row || !column || row.length > 100 || column.length > 100 ||
      !literalNumber.test(old || '') || !literalNumber.test(slots.new || '') || old === slots.new ||
      (filename && (!namedPdf.test(filename) || Buffer.byteLength(filename)>180))) return invalid;
  return {responseLanguage:language, ...(filename ? {filename} : {}),
    cell:{page_number, row_key:row, column, old, new:slots.new}};
}

module.exports = {read};
