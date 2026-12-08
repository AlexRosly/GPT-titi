const {replyLanguage} = require('../documentJobs/responseLanguage');

const messages = {
  uk: {
    success: pages => `Відредагований DOCX додано. Перевірено зміну в одній клітинці таблиці та верстку документа. Порівняно сторінок — ${pages}.`,
    clarify: 'Уточни назву документа й таблиці, код одного рядка, назву колонки та точний текст до і після заміни. Так я зможу перевірити клітинку перед записом.',
    stopped: 'Обробку зупинено до видачі перевіреної копії DOCX.', cancelled: 'Обробку документа скасовано.',
  },
  en: {
    success: pages => `Edited DOCX attached. Verified the change in one table cell and checked the document layout. Pages compared: ${pages}.`,
    clarify: 'Please specify the document, table title, one row code, column heading, and the exact old and new text so I can verify the cell before writing.',
    stopped: 'Processing stopped before a verified DOCX could be delivered.', cancelled: 'Document processing was cancelled.',
  },
  pl: {
    success: pages => `Załączono poprawiony plik DOCX. Sprawdzono zmianę w jednej komórce tabeli i układ dokumentu. Liczba porównanych stron wynosi ${pages}.`,
    clarify: 'Podaj dokument, tytuł tabeli, kod jednego wiersza, nagłówek kolumny oraz dokładny tekst przed zmianą i po niej, aby można było sprawdzić komórkę przed zapisem.',
    stopped: 'Przetwarzanie zakończono przed wydaniem zweryfikowanego pliku DOCX.', cancelled: 'Anulowano przetwarzanie dokumentu.',
  },
  de: {
    success: pages => `Die bearbeitete DOCX-Datei ist angehängt. Die Änderung in einer Tabellenzelle und das Layout wurden geprüft. Anzahl der verglichenen Seiten: ${pages}.`,
    clarify: 'Bitte gib das Dokument, den Tabellentitel, den Code einer einzelnen Zeile, die Spaltenüberschrift sowie den genauen alten und neuen Text an, damit die Zelle vor dem Speichern geprüft werden kann.',
    stopped: 'Die Bearbeitung wurde vor der Ausgabe einer geprüften DOCX-Datei beendet.', cancelled: 'Die Dokumentbearbeitung wurde abgebrochen.',
  },
  ar: {
    success: pages => `أُرفق ملف DOCX المعدّل. جرى التحقق من التغيير في خلية واحدة ومن تنسيق المستند. عدد الصفحات التي جرت مقارنتها هو ${pages}.`,
    clarify: 'يرجى تحديد المستند وعنوان الجدول ورمز صف واحد وعنوان العمود والنص القديم والجديد بدقة للتحقق من الخلية قبل الحفظ.',
    stopped: 'توقفت المعالجة قبل تسليم نسخة DOCX تم التحقق منها.', cancelled: 'أُلغيت معالجة المستند.',
  },
};

function feedback(turn, reason, pages) {
  const language = turn.docxQualityPlan?.responseLanguage;
  const text = Object.hasOwn(messages, language) ? messages[language] : messages[replyLanguage(turn.message)];
  if (Number.isInteger(pages)) return text.success(pages);
  if (reason === 'USER_CANCELLED') return text.cancelled;
  if (turn.docxQualityPlan?.needsClarification ||
      ['DOCX_QUALITY_CLARIFICATION', 'DOCX_QUALITY_COVERAGE', 'DOCX_QUALITY_UNSUPPORTED'].includes(reason)) return text.clarify;
  return text.stopped;
}

module.exports = {feedback};
