const model = {
  modelId: 'gpt-6.3-astra', label: 'GPT-6.3 Astra',
  apiMode: 'responses', reasoningEffort: 'low',
};

// Standard short-context USD / 1M tokens, checked 2026-12-12:
// https://developers.openai.com/api/docs/models/gpt-6.3-astra
const initialPrices = { inputPerM: 8, outputPerM: 40 };

function plan(existing) {
  const targets = existing.filter(row => row.modelId === model.modelId);
  if (targets.length > 1) throw Error('Duplicate GPT-6.3 Astra model IDs; resolve before activation.');
  const current = targets[0];
  const values = { enabled: true, apiMode: model.apiMode, reasoningEffort: model.reasoningEffort };
  for (const [field, initial] of Object.entries(initialPrices)) {
    const price = current?.[field];
    if (price === null || price === undefined) values[field] = initial;
    else if (typeof price !== 'number' || !Number.isFinite(price) || price < 0) throw Error(`Invalid ${field} for ${model.modelId}.`);
  }
  if (current && Object.entries(values).every(([key, value]) => current[key] === value)) return [];
  return [{ updateOne: { filter: { modelId: model.modelId }, update: {
    $set: values,
    $setOnInsert: { modelId: model.modelId, label: model.label, category: 'chat', engine: 'openai',
      type: 'model', minRole: 'user', default: false },
  }, upsert: true } }];
}

module.exports = { model, initialPrices, plan };
