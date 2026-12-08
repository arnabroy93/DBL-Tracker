import { CheckCircle2, AlertTriangle, XCircle, Clock } from 'lucide-react';

export function StatusLabel({ status }: { status: string }) {
  const s = status || 'Unknown';
  const isConfirmed = s === 'Matched – Confirmed' || s === 'COMPLETED' || s === 'RESOLVED' || s === 'VALID' || s === 'IMPORTED';
  const isPartial =
    s === 'Matched – Partial' ||
    s === 'Multiple Session Matches' ||
    s === 'IN_REVIEW' ||
    s === 'DUPLICATE' ||
    s === 'PROCESSING';
  const isPending = s === 'Requires Manual Verification' || s === 'OPEN' || s === 'PREVIEW' || s === 'IGNORED';

  if (isConfirmed) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 whitespace-nowrap">
        <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-emerald-600" />
        <span>{s}</span>
      </span>
    );
  }

  if (isPartial) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 whitespace-nowrap">
        <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-600" />
        <span>{s}</span>
      </span>
    );
  }

  if (isPending) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 whitespace-nowrap">
        <Clock className="w-3.5 h-3.5 shrink-0 text-slate-500" />
        <span>{s}</span>
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-red-700 whitespace-nowrap">
      <XCircle className="w-3.5 h-3.5 shrink-0 text-red-600" />
      <span>{s}</span>
    </span>
  );
}
