import { useState } from 'react';
import { api } from '../../api/client';
import { money, moneyAdd, moneySub } from '../../services/money';
import { todayLocal } from '../../utils/date';

export type ProfitSection = {
  revenue: string;
  cost: string;
  profit: string;
  line_count: number;
};

export type ProfitSeparationReport = {
  date_from: string;
  date_to: string;
  accessories: ProfitSection;
  phones: ProfitSection;
  repair: {
    revenue: string;
    parts_cost: string;
    consumables_cost: string;
    profit: string;
    repair_count: number;
  };
  consumables: {
    cost: string;
    attach_count: number;
  };
  damage_loss: {
    cost: string;
    record_count: number;
  };
  total: {
    revenue: string;
    cost: string;
    profit: string;
  };
};

type Props = {
  isAdmin: boolean;
  onError: (message: string) => void;
};

function hasAnyData(report: ProfitSeparationReport): boolean {
  return [
    report.total.revenue,
    report.total.cost,
    report.total.profit,
    report.accessories.revenue,
    report.accessories.cost,
    report.phones.revenue,
    report.phones.cost,
    report.repair.revenue,
    report.repair.parts_cost,
    report.repair.consumables_cost,
    report.damage_loss.cost,
  ].some((value) => Number(value || 0) !== 0);
}

export function ProfitSeparationPanel({ isAdmin, onError }: Props) {
  const today = todayLocal();
  const [start, setStart] = useState(() => today.slice(0, 7) + '-01');
  const [end, setEnd] = useState(() => today);
  const [report, setReport] = useState<ProfitSeparationReport | null>(null);
  const [loading, setLoading] = useState(false);

  if (!isAdmin) return null;

  async function runReport() {
    if (!start || !end) {
      onError('Choose both dates');
      return;
    }
    if (end < start) {
      onError('End date must be on or after the start date');
      return;
    }
    try {
      setLoading(true);
      const result = await api<ProfitSeparationReport>('/reports/profit-separation', {
        method: 'POST',
        body: JSON.stringify({ date_from: start, date_to: end }),
      });
      setReport(result);
    } catch (error) {
      onError((error as Error).message);
    } finally {
      setLoading(false);
    }
  }

  const repairCost = report
    ? moneyAdd(report.repair.parts_cost, report.repair.consumables_cost)
    : '0.00';
  const totalRevenue = report
    ? moneyAdd(report.accessories.revenue, report.phones.revenue, report.repair.revenue)
    : '0.00';
  const totalCost = report
    ? moneyAdd(
        report.accessories.cost,
        report.phones.cost,
        report.repair.parts_cost,
        report.repair.consumables_cost,
        report.damage_loss.cost,
      )
    : '0.00';
  const totalProfit = report
    ? moneySub(
        moneyAdd(report.accessories.profit, report.phones.profit, report.repair.profit),
        report.damage_loss.cost,
      )
    : '0.00';

  return (
    <section
      className="glass panel profit-separation-panel"
      aria-labelledby="profit-separation-title"
      data-testid="profit-separation-panel"
    >
      <div className="section-head">
        <div>
          <span className="eyebrow">ADMIN REPORT</span>
          <h2 id="profit-separation-title">Profit Separation</h2>
          <p className="muted">
            Profit by business line: Accessories, Phones, Repair, Consumables and Damage/Loss.
          </p>
        </div>
        <div className="button-row">
          <button type="button" className="btn-primary" disabled={loading} onClick={() => void runReport()}>
            {loading ? 'Running…' : 'Run Report'}
          </button>
        </div>
      </div>

      <div className="date-row">
        <label htmlFor="profit-separation-start">Start date</label>
        <input
          id="profit-separation-start"
          type="date"
          value={start}
          max={end || undefined}
          onChange={(event) => setStart(event.target.value)}
        />
        <span className="date-sep">to</span>
        <label htmlFor="profit-separation-end">End date</label>
        <input
          id="profit-separation-end"
          type="date"
          value={end}
          min={start || undefined}
          onChange={(event) => setEnd(event.target.value)}
        />
      </div>

      {report && (
        <>
          <div className="glass panel profit-separation-total">
            <span className="eyebrow">TOTAL BUSINESS PROFIT</span>
            <h3>Total Business Profit: Rs. {money(totalProfit)}</h3>
          </div>

          {!hasAnyData(report) ? (
            <div className="empty-state profit-separation-empty">
              <b>No data for selected range</b>
              <span>Change the date range and run the report again.</span>
            </div>
          ) : (
            <>
              <div className="report-table-wrap">
                <table className="report-table profit-separation-table">
                  <thead>
                    <tr>
                      <th>Section</th>
                      <th>Revenue</th>
                      <th>Cost</th>
                      <th>Profit</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td>Accessories</td>
                      <td>Rs. {money(report.accessories.revenue)}</td>
                      <td>Rs. {money(report.accessories.cost)}</td>
                      <td>Rs. {money(report.accessories.profit)}</td>
                    </tr>
                    <tr>
                      <td>Phones</td>
                      <td>Rs. {money(report.phones.revenue)}</td>
                      <td>Rs. {money(report.phones.cost)}</td>
                      <td>Rs. {money(report.phones.profit)}</td>
                    </tr>
                    <tr>
                      <td>Repair</td>
                      <td>Rs. {money(report.repair.revenue)}</td>
                      <td>Rs. {money(repairCost)}</td>
                      <td>Rs. {money(report.repair.profit)}</td>
                    </tr>
                    <tr>
                      <td>Consumables (of which)</td>
                      <td>—</td>
                      <td>Rs. {money(report.consumables.cost)}</td>
                      <td>—</td>
                    </tr>
                    <tr>
                      <td>Damage / Loss</td>
                      <td>—</td>
                      <td>Rs. {money(report.damage_loss.cost)}</td>
                      <td>—</td>
                    </tr>
                    <tr className="profit-separation-total-row">
                      <td><b>TOTAL</b></td>
                      <td><b>Rs. {money(totalRevenue)}</b></td>
                      <td><b>Rs. {money(totalCost)}</b></td>
                      <td><b>Rs. {money(totalProfit)}</b></td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <p className="muted profit-separation-hint">
                Consumables: Rs. {money(report.consumables.cost)} (attached {report.consumables.attach_count} times) · Damage/Loss: Rs. {money(report.damage_loss.cost)} ({report.damage_loss.record_count} records)
              </p>
            </>
          )}
        </>
      )}
    </section>
  );
}

export default ProfitSeparationPanel;
