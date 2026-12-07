// Count the physical payload once per owner, even when several chat attachments
// have their own metadata and OCR/ZIP caches. Job checkpoints also consume quota.
const File = require('../../models/managedFile');
const DocumentJob = require('../../models/documentJob');

async function expectedQuotas({ owner, session } = {}) {
  const filter = owner ? { user: owner } : {};
  const stored = File.aggregate([
    { $match: { ...filter, status: 'ready' } },
    { $group: {
      _id: { user: '$user', payload: { $ifNull: ['$storageId', '$_id'] } },
      size: { $max: '$size' }, derived: { $sum: '$derivedBytes' },
    } },
    { $group: { _id: '$_id.user', bytes: { $sum: { $add: ['$size', '$derived'] } }, count: { $sum: 1 } } },
  ]).allowDiskUse(true);
  const staged = DocumentJob.aggregate([
    { $match: { ...filter, stagedBytes: { $gt: 0 } } },
    { $group: { _id: '$user', bytes: { $sum: '$stagedBytes' } } },
  ]);
  if (session) {
    stored.session(session);
    staged.session(session);
  }
  // A driver session supports one active transaction operation at a time.
  const files = await stored;
  const jobs = await staged;
  const totals = new Map(files.map(row => [String(row._id), row]));
  for (const job of jobs) {
    const key = String(job._id);
    const total = totals.get(key) || { _id: job._id, bytes: 0, count: 0 };
    total.bytes += job.bytes;
    totals.set(key, total);
  }
  return totals;
}
module.exports = { expectedQuotas };
