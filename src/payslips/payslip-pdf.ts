import PDFDocument from 'pdfkit';

// ========== Bulletin figé : le PDF est produit UNIQUEMENT à partir du snapshot, jamais des données courantes ==========
export interface PayslipSnapshot {
  number: string; version: number; generatedAt: string; payrollId: string; calculationVersion: number;
  company: { name: string; legalName: string; ifu: string | null; cnssNumber: string | null; address: string | null };
  employee: { employeeNumber: string; firstName: string; lastName: string; cnssNumber: string | null; hireDate: string; position: string | null; department: string | null };
  period: { year: number; month: number };
  items: { code: string; label: string; type: string; base: string; rate: string | null; amount: string }[];
  totals: { gross: string; deductions: string; net: string; employerCost: string };
  ruleVersion: { code: string; version: number; isDemo: boolean; validatedBy: string | null };
  legalNotice: string;
}

const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
const TYPE_LABEL: Record<string, string> = { EARNING: 'Gain', EMPLOYEE_DEDUCTION: 'Retenue', EMPLOYEE_CONTRIBUTION: 'Cotisation sal.', EMPLOYER_CONTRIBUTION: 'Charge patr.', INFORMATION: 'Info' };
const money = (v: string) => `${new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 }).format(Number(v)).replace(/[  ]/g, ' ')} FCFA`;

export function renderPayslipPdf(s: PayslipSnapshot): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 40, info: { Title: `Bulletin ${s.number}`, Author: s.company.legalName } });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    doc.fontSize(16).font('Helvetica-Bold').fillColor('#1e1b4b').text(s.company.legalName);
    doc.fontSize(9).font('Helvetica').fillColor('#374151').text([s.company.address, s.company.ifu ? `IFU : ${s.company.ifu}` : null, s.company.cnssNumber ? `CNSS : ${s.company.cnssNumber}` : null].filter(Boolean).join('  |  '));
    doc.moveDown(0.8).fontSize(14).font('Helvetica-Bold').fillColor('#111827').text(`BULLETIN DE PAIE - ${MONTHS[s.period.month - 1]} ${s.period.year}`);
    doc.fontSize(9).font('Helvetica').fillColor('#374151').text(`N° ${s.number}  |  version ${s.version}  |  généré le ${s.generatedAt.slice(0, 10)}`);
    if (s.ruleVersion.isDemo) {
      doc.moveDown(0.4).fontSize(10).font('Helvetica-Bold').fillColor('#b91c1c').text('DOCUMENT DE DÉMONSTRATION - RÈGLES FICTIVES - SANS VALEUR LÉGALE');
    }
    doc.moveDown(0.8).fillColor('#111827').fontSize(10).font('Helvetica-Bold').text('Salarié');
    doc.font('Helvetica').fontSize(10).text(`${s.employee.lastName} ${s.employee.firstName}  -  Matricule ${s.employee.employeeNumber}`);
    doc.text([s.employee.position, s.employee.department].filter(Boolean).join(' / ') || '-');
    doc.text(`Embauché le ${s.employee.hireDate}${s.employee.cnssNumber ? `  |  CNSS ${s.employee.cnssNumber}` : ''}`);

    doc.moveDown(0.8);
    const x = [40, 250, 330, 400, 480];
    const header = (y: number) => {
      doc.rect(40, y - 3, 515, 16).fill('#e0e7ff').fillColor('#1e1b4b').font('Helvetica-Bold').fontSize(9);
      ['Désignation', 'Type', 'Base', 'Taux', 'Montant'].forEach((t, i) => doc.text(t, x[i] + 3, y, { width: i === 0 ? 205 : 75, align: i >= 2 ? 'right' : 'left' }));
      doc.fillColor('#111827').font('Helvetica').fontSize(9);
    };
    let y = doc.y;
    header(y);
    y += 20;
    for (const it of s.items) {
      if (y > 740) { doc.addPage(); y = 50; header(y); y += 20; }
      doc.text(it.label, x[0] + 3, y, { width: 205 });
      doc.text(TYPE_LABEL[it.type] ?? it.type, x[1] + 3, y, { width: 75 });
      doc.text(money(it.base), x[2], y, { width: 73, align: 'right' });
      doc.text(it.rate ? `${(Number(it.rate) * 100).toFixed(2)} %` : '', x[3], y, { width: 73, align: 'right' });
      doc.text(money(it.amount), x[4], y, { width: 73, align: 'right' });
      y += 15;
    }
    y += 10;
    doc.moveTo(40, y).lineTo(555, y).stroke('#9ca3af');
    y += 8;
    const line = (label: string, v: string, bold = false) => {
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 12 : 10).text(label, 300, y, { width: 150 }).text(money(v), 450, y, { width: 105, align: 'right' });
      y += bold ? 20 : 15;
    };
    line('Total brut', s.totals.gross);
    line('Total retenues', s.totals.deductions);
    line('NET À PAYER', s.totals.net, true);
    line('Coût employeur (information)', s.totals.employerCost);
    doc.font('Helvetica').fontSize(8).fillColor('#6b7280').text(`Règles : ${s.ruleVersion.code} v${s.ruleVersion.version}${s.ruleVersion.validatedBy ? ` (validées par ${s.ruleVersion.validatedBy})` : ' (non validées)'}  |  paie ${s.payrollId.slice(0, 8)} calcul v${s.calculationVersion}`, 40, 770, { width: 515 });
    doc.text(s.legalNotice, 40, 782, { width: 515 });
    doc.end();
  });
}
