const {replyLanguage, stripResponseDirective} = require('../documentJobs/responseLanguage');

const quotes = /«([^«»\r\n]+)»|„([^„“”\r\n]+)[“”]|“([^“”\r\n]+)”|"([^"\r\n]+)"|‘([^‘’\r\n]+)’|(?<![\p{L}\p{N}])'([^'\r\n]+)'(?![\p{L}\p{N}])/gu;
const marker = '⟦[0-9]+⟧';
const decimal = '[0-9٠-٩۰-۹]';
const number = '-?' + decimal + '(?:[0-9٠-٩۰-۹.,/٫٬-]{0,21}' + decimal + ')?';
const key = '[\\p{L}\\p{M}\\p{N}_-]{1,100}';
const names = {
  page:'(?:' + marker + '|' + decimal + '{1,6})',
  row:'(?:' + marker + '|' + key + ')', column:'(?:' + marker + '|' + key + ')',
  old:'(?:' + marker + '|' + number + ')', new:'(?:' + marker + '|' + number + ')',
  filename:'(?:' + marker + '|[\\p{L}\\p{N}_-][\\p{L}\\p{M}\\p{N}_.-]*\\.pdf)',
};
const separator = /^[\s,.:;!?،؛؟]+/u;
function clause(pattern) {
  const source = pattern.replaceAll(' ', '\\s+').replace(/\{(\w+)\}/g, (_, name) => '(?<' + name + '>' + names[name] + ')');
  return new RegExp('^(?:' + source + ')(?=$|[\\s,.:;!?،؛؟])', 'iu');
}

// Clauses are independent of language and of each other's order. A leftover
// instruction or repeated address makes the proposed write ambiguous.
const rules = [
  '(?:please|будь ласка|proszę|bitte|من فضلك)',
  '(?:(?:у|в) (?:прикріпленому )?(?:PDF|ПДФ)|(?:in|of) (?:the )?(?:attached )?PDF(?: file)?|w (?:załączonym )?(?:pliku )?PDF|(?:in der|in dem|im) (?:angehängten |beigefügten )?PDF(?:-Datei)?|في (?:ملف )?PDF(?: المرفق)?)',
  '(?:(?:на )?сторін(?:ці|ка)|(?:on )?(?:physical )?page|(?:na )?stron(?:ie|a)|(?:auf )?Seite|(?:في )?الصفحة)(?:\\s*[:=]\\s*| ){page}',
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
  '(?:поверни (?:відредаговану )?(?:копію|файл|PDF) (?:з назвою|під назвою|як)|return (?:the )?(?:edited )?(?:copy|file|PDF) (?:as|named)|save (?:the (?:edited )?(?:copy|file|PDF) )?as|zwróć (?:edytowaną |poprawioną )?(?:kopię|plik|PDF) (?:pod nazwą|jako)|zapisz (?:plik )?jako|speichere (?:die (?:bearbeitete )?(?:Kopie|Datei) )?als|و?أعد (?:النسخة(?: المعدلة)?|الملف) باسم) {filename}',
  '(?:(?:і |й |та )?поверни (?:відредаговану копію|копію|файл|PDF)|(?:and )?return the (?:edited )?(?:file|copy|PDF)|zwróć (?:plik|kopię)|أعد النسخة)',
  'gib die (?:bearbeitete )?(?:Kopie|Datei) (?:unter dem Namen|als) {filename} zurück',
].map(clause);

const rowOrColumn = /ряд(?:ку|ок)|колон(?:ці|ка)|стовпці|(?<!\p{L})(?:row|column|wierszu?|wiersz|kolumnie|kolumna|zeile|spalte)(?!\p{L})|الصف(?!حة)|عمود/u;
const amountWord = /(?:сум(?:у|а|и)|числове поле|(?<!\p{L})(?:amount|numeric field|betrag|kwot[ęa])(?!\p{L})|المبلغ|الحقل الرقمي)/u;
const action = /замін|змін|(?<!\p{L})(?:replace|change|edit|update|set|zamień|zmień|ersetze|ändere|setze)(?!\p{L})|استبدل|غيّر|عدّل|→|->/u;
const namedPdf = /^[\p{L}\p{N}_-][\p{L}\p{M}\p{N} _().'’\-]*\.pdf$/iu;
const literalNumber = /^(?=[^\n]*[0-9٠-٩۰-۹])[0-9٠-٩۰-۹.,/٫٬-]{1,24}$/u;
function pageIndex(token) {
  if (!/^[0-9]{1,6}$|^[٠-٩]{1,6}$|^[۰-۹]{1,6}$/u.test(token)) return 0;
  return Number(token.replace(/[٠-٩]/gu, d=>String(d.charCodeAt(0)-0x660))
    .replace(/[۰-۹]/gu, d=>String(d.charCodeAt(0)-0x6f0)));
}

function read(message, prior) {
  const values = [];
  const prose = message.replace(quotes, (...parts) => {
    values.push(parts.slice(1, 7).find(s => s !== undefined));
    return '⟦' + (values.length-1) + '⟧';
  });
  let rest = stripResponseDirective(prose).trim();
  const words = rest.toLowerCase();
  if (!action.test(words) || (!rowOrColumn.test(words) && !amountWord.test(words))) return null;
  const language = replyLanguage(prose, prior);
  const invalid = {responseLanguage:language, error:'PDF_CELL_ADDRESS'};
  if (message.length > 20000 || /[⟦⟧]/u.test(message.replace(quotes, ''))) return invalid;
  const slots = {};
  while (rest) {
    let matched;
    for (const rule of rules) {
      matched = rule.exec(rest);
      if (matched) break;
    }
    if (!matched) return invalid;
    for (const [role, token] of Object.entries(matched.groups || {})) {
      const ref = /^⟦(\d+)⟧$/u.exec(token);
      const value = ref ? values[Number(ref[1])] : token;
      if (Object.hasOwn(slots, role) || !value || value.trim() !== value || /\p{C}/u.test(value)) return invalid;
      slots[role] = value;
    }
    rest = rest.slice(matched[0].length).replace(separator,'');
  }
  const {page,row,column,old,filename} = slots;
  const page_number = pageIndex(page || '');
  if (!page_number || !row || !column || row.length > 100 || column.length > 100 ||
      !literalNumber.test(old || '') || !literalNumber.test(slots.new || '') || old === slots.new ||
      (filename && (!namedPdf.test(filename) || Buffer.byteLength(filename)>180))) return invalid;
  return {responseLanguage:language, ...(filename ? {filename} : {}),
    cell:{page_number, row_key:row, column, old, new:slots.new}};
}

module.exports = {read};
