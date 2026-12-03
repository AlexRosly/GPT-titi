const crypto = require("crypto");
const mongoose = require("mongoose");

const CODES = {
  USER_CANCELLED: ["Generation cancelled by the user.", false],
  PROVIDER_INVALID_RESPONSE: ["AI service returned an invalid response.", false],
  PROVIDER_STREAM_INTERRUPTED: ["AI response was interrupted before completion.", false],
  PROVIDER_RESPONSE_INCOMPLETE: ["AI response did not complete.", false],
  PROVIDER_REQUEST_REJECTED: ["The AI service rejected the prepared request. Please contact support with this chat.", false],
  PROVIDER_USAGE_UNKNOWN: ["AI usage could not be confirmed; reconciliation is required.", false],
  COMPUTE_DISABLED: ['Calculations are disabled for this model or server.', false],
  COMPUTE_BUSY: ['Calculation capacity is busy. Please retry later.', false],
  COMPUTE_UNAVAILABLE: ['The calculation environment is unavailable.', false],
  COMPUTE_TIMEOUT: ['The calculation exceeded its time limit.', false],
  COMPUTE_ABORTED: ['The calculation was interrupted.', false],
  COMPUTE_RUN_LIMIT: ['The calculation reached its execution limit.', false],
  COMPUTE_CALL_LIMIT: ['The calculation reached its model-call limit.', false],
  COMPUTE_BUDGET_LIMIT: ['The calculation reached its additional model budget.', false],
  COMPUTE_FILE_LIMIT: ['Calculation inputs exceed 25 MiB.', false],
  COMPUTE_OUTPUT_LIMIT: ['Calculation outputs exceed their file, size or image limits.', false],
  COMPUTE_OUTPUT_DISABLED: ['Generated calculation files are disabled for this model.', false],
  COMPUTE_FILE_FORBIDDEN: ['The requested file is not available in this conversation.', false],
  COMPUTE_CONTEXT_LIMIT: ['The calculation context is too large.', false],
  COMPUTE_INVALID_ACTION: ['The model returned an invalid calculation request.', false],
  COMPUTE_INVALID_RESULT: ['The calculation returned an invalid result.', false],
  COMPUTE_EXECUTION_FAILED: ['The calculation environment stopped unexpectedly.', false],
  COMPUTE_OUTPUT_NAME_CONFLICT: ['Use unique names for calculation output files.', false],
  COMPUTE_CONFIGURATION_ERROR: ['Calculation limits or pricing are misconfigured.', false],
  COMPUTE_USAGE_UNKNOWN: ['Provider usage is unknown and requires reconciliation.', false],

  ZIP_INPUT_DISABLED: ["Reading ZIP archives is disabled for this model or server.", false],
  ZIP_OUTPUT_DISABLED: ["Creating ZIP archives is disabled for this model or server.", false],
  ZIP_TOO_LARGE: ["ZIP input must be nonempty and no larger than 50 MB.", false],
  ZIP_LIMIT: ["ZIP exceeds a file count, entry size or expanded size limit. Check the file limits and split the archive.", false],
  ZIP_TEXT_TOO_LARGE: ["Extracted ZIP content exceeds 128 KiB. Split the archive.", false],
  ZIP_ENCRYPTED: ["Encrypted ZIP files are not supported. Upload an unencrypted archive you are authorized to use.", false],
  ZIP_UNSAFE_PATH: ["ZIP contains unsafe or conflicting paths. Use unique relative paths without traversal or links.", false],
  ZIP_UNSUPPORTED: ["Unsupported ZIP: use a classic stored or deflated archive without encryption, ZIP64 or symbolic links.", false],
  ZIP_FILENAME_ENCODING: ["ZIP filenames must use UTF-8. Recreate the archive with Unicode filenames.", false],
  ZIP_UNSUPPORTED_ENTRY: ["ZIP contains an unsupported file. Use text/code, PDF, DOCX, XLSX or PNG/JPG/WEBP; nested archives and executables are not supported.", false],
  ZIP_EMPTY: ["ZIP contains no readable files.", false],
  ZIP_OCR_LIMIT: ["ZIP supports at most two files requiring OCR and ten recognized pages in total. Split the archive.", false],
  INVALID_ZIP: ["ZIP is damaged or inconsistent. Recreate the archive.", false],
  INVALID_ZIP_OUTPUT: ["The model returned an invalid ZIP file manifest.", false],
  ZIP_PROCESSING_BUSY: ["Archive processing is busy. Retry using the same uploaded file.", true],
  ZIP_PROCESSING_TIMEOUT: ["Archive processing exceeded its time limit. Split the archive.", false],
  ZIP_NOT_READY: ["Archive preparation is still running. Wait and retry; the uploaded file is reused.", true],

  BROWSER_MODEL_UNSUPPORTED: ["This model rejected the browser tool request. Select a model that supports function calling.", false],
  BROWSER_DISABLED: ["Browser navigation is disabled for this model or server.", false],
  BROWSER_NAVIGATION_FAILED: ["The browser could not open or read this page. Previously read pages may still be available.", true],
  BROWSER_UNAVAILABLE: ["The isolated browser is unavailable. Please try again or contact support.", true],
  BROWSER_BUSY: ["Browser capacity is busy. Please try again shortly.", true],
  WEB_PROVIDER_TIMEOUT: ["The model call for website reading timed out.", false],
  BROWSER_TIMEOUT: ["Browser navigation reached its time limit.", true],
  BROWSER_LIMIT: ["Browser navigation reached its action or download limit.", false],
  BROWSER_ACTION_BLOCKED: ["This action is outside public read-only navigation.", false],
  BROWSER_INVALID_ACTION: ["The model returned an unsupported browser action.", false],
  WEB_TOO_MANY_URLS: ["Use at most three web URLs in one request.", false],
  WEB_INVALID_URL: ["Use a valid public HTTP or HTTPS URL without credentials or a custom port.", false],
  WEB_BLOCKED_ADDRESS: ["The web reader can only open public websites. This address is unavailable from the server.", false],
  WEB_INPUT_DISABLED: ["Web reading is disabled for this model or server.", false],
  WEB_CONTEXT_TOO_LARGE: ["This request exceeds the web-reading context budget. Shorten the conversation or attachments.", false],
  WEB_CONFIGURATION_ERROR: ["Web reading pricing is not configured. Contact support.", false],
  WEB_TIMEOUT: ["The website did not respond within 15 seconds.", true],
  WEB_REDIRECT_LIMIT: ["The website redirected too many times or returned an invalid redirect.", false],
  WEB_UNAVAILABLE: ["The web page could not be retrieved.", true],
  WEB_ACCESS_DENIED: ["The website requires access, login, CAPTCHA, or is limiting requests.", false],
  WEB_UNSUPPORTED_TYPE: ["This link does not return an HTML web page. Upload documents using Add files.", false],
  WEB_UNSUPPORTED_ENCODING: ["The website uses an unsupported encoding.", false],
  WEB_PAGE_TOO_LARGE: ["The web page exceeds the 2 MiB download or parsing limit.", false],
  WEB_JAVASCRIPT_REQUIRED: ["This page requires JavaScript rendering, which is not supported yet.", false],
  WEB_NO_READABLE_TEXT: ["No readable text was found on this page.", false],
  FILE_QUOTA_EXCEEDED: ["Private file storage is full, including extracted text. Delete unused files and try again.", false],
  OCR_INPUT_DISABLED: ["OCR is disabled for this model or server.", false],
  OCR_UNAVAILABLE: ["OCR is not ready on the server. Please contact support or upload a text-layer PDF or text file.", false],
  OCR_FILE_TOO_LARGE: ["The file exceeds the OCR size limit for this processing mode. Check the file limits and split or resize the file.", false],
  OCR_PAGE_LIMIT: ["The PDF exceeds the OCR page limit for this processing mode. Check the file limits and split the document.", false],
  OCR_IMAGE_LIMIT: ["The image exceeds the OCR limit of 16 megapixels or 10,000 pixels per side. Resize the image.", false],
  OCR_TEXT_TOO_LARGE: ["Extracted document text exceeds the processing limit. Split the document.", false],
  OCR_NO_TEXT: ["OCR could not recognize text in this PDF. Try a clearer, upright scan or upload a text copy.", false],
  OCR_INVALID_IMAGE: ["This image cannot be read by OCR. Use a valid, static PNG, JPG or WEBP image.", false],
  OCR_FAILED: ["OCR could not process this file. Try a clearer or smaller copy.", false],
  OCR_PROCESSING_TIMEOUT: ["OCR exceeded the processing time limit. Split the document or use a smaller image.", false],
  OCR_PROCESSING_BUSY: ["OCR processing is busy. Please try again shortly.", true],
  OCR_NOT_READY: ["Attachment processing changed while sending. Please try again.", true],
  PDF_INPUT_DISABLED: ["Reading PDF attachments is disabled for this model or server.", false],
  PDF_ATTACHMENT_TOO_LARGE: ["PDF attachments must be nonempty and no larger than 5 MiB.", false],
  PDF_PAGE_LIMIT: ["The PDF exceeds the page limit for this processing mode. Check the file limits and split it into smaller documents.", false],
  PDF_EXTRACTED_TEXT_TOO_LARGE: ["The PDF exceeds 64 KiB of extracted text. Split it into smaller documents.", false],
  PDF_OCR_REQUIRED: ["No readable text layer was found. Scanned PDF pages need OCR, which is not available yet. Upload a PDF with selectable text or a text file.", false],
  PDF_PASSWORD_PROTECTED: ["Encrypted or password-protected PDFs cannot be read. Upload an unencrypted copy you are authorized to use.", false],
  INVALID_PDF_DOCUMENT: ["The PDF is damaged or its text cannot be read. Export a new copy with a text layer.", false],
  PDF_PROCESSING_TIMEOUT: ["PDF processing exceeded the time limit. Use a smaller document.", false],
  PDF_PROCESSING_BUSY: ["PDF processing is busy. Please try again shortly.", true],
  XLSX_COPY_NAMES_REQUIRED: ["Specify the source worksheet and the new Excel worksheet name. Put names with spaces in quotes.", false],
  XLSX_COPY_SCOPE: ["Request a copy of one worksheet at the end of the same workbook.", false],
  XLSX_MOVE_POSITION: ["Specify the worksheet to move and its destination: first, last, before or after a named worksheet.", false],
  XLSX_MOVE_SCOPE: ["Request one worksheet move within the same workbook. Give the sheet name and its destination.", false],
  XLSX_FIND_REPLACE_SCOPE: ["Specify one worksheet, the exact text to find and its replacement in quotes. Optionally specify one A1 range.", false],
  XLSX_FILTER_RANGE_SCOPE: ["Specify one worksheet and a range including its header. To apply a filter, specify one column and a comparison value. To clear it, specify the same range.", false],
  XLSX_FILTER_RANGE_LIMIT: ["Select a filter range with at most 50,000 data rows.", false],
  XLSX_SORT_RANGE_SCOPE: ["Specify one worksheet, a data range without the header, one column within that range and an ascending or descending order.", false],
  XLSX_SORT_RANGE_LIMIT: ["Select a smaller data range with at most 50,000 cells.", false],
  XLSX_FILL_RANGE_SCOPE: ["Specify one worksheet, a single rectangular range, and the fill direction (down or right).", false],
  XLSX_FILL_RANGE_POSITION: ["Specify a valid rectangle with a seed row or column and 1 to 50,000 destination cells.", false],
  XLSX_COPY_RANGE_SCOPE: ["Specify one source rectangle and one destination cell or equally sized rectangle in the same workbook.", false],
  XLSX_COPY_RANGE_POSITION: ["Specify valid worksheet names and A1 addresses for a block of up to 50,000 cells.", false],
  XLSX_DELETE_COLUMN_POSITION: ["Specify a worksheet and a column or contiguous column range from A to XFD.", false],
  XLSX_DELETE_COLUMN_SCOPE: ["Request a single contiguous interval of whole columns on one worksheet.", false],
  XLSX_COLUMN_POSITION: ["Specify a worksheet, a positive column count and a column from A to XFD to insert before.", false],
  XLSX_COLUMN_SCOPE: ["Request one insertion of whole blank columns on a named worksheet.", false],
  XLSX_INSERT_POSITION: ["Specify a worksheet, a positive number of blank rows and the row number to insert before.", false],
  XLSX_INSERT_SCOPE: ["Request one insertion of whole blank rows on a named worksheet.", false],
  XLSX_DELETE_POSITION: ["Specify a named worksheet and the first and last row numbers to delete, or one row number.", false],
  XLSX_DELETE_SCOPE: ["Request one contiguous range of whole rows on a named worksheet.", false],
  XLSX_RENAME_NAMES_REQUIRED: ["Specify the current and new Excel worksheet names. Put names with spaces in quotes.", false],
  XLSX_RENAME_SCOPE: ["Request one worksheet rename and an updated copy. Other edits can be requested separately.", false],
  XLSX_APPEND_NAME_REQUIRED: ["Give the new worksheet a valid Excel name. Put multiword names in quotes.", false],
  XLSX_APPEND_SCOPE: ["This edit supports adding one blank worksheet at the end. Request one sheet and specify its name.", false],
  XLSX_SOURCE_REQUIRED: ["Attach the original Excel workbook or use its exact filename in this conversation.", false],
  XLSX_SOURCE_AMBIGUOUS: ["Several Excel workbooks match. Specify the source filename or attach one workbook.", false],
  XLSX_EDIT_DISABLED: ["Editing an existing Excel workbook is unavailable for this model or server.", false],
  OFFICE_INPUT_DISABLED: ["Reading DOCX/XLSX is disabled for this model or server.", false],
  OFFICE_ATTACHMENT_TOO_LARGE: ["Office attachments must be nonempty and no larger than 5 MiB.", false],
  OFFICE_EXTRACTED_TEXT_TOO_LARGE: ["The document contains more than 64 KiB of extracted text. Split it into smaller documents.", false],
  OFFICE_DOCUMENT_LIMIT: ["The document exceeds safe parsing limits. Split it into smaller documents.", false],
  OFFICE_DOCUMENT_UNSUPPORTED: ["This document uses unsupported protection, embedded objects, external data or macros. Save a plain DOCX/XLSX copy.", false],
  INVALID_OFFICE_DOCUMENT: ["The DOCX/XLSX is invalid, damaged or unsupported. Save a new unencrypted copy.", false],
  OFFICE_DOCUMENT_EMPTY: ["No readable document text or spreadsheet cells were found. Images are not read at this stage.", false],
  OFFICE_PROCESSING_TIMEOUT: ["Document processing exceeded the time limit. Use a smaller document.", false],
  OFFICE_PROCESSING_BUSY: ["Document processing is busy. Please try again shortly.", true],
  TEXT_ATTACHMENT_TOO_LARGE: ["A text attachment exceeds 64 KiB. Split it into smaller files.", false],
  TEXT_ATTACHMENTS_CONTEXT_TOO_LARGE: ["Extracted attachment text in this conversation window exceed 128 KiB. Start a new chat or use smaller files.", false],
  TEXT_INPUT_DISABLED: ["Reading text attachments is disabled for this model or server.", false],
  INVALID_UTF8: ["Save the attachment as UTF-8 text and upload it again.", false],
  INVALID_TEXT: ["The attachment contains unsupported binary or control characters.", false],
  DOCUMENT_PROCESSING_NOT_ENABLED: ["This document format cannot be read yet. Use a supported text file.", false],
  INVALID_ENVELOPE: ["Invalid request envelope.", false],
  INVALID_CLIENT_MESSAGE_ID: ["Invalid client message id.", false],
  INVALID_CONVERSATION_ID: ["Invalid conversation id.", false],
  CONVERSATION_NOT_FOUND: ["Conversation not found.", false],
  MODEL_NOT_AVAILABLE: ["Model not available.", false],
  BALANCE_LIMIT_EXCEEDED: ["Your balance is below −1,000 TITI. Top up to continue.", false],
  INSUFFICIENT_BALANCE: ["Insufficient balance.", false],
  IDEMPOTENCY_CONFLICT: ["The client message id was already used for another request.", false],
  TURN_NOT_FOUND: ["Turn not found.", false],
  TURN_NOT_RETRYABLE: ["Turn is not retryable.", false],
  TURN_ALREADY_PROCESSING: ["Turn is already processing.", true],
  PROVIDER_UNAVAILABLE: ["AI service is temporarily unavailable.", true],
  PROCESS_INTERRUPTED: ["Generation was interrupted and can be retried.", true],
  INTERNAL_ERROR: ["Internal server error.", false],
};

const errorFor = (code, message, retryable) => ({
  code,
  message: message || CODES[code]?.[0] || "Request failed.",
  retryable: retryable ?? CODES[code]?.[1] ?? false,
});

const isUuidV4 = (value) => {
  if (typeof value !== "string") return false;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
};

const assertPlainObject = (value) => value && typeof value === "object" && !Array.isArray(value);

const assertKeys = (object, allowed) =>
  Object.keys(object).every((key) => allowed.includes(key));

const validateEnvelope = (envelope, event, payloadKeys) => {
  if (!assertPlainObject(envelope) || envelope.protocolVersion !== 2 || envelope.event !== event || envelope.type !== "request" || !assertPlainObject(envelope.payload)) {
    throw Object.assign(new Error(), { protocolError: errorFor("INVALID_ENVELOPE") });
  }
  if (!assertKeys(envelope, ["protocolVersion", "event", "type", "payload"]) || !assertKeys(envelope.payload, payloadKeys)) {
    throw Object.assign(new Error(), { protocolError: errorFor("INVALID_ENVELOPE") });
  }
  return envelope.payload;
};

const validateChatSend = (envelope) => {
  const p = validateEnvelope(envelope, "chat:send", ["clientMessageId", "conversationId", "modelId", "message", "files", "outputFile"]);
  if (!isUuidV4(p.clientMessageId)) throw Object.assign(new Error(), { protocolError: errorFor("INVALID_CLIENT_MESSAGE_ID") });
  if (!mongoose.isValidObjectId(p.conversationId)) throw Object.assign(new Error(), { protocolError: errorFor("INVALID_CONVERSATION_ID") });
  if (typeof p.modelId !== "string" || !p.modelId || p.modelId.length > 200) throw Object.assign(new Error(), { protocolError: errorFor("INVALID_ENVELOPE") });
  if (typeof p.message !== "string" || !p.message || p.message.length > 100000) throw Object.assign(new Error(), { protocolError: errorFor("INVALID_ENVELOPE") });
  if (p.files !== undefined && (!Array.isArray(p.files) || p.files.length > 10 || p.files.some(f => !assertPlainObject(f)))) throw Object.assign(new Error(), { protocolError: errorFor("INVALID_ENVELOPE") });
  if (p.outputFile !== undefined) {
    if (!require("../files/config").enabled()) throw Object.assign(new Error(), { protocolError: errorFor("INVALID_ENVELOPE") });
    require("../files/artifacts").outputSpec(p.outputFile);
  }
  return p;
};

const validateTurnRequest = (envelope, event) => {
  const p = validateEnvelope(envelope, event, ["turnId"]);
  if (typeof p.turnId !== "string" || !isUuidV4(p.turnId)) throw Object.assign(new Error(), { protocolError: errorFor("INVALID_ENVELOPE") });
  return p;
};

const canonicalize = (value) => {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    return Object.keys(value).sort().reduce((out, key) => {
      out[key] = canonicalize(value[key]);
      return out;
    }, {});
  }
  return value;
};

const stableFileIdentifier = (file) => {
  if (!file || typeof file !== "object") return file;
  return file.id || file._id || file.fileId || file.publicId || file.filename || file.url || null;
};

const buildRequestHash = ({ userId, conversationId, modelId, message, files = [], outputFile }) => {
  const value = canonicalize({
    userId: userId.toString(),
    conversationId: conversationId.toString(),
    modelId,
    message,
    files: files.map(stableFileIdentifier),
    ...(outputFile ? { outputFile } : {}),
  });
  return crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
};

module.exports = {
  CODES,
  errorFor,
  isUuidV4,
  validateChatSend,
  validateTurnRequest,
  buildRequestHash,
};
