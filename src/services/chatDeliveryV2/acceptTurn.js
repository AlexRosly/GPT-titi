const crypto = require("crypto");
const mongoose = require("mongoose");
const {
  User,
  ChatModels,
  ChatMessage,
  ChatConversation,
  ChatTurn,
  FileModels,
} = require("../../models");
const { estimateTokens, estimateCost } = require("../../utils");
const { buildRequestHash, errorFor } = require("./protocol");

const { reserve } = require("./reservations");
const { APP_TOKEN_VALUE_USD } = require("../../config/billing");

const protocolError = (code, message) => Object.assign(new Error(), { protocolError: errorFor(code, message) });

const validateFilesOwnership = async (userId, files = []) => {
  for (const file of files) {
    const id = file?.id || file?._id || file?.fileId;
    if (!id) continue;
    if (!mongoose.isValidObjectId(id)) throw protocolError("INVALID_ENVELOPE");
    const owned = await FileModels.findOne({ _id: id, user: userId }).select("_id").lean();
    if (!owned) throw protocolError("CONVERSATION_NOT_FOUND");
  }
};

const findExistingTurn = async (userId, clientMessageId) =>
  ChatTurn.findOne({ user: userId, clientMessageId }).lean();

const acceptTurn = async ({ userId, payload }) => {
  const { clientMessageId, conversationId, modelId, message, files = [], outputFile } = payload;

  const user = await User.findById(userId).select("_id appTokens status").lean();
  if (!user || user.status !== "active") throw protocolError("CONVERSATION_NOT_FOUND");

  const conversation = await ChatConversation.findOne({
    _id: conversationId,
    user: userId,
    archived: false,
  }).select("_id").lean();
  if (!conversation) throw protocolError("CONVERSATION_NOT_FOUND");

  const model = await ChatModels.findOne({ modelId, enabled: true }).select("modelId inputPerM outputPerM apiMode reasoningEffort computationEnabled zipInputEnabled zipOutputEnabled browserInputEnabled webInputEnabled fileOutputEnabled textInputEnabled officeInputEnabled pdfInputEnabled ocrInputEnabled limits").lean();
  if (!model) throw protocolError("MODEL_NOT_AVAILABLE");

  if (!require("../files/config").enabled() && !files.some(f => f?.storage === "private")) await validateFilesOwnership(userId, files);

  if (outputFile) {
    require("../files/artifacts").outputSpec(outputFile);
    if (/\.zip$/i.test(outputFile.filename) && !require("../files/zipOutput").enabled(model)) throw protocolError("ZIP_OUTPUT_DISABLED");
    if (!require("../files/artifacts").outputEnabled(model)) throw protocolError("MODEL_NOT_AVAILABLE");
  }
  const requestHash = buildRequestHash({ userId, conversationId, modelId, message, files, outputFile });
  const existing = await findExistingTurn(userId, clientMessageId);
  if (existing) {
    if (existing.requestHash !== requestHash) throw protocolError("IDEMPOTENCY_CONFLICT");
    return { turn: existing, disposition: "duplicate" };
  }

  // The UI uses the parent turn UUID as the new clientMessageId. The existing unique
  // (user, clientMessageId) index makes repeated clicks and multi-tab submits idempotent.
  let resume;
  if (message === "Continue reading" && !files.length && !outputFile) {
    resume = await ChatTurn.findOne({ turnId: clientMessageId, user: userId, conversation: conversationId,
      status: "completed", "webReading.finished": false }).select("webPlan webReading webState.results.index webState.results.url webState.results.title webState.results.status webState.results.requestedUrl webState.results.error webState.results.fetchedAt webState.results.truncated webState.results.captureIncomplete webState.results.warnings outputFile modelId").lean();
    if (resume && (!require("../web/policy").enabled(model) || resume.modelId !== modelId)) throw protocolError("MODEL_NOT_AVAILABLE");
  }
  const webPlan = resume ? { ...resume.webPlan, mode: "resume" } : require("../web/policy").plan(message, model);
  if (!resume && webPlan && require("../browser/policy").enabled(model)) webPlan.mode = "browser";

  const zip = require("../files/zipInput");
  if (require("../files/config").enabled() || files.some(f => f?.storage === "private")) {
    const deadline = Date.now() + 45000;
    await zip.prepareFiles(userId, files, model, deadline);
    await zip.prepareHistory(userId, await require("../files/textContext").prior(userId, conversationId, null), model, deadline);
  }
  // OCR may be slow: prepare private immutable text before opening a Mongo transaction.
  const ocr = require("../files/ocrInput");
  if (ocr.enabled(model)) {
    if (!Array.isArray(files) || files.length > require("../files/config").maxAttachments) throw require("../files/validation").fail("INVALID_ATTACHMENTS");
    const preparationDeadline = Date.now() + 45000;
    await ocr.prepareFiles(userId, files, model, preparationDeadline);
    await ocr.prepareHistory(userId, await require("../files/textContext").prior(userId, conversationId, null), model, preparationDeadline);
  }
  const estimatedTokens = estimateTokens(message);
  const estimate = await estimateCost(modelId, estimatedTokens);
  const turnId = crypto.randomUUID();
  const session = await mongoose.startSession();
  let result;

  try {
    result = await session.withTransaction(async () => {
      // A competing submission may have committed since the preflight read.
      // Recheck on every transaction retry before touching the shared balance.
      const duplicate = await ChatTurn.findOne({ user: userId, clientMessageId }).session(session).lean();
      if (duplicate) {
        if (duplicate.requestHash !== requestHash) throw protocolError("IDEMPOTENCY_CONFLICT");
        return { turn: duplicate, disposition: "duplicate" };
      }
      const readOnlyXlsx = new Set();
      const canonicalFiles = (require("../files/config").enabled() || files.some(f => f?.storage === "private"))
        ? await require("../files/messages").resolve(userId, files, session, model, readOnlyXlsx) : files;
      const textContext = require("../files/textContext");
      const prior = (await textContext.prior(userId, conversationId, session)).reverse();
      const sourceCopy = require('../xlsx/sourceCopy');
      const xlsxEditPlan = await sourceCopy.atAdmission({
        message, attached:canonicalFiles, prior, model, user:userId, session, outputFile, webPlan,
      });
      if (xlsxEditPlan) {
        const request = {message, xlsxEditPlan};
        const reason = require('../xlsx/explicitFormulaEdit').guardReason(request);
        // Only the selected, inspected workbook may defer its layout refusal to a
        // more specific locale refusal. Neither path may admit a turn or reserve tokens.
        const localeRefusal = reason==='XLSX_FORMULA_LOCALE_UNSUPPORTED'
          && readOnlyXlsx.size===1 && readOnlyXlsx.has(String(xlsxEditPlan.sourceFileId));
        if (reason && (!readOnlyXlsx.size || localeRefusal)) {
          throw protocolError(reason, sourceCopy.unverified(request, reason).assistantText);
        }
      }
      if (readOnlyXlsx.size) throw require("../files/validation").fail("XLSX_UNSUPPORTED");
      const pdf = require('../pdfCell');
      const pdfCellPlan = !xlsxEditPlan && !webPlan ? pdf.plan(message, canonicalFiles, model, prior, outputFile) : null;
      if (pdfCellPlan?.error && (pdfCellPlan.cellVerification === 2 || pdfCellPlan.textVerification === 2)) {
        throw protocolError(pdfCellPlan.error, pdf.failureText({pdfCellPlan}, pdfCellPlan.error));
      }
      const textBudget = await textContext.estimate(userId, [...prior, { role: "user", content: message, attachments: canonicalFiles }], model, session);
      const exact = require("../files/exactTranscription");
      const exactBytes = !outputFile && exact.potential([...prior, { role: "user", attachments: canonicalFiles }], model) ? exact.reserveBytes : 0;
      const reservedAmount = estimate.appTokens + require("../files/textInput").reserveAmount(textBudget.promptBytes + exactBytes, model.inputPerM, APP_TOKEN_VALUE_USD);
      await reserve({ userId, amount: reservedAmount, turnId, session });
      const [userMessage] = await ChatMessage.create(
        [{
          user: userId,
          conversation: conversationId,
          role: "user",
          content: message,
          modelId,
          tokens: estimatedTokens,
          attachments: canonicalFiles,
          turnId,
          clientMessageId,
          attempt: 1,
        }],
        { session },
      );

      const [createdTurn] = await ChatTurn.create(
        [{
          turnId,
          user: userId,
          conversation: conversationId,
          clientMessageId,
          requestHash,
          modelId,
          message,
          files: canonicalFiles,
          xlsxEditPlan,
          pdfCellPlan,
          docxQualityPlan: !xlsxEditPlan && !webPlan && !outputFile && require('../docx/policy').enabled(model)
            ? require('../docx/signatureQuality').plan(message, canonicalFiles, prior) : null,
          outputFile: resume?.outputFile || outputFile,
          webPlan,
          ...(resume ? { webReading: resume.webReading, webState: resume.webState } : {}),
          reservedAppTokens: reservedAmount,
          contextMessageIds: prior.map(m => m._id),
          reservationState: "held",
          providerConfig: require('./responsesProvider').configuration(model),
          pricing: { inputPerM: model.inputPerM, outputPerM: model.outputPerM, tokenValueUsd: APP_TOKEN_VALUE_USD },
          status: "queued",
          attempt: 1,
          userMessage: userMessage._id,
        }],
        { session },
      );
      const activity = await ChatConversation.updateOne(
        { _id: conversationId, user: userId, archived: false },
        { $max: { lastRequestAt: createdTurn.createdAt } },
        { session, timestamps: false },
      );
      if (!activity.matchedCount) throw protocolError("CONVERSATION_NOT_FOUND");
      return { turn: createdTurn.toObject(), disposition: "accepted" };
    });
  } catch (error) {
    if (error?.code === 11000 || error?.protocolError) {
      const duplicate = await findExistingTurn(userId, clientMessageId);
      if (duplicate) {
        if (duplicate.requestHash !== requestHash) throw protocolError("IDEMPOTENCY_CONFLICT");
        return { turn: duplicate, disposition: "duplicate" };
      }
    }
    throw error;
  } finally {
    await session.endSession();
  }

  if (result.disposition === "accepted") require("../tokenLedger").notifyCommitted();
  return result;
};

module.exports = acceptTurn;
