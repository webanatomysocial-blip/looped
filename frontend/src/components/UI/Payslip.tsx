// The payslip as HRMS printed it (same layout, fields, wording and footer), from Loop's payslip data.
// printPayslip() opens it alone in a window with its own styles, so the saved PDF is one clean A4 page.
import logo from '../../assets/webanatomy-logo.png';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const f2 = (v: any) => Number(v || 0).toFixed(2);

// Indian numbering (lakh, crore), as HRMS: "Rupees … Only"
export function numberToWords(num: number): string {
  const a = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
  const b = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
  const c = (n: number): string => n < 20 ? a[n] : n < 100 ? b[Math.floor(n / 10)] + (n % 10 ? ' ' + a[n % 10] : '')
    : n < 1000 ? a[Math.floor(n / 100)] + ' Hundred' + (n % 100 ? ' and ' + c(n % 100) : '')
    : n < 1e5 ? c(Math.floor(n / 1000)) + ' Thousand' + (n % 1000 ? ' ' + c(n % 1000) : '')
    : n < 1e7 ? c(Math.floor(n / 1e5)) + ' Lakh' + (n % 1e5 ? ' ' + c(n % 1e5) : '')
    : c(Math.floor(n / 1e7)) + ' Crore' + (n % 1e7 ? ' ' + c(n % 1e7) : '');
  const r = Math.round(num);
  return r <= 0 ? 'Zero' : `Rupees ${c(r)} Only`;
}

export default function Payslip({ slip }: { slip: any }) {
  const month = Number(slip.month), year = Number(slip.year);
  const daysInMonth = new Date(year, month, 0).getDate();
  const j = slip.joining_date ? new Date(String(slip.joining_date).slice(0, 10) + 'T00:00:00') : null;
  const startDay = j && j.getFullYear() === year && j.getMonth() + 1 === month ? j.getDate() : 1;
  const daysPaid = daysInMonth - startDay + 1;
  const joined = j ? `${j.getDate()}-${MONTHS[j.getMonth()]}-${j.getFullYear()}` : '—';
  const special = Number(slip.special_monthly || slip.special_allowance || 0);
  const reimb = Number(slip.expense_reimbursement || 0);
  const earn = Number(slip.basic_monthly || 0) + Number(slip.hra_monthly || 0) + Number(slip.conveyance || 0) + Number(slip.medical || 0) + Number(slip.other_allowance || 0) + special + reimb;
  const pt = Number(slip.pt_monthly ?? slip.pt_deduction ?? 0), lop = Number(slip.lop_deduction || 0), abs = Number(slip.absent_deduction || 0);
  const ded = Number(slip.total_deductions || 0) || pt + lop + abs;
  const net = Number(slip.net_salary || 0);
  const L = ({ children }: { children: any }) => <td className="ps-l">{children}</td>;
  const V = ({ children, span }: { children?: any; span?: number }) => <td className="ps-v" colSpan={span}>{children}</td>;
  const earnings: [string, number][] = [['BASIC', slip.basic_monthly], ['H.R.A', slip.hra_monthly], ['CONVEYANCE', slip.conveyance], ['SPECIAL ALLOWANCE', special], ['MEDICAL', slip.medical], ['OTHER ALLOWANCE', slip.other_allowance], ...(reimb > 0 ? [['EXPENSE REIMBURSEMENT', reimb] as [string, number]] : [])];
  const deductions: [string, number][] = [['PT', pt], ...(lop > 0 ? [['LOP DEDUCTION', lop] as [string, number]] : []), ...(abs > 0 ? [['Absent Penalty', abs] as [string, number]] : [])];

  return (
    <div className="ps" id="payslip-printable">
      <div className="ps-band"><div className="ps-bar ps-bar--l" /><div className="ps-logo"><img src={new URL(logo, window.location.href).href} alt="Web Anatomy" /></div><div className="ps-bar ps-bar--r" /></div>
      <table className="ps-info"><tbody>
        <tr><L>PaySlip</L><V /><L>Payslip for the month</L><V>{MONTHS[month - 1]}- {year}</V><L>Branch</L><V>Hyderabad</V></tr>
        <tr><L>Emp Code</L><V>{slip.employee_code || '—'}</V><L>Employee Name</L><V>{slip.employee_name || '—'}</V><L>Basic</L><V /></tr>
        <tr><L>Grade</L><V>{slip.grade || 'N/A'}</V><L>Department</L><V>{slip.department || 'N/A'}</V><L>Designation</L><V>{slip.position || slip.designation || 'N/A'}</V></tr>
        <tr><L>ESIC No</L><V /><L>PAN No</L><V>{slip.pan || 'N/A'}</V><L>UAN No</L><V>{slip.uan || 'N/A'}</V></tr>
        <tr><L>Joining Dt</L><V span={5}>{joined}</V></tr>
      </tbody></table>
      <table className="ps-info"><tbody>
        <tr><L>Days Paid</L><V>{f2(daysPaid)}</V><L>Days Present</L><V>{f2(slip.days_present)}</V><L>W.Off/Pd.Off</L><V>{f2(slip.weekly_offs)} / {f2(slip.paid_holidays)}</V><L>LWP/Absent</L><V>{f2(slip.lop_days)} / {f2(slip.absent_days)}</V></tr>
        <tr><L>SL</L><V>{f2(slip.sl_taken)}</V><L>CL</L><V>{f2(slip.cl_taken)}</V><L>PL</L><V>{f2(slip.pl_taken)}</V><L>CO + / CO -</L><V>{f2(slip.co_granted)} / {f2(slip.co_taken)}</V></tr>
        <tr><L>Bal. SL</L><V>{f2(slip.sl_balance)}</V><L>Bal. CL</L><V>{f2(slip.cl_balance)}</V><L>Bal. PL</L><V>{f2(slip.pl_balance)}</V><L>Bal. CO</L><V>{f2(slip.co_balance)}</V></tr>
      </tbody></table>
      <table className="ps-fin">
        <thead><tr><th>Earnings</th><th className="r">Amount</th><th>Deductions &amp; Recoveries</th><th className="r">Amount</th></tr></thead>
        <tbody>
          {earnings.map(([l, v], i) => (
            <tr key={l}><td>{l}</td><td className="r">{f2(v)}</td><td>{deductions[i]?.[0] ?? ''}</td><td className={`r${deductions[i]?.[0] === 'LOP DEDUCTION' ? ' neg' : ''}`}>{deductions[i] ? f2(deductions[i][1]) : ''}</td></tr>
          ))}
          <tr className="tot"><td>Amount Total :</td><td className="r">{f2(earn)}</td><td>Amount Total :</td><td className="r">{f2(ded)}</td></tr>
        </tbody>
      </table>
      <table className="ps-net"><tbody><tr><td className="ps-net__gap" /><td className="ps-net__val"><span>Net Pay :</span><b>{f2(net)}</b></td></tr></tbody></table>
      <div className="ps-words">Net Pay : {numberToWords(net)}</div>
      <div className="ps-foot">
        <div>Corporate Office: 202, Vision Arcade, Madhapur, Hyderabad, Telangana, 500081. Phone: 9553350314</div>
        <div>Email: hr@webanatomy.in, website : www.webanatomy.in</div>
      </div>
    </div>
  );
}

// Same rules as the on-screen view; the print window has no app styles, so they travel with it
export const PAYSLIP_CSS = `
.ps { color:#000; background:#fff; font-family:Inter,-apple-system,'Segoe UI',Arial,sans-serif; max-width:850px; margin:0 auto; -webkit-print-color-adjust:exact; print-color-adjust:exact; }
.ps table { width:100%; border-collapse:collapse; font-size:11px; }
.ps-band { display:flex; align-items:stretch; height:55px; margin-bottom:25px; }
.ps-bar { background:#FFFF00; } .ps-bar--l { width:20%; } .ps-bar--r { flex:1; }
.ps-logo { width:15%; min-width:120px; padding:0 10px; display:flex; align-items:center; justify-content:center; background:#fff; }
.ps-logo img { max-width:100%; max-height:38px; display:block; object-fit:contain; }
.ps-info { margin-bottom:25px; border-top:1.5px solid #ddd; }
.ps-info td { padding:8px 10px; border-bottom:1.5px solid #ddd; vertical-align:middle; }
.ps-l { font-weight:700; white-space:nowrap; } .ps-v { white-space:nowrap; }
.ps-fin { margin-bottom:15px; }
.ps-fin th { background:#f4f5f7; font-weight:700; padding:8px 12px; border:1px solid #ddd; text-align:left; }
.ps-fin td { padding:8px 12px; border:1px solid #ddd; color:#333; }
.ps-fin .r { text-align:right; } .ps-fin .neg { color:#d32f2f; font-weight:600; }
.ps-fin .tot td { font-weight:700; color:#000; border-top:1.5px solid #000; border-bottom:1.5px solid #000; }
.ps-net { font-size:13px; margin-bottom:15px; }
.ps-net td { padding:10px 12px; border:1px solid #ddd; }
.ps-net__gap { width:50%; }
.ps-net__val { font-weight:700; } .ps-net__val span { margin-right:12px; } .ps-net__val b { float:right; font-size:15px; }
.ps-words { border:1px solid #ddd; padding:8px 12px; font-size:11px; font-weight:700; }
.ps-foot { margin-top:60px; padding-top:10px; border-top:1px solid #ddd; text-align:center; font-size:10px; color:#555; line-height:1.6; }
@media print { @page { size:A4; margin:15mm; } body { margin:0; } .ps-foot { position:fixed; bottom:0; left:0; right:0; background:#fff; } }
`;

export function printPayslip(slip: any) {
  const el = document.getElementById('payslip-printable');
  const w = window.open('', '_blank', 'width=900,height=1000');
  if (!el || !w) { alert('Please allow pop-ups for loooped.in to download the payslip.'); return; }
  const title = `Payslip_${String(slip.employee_name || 'Employee').replace(/\s+/g, '_')}_${MONTHS[Number(slip.month) - 1]}_${slip.year}`;
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><style>${PAYSLIP_CSS} body{padding:24px}</style></head><body>${el.outerHTML}</body></html>`);
  w.document.close();
  // Print once the logo has loaded, so it is never missing from the PDF
  const img = w.document.querySelector('img');
  const go = () => { w.focus(); w.print(); };
  if (img && !img.complete) { img.onload = go; img.onerror = go; } else setTimeout(go, 200);
}
