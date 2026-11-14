"""Read Tally Excel exports without changing the source workbook."""
import collections
import datetime as dt
import hashlib
import json
from pathlib import Path
import re
import sys

import openpyxl


def text(value):
    return '' if value is None else str(value).strip()


def number(value):
    if isinstance(value, (int, float)):
        return float(value)
    match = re.fullmatch(r'\s*(-?[\d,]+(?:\.\d+)?)\s*([^\d]*)', text(value))
    return float(match[1].replace(',', '')) if match else None


def date(value):
    if isinstance(value, (dt.datetime, dt.date)):
        return value.strftime('%Y-%m-%d')
    for fmt in ('%d-%b-%y', '%d-%b-%Y'):
        try:
            return dt.datetime.strptime(text(value), fmt).strftime('%Y-%m-%d')
        except ValueError:
            pass
    raise ValueError(f'Invalid voucher date: {value!r}')


def row_source(sheet, rows):
    return {'sheet': sheet, 'rows': rows}


def parse_delivery(sheet):
    documents = []
    current = None
    for index, cells in enumerate(sheet.iter_rows(), 1):
        a, item, _, _, kind, voucher, inward, outward = ([c.value for c in cells] + [None] * 8)[:8]
        if isinstance(a, (dt.datetime, dt.date)) and voucher:
            raw_number = text(voucher)
            current = {'voucherTypeName': text(kind), 'voucherNumber': re.sub(r'^\((?:Optional|Cancelled)\)\s*', '', raw_number, flags=re.I),
                       'date': date(a), 'partyName': '', 'isOptional': '(optional)' in raw_number.lower(),
                       'isCancelled': '(cancelled)' in raw_number.lower(), 'source': row_source(sheet.title, [index]), 'lines': []}
            documents.append(current)
        elif not current:
            continue
        elif text(item) and not current['partyName'] and inward in (None, '') and outward in (None, ''):
            current['partyName'] = text(item)
            current['source']['rows'].append(index)
            continue
        else:
            if not text(item):
                continue
        qty = outward if outward not in (None, '') else inward
        if text(qty) and number(qty) is None:
            raise ValueError(f'Invalid quantity in {sheet.title}!H{index}')
        unit_match = re.fullmatch(r'\s*-?[\d,]+(?:\.\d+)?\s*(.*?)\s*', text(qty))
        format_units = re.findall(r'"\s*([A-Za-z][A-Za-z .]*)"', cells[7].number_format)
        unit = (unit_match[1] if unit_match else '') or (format_units[-1].strip() if format_units else '')
        quantity_text = text(qty) if isinstance(qty, str) or not unit or qty is None else f'{qty} {unit}'
        current['lines'].append({'itemName': text(item), 'description': '', 'quantity': number(qty),
                                 'quantityText': quantity_text, 'unit': unit,
                                 'direction': 'outward' if outward is not None else 'inward',
                                 'source': row_source(sheet.title, [index])})
    return documents


def parse_invoice(sheet):
    rows = list(sheet.iter_rows(values_only=True))
    value = lambda r, c: rows[r-1][c-1] if r <= len(rows) and c <= len(rows[r-1]) else None
    if text(value(3, 7)) != 'Invoice No.':
        return None
    header = next((i for i, r in enumerate(rows, 1) if text(r[0]) == 'Sl' and text(r[1]).startswith('Description')), None)
    if not header:
        raise ValueError(f'Missing item table: {sheet.title}')
    buyer_row = next((i for i, r in enumerate(rows[:header], 1) if text(r[0]) == 'Buyer (Bill to)'), None)
    if not buyer_row:
        raise ValueError(f'Missing buyer: {sheet.title}')
    header_text = '\n'.join(text(value(r, 7)) for r in range(5, header) if value(r, 7))
    linked = list(dict.fromkeys(re.findall(r'\bPOPL/\d+/\d{2}-\d{2}\b', header_text, flags=re.I)))
    document = {'voucherTypeName': 'GST SALE', 'voucherNumber': text(value(4, 7)), 'date': date(value(4, 10)),
                'partyName': text(value(buyer_row+1, 1)), 'reference': text(value(8, 7)),
                'poNumber': text(value(10, 7)), 'linkedDnNos': ', '.join(linked),
                'isOptional': False, 'isCancelled': False, 'lines': [],
                'source': {**row_source(sheet.title, [3, 4, buyer_row, buyer_row+1]), 'headerText': header_text}}
    last_line = None
    tax_started = False
    for r in range(header+2, len(rows)+1):
        a, b = value(r, 1), text(value(r, 2))
        if text(a).startswith('Amount Chargeable'):
            break
        if b.lower() == 'total' or (last_line and not text(a) and not b and isinstance(value(r, 10), (int, float)) and isinstance(value(r, 13), (int, float)) and value(r, 11) in (None, '') and value(r, 12) in (None, '')):
            document['source']['printedQuantityTotal'] = number(value(r, 10))
            document['source']['invoiceTotal'] = number(value(r, 13))
            break
        if re.fullmatch(r'\d{1,3}', text(a)) and b and isinstance(value(r, 13), (int, float)):
            last_line = {'itemName': b, 'description': '', 'quantity': number(value(r, 10)),
                         'quantityText': f'{text(value(r, 10))} {text(value(r, 12))}'.strip(), 'unit': text(value(r, 12)),
                         'rate': text(value(r, 11)), 'amount': text(value(r, 13)), 'hsn': text(value(r, 9)),
                         'poNumber': document['poNumber'], 'source': row_source(sheet.title, [r])}
            document['lines'].append(last_line)
        elif last_line and not text(a) and b and value(r, 13) in (None, '') and value(r, 10) in (None, ''):
            last_line['description'] = '\n'.join(filter(None, [last_line['description'], b]))
            last_line['source']['rows'].append(r)
        elif last_line and not text(a) and not any(text(value(r, col)) for col in range(2, 10)) and isinstance(value(r, 13), (int, float)) and value(r, 11) in (None, '') and value(r, 12) in (None, ''):
            if not tax_started and 'printedItemSubtotal' not in document['source']:
                document['source']['printedItemSubtotal'] = number(value(r, 13))
            else:
                document['source'].setdefault('taxComponents', []).append({'ledger': '', 'amount': number(value(r, 13))})
        elif last_line and not text(a) and isinstance(value(r, 13), (int, float)):
            tax_started = True
            label = ' '.join(text(value(r, col)) for col in range(2, 10) if value(r, col))
            document['source'].setdefault('taxComponents', []).append({'ledger': label, 'amount': number(value(r, 13))})
    if not document['lines']:
        raise ValueError(f'Invoice has no parsed lines: {sheet.title}')
    printed = document['source'].get('printedQuantityTotal')
    if printed is not None and abs(sum(line['quantity'] or 0 for line in document['lines']) - printed) > 0.00001:
        raise ValueError(f'Invoice quantity total does not reconcile: {sheet.title}')
    taxable = [number(row[8]) for row in rows if re.fullmatch(r'\d{4,8}', text(row[0])) and isinstance(row[8], (int, float))]
    if taxable:
        document['source']['hsnTaxableSubtotal'] = sum(taxable)
    subtotal = document['source'].get('printedItemSubtotal', sum(taxable) if taxable else None)
    if subtotal is not None and abs(sum(float(line['amount']) for line in document['lines']) - subtotal) > 0.011:
        raise ValueError(f'Invoice item amounts do not reconcile: {sheet.title}')
    for line in document['lines']:
        refs = set(re.findall(r'\b(?:JOB(?:\s*NO\.?)?|JC)\s*[:;#.\-]*\s*(\d+)', line['description'], flags=re.I))
        line['jobReference'] = next(iter(refs)) if len(refs) == 1 else ''
        serial = re.search(r'\bS\.?\s*No\.?\s*[:;#.-]*\s*([A-Z0-9][A-Z0-9/-]*)', line['description'], flags=re.I)
        line['serialReference'] = serial[1] if serial else ''
    return document


def parse_sales_register(sheet):
    documents = []
    current = None
    last_line = None
    headers = None
    for index, cells in enumerate(sheet.iter_rows(), 1):
        values = [c.value for c in cells]
        if len(values) < 27:
            continue
        if index == 11:
            headers = values
        if text(values[1]).lower() == 'grand total':
            current = None; last_line = None
            continue
        if isinstance(values[0], (dt.datetime, dt.date)) and values[5] and values[4] == 'GST SALE':
            current = {'voucherTypeName': 'GST SALE', 'voucherNumber': text(values[5]), 'date': date(values[0]),
                       'partyName': text(values[1]), 'reference': text(values[6]),
                       'challanNo': text(values[11]), 'linkedDnNos': ', '.join(dict.fromkeys(re.findall(r'\bPOPL/\d+/\d{2}-\d{2}\b', ' '.join(text(v) for v in values[6:12]), flags=re.I))),
                       'isOptional': False, 'isCancelled': False, 'lines': [],
                       'source': {**row_source(sheet.title, [index]), 'printedQuantityTotal': number(values[22]),
                                  'invoiceTotal': number(values[26]), 'taxableSubtotal': number(values[25]), 'headerJobReference': text(values[8]),
                                  'ledgerAmounts': {text(headers[j]): values[j] for j in range(27, min(45, len(values))) if headers and text(headers[j]) and isinstance(values[j], (int, float))}}}
            documents.append(current); last_line = None
        elif current and text(values[1]).lower() not in ('grand total', 'total'):
            if text(values[1]) and (isinstance(values[22], (int, float)) or isinstance(values[25], (int, float))):
                units = re.findall(r'"\s*([A-Za-z][A-Za-z .]*)"', cells[22].number_format)
                last_line = {'itemName': text(values[1]), 'description': '', 'quantity': number(values[22]),
                             'quantityText': text(values[22]), 'unit': units[-1].strip() if units else '',
                             'rate': text(values[24]), 'amount': text(values[25]), 'source': row_source(sheet.title, [index])}
                current['lines'].append(last_line)
            elif last_line and text(values[1]) and values[22] in (None, ''):
                last_line['description'] = '\n'.join(filter(None, [last_line['description'], text(values[1])]))
                last_line['source']['rows'].append(index)
    for document in documents:
        total = document['source']['printedQuantityTotal']
        if total is not None and abs(sum(line['quantity'] or 0 for line in document['lines']) - total) > 0.00001:
            raise ValueError(f'Sales register quantity mismatch: {document["voucherNumber"]}')
        for line in document['lines']:
            jobs = set(re.findall(r'\b(?:JOB(?:\s*NO\.?)?|JC)\s*[:;#.\-]*\s*(\d+)', line['description'], flags=re.I))
            line['jobReference'] = next(iter(jobs)) if len(jobs) == 1 else ''
            serial = re.search(r'\bS\.?\s*No\.?\s*[:;#.-]*\s*([A-Z0-9][A-Z0-9/-]*)', line['description'], flags=re.I)
            line['serialReference'] = serial[1] if serial else ''
    return documents


def parse_file(filename):
    workbook = openpyxl.load_workbook(filename, read_only=True, data_only=True)
    company = text(workbook['Delivery Challan Register']['A1'].value)
    documents = parse_delivery(workbook['Delivery Challan Register'])
    sales = {(d['voucherNumber'], d['date']): d for d in parse_sales_register(workbook['Sales Register'])}
    for sheet in workbook:
        if sheet.title == 'Sales Register' or sheet.title.startswith('GST SALE - '):
            invoice = parse_invoice(sheet)
            if invoice:
                key = (invoice['voucherNumber'], invoice['date'])
                if key in sales:
                    register = sales[key]
                    # Both exports must independently reconcile before merging.
                    if abs(sum(l['quantity'] or 0 for l in invoice['lines']) - sum(l['quantity'] or 0 for l in register['lines'])) > 0.00001:
                        raise ValueError(f'Invoice/register quantity conflict: {key}')
                    invoice['source']['registerEvidence'] = register['source']
                    invoice['challanNo'] = register.get('challanNo', '')
                sales[key] = invoice
    documents.extend(sales.values())
    identities = [(d['voucherTypeName'].casefold(), d['voucherNumber'].casefold(), d['date']) for d in documents]
    if len(identities) != len(set(identities)):
        raise ValueError('Duplicate voucher identity in workbook')
    for document in documents:
        if not document['partyName'] or not document['lines']:
            raise ValueError(f'Incomplete voucher: {document["voucherNumber"]}')
    return {'company': company, 'fileName': Path(filename).name, 'sha256': hashlib.sha256(Path(filename).read_bytes()).hexdigest(),
            'documents': documents, 'summary': {'sheets': len(workbook.sheetnames), 'documents': len(documents),
            'lines': sum(len(d['lines']) for d in documents), 'types': dict(collections.Counter(d['voucherTypeName'] for d in documents)),
            'from': min(d['date'] for d in documents), 'to': max(d['date'] for d in documents),
            'optionalDocuments': sum(d['isOptional'] for d in documents)}}


if __name__ == '__main__':
    result = parse_file(sys.argv[1])
    output = Path(sys.argv[2]); output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(result, ensure_ascii=False, indent=2))
    print(json.dumps(result['summary']))
