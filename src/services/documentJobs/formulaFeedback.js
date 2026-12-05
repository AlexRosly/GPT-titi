// Counts come from the XLSX worker's post-write verification report.
const messages = {
  en: {
    summary: (targets, verified) => `Edited Excel copy attached. Wrote ${targets} formula cells. Reopened the copy and verified the expressions and numeric results of ${verified} cells.`,
    XLSX_FORMULA_LOCALE_UNSUPPORTED: 'No formula was written. The function name, argument separators or decimal separator could not be interpreted unambiguously. Please provide the formula using English function names, commas between arguments and a decimal point.',
    XLSX_FORMULA_SCOPE_REQUIRED: 'No changes were made. Please specify the sheet, the target cells, the formula for each target and any cells that must stay blank.',
  },
  uk: {
    summary: (targets, verified) => `Оновлену книгу Excel додано. Записано клітинок із формулами — ${targets}. Копію повторно відкрито. Кількість клітинок, у яких перевірено формули та їхні числові результати, — ${verified}.`,
    XLSX_FORMULA_LOCALE_UNSUPPORTED: 'Формулу не записано. Назву функції, роздільники аргументів або десятковий роздільник не вдалося розпізнати однозначно. Вкажіть формулу з англійськими назвами функцій, комами між аргументами та десятковою крапкою.',
    XLSX_FORMULA_SCOPE_REQUIRED: 'Книгу не змінено. Уточніть аркуш, цільові клітинки, формулу для кожної з них і які клітинки мають залишитися порожніми.',
  },
  pl: {
    summary: (targets, verified) => `Załączono zaktualizowany skoroszyt Excel. Liczba komórek, w których zapisano formuły, wynosi ${targets}. Po ponownym otwarciu kopii sprawdzono formuły i ich wyniki liczbowe. Liczba sprawdzonych komórek wynosi ${verified}.`,
    XLSX_FORMULA_LOCALE_UNSUPPORTED: 'Nie zapisano formuły. Nie udało się jednoznacznie rozpoznać nazwy funkcji, separatorów argumentów lub separatora dziesiętnego. Podaj formułę z angielskimi nazwami funkcji, przecinkami między argumentami i kropką dziesiętną.',
    XLSX_FORMULA_SCOPE_REQUIRED: 'Nie zmieniono skoroszytu. Podaj nazwę arkusza, komórki docelowe, formułę dla każdej z nich oraz komórki, które mają pozostać puste.',
  },
  de: {
    summary: (targets, verified) => `Die bearbeitete Excel-Datei ist angehängt. Zellen mit eingetragenen Formeln – ${targets}. Die Kopie wurde erneut geöffnet. Zellen mit geprüften Formeln und numerischen Ergebnissen – ${verified}.`,
    XLSX_FORMULA_LOCALE_UNSUPPORTED: 'Es wurde keine Formel eingetragen. Der Funktionsname, die Argumenttrennzeichen oder das Dezimaltrennzeichen waren nicht eindeutig. Bitte verwenden Sie englische Funktionsnamen, Kommas zwischen Argumenten und einen Dezimalpunkt.',
    XLSX_FORMULA_SCOPE_REQUIRED: 'Die Arbeitsmappe wurde nicht geändert. Bitte geben Sie das Blatt, die Zielzellen, die Formel für jede Zielzelle und alle Zellen an, die leer bleiben sollen.',
  },
  ar: {
    summary: (targets, verified) => `أُرفقت نسخة Excel المعدّلة. عدد الخلايا التي كُتبت فيها الصيغ هو ${targets}. أُعيد فتح النسخة للتحقق من الصيغ ونتائجها العددية، وبلغ عدد الخلايا التي تم التحقق منها ${verified}.`,
    XLSX_FORMULA_LOCALE_UNSUPPORTED: 'لم تُكتب أي صيغة. تعذّر تحديد اسم الدالة أو فواصل الوسائط أو الفاصل العشري بدقة. يُرجى استخدام أسماء الدوال الإنجليزية والفواصل بين الوسائط والنقطة للفاصل العشري.',
    XLSX_FORMULA_SCOPE_REQUIRED: 'لم يُعدّل المصنف. يُرجى تحديد الورقة والخلايا المطلوبة وصيغة كل خلية وأي خلايا يجب أن تبقى فارغة.',
  },
};

const forLanguage = language => Object.hasOwn(messages, language) ? messages[language] : messages.en;

function summary(report, language) {
  return forLanguage(language).summary(report.formulaTargets, report.verifiedFormulas);
}

function clarification(reason, language) {
  if (reason === 'XLSX_FORMULA_LOCALE_UNSUPPORTED' || reason === 'XLSX_FORMULA_SCOPE_REQUIRED') {
    return forLanguage(language)[reason];
  }
  return null;
}

module.exports = {summary, clarification};
