import { ObjectId } from 'mongodb';
// Deliberately limited test double. Durability, unique indexes and transaction
// behavior must be checked against real MongoDB (extraction-mongo.test.mjs).
const valueAt = (row, key) => key.split('.').reduce((value, part) => value?.[part], row);
export function cloneDocument(value) {
  if (value instanceof Date) return new Date(value);
  if (value?.toHexString) return new value.constructor(value.toHexString());
  if (Array.isArray(value)) return value.map(cloneDocument);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, cloneDocument(item)]));
  return value;
}
export function matches(row, query) {
  return Object.entries(query).every(([key, wanted]) => {
    if (key === '$or') return wanted.some(part => matches(row, part));
    if (key === '$and') return wanted.every(part => matches(row, part));
    const value = valueAt(row, key);
    if (wanted instanceof RegExp) return wanted.test(String(value ?? ''));
    if (wanted && typeof wanted === 'object' && !wanted.toHexString && !(wanted instanceof Date)) {
      return Object.entries(wanted).every(([op, arg]) => {
        if (op === '$exists') return (value !== undefined) === arg;
        if (op === '$in') return arg.some(item => String(item) === String(value));
        if (op === '$nin') return !arg.some(item => String(item) === String(value));
        if (op === '$ne') return String(value) !== String(arg);
        if (op === '$lte') return value <= arg;
        if (op === '$lt') return value < arg;
        if (op === '$gt') return value > arg;
        if (op === '$gte') return value >= arg;
        throw Error(`Unsupported query ${op}`);
      });
    }
    return String(value) === String(wanted);
  });
}
function set(row, key, value) {
  const parts = key.split('.'); const leaf = parts.pop();
  const parent = parts.reduce((object, part) => object[part] ||= {}, row);
  parent[leaf] = value;
}
function project(row, projection) {
  if (!projection) return cloneDocument(row);
  const included = Object.entries(projection).filter(([, flag]) => flag === 1);
  if (included.length) {
    const result = {};
    for (const [key] of included) {
      const value = valueAt(row, key);
      if (value !== undefined) set(result, key, cloneDocument(value));
    }
    if (projection._id !== 0 && row._id !== undefined) result._id = cloneDocument(row._id);
    return result;
  }
  const result = cloneDocument(row);
  // Mongo exclusion projections traverse every element of embedded arrays.
  const omit = (value, parts) => {
    if (Array.isArray(value)) { value.forEach(item => omit(item, parts)); return; }
    if (!value || typeof value !== 'object') return;
    const [head, ...tail] = parts;
    if (tail.length) omit(value[head], tail);
    else delete value[head];
  };
  for (const key of Object.keys(projection)) omit(result, key.split('.'));
  return result;
}
function update(row, change) {
  const supported = new Set(['$set', '$unset', '$push', '$inc']);
  for (const key of Object.keys(change)) if (!supported.has(key)) throw Error(`Unsupported update ${key}`);
  for (const [key, value] of Object.entries(change.$set || {})) set(row, key, cloneDocument(value));
  for (const [key, value] of Object.entries(change.$inc || {})) set(row, key, (valueAt(row, key) || 0) + value);
  for (const key of Object.keys(change.$unset || {})) { const parts = key.split('.'); const leaf = parts.pop(); const parent = parts.reduce((object, part) => object?.[part], row); if (parent) delete parent[leaf]; }
  for (const [key, value] of Object.entries(change.$push || {})) {
    const items = valueAt(row, key) || [];
    if (Array.isArray(value?.$each)) items.push(...cloneDocument(value.$each));
    else items.push(cloneDocument(value));
    set(row, key, items);
  }
}
function sorted(rows, order = {}) {
  return [...rows].sort((a, b) => { for (const [key, direction] of Object.entries(order)) {
    if (valueAt(a, key) > valueAt(b, key)) return direction;
    if (valueAt(a, key) < valueAt(b, key)) return -direction;
  } return 0; });
}
export function memorySaveDb(state = {}) {
  return { state, collection(name) {
    const rows = () => state[name] ||= [];
    return {
      async insertOne(row) { const document = { ...row, _id: row._id ?? new ObjectId() }; if (rows().some(item => String(item._id) === String(document._id))) throw Object.assign(Error('duplicate key'), { code: 11000 }); rows().push(cloneDocument(document)); return { insertedId: document._id }; },
      async insertMany(documents) { for (const row of documents) await this.insertOne(row); return { insertedCount: documents.length }; },
      async deleteOne(query) { const index = rows().findIndex(row => matches(row, query)); if (index < 0) return { deletedCount: 0 }; rows().splice(index, 1); return { deletedCount: 1 }; },
      async deleteMany(query) { const selected = rows().filter(row => matches(row, query)); state[name] = rows().filter(row => !selected.includes(row)); return { deletedCount: selected.length }; },
      async findOne(query, options = {}) { const row = rows().find(row => matches(row, query)); return row ? project(row, options.projection) : null; },
      async countDocuments(query = {}) { return rows().filter(row => matches(row, query)).length; },
      find(query, options = {}) {
        let selected = rows().filter(row => matches(row, query));
        return { sort(order) { selected.sort((a, b) => { for (const [key, direction] of Object.entries(order)) { if (valueAt(a, key) > valueAt(b, key)) return direction; if (valueAt(a, key) < valueAt(b, key)) return -direction; } return 0; }); return this; }, limit(count) { selected = selected.slice(0, count); return this; }, async toArray() { return selected.map(row => project(row, options.projection)); } };
      },
      async updateOne(query, change, options = {}) {
        const row = rows().find(row => matches(row, query));
        if (row) { update(row, change); return { matchedCount: 1, modifiedCount: 1 }; }
        if (!options.upsert) return { matchedCount: 0, modifiedCount: 0 };
        if (Object.values(query).some(value => value && typeof value === 'object' && !value.toHexString && !(value instanceof Date))) throw Error('Unsupported upsert query');
        const inserted = cloneDocument(query); update(inserted, change);
        const { insertedId } = await this.insertOne(inserted);
        return { matchedCount: 0, modifiedCount: 0, upsertedCount: 1, upsertedId: insertedId };
      },
      async updateMany(query, change) { const selected = rows().filter(row => matches(row, query)); selected.forEach(row => update(row, change)); return { modifiedCount: selected.length }; },
      async findOneAndUpdate(query, change, options = {}) {
        if (options.upsert) throw Error('findOneAndUpdate upsert is not supported by memorySaveDb');
        // No await between selecting and mutating: parallel queue slots must
        // claim different jobs, just as Mongo's atomic operation does.
        const row = sorted(rows().filter(item => matches(item, query)), options.sort)[0];
        if (!row) return null;
        const before = cloneDocument(row); update(row, change);
        return options.returnDocument === 'after' ? cloneDocument(row) : before;
      },
    };
  } };
}
