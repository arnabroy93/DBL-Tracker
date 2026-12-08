import { useEffect, useState } from 'react';
import { Download, FileSpreadsheet } from 'lucide-react';
import { GlobalFilters } from '../types/index.ts';
import { apiFetch, buildFilterQuery, downloadAuthenticatedFile } from '../lib/api.ts';

interface MatrixData {
  aeMembers: Array<{ email: string; name: string; total: number }>;
  trainers: Array<{ email: string; name: string; total: number }>;
  cells: Record<string, Record<string, number>>;
  grandTotal: number;
}

const REPORT_CATALOG = [
  { id: 'ae-member', title: '1. AE Member-wise DBL Observation Report', desc: 'Aggregated observation volume, unique trainers, batches, and match counts per AE Member.' },
  { id: 'trainer', title: '2. Trainer-wise DBL Observation Report', desc: 'Scheduled classes, observations received, unique AE observers, and average DBL rubric scores.' },
  { id: 'observation-matrix', title: '3. AE Member vs Trainer Matrix', desc: 'Cross-tabulated observation counts with row totals, column totals, and grand total.' },
  { id: 'centre', title: '4. Centre-wise DBL Observation Report', desc: 'Centre-level trainer coverage, scheduled classes, and observation coverage percentage.' },
  { id: 'state', title: '5. State-wise DBL Observation Report', desc: 'PAN-India state summary of AE activity, trainers observed, and class coverage.' },
  { id: 'monthly', title: '6. Month-wise DBL Observation Report', desc: 'Month-by-month observation volumes, match rates, and average DBL achievement %.' },
  { id: 'session-vs-observation', title: '7. Scheduled Class vs DBL Observation Report', desc: 'Session-level reconciliation showing observed vs unobserved scheduled slots.' },
  { id: 'unmatched', title: '8. Unmatched Observation Report', desc: 'All observations with missing AE, missing trainer, batch mismatch, date mismatch, or missing session.' },
  { id: 'duplicates', title: '9. Duplicate Record Report', desc: 'Detected duplicate rows skipped during Excel imports with fingerprints and source file details.' },
  { id: 'raw-detailed', title: '10. DBL Observation Detailed Raw Report', desc: 'Full normalized observation dataset with rubric percentage breakdowns and matching statuses.' },
  { id: 'pilot-control-batches', title: '11. Pilot & Control Batches AE Tagging Report', desc: 'Pilot and Control batches mapped to Observing AE (AE Name) with scheduled classes, observations, and scores.' },
];

export function ReportsPage({ filters }: { filters: GlobalFilters }) {
  const [matrix, setMatrix] = useState<MatrixData | null>(null);
  const [loadingMatrix, setLoadingMatrix] = useState(true);
  const [downloadingKey, setDownloadingKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setLoadingMatrix(true);
    apiFetch<MatrixData>(`/api/analytics/observation-matrix${buildFilterQuery(filters)}`)
      .then(setMatrix)
      .finally(() => setLoadingMatrix(false));
  }, [filters]);

  const triggerDownload = async (reportId: string, format: 'xlsx' | 'csv') => {
    setError(null);
    setDownloadingKey(`${reportId}_${format}`);
    try {
      const qs = buildFilterQuery(filters, { format });
      await downloadAuthenticatedFile(`/api/reports/${reportId}${qs}`, `dbl_${reportId}.${format}`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Download failed.');
    } finally {
      setDownloadingKey(null);
    }
  };

  return (
    <div className="space-y-6">
      {error && (
        <div className="bg-red-50 border border-red-200 rounded-xl p-3 text-xs text-red-700">{error}</div>
      )}

      {/* AE MEMBER × TRAINER OBSERVATION MATRIX */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-slate-900">AE Member × Trainer Observation Matrix</h2>
            <p className="text-xs text-slate-500">
              Rows: AE Members · Columns: Trainers · Values: Observation counts with row, column, and grand totals
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => triggerDownload('observation-matrix', 'xlsx')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-teal-700 hover:bg-teal-800 text-white text-xs font-semibold rounded-lg cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export Matrix (.xlsx)</span>
            </button>
            <button
              type="button"
              onClick={() => triggerDownload('observation-matrix', 'csv')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-semibold rounded-lg cursor-pointer"
            >
              <span>CSV</span>
            </button>
          </div>
        </div>

        <div className="overflow-x-auto max-h-[420px]">
          {loadingMatrix ? (
            <div className="py-10 text-center text-xs text-slate-500">Building observation matrix...</div>
          ) : !matrix || matrix.aeMembers.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-500">No observation data available for the matrix.</div>
          ) : (
            <table className="w-full text-xs text-left border-collapse">
              <thead className="bg-slate-50 border-b border-slate-200 sticky top-0 z-10">
                <tr>
                  <th className="px-3 py-2.5 font-semibold text-slate-800 sticky left-0 bg-slate-50 border-r border-slate-200 min-w-[200px]">
                    AE Member
                  </th>
                  {matrix.trainers.map((tr) => (
                    <th key={tr.email} className="px-3 py-2.5 font-semibold text-slate-700 whitespace-nowrap text-center border-r border-slate-100">
                      <div>{tr.name}</div>
                      <div className="text-[10px] font-normal text-slate-500">{tr.email}</div>
                    </th>
                  ))}
                  <th className="px-3 py-2.5 font-bold text-teal-900 text-right bg-teal-50/70">Row Total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {matrix.aeMembers.map((ae) => (
                  <tr key={ae.email} className="hover:bg-slate-50">
                    <td className="px-3 py-2 font-medium text-slate-900 sticky left-0 bg-white border-r border-slate-200">
                      <div>{ae.name || ae.email}</div>
                      {ae.name && ae.name !== ae.email && (
                        <div className="text-[10px] font-normal text-slate-500">{ae.email}</div>
                      )}
                    </td>
                    {matrix.trainers.map((tr) => {
                      const val = matrix.cells[ae.email]?.[tr.email] || 0;
                      return (
                        <td
                          key={tr.email}
                          className={`px-3 py-2 text-center font-mono tabular-nums border-r border-slate-100 ${
                            val > 0 ? 'font-bold text-teal-800 bg-teal-50/30' : 'text-slate-300'
                          }`}
                        >
                          {val}
                        </td>
                      );
                    })}
                    <td className="px-3 py-2 text-right font-mono font-bold tabular-nums text-teal-900 bg-teal-50/50">
                      {ae.total}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="bg-slate-100 border-t-2 border-slate-300 font-bold">
                <tr>
                  <td className="px-3 py-2.5 text-slate-900 sticky left-0 bg-slate-100 border-r border-slate-200">
                    Column Total
                  </td>
                  {matrix.trainers.map((tr) => (
                    <td key={tr.email} className="px-3 py-2.5 text-center font-mono tabular-nums text-slate-900">
                      {tr.total}
                    </td>
                  ))}
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums text-teal-900 bg-teal-100">
                    {matrix.grandTotal}
                  </td>
                </tr>
              </tfoot>
            </table>
          )}
        </div>
      </section>

      {/* All 11 Downloadable Reports */}
      <section className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {REPORT_CATALOG.map((rep) => (
          <div key={rep.id} className="bg-white border border-slate-200 rounded-xl p-4 flex items-center justify-between gap-4">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <FileSpreadsheet className="w-4 h-4 text-teal-700 shrink-0" />
                <h3 className="text-xs font-bold text-slate-900 truncate">{rep.title}</h3>
              </div>
              <p className="text-[11px] text-slate-500 mt-1">{rep.desc}</p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={downloadingKey === `${rep.id}_xlsx`}
                onClick={() => triggerDownload(rep.id, 'xlsx')}
                className="px-3 py-1.5 bg-teal-700 hover:bg-teal-800 text-white text-xs font-semibold rounded-lg cursor-pointer"
              >
                {downloadingKey === `${rep.id}_xlsx` ? '...' : 'Excel'}
              </button>
              <button
                type="button"
                disabled={downloadingKey === `${rep.id}_csv`}
                onClick={() => triggerDownload(rep.id, 'csv')}
                className="px-3 py-1.5 bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-semibold rounded-lg cursor-pointer"
              >
                {downloadingKey === `${rep.id}_csv` ? '...' : 'CSV'}
              </button>
            </div>
          </div>
        ))}
      </section>
    </div>
  );
}
