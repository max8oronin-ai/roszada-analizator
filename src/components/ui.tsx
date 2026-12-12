import type { ReactNode } from 'react';
import type { Score } from '../engine/uci';
import { formatScore, winPercent } from '../lib/score';

export function Card({ title, right, children, className = '' }: { title?: ReactNode; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`rounded-xl bg-[#262421] border border-white/5 shadow-lg ${className}`}>
      {title && (
        <header className="flex items-center justify-between gap-2 px-4 pt-3 pb-2 text-[13px] font-semibold uppercase tracking-wide text-zinc-400">
          <span>{title}</span>
          {right}
        </header>
      )}
      <div className="px-4 pb-4">{children}</div>
    </section>
  );
}

export function Btn({ children, onClick, active, disabled, title, className = '' }: { children: ReactNode; onClick?: () => void; active?: boolean; disabled?: boolean; title?: string; className?: string }) {
  return (
    <button
      title={title}
      disabled={disabled}
      onClick={onClick}
      className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium transition
        disabled:opacity-35 disabled:cursor-not-allowed
        ${active ? 'bg-[#81b64c] text-white shadow-[0_3px_0_#45753c]' : 'bg-[#3a3835] text-zinc-200 hover:bg-[#4a4744]'} ${className}`}
    >
      {children}
    </button>
  );
}

export function ScoreBadge({ score, className = '' }: { score?: Score | null; className?: string }) {
  if (!score) return <span className={`font-mono text-xs text-zinc-500 ${className}`}>…</span>;
  const w = winPercent(score) >= 50;
  return (
    <span className={`inline-block min-w-[52px] rounded px-1.5 py-0.5 text-center font-mono text-xs font-bold ${w ? 'bg-zinc-100 text-zinc-900' : 'bg-zinc-900 text-zinc-100 ring-1 ring-white/10'} ${className}`}>
      {formatScore(score)}
    </span>
  );
}

export function EvalBar({ score, flipped }: { score?: Score | null; flipped: boolean }) {
  const white = score ? winPercent(score) : 50;
  const label = score ? formatScore(score) : '';
  return (
    <div className="relative w-5 sm:w-7 shrink-0 overflow-hidden rounded-md bg-[#403d39] ring-1 ring-black/40" title="Pasek oceny (szansa wygranej białych)">
      <div className={`absolute inset-0 flex ${flipped ? 'flex-col' : 'flex-col-reverse'}`}>
        <div className="bg-zinc-100 transition-[height] duration-500 ease-out" style={{ height: `${white}%` }} />
      </div>
      <span className={`absolute left-0 right-0 text-center text-[9px] sm:text-[10px] font-bold ${white >= 50 !== flipped ? 'bottom-1 text-zinc-800' : 'top-1 text-zinc-200'}`}>
        {label.replace('+', '')}
      </span>
    </div>
  );
}

export function Chip({ children, color = '#3a3835', text = '#e4e4e7' }: { children: ReactNode; color?: string; text?: string }) {
  return <span className="inline-flex items-center rounded-md px-2 py-0.5 text-xs font-semibold" style={{ background: color, color: text }}>{children}</span>;
}
