// Consume request clauses in any supported language. Quoted Word text is opaque:
// punctuation, case and spelling inside it are never used as grammar.
const {replyLanguage, stripResponseDirective} = require('../documentJobs/responseLanguage');

const profile = 'table-cell-text-v1';
const quotedText = /«[^«»"„“”\r\n]{1,120}»|"[^«»"„“”\r\n]{1,120}"|“[^«»"„“”\r\n]{1,120}”|„[^«»"„“”\r\n]{1,120}[“”]|(?<![\p{L}\p{N}])'[^'\r\n]{1,120}'(?![\p{L}\p{N}])|‘[^‘’\r\n]{1,120}’/gu;
const literal = '⟦[0-9]+⟧';
const textValue = '(?:' + literal + '|[\\p{L}\\p{M}\\p{N}_-]{1,120})';
const fields = {
  title: textValue, column: textValue, oldText: textValue, newText: textValue,
  code: '(?:' + literal + '|[\\p{L}\\p{N}_-]{1,64})',
  filename: '(?:' + literal + '|[\\p{L}\\p{N}_-][\\p{L}\\p{N}_.-]{0,90}\\.docx)',
};
const codeValue = /^[\p{L}\p{N}_-]{1,64}$/u;
const filenameValue = /^[\p{L}\p{N}_-][\p{L}\p{N}_.-]{0,90}\.docx$/iu;

function clause(pattern) {
  const source = pattern.replaceAll(' ', '\\s+').replace(/\{(\w+)\}/g,
    (_, name) => '(?<' + name + '>' + fields[name] + ')');
  return new RegExp('^(?:' + source + ')(?=$|[\\s,.:;!?،؛؟])', 'iu');
}

// Parse semantic clauses independently. The address can precede or follow the edit;
// languages can change between clauses without changing the document literals.
const clauses = [
  '(?:please|could you(?: please)?|будь ласка|proszę|bitte|من فضلك)',
  '(?:update the following entry|edit the following cell|make this edit|update one cell|зміни одну клітинку|zmień jedną komórkę|ändere eine Zelle|عدّل خلية واحدة)',
  '(?:only (?:in )?(?:this|that|the specified) row|in (?:that|this) row only|(?:тільки|лише) (?:в|у) цьому рядку|tylko w tym wierszu|(?:ändere )?nur in dieser Zeile|في هذا الصف فقط)',
  '(?:change|set|update|edit|зміни|zmień|ändere) (?:only )?(?:the )?{column} (?:cell|клітинку)',
  '(?:change|set|update|edit) (?:only )?(?:the )?(?:cell |entry )?in (?:the )?{column} column',
  '(?:change|set|update|edit|зміни|встанови|ustaw|ändere|setze) (?:only )?(?:the )?(?:value|text|значення|текст|wartość|Wert)',
  '(?:from|з|із|von|من) {oldText} (?:to|на|auf|in|إلى) {newText}',
  '(?:old text|старий текст|stary tekst|alter Text|النص القديم)(?:\\s*[:=]\\s*| ){oldText}',
  '(?:new text|новий текст|nowy tekst|neuer Text|النص الجديد)(?:\\s*[:=]\\s*| ){newText}',
  '(?:(?:in the attached (?:DOCX(?: file)?|Word document)|у прикріпленому DOCX|w załączonym pliku DOCX|(?:suche )?in der angehängten DOCX-Datei|في ملف DOCX المرفق)[,،]?)',
  '(?:(?:у|в) таблиці|таблиця|in (?:the )?table(?: titled| named)?|table(?: titled| named)?|w tabeli|tabela|(?:suche )?in der Tabelle|Tabelle|(?:ابحث )?في (?:جدول|الجدول)|جدول)(?:\\s*[:=]\\s*| ){title}',
  '(?:знайди рядок (?:із|з|за) кодом|(?:у |в )?рядку(?: (?:із|з|за) кодом)?|рядок(?: (?:із|з|за) кодом)?|(?:find (?:the )?|in (?:the )?)?row(?: (?:with (?:the )?)?code)?|(?:(?:znajdź|w) )?wiersz(?:u)?(?: o kodzie| z kodem)?|(?:(?:in der|die) )?Zeile(?: mit (?:dem )?Code)?|(?:(?:عن|في) )?الصف(?: ذي الرمز| بالرمز)?)(?:\\s*[:=]\\s*| ){code}',
  '(?:(?:у|в) колонці|колонка|(?:in (?:the )?)?column|(?:w )?kolumn(?:ie|a)|(?:(?:den Eintrag |den Wert )?in der )?Spalte|(?:في )?(?:عمود|العمود))(?:\\s*[:=]\\s*| ){column}',
  '(?:заміни|замінити|replace|change|zamień|zmień|ändere|ersetze|استبدل) {oldText} (?:на |with |to |by |na |durch |in |ب[ـ]?\\s*){newText}',
  '{oldText}\\s*(?:→|->)\\s*{newText}',

  '(?:збережи решту тексту й оформлення|keep (?:the rest of the text and formatting(?: unchanged)?|all other (?:cells|text) and formatting unchanged)|zachowaj pozostały tekst i formatowanie|behalte den übrigen Text und die Formatierung bei|أبقِ? بقية النص والتنسيق كما هما)',
  '(?:поверни (?:відредаговану )?копію (?:з назвою|під назвою)|return the (?:edited )?(?:copy|file) (?:as|named)|save (?:the (?:edited )?(?:copy|file) )?as|zwróć (?:poprawioną|edytowaną) kopię pod nazwą|أعد النسخة المعدلة باسم) {filename}',
  'gib die bearbeitete Kopie unter dem Namen {filename} zurück',
].map(clause);

const rowWord = /(?:ряд(?:ок|ку|ка)|(?<!\p{L})row(?!\p{L})|wiersz(?:u|a)?(?!\p{L})|zeile(?!\p{L})|الصف|صف\s)/iu;
const fieldWord = /(?:таблиц|колон|клітин|(?<!\p{L})(?:table|cell|column)(?!\p{L})|tabel|kolumn|komórk|zelle|spalte|جدول|عمود|خلية)/iu;
const editWord = /(?<!\p{L})(?:замін|змін|встанови|запиши|replace\b|change\b|update\b|edit\b|set\b|zamie[ńn]|zmie[ńn]|wpisz|ustaw|änd(?:er|re)|ersetze|setze|استبدل|عدّل|غيّر|غير|اكتب)|→|->/iu;
const replaceWords = /(?:замін|replace|\bfrom\b|old text|старий текст|zamie[ńn]|ersetze|\bvon\b|استبدل|→|->)/iu;
const singleField = /(?:клітинк|колонц|\b(?:cell|column)\b|komórk|kolumn|zelle|spalte|خلية|عمود)/iu;
const bulk = /(?:усі рядки|всі рядки|all rows|every row|wszystki(?:e|ch) wiersz|alle[n]? Zeilen|جميع الصفوف)/iu;
const separator = /^[\s,.:;!?،؛؟]+/u;

function readClauses(text, values) {
  const slots = {};
  let rest = text.trim();
  while (rest) {
    let match;
    for (const rule of clauses) {
      match = rule.exec(rest);
      if (match) break;
    }
    if (!match) return {slots, rest};
    for (const [name, token] of Object.entries(match.groups || {})) {
      if (Object.hasOwn(slots, name)) return {slots, rest};
      const index = /^⟦(\d+)⟧$/u.exec(token);
      const value = index ? values[Number(index[1])] : token;
      if (!value || value.trim() !== value || /[\u0000-\u001f\u007f]/u.test(value) ||
          (name === 'code' && !codeValue.test(value)) ||
          (name === 'filename' && (!filenameValue.test(value) || Buffer.byteLength(value) > 180))) return {slots, rest};
      slots[name] = value;
    }
    rest = rest.slice(match[0].length).replace(separator, '');
  }
  return {slots, rest};
}

function plan(message, file, prior = []) {
  if (process.env.DOCX_TABLE_TEXT_QA_ENABLED !== 'true' || typeof message !== 'string') return null;
  const values = [];
  // Strip a reply-language directive only after masking document literals, including RTL quotes.
  const reserved = /[⟦⟧]/u.test(message) && /[⟦⟧]/u.test(message.replace(quotedText, ''));
  const prose = message.replace(quotedText, quote => {
    values.push(quote.slice(1, -1));
    return '⟦' + (values.length - 1) + '⟧';
  });
  const masked = stripResponseDirective(prose);
  const hasRow = rowWord.test(masked);
  if (!editWord.test(masked) || !fieldWord.test(masked)) return null;
  if (!hasRow && (!singleField.test(masked) || bulk.test(masked))) return null;
  if (values.length < 2 && !replaceWords.test(masked) && !singleField.test(masked)) return null;
  const {slots, rest} = reserved ? {slots:{}, rest:masked} : readClauses(masked, values);
  const {filename, title, code, column, oldText, newText} = slots;
  const cell = {title, code, column, oldText, newText};
  const base = {profile, sourceFileId:String(file.fileId), responseLanguage:replyLanguage(prose, prior)};
  const complete = Object.values(cell).every(value => typeof value === 'string');
  if (complete && !rest && cell.oldText !== cell.newText) return {...base, cell, ...(filename ? {filename} : {})};
  // An unconsumed instruction can change the permitted scope. Keep this turn protected.
  return {...base, needsClarification:true};
}

module.exports = {plan, profile};
