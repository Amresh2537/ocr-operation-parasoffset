// The scheduling catalogue calculates extra scheduling state and can stall.
// PDF matching needs the authenticated machine master (the ERP's own UI uses it).
export async function readPdfMachineCatalog(read) {
  let result = await read('/api/machines');
  // Keep compatibility only when the master route is absent on an older ERP.
  // Auth failures, server failures and malformed master data are not downgraded.
  if ([404, 405].includes(result.code)) result = await read('/api/schedule/machines');
  if (result.code !== 200) return result;
  const ids = new Set();
  const valid = Array.isArray(result.body) && result.body.length > 0 && result.body.length <= 5000
    && result.body.every(machine => {
      if (!machine || !/^\d+$/.test(String(machine.id)) || !Number.isSafeInteger(Number(machine.id))
        || Number(machine.id) <= 0 || typeof machine.name !== 'string' || !machine.name.trim()
        || machine.name.length > 1000 || ids.has(Number(machine.id))) return false;
      ids.add(Number(machine.id)); return true;
    });
  if (!valid) throw Object.assign(new Error('ERP machine master returned an empty or invalid catalogue. Retry the machine lookup.'), {
    status: 502, reasonCode: 'erp_machine_catalog_invalid', retryable: false,
  });
  return result;
}
