const { Types } = require('mongoose');
const File = require('../../models/managedFile');
const Quota = require('../../models/fileQuota');
const { fail } = require('./validation');
const store = require('./store');
const config = require('./config');

const sorts = new Map([
  ['newest', ['_id', -1]], ['oldest', ['_id', 1]],
  ['name', ['originalName', 1]], ['size', ['size', -1]],
]);
const categories = new Map([
  ['Images', 'png|jpg|jpeg|webp|svg'], ['Documents', 'pdf|docx'],
  ['Spreadsheets', 'csv|tsv|xlsx'], ['Archives', 'zip'], ['Presentations', 'pptx'],
]);
const projection = { storageId: 1, originalName: 1, mimetype: 1, size: 1, source: 1, status: 1, version: 1, createdAt: 1, retention: 1, expiresAt: 1 };
const invalid = () => fail('INVALID_ENVELOPE', 400);
const badCursor = () => fail('INVALID_CURSOR', 400);
const encode = (sort, id, key) => 'v2.' + Buffer.from(JSON.stringify([sort, String(id), key])).toString('base64url');
function decode(input, sort, field) {
  if (typeof input !== 'string' || input.length > 8192 || !/^v2\.[\w-]+$/.test(input)) throw badCursor();
  let data;
  try { data = JSON.parse(Buffer.from(input.slice(3), 'base64url').toString('utf8')); } catch { throw badCursor(); }
  if (!Array.isArray(data) || data.length !== 3 || data[0] !== sort ||
      typeof data[1] !== 'string' || !/^[a-f\d]{24}$/i.test(data[1])) throw badCursor();
  const [, id, key] = data;
  if (field === 'size' ? !Number.isSafeInteger(key) || key < 0 :
      field === 'originalName' ? typeof key !== 'string' : key !== null) throw badCursor();
  return { id, key };
}

function published(user) {
  return { user: new Types.ObjectId(user), status: 'ready', retention: { $ne: 'temporary' }, expiresAt: null };
}

// Keep the oldest *matching* attachment as the display row. Filtering before
// grouping preserves search by historical filename and origin. Paging after
// grouping prevents a later alias from resurfacing on the following page.
function rows(filter, order, after, limit, byName = false) {
  const stages = [
    { $match: filter },
    { $sort: { _id: 1 } },
    { $project: projection },
    { $group: { _id: { $ifNull: ['$storageId', '$_id'] }, file: { $first: '$$ROOT' } } },
    { $replaceRoot: { newRoot: '$file' } },
  ];
  if (after) stages.push({ $match: after });
  stages.push({ $sort: order }, { $limit: limit });
  const query = File.aggregate(stages).allowDiskUse(true).option({ maxTimeMS: 12000 });
  if (byName) query.collation({ locale: 'en', strength: 2 });
  return query;
}

async function page(user, query) {
  const { sort = 'newest', source = 'all', category = 'all', q = '', limit = '40', cursor } = query;
  if (!sorts.has(sort) || !['all','upload','generated'].includes(source) ||
      !(category === 'all' || category === 'Text & code' || categories.has(category)) ||
      typeof q !== 'string' || q.length > 256 || q.includes('\0') || typeof limit !== 'string' ||
      !/^\d{1,3}$/.test(limit) || +limit < 1 || +limit > 100) throw invalid();
  const [field, direction] = sorts.get(sort);
  const filter = published(user);
  if (source !== 'all') filter.source = source;
  const conditions = [];
  if (q) conditions.push({ originalName: new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') });
  if (category !== 'all') {
    const other = category === 'Text & code';
    const ext = other ? [...categories.values()].join('|') : categories.get(category);
    const suffix = new RegExp('\\.(?:' + ext + ')$', 'i');
    conditions.push({ originalName: other ? { $not: suffix } : suffix });
  }
  let after;
  if (cursor !== undefined) {
    const { id, key } = decode(cursor, sort, field);
    const op = direction === 1 ? '$gt' : '$lt';
    const idRange = { [op]: new Types.ObjectId(id) };
    after = field === '_id' ? { _id: idRange }
      : { $or: [{ [field]: { [op]: key } }, { [field]: key, _id: idRange }] };
  }
  if (conditions.length) filter.$and = conditions;
  const scan = rows(filter, { [field]: direction, _id: direction }, after, +limit + 1, sort === 'name');
  const [found, usage] = await Promise.all([scan, Quota.findById(user).lean()]);
  const files = found.slice(0, +limit), last = files.at(-1);
  return { listVersion: 2, files: files.map(store.dto),
    nextCursor: found.length > files.length ? encode(sort, last._id, field === '_id' ? null : last[field]) : null,
    quota: { bytes: usage?.bytes ?? 0, count: usage?.count ?? 0, maxBytes: config.quotaBytes(), maxCount: null } };
}

async function legacyPage(user, { limit: rawLimit, before }) {
  const limit = Math.min(Math.max(parseInt(rawLimit, 10) || 20, 1), 100);
  if (before && !store.idOK(before)) throw badCursor();
  const after = before ? { _id: { $lt: new Types.ObjectId(before) } } : null;
  const [files, quota] = await Promise.all([
    rows(published(user), { _id: -1 }, after, limit), Quota.findById(user).lean(),
  ]);
  return { files: files.map(store.dto), nextCursor: files.length === limit ? String(files.at(-1)._id) : null,
    quota: { bytes: quota?.bytes || 0, count: quota?.count || 0, maxBytes: config.quotaBytes(), maxCount: config.quotaBytes() } };
}

module.exports = { page, legacyPage };
