const {replyLanguage, stripResponseDirective} = require('../documentJobs/responseLanguage');
const {
  marker, decimal, commonSlots, compileClause, contextClauses, deliveryClauses,
  rowOrColumn, namedPdf, pageIndex, protect, parseClauses,
} = require('./requestClauses');

const dottedDate = decimal + '{1,2}\\.' + decimal + '{1,2}\\.' + decimal + '{4}';
const dateSlot = '(?:' + marker + '|' + dottedDate + ')';
// For a bare heading, consume one name or several space-separated words up
// to a clause delimiter. Quoting also permits punctuation inside headings.
const headingWord = "[\\p{L}\\p{N}][\\p{L}\\p{M}\\p{N}'’_-]*";
const bareHeading = headingWord + '(?:\\s+' + headingWord + '){0,10}(?=$|[,.;:!?،؛؟])';
const slots = {
  ...commonSlots,
  section: '(?:' + marker + '|' + bareHeading + '|' + headingWord + ')',
  old:dateSlot, new:dateSlot, scopedOld:dateSlot,
  edit:'(?:заміни(?:ти)?|поміняй|зміни|replace|change|update|zamień|zmień|ersetze|ändere|استبدل|بدّل|غيّر|غير|عدّل)',
};
const rules = [
  ...contextClauses,
  '(?:(?:у |в )?(?:розділі|розділ|блоці)|(?:in |under )?(?:the )?(?:section|heading)(?: titled| named)?|(?:w )?(?:sekcji|rozdziale)|(?:im |in dem )?Abschnitt|(?:تحت عنوان|(?:و?في )?(?:القسم|قسم)))(?:\\s*[:=]\\s*| ){section}',
  '(?:in|under) (?:the )?{section} section',
  '(?:заміни(?:ти)?|поміняй|зміни) (?:лише |тільки )?(?:дату )?(?:з |із )?{old} на {new}',
  '(?:replace|change|update) (?:only )?(?:the )?(?:date )?(?:from )?{old} (?:with|by|to) {new}',
  '(?:zamień|zmień) (?:tylko )?(?:datę )?(?:z )?{old} na {new}',
  // The location may sit between the verb and the dates, e.g. "Change the date
  // on page 2 in section X from A to B" or "Ersetze im Abschnitt X das Datum A durch B".
  '{edit}(?: the date| das Datum| дат[уа]| datę| التاريخ)?(?= (?:на|у|в|in|on|under|im|auf|w|na|في) )',
  '(?:(?:the date |das Datum |Datum |дату |datę |التاريخ )?(?:from |von |із |з |z |من )?){scopedOld} (?:на |with |by |to |na |durch |in |auf |بالتاريخ |بـ?\\s*|إلى (?:التاريخ )?){new}',
  '(?:ersetze|ändere) (?:nur )?(?:das )?(?:Datum )?(?:von )?{old} (?:durch|auf|in) {new}',
  '(?:استبدل|بدّل|غيّر|غير|عدّل) (?:التاريخ )?(?:من )?{old} (?:بالتاريخ |بـ?\\s*|إلى (?:التاريخ )?){new}',
  '{old}\\s*(?:→|->)\\s*{new}',
  '{edit} (?:the date|дату|datę|das Datum|التاريخ)',
  '(?:old date|previous date|стара дата|поточна дата|stara data|bisheriges Datum|التاريخ القديم)(?:\\s*[:=]\\s*| ){scopedOld}',
  '(?:new date|нова дата|nowa data|neues Datum|التاريخ الجديد)(?:\\s*[:=]\\s*| ){new}',
  '(?:зміни (?:тільки|лише) (?:цю дату|це входження)|решту (?:залиш|збережи) без змін|(?:решту тексту й )?верстку збережи|збережи (?:верстку|решту (?:тексту й (?:верстку|оформлення)|без змін))|інші дати (?:залиш без змін|не змінюй)|нічого більше не змінюй)',
  '(?:change only (?:this|that) (?:date|occurrence)|(?:keep|leave) (?:everything else|all other dates|the rest of the (?:text|document)|the layout) unchanged|preserve the layout)',
  '(?:zmień tylko (?:tę datę|to wystąpienie)|(?:resztę|pozostałe daty) (?:pozostaw|zostaw) bez zmian|zachowaj (?:układ|pozostały tekst i układ))',
  '(?:ändere nur (?:dieses Datum|dieses Vorkommen|diese Stelle)|(?:lass|lasse) (?:alles andere|alle anderen Daten|das Layout) unverändert|behalte das Layout bei)',
  '(?:(?:غيّر|غير|عدّل) (?:هذا التاريخ|هذا الموضع) فقط|اترك (?:بقية النص والتنسيق|باقي المستند|بقية التواريخ|التواريخ الأخرى) (?:دون تغيير|كما هو)|حافظ على التنسيق)',
  ...deliveryClauses,
].map(pattern => compileClause(pattern, slots));

const editVerb = /заміни|замінити|зміни|змінити|поміняй|(?<!\p{L})(?:replace|change|update|edit|zamień|zmień|ersetze|ändere)(?!\p{L})|استبدل|بدّل|غيّر|غير|عدّل|→|->/iu;
const dateWord = /(?<!\p{L})(?:дат[ауи]|датою|dates?|datę|daty|data|datum|التاريخ|تاريخ)(?!\p{L})/iu;
const dateLike = new RegExp('(?<![\\p{L}\\p{N}])' + decimal + '{1,4}[-/.]' + decimal +
  '{1,2}[-/.]' + decimal + '{1,4}(?![\\p{L}\\p{N}])', 'u');
const quotedDateLike = new RegExp('^' + dateLike.source + '$', 'u');
const analysisLead = /^(?:please\s+)?(?:how|why|can you explain|explain|summari[sz]e|як|чому|поясни|czy|jak|wyjaśnij|wie|warum|erkläre|كيف|لماذا|اشرح)(?!\p{L})/iu;

function validDate(text) {
  if (typeof text !== 'string' || !/^[0-9.]+$|^[٠-٩.]+$|^[۰-۹.]+$/u.test(text)) return false;
  const parts = /^(\p{Nd}{1,2})\.(\p{Nd}{1,2})\.(\p{Nd}{4})$/u.exec(text);
  if (!parts) return false;
  const [day, month, year] = parts.slice(1).map(pageIndex);
  if (!year || !month || month > 12 || !day) return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  return day <= [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
}

function read(message, prior) {
  if (typeof message !== 'string') return null;
  const {prose, values, forgedMarker} = protect(message);
  // Boundary direction marks copied from RTL prose may separate tokens.
  // Never strip or reorder marks inside a protected document literal.
  const normalizedProse = prose.replace(/[\u061c\u200e\u200f]/gu, ' ');
  const rest = stripResponseDirective(normalizedProse).trim();
  if (!editVerb.test(rest) || analysisLead.test(rest) || rowOrColumn.test(rest.toLowerCase())) return null;
  if (!dateWord.test(rest) && !dateLike.test(rest) && !values.some(v => quotedDateLike.test(v))) return null;

  const responseLanguage = replyLanguage(normalizedProse, prior);
  const invalid = {error:'PDF_CELL_TEXT_SYNTAX', responseLanguage};
  if (forgedMarker || message.length > 20000) return invalid;
  const fields = parseClauses(rest, rules, values);
  if (!fields) return invalid;
  const page = pageIndex(fields.page || '');
  const {section, filename} = fields;
  if (Boolean(fields.scopedOld) !== Boolean(fields.edit) || (fields.scopedOld && fields.old)) return invalid;
  const old = fields.old || fields.scopedOld;
  if (!page || !section || section.length > 160 || !validDate(old) ||
      !validDate(fields.new) || old === fields.new ||
      (filename && (!namedPdf.test(filename) || Buffer.byteLength(filename) > 180))) return invalid;

  return {responseLanguage, ...(filename ? {filename} : {}),
    text:{scope:{page, section, party:null}, changes:[{old, new:fields.new}]}};
}

module.exports = {read};
