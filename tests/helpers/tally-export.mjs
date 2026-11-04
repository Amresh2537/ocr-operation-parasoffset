// Simulate the TDL index/selection contracts, rather than returning a complete
// company history for a request that explicitly selected only twenty IDs.
export function tallyExportForRequest(xml, request) {
  const records = [...xml.matchAll(/<VOUCHER(?:\s[^>]*)?>[\s\S]*?<\/VOUCHER>/gi)].map(match => match[0]);
  if (request.includes('BridgeVoucherIndex')) return `<ENVELOPE>${records.map(record => {
    const opening = record.match(/^<VOUCHER(?:\s[^>]*)?>/i)[0];
    const fields = [...record.matchAll(/<(GUID|MASTERID|ALTERID|DATE|VOUCHERTYPENAME|VOUCHERNUMBER)(?:\s[^>]*)?>[\s\S]*?<\/\1>/gi)].map(match => match[0]).join('');
    return `${opening}${fields}</VOUCHER>`;
  }).join('')}</ENVELOPE>`;
  const guids = [...request.matchAll(/\$GUID = &quot;([^&]+)&quot;/g)].map(match => match[1]);
  const masters = [...request.matchAll(/\$MasterID = (\d+)/g)].map(match => match[1]);
  if (!guids.length && !masters.length) throw Error('Detailed request must select voucher IDs');
  return `<ENVELOPE>${records.filter(record => guids.includes(record.match(/<GUID>([^<]+)<\/GUID>/)?.[1] || record.match(/REMOTEID="([^"]+)"/)?.[1]) || masters.includes(record.match(/<MASTERID>([^<]+)<\/MASTERID>/)?.[1])).join('')}</ENVELOPE>`;
}
