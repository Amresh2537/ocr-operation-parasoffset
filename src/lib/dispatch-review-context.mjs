export function dispatchReviewContext(document) {
  return {
    voucherNumber: document.voucherNumber, voucherTypeName: document.voucherTypeName,
    voucherDate: document.voucherDate, partyName: document.partyName,
    reference: document.reference || '', challanNo: document.challanNo || '', linkedDnNos: document.linkedDnNos || '',
    invoiceContext: document.invoiceContext || null, invoiceDetails: document.source?.invoice || null,
    invoiceCharges: document.source?.detailedJson?.chargesAndTotals || [],
    lines: (document.lines || []).map(line => ({
      itemName: line.itemName, description: line.description || '', quantity: line.quantity,
      quantityText: line.quantityText, unit: line.unit, rate: line.rate, amount: line.amount,
      jobReference: line.jobReference, serialReference: line.serialReference, lotReference: line.lotReference,
      poNumber: line.poNumber, challanNo: line.challanNo, linkedDnNos: line.linkedDnNos,
      quantityRole: line.quantityRole, physicalQuantity: line.physicalQuantity,
      physicalQuantityCandidate: line.physicalQuantityCandidate,
      references: line.detailedJsonEvidence || line.excelReferenceEvidence || null,
    })),
  };
}

export async function relatedReviewInvoices(db, document, { signal } = {}) {
  if (!/delivery|^dn$/i.test(document.voucherTypeName || '')) return { applicable: false, invoices: [], hasMore: false };
  const references = [...new Set([document.voucherNumber, document.challanNo].filter(Boolean))];
  if (!references.length) return { applicable: true, invoices: [], hasMore: false };
  const clauses = references.flatMap(reference => {
    const escaped = String(reference).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return [{ 'invoiceContext.challanNumbers': reference },
      { linkedDnNos: { $regex: `(^|[\\s,])${escaped}(?=$|[\\s,])`, $options: 'i' } },
      { 'source.detailedJson.linkedDeliveryChallans.challan_number': reference }];
  });
  const invoices = await db.collection('dispatch_documents').find({ companyKey: document.companyKey,
    voucherTypeName: { $not: /delivery|^dn$/i }, $or: clauses },
  { projection: { voucherNumber: 1, voucherTypeName: 1, voucherDate: 1, partyName: 1, reference: 1, challanNo: 1,
    linkedDnNos: 1, invoiceContext: 1, 'source.invoice': 1, lines: 1 }, maxTimeMS: 5000, signal }).limit(21).toArray();
  return { applicable: true, invoices: invoices.slice(0, 20).map(dispatchReviewContext), hasMore: invoices.length > 20 };
}
