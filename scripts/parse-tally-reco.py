"""Read XLSX source cells without modifying the supplied workbook."""
import collections
import hashlib
import json
import pathlib
import sys
import xml.etree.ElementTree as ET
import zipfile

source = pathlib.Path(sys.argv[1])
destination = pathlib.Path('output/tally-reco-october-20261118')
destination.mkdir(parents=True, exist_ok=True)
ns = {'s': 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
with zipfile.ZipFile(source) as archive:
    shared = [''.join(t.text or '' for t in entry.findall('.//s:t', ns)) for entry in ET.fromstring(archive.read('xl/sharedStrings.xml'))]
    def rows(filename):
        records = []
        header = {}
        for row in ET.fromstring(archive.read(filename)).find('s:sheetData', ns):
            values = {}
            for cell in row:
                column = ''.join(c for c in cell.attrib['r'] if c.isalpha())
                value = cell.find('s:v', ns)
                text = value.text if value is not None else ''.join(t.text or '' for t in cell.findall('.//s:t', ns))
                values[column] = shared[int(text)] if cell.attrib.get('t') == 's' else text or ''
            if not header:
                header = values
            elif any(values.values()):
                records.append({'_row': int(row.attrib['r']), **{name: values.get(column, '') for column, name in header.items()}})
        return records
    vouchers = rows('xl/worksheets/sheet1.xml')
    items = rows('xl/worksheets/sheet2.xml')
october = [v for v in vouchers if '20261001' <= v['Date'] <= '20261031']
keys = {v['Key'] for v in october}
october_items = [i for i in items if i['Key'] in keys]
result = {'fileName': source.name, 'sha256': hashlib.sha256(source.read_bytes()).hexdigest(), 'allVoucherCount': len(vouchers), 'allItemCount': len(items), 'vouchers': october, 'items': october_items}
target = destination / 'parsed.json'
target.write_text(json.dumps(result, indent=2))
target.chmod(0o600)
print(json.dumps({'allVouchers': len(vouchers), 'allItems': len(items), 'octoberVouchers': len(october), 'octoberItems': len(october_items), 'types': dict(collections.Counter(v['Type'] for v in october)), 'headers': list(items[0]), 'duplicateVoucherKeys': len(october) - len(keys), 'duplicateItemKeys': len(october_items) - len({(i['Key'], i['Line']) for i in october_items}) if 'Line' in items[0] else None, 'sampleItems': october_items[:2]}))
