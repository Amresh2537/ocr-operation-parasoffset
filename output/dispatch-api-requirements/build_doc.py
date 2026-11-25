from pathlib import Path
from docx import Document
from docx.shared import Inches, Pt, RGBColor
from docx.oxml import OxmlElement
from docx.oxml.ns import qn

root = Path(__file__).resolve().parent
doc = Document()
sec = doc.sections[0]
sec.top_margin = sec.bottom_margin = Inches(.65)
sec.left_margin = sec.right_margin = Inches(.75)
sec.page_width, sec.page_height = Inches(8.27), Inches(11.69)
for name in ['Normal', 'Title', 'Heading 1', 'Heading 2']:
    style = doc.styles[name]
    style.font.name = 'Calibri'
    style.font.color.rgb = RGBColor(0,0,0)
    style.paragraph_format.space_after = Pt(6)
doc.styles['Normal'].font.size = Pt(10.5)
doc.styles['Normal'].paragraph_format.line_spacing = 1.08
doc.styles['Title'].font.size = Pt(24)
doc.styles['Heading 1'].font.size = Pt(14)
doc.styles['Heading 1'].paragraph_format.space_before = Pt(12)

def p(t, style=None): return doc.add_paragraph(t, style)
def h(t): doc.add_heading(t,1)
def code(t):
    x=p(t)
    x.paragraph_format.space_before=Pt(4)
    for r in x.runs:
        r.font.name='Consolas'; r.font.size=Pt(9)
def table(rows):
    t=doc.add_table(rows=0, cols=2)
    t.autofit=False
    t.columns[0].width=Inches(2)
    t.columns[1].width=Inches(4.77)
    for i,row in enumerate(rows):
        cells=t.add_row().cells
        for c,txt in zip(cells,row):
            c.text=txt
            c.vertical_alignment=1
            pr=c._tc.get_or_add_tcPr()
            borders=OxmlElement('w:tcBorders')
            for edge in ['top','left','bottom','right']:
                e=OxmlElement('w:'+edge); e.set(qn('w:val'),'single'); e.set(qn('w:sz'),'4'); e.set(qn('w:color'),'D9D9D9'); borders.append(e)
            pr.append(borders)
            sh=OxmlElement('w:shd'); sh.set(qn('w:fill'),'E8EEF5' if i==0 else ('F4F6F8' if i%2==0 else 'FFFFFF')); pr.append(sh)
            for para in c.paragraphs:
                para.paragraph_format.space_after=Pt(4)
                para.paragraph_format.space_before=Pt(4)
                for run in para.runs:
                    run.font.size=Pt(10)
                    run.bold=i==0
    return t

p('ERP dispatch API requirements','Title')
p('Developer handoff | 24 November 2026')
p('Please extend the existing ERP transaction API so the OCR dispatch app can verify billing on an already recorded dispatch. The immediate Penguin fix requires a persisted billing flag update. A separate contract is required for future challan, JOB and S.No corrections.')
h('1 Immediate requirement for Penguin invoice 2565')
p('The endpoint already exists: PATCH /api/dispatch-service/transactions/:id. The supplied Selected API Endpoints reference supports invoice, DN, quantity, rate and other updates, but does not list isBillable. The integration already uses this PATCH route; a new posting endpoint is not needed for this repair.')
table([
('Existing ERP record','Verified by read-only ERP lookup on 24 November 2026'),
('Transaction / JOB','3660 / 1310'),
('Challan / invoice / DN','1971 / 2565/2026-27 / POPL/1402/26-27'),
('Physical / effective qty','3,005 / 3,005; quantity counted once'),
('Current flags','isBillable: false; isAdhoc: true'),
])
p('Required change: accept a boolean isBillable on the existing authenticated PATCH route, persist it on the same transaction and return its saved value. Inspect the ERP route, schema and storage implementation before changing them.')
code('PATCH /api/dispatch-service/transactions/3660\nx-service-key: <enabled service key>\nContent-Type: application/json\n\n{"isBillable": true}')
p('Contract: omitted isBillable leaves it unchanged; true and false both persist; strings, numbers and null are rejected. Keep existing authentication and authorization. Use 400 for invalid input, 401 for missing/invalid credentials, 404 for an unknown ID and a clear conflict response where applicable.')
p('A billing-only update must preserve transaction ID, challan, JOB, invoice and DN links, quantity, effective quantity, rate, value, PO, isAdhoc and cumulative order totals. Record actor, timestamp and old/new billing values in the audit trail.')
h('2 Return saved billing and link fields')
p('Expose isBillable, isAdhoc and linkedDnNos consistently in transaction reads and PATCH responses. Document a GET lookup that verifies a transaction by primary key, either directly or through the filtered list. The existing GET history can remain a verification fallback if its authentication, fields and ID semantics are documented. A successful PATCH response alone is insufficient; a fresh GET must confirm persistence.')

doc.add_page_break()
h('3 Separate requirement for identity corrections')
p('The supplied PATCH field list does not support challanNo, jobCardNo, jobCardId or an FMS S.No correction. challanStatus changes reconciliation status; it does not change the challan number. Please document and implement an authenticated update contract for these corrections before the OCR app enables them.')
table([
('Correction','Exact contract needed'),
('Challan number','Update challanNo on the existing transaction; document uniqueness and conflict rules.'),
('JOB / Job Card','Document jobCardNo and jobCardId relationships and the supported reassignment operation.'),
('S.No / FMS reference','Identify the owning record and exact field names. Provide its update route and transaction relationship; do not assume S.No is stored on the transaction.'),
])
p('Validate party, job card, item and document allocation. Reject duplicate document identities and wrong-party assignments without partial changes. If reassignment affects orders, update the old and new order totals atomically. Preserve the ERP transaction primary key, audit the change and return values that can be confirmed by fresh reads. An unchanged correction must be idempotent.')
p('This identity contract is a separate requirement. It is not necessary to change the already correct Penguin challan 1971, JOB 1310 or S.No 2582 to resolve the current billing flag.')
h('4 Acceptance checks')
for text in [
    'Billing persistence: true and false survive a fresh GET on the same transaction. An omitted field does not change the saved flag; invalid types fail.',
    'Quantity preservation: the scoped Penguin repair sets transaction 3660 to isBillable=true while physical and effective quantity remain 3,005 and order totals remain unchanged. Do not test false on this live record; use a test fixture for flag toggling.',
    'Single dispatch: invoice 2565/2026-27 and DN POPL/1402/26-27 still share transaction 3660. Reprocessing the companion document creates no additional dispatch or quantity.',
    'Identity safety: authorized supported corrections persist with audit evidence; duplicate identities and wrong-party moves fail atomically. S.No readback comes from its documented owner.',
    'Integration settlement: after billing is verified true, run the existing repair script in read-only mode, then apply reconciliation only under the existing posting authorization and guards.'
]: p(text,'List Bullet')
code('node scripts/repair-penguin-1310.mjs\nnode scripts/repair-penguin-1310.mjs --apply')
h('5 What the ERP developer should provide')
p('Provide the deployed API base URL, updated request/response schema and field types, authentication requirements, error/conflict behavior, primary-key readback route, audit behavior and acceptance-test results. Confirm transaction 3660 remains the sole physical dispatch after its scoped billing repair. Once that contract is available, the OCR integration can add supported fields and verify them before marking the invoice complete.')
p('Evidence: Selected API Endpoints.docx; bug report for challan mapping and Penguin invoice 2565; repository follow-up docs/erp-dispatch-update-required.md; fresh read-only ERP lookup on 24 November 2026. The 23 November follow-up recorded a 400 “No updatable fields provided” response for isBillable; no new PATCH was sent during this review.')

footer=sec.footer.paragraphs[0]
footer.text='Paras Offset | ERP dispatch developer handoff'
footer.style=doc.styles['Normal']
for r in footer.runs: r.font.size=Pt(8); r.font.color.rgb=RGBColor(90,90,90)
output=root/'ERP Dispatch API Requirements.docx'
for element in [doc._element, doc.styles.element]:
    for border in list(element.iter(qn('w:pBdr'))):
        border.getparent().remove(border)
doc.save(output)
print(output)
