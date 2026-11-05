// Retain source values as text: identifiers, tax rates and amounts must not be
// rounded, inferred from another item, or confused with a job card number.
export function xmlValues(xml, tag) {
  const pattern = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'gi');
  return [...String(xml || '').matchAll(pattern)].map(match => match[1]
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#(x[\da-f]+|\d+);/gi, (_, code) => {
      const point = code[0].toLowerCase() === 'x' ? parseInt(code.slice(1), 16) : Number(code);
      return point >= 0 && point <= 0x10ffff ? String.fromCodePoint(point) : '';
    })
    .replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&apos;', "'").replaceAll('&amp;', '&')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .trim()).filter(Boolean);
}

export function usableOrder(value) {
  const text = String(value || '').trim();
  return text && !/^(?:not\s*applicable|n\/?a|none|0|-+|(?:JOB|JC)\s*[:#-]*\s*\d+)$/i.test(text) ? text : '';
}

export function invoiceHeaderDetails(xml) {
  const first = (...tags) => tags.flatMap(tag => xmlValues(xml, tag))[0] || '';
  const date = value => /^\d{8}$/.test(value) ? `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6)}` : value;
  const ledgerBlocks = [...String(xml).matchAll(/<(?:ALLLEDGERENTRIES|LEDGERENTRIES)\.LIST(?:\s[^>]*)?>[\s\S]*?<\/(?:ALLLEDGERENTRIES|LEDGERENTRIES)\.LIST>/gi)].map(match => match[0]);
  const ledgers = ledgerBlocks.map(block => ({ name: xmlValues(block, 'LEDGERNAME')[0] || '', amount: xmlValues(block, 'AMOUNT')[0] || '', rate: xmlValues(block, 'RATEOFINVOICETAX')[0] || '' }));
  return {
    poNumber: xmlValues(xml, 'BASICORDERREF').map(usableOrder).find(Boolean) || first('BASICPURCHASEORDERNO'),
    poDate: date(first('BASICORDERDATE')), paymentTerms: first('BASICDUEDATEOFPYMT', 'BASICTERMSOFPAYMENT'),
    deliveryTerms: xmlValues(xml, 'BASICORDERTERMS').join('\n'), otherReference: first('REFERENCE'),
    buyerName: first('BASICBUYERNAME', 'PARTYLEDGERNAME'), buyerAddress: xmlValues(xml, 'BASICBUYERADDRESS'),
    buyerGstin: first('PARTYGSTIN', 'BASICBUYERSSALESTAXNO'),
    consigneeName: first('CONSIGNEENAME', 'CONSIGNEEMAILINGNAME', 'BASICSHIPTONAME'), consigneeAddress: xmlValues(xml, 'CONSIGNEEADDRESS'),
    consigneeGstin: first('CONSIGNEEGSTIN'), placeOfSupply: first('PLACEOFSUPPLY'),
    vehicleNumber: first('BASICSHIPVESSELNO', 'VEHICLENO', 'VEHICLENUMBER'),
    dispatchThrough: first('BASICSHIPPEDBY'), destination: first('BASICFINALDESTINATION'),
    dispatchDocumentNumber: first('BASICSHIPDOCUMENTNO', 'DISPATCHDOCNO', 'CHALLANNO'),
    deliveryNoteDate: date(first('BASICSHIPPINGDATE')), eWayBillNumber: first('EWAYBILLNUMBER', 'EWAYBILLNO'),
    irn: first('IRN'), acknowledgementNumber: first('ACKNO', 'ACKNUMBER', 'IRNACKNO'), acknowledgementDate: date(first('ACKDATE', 'IRNACKDATE')),
    ledgers,
  };
}

export function invoiceItemDetails(xml, description) {
  return {
    isbn: String(description || '').match(/\bISBN\s*[:#-]*\s*([\d-]+)/i)?.[1] || '',
    hsnSac: ['GSTHSNNAME', 'HSNCODE', 'SACCODE', 'HSN'].flatMap(tag => xmlValues(xml, tag))[0] || '',
    gstRates: [...new Set(['GSTRATE', 'RATEOFINVOICETAX'].flatMap(tag => xmlValues(xml, tag)))],
    orderNumbers: [...new Set(xmlValues(xml, 'ORDERNO').map(usableOrder).filter(Boolean))],
  };
}
