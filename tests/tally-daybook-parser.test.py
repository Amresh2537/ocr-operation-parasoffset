import importlib.util
from pathlib import Path
from types import SimpleNamespace
import datetime as dt
import unittest

spec = importlib.util.spec_from_file_location('tally_parser', Path(__file__).parents[1] / 'scripts/parse-tally-daybook.py')
parser = importlib.util.module_from_spec(spec)
spec.loader.exec_module(parser)


class Sheet:
    def __init__(self, name, rows):
        self.title = name
        self.rows = rows

    def iter_rows(self, values_only=False):
        if values_only:
            return iter(self.rows)
        return iter([[SimpleNamespace(value=v, number_format='0" Nos"') for v in row] for row in self.rows])


class ParserTests(unittest.TestCase):
    def test_delivery_party_and_continuations_do_not_duplicate_quantities(self):
        sheet = Sheet('Delivery Challan Register', [
            [dt.datetime(2026, 4, 1), 'BOOK', '', '', 'Delivery Challan', 'POPL/1/26-27', None, 10],
            [None, 'Party A', None, None, None, None, None, None],
            ['', 'COVER', '', '', '', '', '', '2,000 Nos'],
            ['', 'BOARD', '', '', '', '', '', ''],
            [dt.datetime(2026, 4, 2), 'BOOK', '', '', 'Delivery Challan', '(Optional) POPL/2/26-27', None, 7],
            [None, 'Party B', None, None, None, None, None, None],
        ])
        first, second = parser.parse_delivery(sheet)
        self.assertEqual(first['partyName'], 'Party A')
        self.assertEqual([x['quantity'] for x in first['lines']], [10, 2000, None])
        self.assertEqual(first['lines'][0]['unit'], 'Nos')
        self.assertTrue(second['isOptional'])
        self.assertEqual(second['voucherNumber'], 'POPL/2/26-27')

    def invoice(self):
        rows = [[None] * 16 for _ in range(42)]
        def put(r, c, value): rows[r-1][c-1] = value
        for r, c, value in [(3, 7, 'Invoice No.'), (4, 7, '1/2026-27'), (4, 10, '1-Oct-26'),
                            (17, 7, 'POPL/1/26-27'), (20, 1, 'Buyer (Bill to)'), (21, 1, 'Buyer A'),
                            (28, 1, 'Sl'), (28, 2, 'Description of'), (30, 1, 1), (30, 2, 'PRINTING'),
                            (30, 10, 10), (30, 11, 2), (30, 12, 'Nos'), (30, 13, 20),
                            (31, 2, 'S.No 6, JOB;-125'), (32, 1, 2), (32, 2, 'FRAME CHARGES'), (32, 13, 5),
                            (33, 13, 25), (34, 3, 'IGST @ 18%'), (34, 11, 18), (34, 12, '%'), (34, 13, 4.5),
                            (35, 13, 0.5), (36, 10, 10), (36, 13, 30), (37, 1, 'Amount Chargeable'),
                            (41, 1, '998898'), (41, 9, 25)]: put(r, c, value)
        return Sheet('GST SALE - 2', rows)

    def test_invoice_keeps_amount_only_charges_and_tax_separate(self):
        invoice = parser.parse_invoice(self.invoice())
        self.assertEqual(len(invoice['lines']), 2)
        self.assertEqual(invoice['lines'][0]['jobReference'], '125')
        self.assertIsNone(invoice['lines'][1]['quantity'])
        self.assertEqual(invoice['lines'][1]['amount'], '5')
        self.assertEqual(invoice['source']['invoiceTotal'], 30)
        self.assertEqual(invoice['source']['printedItemSubtotal'], 25)
        self.assertEqual(sum(x['amount'] for x in invoice['source']['taxComponents']), 5)

    def test_invoice_rejects_inconsistent_printed_quantity_and_amount(self):
        for row, col, value in [(36, 10, 11), (33, 13, 26)]:
            invoice = self.invoice()
            invoice.rows[row-1][col-1] = value
            with self.assertRaises(ValueError): parser.parse_invoice(invoice)


if __name__ == '__main__': unittest.main()
