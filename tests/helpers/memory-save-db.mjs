const valueAt = (row, key) => key.split('.').reduce((value, part) => value?.[part], row);
export function matches(row, query) {
  return Object.entries(query).every(([key, wanted]) => {
    const value = valueAt(row, key);
    if (wanted && typeof wanted === 'object' && !wanted.toHexString && !(wanted instanceof Date)) {
      return Object.entries(wanted).every(([op, arg]) => {
        if (op === '$exists') return (value !== undefined) === arg;
        if (op === '$in') return arg.some(item => String(item) === String(value));
        if (op === '$nin') return !arg.some(item => String(item) === String(value));
        if (op === '$ne') return String(value) !== String(arg);
        if (op === '$lte') return value <= arg;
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
function update(row, change) {
  for (const [key, value] of Object.entries(change.$set || {})) set(row, key, value);
  for (const key of Object.keys(change.$unset || {})) { const parts = key.split('.'); const leaf = parts.pop(); const parent = parts.reduce((object, part) => object?.[part], row); if (parent) delete parent[leaf]; }
  for (const [key, value] of Object.entries(change.$push || {})) (row[key] ||= []).push(value);
}
export function memorySaveDb(state = {}) {
  return { state, collection(name) {
    const rows = () => state[name] ||= [];
    return {
      async insertOne(row) { if (rows().some(item => String(item._id) === String(row._id))) throw Object.assign(Error('duplicate key'), { code: 11000 }); rows().push({ ...row }); return { insertedId: row._id }; },
      async deleteOne(query) { const index = rows().findIndex(row => matches(row, query)); if (index < 0) return { deletedCount: 0 }; rows().splice(index, 1); return { deletedCount: 1 }; },
      async findOne(query) { const row = rows().find(row => matches(row, query)); return row ? { ...row } : null; },
      find(query) {
        let selected = rows().filter(row => matches(row, query));
        return { sort(order) { const [key, direction] = Object.entries(order)[0]; selected.sort((a, b) => (valueAt(a, key) > valueAt(b, key) ? 1 : -1) * direction); return this; }, limit(count) { selected = selected.slice(0, count); return this; }, async toArray() { return selected.map(row => ({ ...row })); } };
      },
      async updateOne(query, change) { const row = rows().find(row => matches(row, query)); if (!row) return { modifiedCount: 0 }; update(row, change); return { modifiedCount: 1 }; },
      async updateMany(query, change) { const selected = rows().filter(row => matches(row, query)); selected.forEach(row => update(row, change)); return { modifiedCount: selected.length }; },
      async findOneAndUpdate(query, change) { const row = rows().find(row => matches(row, query)); if (!row) return null; update(row, change); return { ...row }; },
    };
  } };
}
