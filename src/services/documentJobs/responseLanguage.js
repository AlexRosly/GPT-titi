// Resolve only the language of server-authored feedback. Workbook text, number formats,
// filenames and Excel function names are data and must not choose a response language.
const names = {
  uk: ['ukrainian', 'українською', 'українською мовою', 'ukraińsku', 'ukraińskim', 'ukrainisch', 'الأوكرانية', 'الأوكرانيّة'],
  en: ['english', 'англійською', 'англійською мовою', 'angielsku', 'angielskim', 'englisch', 'الإنجليزية', 'الإنكليزية'],
  pl: ['polish', 'польською', 'польською мовою', 'polsku', 'polskim', 'polnisch', 'البولندية'],
  de: ['german', 'німецькою', 'німецькою мовою', 'niemiecku', 'niemieckim', 'deutsch', 'الألمانية'],
  ar: ['arabic', 'арабською', 'арабською мовою', 'arabsku', 'arabskim', 'arabisch', 'العربية'],
};
const languageNames = new Map(Object.entries(names).flatMap(([code, aliases]) =>
  aliases.map(alias => [alias, code])));
const alternatives = [...languageNames.keys()].sort((a, b) => b.length - a.length).join('|');
const replyVerb = 'відповідай(?:те)?|відповіси|відповісти|дай відповідь|надай відповідь|відповідь|reply|respond|answer|odpowiedz|odpowiadaj|odpowiedź|antworte(?:n(?: sie)?)?|antwort(?:e)?|أجب|اجب|أجيبي|رد|الرد|وأجب|واجب';
const directive = new RegExp(
  '(?<![\\p{L}\\p{N}_])(?:' + replyVerb + ')\\s+(?:(?:in|using|po|w języku|auf|باللغة|بلغة|ب)\\s*)?(' +
    alternatives + ')(?![\\p{L}\\p{N}_])', 'giu'
);
// Preserve UTF-16 offsets so that removing a directive never rewrites the user's data.
const quotedData = /"(?:[^"\n]|"")*"|«[^»\n]*»|“[^”\n]*”|„[^“”\n]*[“”]|`[^`\n]*`|(?<![\p{L}\p{N}])'(?:[^'\n]|'')*'(?![\p{L}\p{N}])/gu;
const maskData = text => text.replace(quotedData, value => ' '.repeat(value.length));

// Only remove an imperative clause. A mention such as "do not reply in German"
// or a quoted cell value must remain part of the edit request.
const leadIn = /(?:^\s*|[.!?;,:،؛؟\n]\s*|(?:^|\s)(?:and|і|й|та|und|i|و)\s+)(?:(?:please|будь ласка|bitte|proszę)[,،]?\s*)?$/iu;
const clauseEnd = /^\s*(?:$|[.!?,;،؛؟]|\n)/u;
function instructions(message) {
  const masked = maskData(message);
  return [...masked.matchAll(directive)].filter(match =>
    leadIn.test(masked.slice(0, match.index)) &&
    clauseEnd.test(masked.slice(match.index + match[0].length)));
}

function stripResponseDirective(message) {
  if (typeof message !== 'string') return message;
  let result = message;
  for (const match of instructions(message).reverse()) {
    const before = result.slice(0, match.index).replace(/(?:^|\s)(?:please|будь ласка|bitte|proszę|будь ласка,?|and|і|й|та|und|i|و)\s*$/iu, '');
    const after = result.slice(match.index + match[0].length);
    if (/^[\s.,!?;،؛؟]*$/u.test(after)) result = before.trimEnd();
    else if (!before.trim()) result = after.replace(/^[\s.,!?;،؛؟]+/u, '');
    else result = before + after;
  }
  return result;
}

const signals = {
  uk: 'українська на із у до клітинку клітинки клітинці аркуш аркуші книзі файл запиши заповни змінити зміни додай поверни залиш порожньою формулу формули формулою діапазон дат відповідь',
  en: 'on the to in of with this and sheet workbook cell cells file change set edit write fill insert leave blank empty return save copy formula formulas dates',
  pl: 'na arkuszu arkusz skoroszycie skoroszyt plik komórce komórkach komórkę komórki wpisz zapisz zmień ustaw zwróć pozostaw puste skopiuj wstaw wypełnij formułę formuły zakresem daty',
  de: 'im auf dem der die das mit von und in arbeitsblatt tabellenblatt blatt arbeitsmappe zelle zellen datei ändere setze trage schreibe füge fülle lasse speichere gib zurück leer formel formeln datum',
};
const wordsByLanguage = Object.fromEntries(Object.entries(signals).map(([language, words]) => [language, new Set(words.split(' '))]));

function requestLanguage(message) {
  if (typeof message !== 'string') return null;
  const prose = maskData(message).toLowerCase()
    .replace(/(?<![\p{L}\p{N}_.-])[\p{L}\p{N}_.-]+\.(?:xlsx|docx|pdf)\b/giu, ' ')
    .replace(/(?<![\p{L}_.])[\p{L}_.]+(?=\s*\()/gu, ' ');
  const words = prose.match(/\p{L}+/gu) || [];
  const scores = {uk:0, en:0, pl:0, de:0, ar:0};
  for (const word of words) {
    if (/\p{Script=Arabic}/u.test(word)) { scores.ar++; continue; }
    // Count each word once. Shared prepositions ("in", "na") do not decide a tie.
    if (/[ґєії]/u.test(word)) { scores.uk++; continue; }
    if (/[ąćęłńóśźż]/u.test(word)) { scores.pl++; continue; }
    if (/[äöüß]/u.test(word)) { scores.de++; continue; }
    for (const [language, known] of Object.entries(wordsByLanguage)) {
      if (known.has(word)) scores[language]++;
    }
  }
  const sorted = Object.entries(scores).sort((a,b) => b[1] - a[1]);
  return sorted[0][1] > sorted[1][1] ? sorted[0][0] : null;
}

function replyLanguage(message, prior = []) {
  if (typeof message === 'string') {
    const last = instructions(message).at(-1);
    if (last) return languageNames.get(last[1].toLowerCase());
    const detected = requestLanguage(message);
    if (detected) return detected;
  }
  for (let i = prior.length - 1; i >= 0; i--) {
    if (prior[i].role !== 'user' || typeof prior[i].content !== 'string') continue;
    const previousInstruction = instructions(prior[i].content).at(-1);
    if (previousInstruction) return languageNames.get(previousInstruction[1].toLowerCase());
    const detected = requestLanguage(prior[i].content);
    if (detected) return detected;
  }
  return 'en';
}

function languageForTurn(turn) {
  const saved = turn.xlsxEditPlan?.responseLanguage;
  return Object.hasOwn(names, saved) ? saved : replyLanguage(turn.message);
}

module.exports = {languageForTurn, replyLanguage, stripResponseDirective};
