const File = require('../../models/managedFile');
const { groupMembers, storageIdOf } = require('./sharedContent');

// Keep each attachment's original name, provenance and preparation state. Only a
// completed extraction of exactly the same source bytes can serve another ID.
async function withCompletedCache(file, session) {
  if (file.ocrProgress || file.ocrCache || file.zipCache) return file;
  let field;
  if (require('./zipInput').supported(file)) field = 'zipCache';
  else if (require('./ocrInput').supported(file)) field = 'ocrCache';
  else return file;

  const peer = await File.findOne({
    ...groupMembers(file.user, storageIdOf(file)),
    checksum: file.checksum,
    mimetype: file.mimetype,
    [field + '.checksum']: file.checksum,
    $and: [{ $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }] }],
  }).select(field).sort({ updatedAt: -1, _id: 1 }).session(session || null).lean();
  if (!peer) return file;
  // Hydrate an unmodified read view. Its derivedBytes still belongs to this ID,
  // so refreshing a stale cache cannot subtract bytes owned by its sibling.
  const view = File.hydrate({ ...file.toObject(), [field]: peer[field] });
  if (session) view.$session(session);
  return view;
}

module.exports = { withCompletedCache };
