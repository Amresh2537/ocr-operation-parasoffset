"""Read-only source audit; does not open or update a database."""
import collections
import hashlib
import json
import pathlib
import sys
import openpyxl

source = pathlib.Path(sys.argv[1])
target = pathlib.Path(sys.argv[2])
workbook = openpyxl.load_workbook(source, read_only=True, data_only=True)
tables = {}
for sheet in workbook:
    values = sheet.iter_rows(values_only=True)
    headers = next(values)
    tables[sheet.title] = [dict(zip(headers, row)) for row in values if any(v is not None for v in row)]
vouchers = tables['Vouchers']
items = tables['Items']
present = lambda value: value is not None and str(value).strip() != ''
meaningful = lambda value: present(value) and str(value).strip().lower() not in ('not applicable', 'n/a', '-')
counts = lambda rows, key: dict(collections.Counter(str(row.get(key, '')) for row in rows))
duplicates = lambda values: sum(n - 1 for n in collections.Counter(values).values() if n > 1)
audit = {
    'source': str(source.resolve()), 'sha256': hashlib.sha256(source.read_bytes()).hexdigest(),
    'sheets': {name: {'rows': len(rows), 'populated': {field: sum(present(row.get(field)) for row in rows) for field in rows[0]}} for name, rows in tables.items()},
    'voucherTypes': counts(vouchers, 'Type'),
    'dateRange': [min(str(row['Date']) for row in vouchers), max(str(row['Date']) for row in vouchers)],
    'duplicateVoucherKeys': duplicates(row['Key'] for row in vouchers),
    'duplicateItemKeys': duplicates((row['Key'], str(row['Line'])) for row in items),
    'orphanItems': sum(row['Key'] not in {v['Key'] for v in vouchers} for row in items),
    'meaningfulItemFields': {field: sum(meaningful(row.get(field)) for row in items) for field in ['OrderNumbers', 'TrackingNumbers', 'JOBReferences', 'SerialReferences', 'LOTReferences', 'ISBN']},
    'blankItemNames': sum(not present(row['Item']) for row in items),
    'buyerDifferentFromParty': sum(present(row['Buyer']) and row['Buyer'] != row['Party'] for row in vouchers),
    'multiplePartyAmountValues': sum('\n' in str(row.get('PartyAmount') or '') for row in vouchers),
    'missingStructuredTabs': [name for name in ['Ledgers', 'Batches', 'Orders'] if name not in tables],
}
snapshot_path = pathlib.Path('output/tally-reco-october-20261118/database-snapshot.ejson')
if snapshot_path.exists():
    snapshot = json.loads(snapshot_path.read_text())
    audit['historicalSnapshot'] = {'path': str(snapshot_path), 'at': snapshot['at'],
        'documentSources': counts(snapshot['documents'], 'sourceKind'),
        'bridgeIds': counts(snapshot['documents'], 'bridgeId'),
        'documentsWithTallyXml': sum(present(row.get('source', {}).get('tallyXml')) for row in snapshot['documents'])}
target.parent.mkdir(parents=True, exist_ok=True)
target.write_text(json.dumps(audit, indent=2, ensure_ascii=False))
print(json.dumps({key: value for key, value in audit.items() if key != 'sheets'}, ensure_ascii=False))
