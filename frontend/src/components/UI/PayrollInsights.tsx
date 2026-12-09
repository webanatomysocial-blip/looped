// Payroll at a glance for admins, from the payslips the Payroll page already loads.
import { IndianRupee, TrendingUp, MinusCircle, Users } from 'lucide-react';
import { Kpis, StackedColumns, Donut, RankBars } from './HrCharts';

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const inr = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;
const lakh = (n: number) => (n >= 100000 ? `₹${(n / 100000).toFixed(1)}L` : inr(n));

export default function PayrollInsights({ slips }: { slips: any[] }) {
  if (!slips.length) return null;
  const months = new Map<number, { label: string; net: number; ded: number; gross: number; n: number; rows: any[] }>();
  for (const s of slips) {
    const k = s.year * 12 + s.month;
    const m = months.get(k) ?? { label: `${MON[s.month - 1]} ${String(s.year).slice(2)}`, net: 0, ded: 0, gross: 0, n: 0, rows: [] };
    m.net += Number(s.net_salary) || 0; m.ded += Number(s.total_deductions) || 0; m.gross += Number(s.monthly_gross) || 0; m.n++; m.rows.push(s);
    months.set(k, m);
  }
  const ordered = [...months].sort((a, b) => a[0] - b[0]).slice(-12).map(([, m]) => m);
  const last = ordered[ordered.length - 1], prev = ordered[ordered.length - 2];
  const change = prev?.net ? Math.round(((last.net - prev.net) / prev.net) * 100) : null;

  return (
    <section style={{ marginTop: 20 }}>
      <Kpis items={[
        { label: `Net payroll · ${last.label}`, value: lakh(last.net), hint: change == null ? `${last.n} payslips` : `${change >= 0 ? '▲' : '▼'} ${Math.abs(change)}% vs ${prev.label}`, color: 'var(--green)', icon: <IndianRupee size={22} /> },
        { label: 'Gross', value: lakh(last.gross), hint: `${last.n} employees`, color: 'var(--blue)', icon: <TrendingUp size={22} /> },
        { label: 'Deductions', value: lakh(last.ded), hint: last.gross ? `${Math.round((last.ded / last.gross) * 100)}% of gross` : undefined, color: 'var(--red)', icon: <MinusCircle size={22} /> },
        { label: 'Average net pay', value: inr(last.n ? last.net / last.n : 0), hint: 'per employee', color: 'var(--purple)', icon: <Users size={22} /> },
      ]} />
      <div className="hrc-grid">
        <div className="card hrc-panel" style={{ gridColumn: '1 / -1' }}>
          <h4>Monthly payroll (last {ordered.length} months)</h4>
          <StackedColumns format={lakh} data={ordered.map((m) => ({ label: m.label, values: { net: m.net, ded: m.ded } }))}
            series={[{ key: 'net', label: 'Net pay', color: 'var(--green)' }, { key: 'ded', label: 'Deductions', color: 'var(--red)' }]} />
        </div>
        <div className="card hrc-panel">
          <h4>{last.label}: where the gross goes</h4>
          <Donut center={lakh(last.gross)} sub="gross" parts={[
            { label: 'Net pay', value: Math.round(last.net), color: 'var(--green)' },
            { label: 'Deductions', value: Math.round(last.ded), color: 'var(--red)' },
          ]} />
        </div>
        <div className="card hrc-panel">
          <h4>{last.label}: highest deductions</h4>
          <RankBars format={inr} color="var(--red)" empty="No deductions this month"
            rows={last.rows.map((s) => ({ label: s.employee_name || s.name, value: Number(s.total_deductions) || 0 })).filter((r) => r.value > 0).sort((a, b) => b.value - a.value).slice(0, 6)} />
        </div>
      </div>
    </section>
  );
}
