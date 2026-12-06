import { useState, useMemo } from 'react';
import { formatRupiah, formatShortDateLabel } from '../utils/format';

export interface DailySalesPoint {
  dateKey: string;
  label?: string;
  omzet: number;
  laba: number;
  count: number;
}

interface SalesChartProps {
  data: DailySalesPoint[];
  granularity?: 'hour' | 'day';
  loading?: boolean;
}

export function SalesChart({ data, granularity = 'day', loading }: SalesChartProps) {
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);

  const chartGeometry = useMemo(() => {
    const width = 760;
    const height = 260;
    const padLeft = 72;
    const padRight = 24;
    const padTop = 20;
    const padBottom = 38;
    const plotW = width - padLeft - padRight;
    const plotH = height - padTop - padBottom;

    const maxVal = Math.max(
      10000,
      ...data.map((d) => Math.max(d.omzet, d.laba, 0))
    );
    const magnitude = Math.pow(10, Math.floor(Math.log10(maxVal)));
    const niceMax = Math.ceil(maxVal / (magnitude / 2)) * (magnitude / 2);

    const yTicks = [0, 0.25, 0.5, 0.75, 1].map((ratio) => ({
      value: Math.round(niceMax * ratio),
      y: padTop + plotH - ratio * plotH,
    }));

    const points = data.map((d, idx) => {
      const x =
        data.length === 1
          ? padLeft + plotW / 2
          : padLeft + (idx / (data.length - 1)) * plotW;
      const yOmzet = padTop + plotH - (Math.max(0, d.omzet) / niceMax) * plotH;
      const yLaba = padTop + plotH - (Math.max(0, d.laba) / niceMax) * plotH;
      return {
        ...d,
        displayLabel: d.label ?? formatShortDateLabel(d.dateKey),
        x,
        yOmzet,
        yLaba,
      };
    });

    const buildLinePath = (pts: { x: number; y: number }[]) => {
      if (pts.length === 0) return '';
      if (pts.length === 1) return `M ${pts[0].x} ${pts[0].y}`;
      return pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
    };

    const omzetPath = buildLinePath(points.map((p) => ({ x: p.x, y: p.yOmzet })));
    const labaPath = buildLinePath(points.map((p) => ({ x: p.x, y: p.yLaba })));

    const omzetAreaPath =
      points.length > 1
        ? `${omzetPath} L ${points[points.length - 1].x.toFixed(1)} ${padTop + plotH} L ${points[0].x.toFixed(1)} ${padTop + plotH} Z`
        : '';

    return {
      width,
      height,
      padLeft,
      padRight,
      padTop,
      padBottom,
      plotW,
      plotH,
      yTicks,
      points,
      omzetPath,
      labaPath,
      omzetAreaPath,
    };
  }, [data]);

  const formatCompactRp = (val: number) => {
    if (val >= 1_000_000) return `${(val / 1_000_000).toFixed(1).replace(/\.0$/, '')}jt`;
    if (val >= 1_000) return `${Math.round(val / 1_000)}rb`;
    return `${val}`;
  };

  if (loading) {
    return (
      <div className="h-[270px] w-full flex flex-col justify-between py-4 animate-pulse">
        <div className="h-4 w-48 bg-[#E4EDF5] rounded" />
        <div className="h-44 w-full bg-[#EDF4FA] rounded-xl" />
        <div className="h-3 w-full bg-[#E4EDF5] rounded" />
      </div>
    );
  }

  if (data.length === 0) {
    return (
      <div className="h-[260px] flex flex-col items-center justify-center text-center px-4">
        <p className="text-sm font-medium text-[#0F172A]">
          Belum ada data penjualan pada rentang waktu ini
        </p>
        <p className="text-xs text-[#64748B] mt-1">
          Grafik tren omzet dan laba kotor {granularity === 'hour' ? 'per jam' : 'per tanggal'} akan muncul otomatis setelah transaksi masuk.
        </p>
      </div>
    );
  }

  const activePoint = hoveredIndex !== null ? chartGeometry.points[hoveredIndex] : null;
  const maxXLabels = granularity === 'hour' ? 8 : 7;
  const labelInterval = Math.max(1, Math.ceil(chartGeometry.points.length / maxXLabels));

  return (
    <div className="w-full relative select-none">
      {/* Legend */}
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div className="flex items-center gap-5 text-xs font-medium text-[#0F172A]">
          <span className="inline-flex items-center gap-2">
            <span className="w-3 h-1 rounded-full bg-[#00A2E8]" />
            {granularity === 'hour' ? 'Omzet Per Jam' : 'Omzet Harian'}
          </span>
          <span className="inline-flex items-center gap-2">
            <span className="w-3 h-1 rounded-full bg-[#0F172A]" />
            Laba Kotor
          </span>
        </div>

        {activePoint ? (
          <div className="flex flex-wrap items-center gap-2.5 text-xs text-[#0F172A] font-mono tabular-nums bg-[#F4F8FB] border border-[#DCE7F0] px-3 py-1 rounded-lg">
            <span className="font-semibold text-[#0077AD]">
              {granularity === 'hour' ? `Jam ${activePoint.displayLabel}` : activePoint.displayLabel}
            </span>
            <span className="text-[#94A3B8]">·</span>
            <span>Omzet {formatRupiah(activePoint.omzet)}</span>
            <span className="text-[#94A3B8]">·</span>
            <span className="text-emerald-700 font-semibold">
              Laba Kotor {formatRupiah(activePoint.laba)}
            </span>
            <span className="text-[#94A3B8]">·</span>
            <span>{activePoint.count} trx</span>
          </div>
        ) : (
          <span className="text-xs text-[#64748B]">
            Arahkan kursor ke titik grafik untuk rincian {granularity === 'hour' ? 'per jam' : 'harian'}
          </span>
        )}
      </div>

      <div className="w-full overflow-x-auto">
        <svg
          viewBox={`0 0 ${chartGeometry.width} ${chartGeometry.height}`}
          className="w-full h-auto min-w-[540px] max-h-[280px]"
          role="img"
          aria-label={`Grafik tren omzet dan laba kotor ${granularity === 'hour' ? 'per jam' : 'per tanggal'}`}
        >
          <defs>
            <linearGradient id="omzetAreaGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#00A2E8" stopOpacity="0.18" />
              <stop offset="100%" stopColor="#00A2E8" stopOpacity="0.0" />
            </linearGradient>
          </defs>

          {/* Horizontal Grid Lines & Y-Axis Labels */}
          {chartGeometry.yTicks.map((tick) => (
            <g key={tick.value}>
              <line
                x1={chartGeometry.padLeft}
                y1={tick.y}
                x2={chartGeometry.width - chartGeometry.padRight}
                y2={tick.y}
                stroke="#E6EEF5"
                strokeDasharray={tick.value === 0 ? undefined : '4 4'}
                strokeWidth="1"
              />
              <text
                x={chartGeometry.padLeft - 10}
                y={tick.y + 4}
                textAnchor="end"
                className="fill-[#64748B] text-[11px]"
                style={{ fontFamily: 'var(--font-mono)' }}
              >
                {formatCompactRp(tick.value)}
              </text>
            </g>
          ))}

          {/* Area under Omzet */}
          {chartGeometry.omzetAreaPath && (
            <path d={chartGeometry.omzetAreaPath} fill="url(#omzetAreaGrad)" />
          )}

          {/* Omzet Line */}
          {chartGeometry.points.length > 1 && (
            <path
              d={chartGeometry.omzetPath}
              fill="none"
              stroke="#00A2E8"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}

          {/* Laba Kotor Line */}
          {chartGeometry.points.length > 1 && (
            <path
              d={chartGeometry.labaPath}
              fill="none"
              stroke="#0F172A"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}

          {/* Active Hover Vertical Guide */}
          {activePoint && (
            <line
              x1={activePoint.x}
              y1={chartGeometry.padTop}
              x2={activePoint.x}
              y2={chartGeometry.padTop + chartGeometry.plotH}
              stroke="#00A2E8"
              strokeWidth="1"
              strokeDasharray="3 3"
            />
          )}

          {/* Data Points & X-Axis Labels */}
          {chartGeometry.points.map((pt, idx) => {
            const isHovered = hoveredIndex === idx;
            const showXLabel =
              idx === 0 ||
              idx === chartGeometry.points.length - 1 ||
              idx % labelInterval === 0;

            return (
              <g key={pt.dateKey}>
                {showXLabel && (
                  <text
                    x={pt.x}
                    y={chartGeometry.height - 10}
                    textAnchor="middle"
                    className="fill-[#64748B] text-[11px]"
                    style={{ fontFamily: 'var(--font-sans)' }}
                  >
                    {pt.displayLabel}
                  </text>
                )}

                {/* Points */}
                <circle
                  cx={pt.x}
                  cy={pt.yOmzet}
                  r={isHovered || chartGeometry.points.length === 1 ? 5 : 3}
                  fill="#00A2E8"
                  stroke="#FFFFFF"
                  strokeWidth="2"
                />
                <circle
                  cx={pt.x}
                  cy={pt.yLaba}
                  r={isHovered || chartGeometry.points.length === 1 ? 5 : 3}
                  fill="#0F172A"
                  stroke="#FFFFFF"
                  strokeWidth="2"
                />

                {/* Invisible wide hit zone for smooth hover */}
                <rect
                  x={pt.x - Math.max(14, chartGeometry.plotW / Math.max(2, chartGeometry.points.length * 2))}
                  y={chartGeometry.padTop}
                  width={Math.max(28, chartGeometry.plotW / Math.max(1, chartGeometry.points.length))}
                  height={chartGeometry.plotH}
                  fill="transparent"
                  className="cursor-pointer"
                  onMouseEnter={() => setHoveredIndex(idx)}
                  onMouseLeave={() => setHoveredIndex(null)}
                />
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}
