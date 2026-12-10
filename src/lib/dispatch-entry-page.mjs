// Sort only small document keys. Sorting whole source/ERP records can exceed
// Atlas's 32 MB memory limit on later pages, even with a final find projection.
export function dispatchEntrySortPipeline(filter, sort, historyStages = []) {
  return [
    { $match: filter },
    ...historyStages,
    { $replaceWith: Object.fromEntries(Object.keys(sort).map(field => [field, `$${field}`])) },
    { $sort: sort },
  ];
}

export function dispatchEntryPagePipeline({ filter, sort, page, pageSize, projection, historyStages = [] }) {
  return [
    ...dispatchEntrySortPipeline(filter, sort, historyStages),
    { $skip: (page - 1) * pageSize },
    { $limit: pageSize },
    { $lookup: { from: 'dispatch_lines', localField: '_id', foreignField: '_id', pipeline: [{ $project: projection }], as: 'entry' } },
    { $unwind: '$entry' },
    { $replaceWith: '$entry' },
  ];
}
