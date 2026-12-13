import { BarChart3 } from 'lucide-react';
import { useState } from 'react';
import type { AnalysisChartProjection } from '../../shared/types/analysis.ts';

const CHART_PALETTE = [
  'var(--m2-chart-1, #1d4ed8)',
  'var(--m2-chart-2, #0284c7)',
  'var(--m2-chart-3, #0f766e)',
  'var(--m2-chart-4, #7c3aed)',
  'var(--m2-chart-5, #d97706)',
  'var(--m2-chart-6, #dc2626)',
  '#4f46e5',
  '#059669',
  '#9333ea',
  '#e11d48',
];

function formatCompactNumber(val: number): string {
  if (!Number.isFinite(val)) return '0';
  if (Math.abs(val) >= 1_000_000) {
    return `${(val / 1_000_000).toFixed(1)}M`;
  }
  if (Math.abs(val) >= 10_000) {
    return `${(val / 1_000).toFixed(1)}K`;
  }
  return Number.isInteger(val)
    ? val.toLocaleString()
    : val.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

function truncateLabel(label: string, maxLen = 16): string {
  if (label.length <= maxLen) return label;
  return `${label.slice(0, maxLen - 1)}…`;
}

function describeArcPath(
  cx: number,
  cy: number,
  outerRadius: number,
  innerRadius: number,
  startAngle: number,
  endAngle: number,
): string {
  const startOuterX = cx + outerRadius * Math.cos(startAngle);
  const startOuterY = cy + outerRadius * Math.sin(startAngle);
  const endOuterX = cx + outerRadius * Math.cos(endAngle);
  const endOuterY = cy + outerRadius * Math.sin(endAngle);
  const largeArc = endAngle - startAngle > Math.PI ? 1 : 0;

  if (innerRadius <= 0) {
    return [
      `M ${cx} ${cy}`,
      `L ${startOuterX} ${startOuterY}`,
      `A ${outerRadius} ${outerRadius} 0 ${largeArc} 1 ${endOuterX} ${endOuterY}`,
      'Z',
    ].join(' ');
  }

  const startInnerX = cx + innerRadius * Math.cos(endAngle);
  const startInnerY = cy + innerRadius * Math.sin(endAngle);
  const endInnerX = cx + innerRadius * Math.cos(startAngle);
  const endInnerY = cy + innerRadius * Math.sin(startAngle);

  return [
    `M ${startOuterX} ${startOuterY}`,
    `A ${outerRadius} ${outerRadius} 0 ${largeArc} 1 ${endOuterX} ${endOuterY}`,
    `L ${startInnerX} ${startInnerY}`,
    `A ${innerRadius} ${innerRadius} 0 ${largeArc} 0 ${endInnerX} ${endInnerY}`,
    'Z',
  ].join(' ');
}

interface TooltipState {
  x: number;
  y: number;
  label: string;
  seriesName: string;
  value: number;
}

export function AnalysisChartCanvas({
  projection,
  showLegend,
  showDataLabels,
}: {
  projection: AnalysisChartProjection;
  showLegend: boolean;
  showDataLabels: boolean;
}) {
  const [tooltip, setTooltip] = useState<TooltipState | null>(null);

  const { chartType, title, categories, series, timeSeriesComparison } =
    projection;

  if (categories.length === 0 || series.length === 0) {
    return (
      <div className="border border-slate-200 rounded-xl bg-slate-50/70 p-8 text-center">
        <BarChart3
          className="w-8 h-8 text-slate-400 mx-auto mb-2"
          aria-hidden="true"
        />
        <p className="text-sm font-medium text-slate-700">
          No chart data to display
        </p>
        <p className="mt-1 text-xs text-slate-500">
          Select at least one row or column dimension and run the analysis to render this chart.
        </p>
      </div>
    );
  }

  const isPieOrDoughnut = chartType === 'pie' || chartType === 'doughnut';
  const primarySeries = series[0];

  const renderCartesianSvg = () => {
    const width = 760;
    const height = chartType === 'horizontal_bar' ? Math.max(320, categories.length * 32 + 70) : 340;
    const padLeft = chartType === 'horizontal_bar' ? 148 : 64;
    const padRight = 24;
    const padTop = 24;
    const padBottom = chartType === 'horizontal_bar' ? 42 : 68;
    const plotW = Math.max(120, width - padLeft - padRight);
    const plotH = Math.max(120, height - padTop - padBottom);

    let maxVal = 0;
    if (chartType === 'stacked_bar') {
      for (let i = 0; i < categories.length; i += 1) {
        const stackSum = series.reduce(
          (sum, s) => sum + Math.max(0, s.data[i] ?? 0),
          0,
        );
        if (stackSum > maxVal) maxVal = stackSum;
      }
    } else {
      for (const s of series) {
        for (const v of s.data) {
          if (v > maxVal) maxVal = v;
        }
      }
    }
    if (maxVal <= 0) maxVal = 1;

    const tickCount = 4;
    const ticks = Array.from({ length: tickCount + 1 }, (_, i) =>
      (maxVal * i) / tickCount,
    );

    if (chartType === 'horizontal_bar') {
      const bandH = plotH / Math.max(1, categories.length);
      const barGroupH = Math.max(10, bandH * 0.72);
      const subBarH = Math.max(6, barGroupH / Math.max(1, series.length));

      return (
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="w-full h-auto block select-none"
          role="img"
          aria-label={title}
        >
          {ticks.map((t, idx) => {
            const x = padLeft + (t / maxVal) * plotW;
            return (
              <g key={idx}>
                <line
                  x1={x}
                  y1={padTop}
                  x2={x}
                  y2={padTop + plotH}
                  stroke="var(--m2-chart-grid, #e2e8f0)"
                  strokeDasharray="3 3"
                />
                <text
                  x={x}
                  y={padTop + plotH + 18}
                  textAnchor="middle"
                  fill="var(--m2-chart-text, #64748b)"
                  className="text-[10px] font-mono"
                >
                  {formatCompactNumber(t)}
                </text>
              </g>
            );
          })}
          {categories.map((cat, catIdx) => {
            const groupY = padTop + catIdx * bandH + (bandH - barGroupH) / 2;
            return (
              <g key={cat}>
                <text
                  x={padLeft - 8}
                  y={groupY + barGroupH / 2 + 4}
                  textAnchor="end"
                  fill="var(--m2-text-secondary, #334155)"
                  className="text-[11px]"
                >
                  {truncateLabel(cat, 20)}
                </text>
                {series.map((s, sIdx) => {
                  const val = Math.max(0, s.data[catIdx] ?? 0);
                  const w = (val / maxVal) * plotW;
                  const y = groupY + sIdx * subBarH;
                  const color = CHART_PALETTE[sIdx % CHART_PALETTE.length];
                  return (
                    <g key={s.id}>
                      <rect
                        x={padLeft}
                        y={y}
                        width={Math.max(2, w)}
                        height={Math.max(4, subBarH - 2)}
                        rx={3}
                        fill={color}
                        className="cursor-pointer transition-opacity hover:opacity-85"
                        onMouseEnter={() =>
                          setTooltip({
                            x: padLeft + w,
                            y,
                            label: cat,
                            seriesName: s.name,
                            value: s.data[catIdx] ?? 0,
                          })
                        }
                        onMouseLeave={() => setTooltip(null)}
                      />
                      {showDataLabels && w > 24 ? (
                        <text
                          x={padLeft + w + 5}
                          y={y + subBarH / 2 + 3}
                          fill="var(--m2-text-secondary, #334155)"
                          className="text-[10px] font-mono"
                        >
                          {formatCompactNumber(s.data[catIdx] ?? 0)}
                        </text>
                      ) : null}
                    </g>
                  );
                })}
              </g>
            );
          })}
        </svg>
      );
    }

    const bandW = plotW / Math.max(1, categories.length);

    return (
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-auto block select-none"
        role="img"
        aria-label={title}
      >
        {/* Horizontal Y gridlines */}
        {ticks.map((t, idx) => {
          const y = padTop + plotH - (t / maxVal) * plotH;
          return (
            <g key={idx}>
              <line
                x1={padLeft}
                y1={y}
                x2={padLeft + plotW}
                y2={y}
                stroke="var(--m2-chart-grid, #e2e8f0)"
                strokeDasharray="3 3"
              />
              <text
                x={padLeft - 8}
                y={y + 4}
                textAnchor="end"
                fill="var(--m2-chart-text, #64748b)"
                className="text-[10px] font-mono"
              >
                {formatCompactNumber(t)}
              </text>
            </g>
          );
        })}

        {/* Baseline axis */}
        <line
          x1={padLeft}
          y1={padTop + plotH}
          x2={padLeft + plotW}
          y2={padTop + plotH}
          stroke="var(--m2-chart-axis, #cbd5e1)"
        />

        {/* Line or Area series */}
        {(chartType === 'line' || chartType === 'area') &&
          series.map((s, sIdx) => {
            const color = CHART_PALETTE[sIdx % CHART_PALETTE.length];
            const pts = categories.map((cat, idx) => {
              const val = Math.max(0, s.data[idx] ?? 0);
              const x = padLeft + idx * bandW + bandW / 2;
              const y = padTop + plotH - (val / maxVal) * plotH;
              return { x, y, val: s.data[idx] ?? 0, cat };
            });
            const polyPoints = pts.map((p) => `${p.x},${p.y}`).join(' ');
            const areaPoints =
              pts.length > 0
                ? `${pts[0].x},${padTop + plotH} ${polyPoints} ${pts[pts.length - 1].x},${padTop + plotH}`
                : '';

            return (
              <g key={s.id}>
                {chartType === 'area' && areaPoints ? (
                  <polygon points={areaPoints} fill={color} fillOpacity={0.14} />
                ) : null}
                <polyline
                  fill="none"
                  stroke={color}
                  strokeWidth={2.5}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                  points={polyPoints}
                />
                {pts.map((p, idx) => (
                  <g key={idx}>
                    <circle
                      cx={p.x}
                      cy={p.y}
                      r={4}
                      fill="var(--m2-bg-surface, #ffffff)"
                      stroke={color}
                      strokeWidth={2}
                      className="cursor-pointer"
                      onMouseEnter={() =>
                        setTooltip({
                          x: p.x,
                          y: p.y,
                          label: p.cat,
                          seriesName: s.name,
                          value: p.val,
                        })
                      }
                      onMouseLeave={() => setTooltip(null)}
                    />
                    {showDataLabels ? (
                      <text
                        x={p.x}
                        y={p.y - 8}
                        textAnchor="middle"
                        fill="var(--m2-text-secondary, #334155)"
                        className="text-[10px] font-mono"
                      >
                        {formatCompactNumber(p.val)}
                      </text>
                    ) : null}
                  </g>
                ))}
              </g>
            );
          })}

        {/* Vertical Bar / Stacked Bar / Grouped Bar */}
        {(chartType === 'bar' ||
          chartType === 'stacked_bar' ||
          chartType === 'grouped_bar') &&
          categories.map((cat, catIdx) => {
            const groupW = Math.min(54, bandW * 0.72);
            const groupX = padLeft + catIdx * bandW + (bandW - groupW) / 2;

            if (chartType === 'stacked_bar') {
              let cumulativeH = 0;
              return (
                <g key={cat}>
                  {series.map((s, sIdx) => {
                    const val = Math.max(0, s.data[catIdx] ?? 0);
                    const segH = (val / maxVal) * plotH;
                    const y = padTop + plotH - cumulativeH - segH;
                    cumulativeH += segH;
                    const color = CHART_PALETTE[sIdx % CHART_PALETTE.length];
                    return (
                      <rect
                        key={s.id}
                        x={groupX}
                        y={y}
                        width={Math.max(4, groupW)}
                        height={Math.max(1, segH)}
                        fill={color}
                        className="cursor-pointer transition-opacity hover:opacity-85"
                        onMouseEnter={() =>
                          setTooltip({
                            x: groupX + groupW / 2,
                            y,
                            label: cat,
                            seriesName: s.name,
                            value: s.data[catIdx] ?? 0,
                          })
                        }
                        onMouseLeave={() => setTooltip(null)}
                      />
                    );
                  })}
                  {showDataLabels ? (
                    <text
                      x={groupX + groupW / 2}
                      y={padTop + plotH - cumulativeH - 6}
                      textAnchor="middle"
                      fill="var(--m2-text-secondary, #334155)"
                      className="text-[10px] font-mono"
                    >
                      {formatCompactNumber(
                        series.reduce((sum, s) => sum + (s.data[catIdx] ?? 0), 0),
                      )}
                    </text>
                  ) : null}
                </g>
              );
            }

            const subW = Math.max(4, groupW / Math.max(1, series.length));
            return (
              <g key={cat}>
                {series.map((s, sIdx) => {
                  const val = Math.max(0, s.data[catIdx] ?? 0);
                  const barH = (val / maxVal) * plotH;
                  const x = groupX + sIdx * subW;
                  const y = padTop + plotH - barH;
                  const color = CHART_PALETTE[sIdx % CHART_PALETTE.length];
                  return (
                    <g key={s.id}>
                      <rect
                        x={x}
                        y={y}
                        width={Math.max(3, subW - (series.length > 1 ? 2 : 0))}
                        height={Math.max(2, barH)}
                        rx={3}
                        fill={color}
                        className="cursor-pointer transition-opacity hover:opacity-85"
                        onMouseEnter={() =>
                          setTooltip({
                            x: x + subW / 2,
                            y,
                            label: cat,
                            seriesName: s.name,
                            value: s.data[catIdx] ?? 0,
                          })
                        }
                        onMouseLeave={() => setTooltip(null)}
                      />
                      {showDataLabels ? (
                        <text
                          x={x + subW / 2}
                          y={y - 5}
                          textAnchor="middle"
                          fill="var(--m2-text-secondary, #334155)"
                          className="text-[9px] font-mono"
                        >
                          {formatCompactNumber(s.data[catIdx] ?? 0)}
                        </text>
                      ) : null}
                    </g>
                  );
                })}
              </g>
            );
          })}

        {/* Category X labels */}
        {categories.map((cat, idx) => {
          const x = padLeft + idx * bandW + bandW / 2;
          const rotate = categories.length > 7;
          return (
            <text
              key={`${cat}-${idx}`}
              x={x}
              y={padTop + plotH + 16}
              textAnchor={rotate ? 'end' : 'middle'}
              transform={rotate ? `rotate(-28 ${x} ${padTop + plotH + 16})` : undefined}
              fill="var(--m2-chart-text, #475569)"
              className="text-[10px]"
            >
              {truncateLabel(cat, rotate ? 14 : 16)}
            </text>
          );
        })}
      </svg>
    );
  };

  const renderPieOrDoughnut = () => {
    const values = primarySeries.data.map((v) => Math.max(0, v));
    const total = values.reduce((sum, v) => sum + v, 0);
    const size = 280;
    const cx = size / 2;
    const cy = size / 2;
    const outerR = 112;
    const innerR = chartType === 'doughnut' ? 62 : 0;

    let currentAngle = -Math.PI / 2;
    const slices = categories.map((cat, idx) => {
      const val = values[idx] ?? 0;
      const ratio = total > 0 ? val / total : 0;
      const sweep = ratio * Math.PI * 2;
      const start = currentAngle;
      const end = currentAngle + Math.max(0.002, sweep);
      currentAngle += sweep;
      return {
        cat,
        val,
        percent: Math.round(ratio * 1000) / 10,
        color: CHART_PALETTE[idx % CHART_PALETTE.length],
        path:
          total > 0
            ? describeArcPath(
                cx,
                cy,
                outerR,
                innerR,
                start,
                sweep >= Math.PI * 1.999 ? start + Math.PI * 1.999 : end,
              )
            : '',
      };
    });

    return (
      <div className="flex flex-col md:flex-row items-center justify-center gap-6 py-2">
        <svg
          width={size}
          height={size}
          viewBox={`0 0 ${size} ${size}`}
          className="shrink-0 select-none"
          role="img"
          aria-label={title}
        >
          {total <= 0 ? (
            <circle cx={cx} cy={cy} r={outerR} fill="var(--m2-chart-grid, #e2e8f0)" />
          ) : (
            slices.map((sl, idx) => (
              <path
                key={`${sl.cat}-${idx}`}
                d={sl.path}
                fill={sl.color}
                stroke="var(--m2-bg-surface, #ffffff)"
                strokeWidth={1.5}
                className="cursor-pointer transition-opacity hover:opacity-85"
                onMouseEnter={() =>
                  setTooltip({
                    x: cx,
                    y: cy,
                    label: sl.cat,
                    seriesName: primarySeries.name,
                    value: sl.val,
                  })
                }
                onMouseLeave={() => setTooltip(null)}
              />
            ))
          )}
          {chartType === 'doughnut' ? (
            <g>
              <text
                x={cx}
                y={cy - 4}
                textAnchor="middle"
                fill="var(--m2-chart-text, #64748b)"
                className="text-[11px]"
              >
                Total
              </text>
              <text
                x={cx}
                y={cy + 16}
                textAnchor="middle"
                fill="var(--m2-text-primary, #0f172a)"
                className="text-sm font-bold font-mono"
              >
                {formatCompactNumber(total)}
              </text>
            </g>
          ) : null}
        </svg>

        {showLegend ? (
          <ul className="w-full max-w-sm space-y-1.5 text-xs">
            {slices.slice(0, 12).map((sl, idx) => (
              <li
                key={`${sl.cat}-${idx}`}
                className="flex items-center justify-between gap-3 py-1 border-b border-slate-100 last:border-b-0"
              >
                <span className="flex items-center gap-2 min-w-0 text-slate-700">
                  <span
                    className="w-2.5 h-2.5 rounded-xs shrink-0"
                    style={{ backgroundColor: sl.color }}
                  />
                  <span className="truncate">{sl.cat}</span>
                </span>
                <span className="font-mono tabular-nums font-semibold text-slate-900 shrink-0">
                  {formatCompactNumber(sl.val)} ({sl.percent}%)
                </span>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h4 className="text-sm font-semibold text-slate-900">{title}</h4>
          {tooltip ? (
            <p className="text-xs text-blue-700 font-medium tabular-nums mt-0.5">
              {tooltip.label} · {tooltip.seriesName}:{' '}
              {tooltip.value.toLocaleString(undefined, {
                maximumFractionDigits: 4,
              })}
            </p>
          ) : (
            <p className="text-xs text-slate-500 mt-0.5">
              Hover over data points for exact values
            </p>
          )}
        </div>

        {timeSeriesComparison ? (
          <div className="text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-lg px-3 py-1.5 font-mono tabular-nums">
            Latest ({timeSeriesComparison.currentPeriodLabel}):{' '}
            <span className="font-semibold text-slate-900">
              {timeSeriesComparison.currentTotal.toLocaleString()}
            </span>
            {timeSeriesComparison.previousPeriodLabel !== null &&
            timeSeriesComparison.previousTotal !== null ? (
              <span className="ml-2 text-slate-500">
                vs {timeSeriesComparison.previousPeriodLabel}:{' '}
                {timeSeriesComparison.previousTotal.toLocaleString()}
                {timeSeriesComparison.changePercent !== null ? (
                  <span
                    className={
                      timeSeriesComparison.changePercent >= 0
                        ? 'ml-1 text-emerald-700 font-semibold'
                        : 'ml-1 text-red-700 font-semibold'
                    }
                  >
                    ({timeSeriesComparison.changePercent >= 0 ? '+' : ''}
                    {timeSeriesComparison.changePercent}%)
                  </span>
                ) : null}
              </span>
            ) : null}
          </div>
        ) : null}
      </div>

      {isPieOrDoughnut ? (
        renderPieOrDoughnut()
      ) : (
        <div className="space-y-3">
          <div className="w-full overflow-x-auto">{renderCartesianSvg()}</div>
          {showLegend ? (
            <div className="flex flex-wrap items-center gap-4 pt-2 border-t border-slate-100 text-xs text-slate-700">
              {series.map((s, idx) => (
                <span key={s.id} className="inline-flex items-center gap-1.5">
                  <span
                    className="w-2.5 h-2.5 rounded-xs shrink-0"
                    style={{
                      backgroundColor:
                        CHART_PALETTE[idx % CHART_PALETTE.length],
                    }}
                  />
                  <span>{s.name}</span>
                </span>
              ))}
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
