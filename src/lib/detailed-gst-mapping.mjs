import { excelItemReferences } from './excel-dispatch-fields.mjs';

const strings = values => [...new Set((values || []).map(String).map(value => value.trim()).filter(Boolean))];
const explicitRefs = item => excelItemReferences({ itemName: '', description: item.full_description || item.description || '' });

export function detailedInvoiceContext(invoice) {
  const explicit = invoice.items.map(explicitRefs);
  const header = excelItemReferences({ description: invoice.context || '' });
  const confirmedJobs = strings([...header.jobs, ...explicit.flatMap(refs => refs.jobs)]);
  const jobNumbers = strings(invoice.job_numbers);
  const unconfirmedJobs = jobNumbers.filter(job => !confirmedJobs.includes(job));
  const main = invoice.items.filter(item => item.quantity_role === 'main_item_candidate');
  const physicalQuantityCandidate = main.length && main.every(item => Number.isFinite(item.quantity))
    ? main.reduce((sum, item) => sum + item.quantity, 0) : null;
  const linked = invoice.linked_delivery_challans || [];
  const mainUnits = strings(main.map(item => item.unit?.toLowerCase()));
  const dnItems = linked.flatMap(note => note.items || []);
  const dnUnits = strings(dnItems.map(item => item.unit?.toLowerCase()));
  const linkedQuantity = dnItems.length && dnItems.every(item => Number.isFinite(item.outward_quantity))
    ? dnItems.reduce((sum, item) => sum + item.outward_quantity, 0) : null;
  const challans = strings(invoice.challan_numbers);
  const linkedIds = strings(linked.map(note => note.challan_number));
  const matches = challans.length > 0 && challans.length === linkedIds.length && challans.every(id => linkedIds.includes(id))
    && mainUnits.length === 1 && dnUnits.length === 1 && mainUnits[0] === dnUnits[0]
    && physicalQuantityCandidate != null && linkedQuantity != null && Math.abs(physicalQuantityCandidate - linkedQuantity) < 0.000001;
  return {
    invoiceNumber: invoice.invoice_number, invoiceDate: invoice.invoice_date,
    buyer: invoice.buyer, consignee: invoice.consignee || null, buyerGstin: invoice.buyer_gstin || null,
    jobNumbers, confirmedJobNumbers: confirmedJobs, jobNumbersNeedingConfirmation: unconfirmedJobs,
    serialNumbers: strings(invoice.serial_numbers), lotNumbers: strings(invoice.lot_numbers),
    challanNumbers: challans, poNumber: invoice.po_reference || null,
    dispatchDocumentNumber: invoice.dispatch_document_number || null,
    deliveryNoteField: invoice.delivery_note_field || null, deliveryNoteDate: invoice.delivery_note_date || null,
    paymentTerms: invoice.payment_terms || null, invoiceTotal: invoice.invoice_total ?? null,
    invoiceSummedQuantity: invoice.invoice_summed_quantity ?? null,
    physicalQuantityCandidate, physicalQuantity: matches ? physicalQuantityCandidate : null,
    physicalUnit: mainUnits.length === 1 ? main[0]?.unit : null,
    linkedDnQuantity: linkedQuantity, quantityVerification: matches ? 'source_dn_quantity_match' : 'source_verification_required',
    erpVerified: false,
  };
}

export function detailedItemMapping(invoice, item, context = detailedInvoiceContext(invoice)) {
  const refs = explicitRefs(item);
  const itemJobs = strings(item.job_numbers);
  const candidatesNeedingConfirmation = itemJobs.filter(job => !refs.jobs.includes(job));
  const singleInvoiceJob = context.confirmedJobNumbers.length === 1 && context.jobNumbers.length === 1 && !context.jobNumbersNeedingConfirmation.length;
  const jobReference = refs.jobs.length === 1 ? refs.jobs[0] : !itemJobs.length && singleInvoiceJob ? context.confirmedJobNumbers[0] : '';
  const serialReference = refs.serials.length === 1 ? refs.serials[0]
    : !refs.serials.length && singleInvoiceJob && context.serialNumbers.length === 1 ? context.serialNumbers[0] : '';
  const lotReference = refs.lots.length === 1 ? refs.lots[0]
    : !refs.lots.length && singleInvoiceJob && context.lotNumbers.length === 1 ? context.lotNumbers[0] : '';
  const role = item.quantity_role;
  if (!['main_item_candidate', 'charge_only'].includes(role)) throw Error('Unknown quantity role.');
  const chargeOnly = role === 'charge_only';
  return {
    fields: {
      jobReference, serialReference, lotReference,
      ...(invoice.po_reference ? { poNumber: invoice.po_reference } : {}),
      ...(context.challanNumbers.length === 1 ? { challanNo: context.challanNumbers[0] } : {}),
      ...(context.challanNumbers.length ? { linkedDnNos: context.challanNumbers.join(', ') } : {}),
      quantityRole: chargeOnly ? 'charge_only' : 'physical_item',
      physicalQuantityCandidate: chargeOnly ? null : item.quantity ?? null,
      physicalQuantity: !chargeOnly && context.physicalQuantity != null ? item.quantity ?? null : null,
      physicalUnit: chargeOnly ? null : item.unit || null,
    },
    evidence: {
      explicitJobNumbers: refs.jobs, jobNumbers: itemJobs, jobNumbersNeedingConfirmation: candidatesNeedingConfirmation,
      serialNumbers: strings(item.serial_numbers), lotNumbers: strings(item.lot_numbers), pairs: refs.pairs,
      jobReferenceScope: refs.jobs.length === 1 ? 'printed_on_item' : jobReference ? 'single_job_invoice_context' : null,
      productCodeTexts: item.product_code_texts || [], sizeTexts: item.size_texts || [],
      ctpColourTexts: item.ctp_colour_texts || [], packingTexts: item.packing_texts || [],
      allocationRequired: refs.jobs.length > 1 || refs.serials.length > 1,
      hsnSac: item.hsn_sac || null, quantityRole: role,
    },
  };
}
