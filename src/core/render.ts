/**
 * SVG cards drawn on the deck keys. Pure functions: no I/O.
 * Wide cards are 452x196 (Ulanzi D200 wide key); square cards are 196x196.
 */
import type { ClusterSummary, Severity } from './operations.js';
import { KUBERNETES_LOGO_PATH } from './k8s-logo.js';
import type { DashboardMetrics } from './metrics.js';

export const FONT = "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif";
const MONO = "'SF Mono', 'JetBrains Mono', Menlo, Consolas, 'Liberation Mono', monospace";

const COLOR = {
  bg0: '#0b1220',
  bg1: '#111c33',
  stroke: '#1e293b',
  text: '#f8fafc',
  muted: '#94a3b8',
  dim: '#64748b',
  ok: '#22c55e',
  warn: '#f59e0b',
  error: '#ef4444',
  info: '#38bdf8',
};

const SEVERITY_COLOR: Record<Severity, string> = {
  ok: COLOR.ok,
  warn: COLOR.warn,
  error: COLOR.error,
};

const SEVERITY_LABEL: Record<Severity, string> = {
  ok: 'OK',
  warn: 'WARN',
  error: 'ERROR',
};

export type Tone = 'idle' | 'holding' | 'ok' | 'error' | 'warn';

const TONE_COLOR: Record<Tone, string> = {
  idle: COLOR.info,
  holding: COLOR.warn,
  ok: COLOR.ok,
  error: COLOR.error,
  warn: COLOR.warn,
};

export type ActionIcon =
  | 'restart'
  | 'scale-up'
  | 'scale-down'
  | 'scale-set'
  | 'cronjob'
  | 'cronjob-trigger';

const ICON_PATHS: Record<ActionIcon, { paths: string; filled?: boolean }> = {
  restart: {
    paths: '<path d="M20 12a8 8 0 1 1-2.34-5.66"/><path d="M20 4v5h-5"/>',
  },
  'scale-up': {
    paths: '<path d="M12 19V5"/><path d="M6 11l6-6 6 6"/>',
  },
  'scale-down': {
    paths: '<path d="M12 5v14"/><path d="M6 13l6 6 6-6"/>',
  },
  'scale-set': {
    paths: '<path d="M5 20V10"/><path d="M12 20V4"/><path d="M19 20v-7"/>',
  },
  cronjob: {
    paths: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  },
  'cronjob-trigger': {
    paths: '<path d="M8 5l11 7-11 7z"/>',
    filled: true,
  },
};

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function clipText(value: string, max: number): string {
  const clean = value.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, Math.max(1, max - 1))}…`;
}

function wrapText(value: string, maxChars: number, maxLines: number): string[] {
  const words = value.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    if (next.length <= maxChars) {
      current = next;
      continue;
    }
    if (current) {
      lines.push(current);
      current = word;
    } else {
      lines.push(`${word.slice(0, Math.max(1, maxChars - 1))}…`);
      current = '';
    }
    if (lines.length >= maxLines) break;
  }
  if (lines.length < maxLines && current) lines.push(current);
  if (lines.length === maxLines && (current || words.join(' ').length > lines.join(' ').length)) {
    const last = lines[maxLines - 1];
    if (!last.endsWith('…')) lines[maxLines - 1] = clipText(last, maxChars);
    if (words.join(' ').length > lines.join(' ').length) {
      lines[maxLines - 1] = clipText(lines[maxLines - 1], Math.max(2, maxChars - 1));
    }
  }
  if (lines.length === 0) lines.push('');
  return lines.slice(0, maxLines);
}

function fitFontSize(text: string, maxWidth: number, base: number, min: number): number {
  const approx = text.length * 0.59 * base;
  if (approx <= maxWidth) return base;
  return Math.max(min, Math.floor((maxWidth / (text.length * 0.59)) * 10) / 10);
}

function svgOpen(width: number, height: number): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`;
}

function background(width: number, height: number): string {
  return (
    `<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">` +
    `<stop offset="0" stop-color="${COLOR.bg0}"/><stop offset="1" stop-color="${COLOR.bg1}"/>` +
    `</linearGradient></defs>` +
    `<rect width="${width}" height="${height}" rx="18" fill="url(#bg)"/>`
  );
}

function clockTime(date: Date): string {
  return date.toLocaleTimeString('en-GB', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export interface StatusCardOptions {
  summary: ClusterSummary;
  wide: boolean;
  /** Optional label replacing the context name (e.g. a friendly cluster name). */
  label?: string;
  now?: Date;
}

export function renderStatusCard(options: StatusCardOptions): string {
  const { summary, wide } = options;
  const now = options.now ?? new Date();
  const severity = summary.severity;
  const sevColor = SEVERITY_COLOR[severity];
  const sevLabel = SEVERITY_LABEL[severity];
  const context = clipText(options.label?.trim() || summary.contextName || 'no context', wide ? 22 : 26);
  const version = summary.version ? clipText(`${summary.version}${summary.distribution ? ` · ${summary.distribution}` : ''}`, wide ? 34 : 20) : '';

  if (wide) {
    return renderWideStatus(summary, sevColor, sevLabel, context, version, now);
  }
  return renderSquareStatus(summary, sevColor, sevLabel, context, version, now);
}

function severityValueColor(value: number, badColor: string, goodColor: string, isBad: boolean): string {
  if (value === 0) return goodColor;
  return isBad ? badColor : COLOR.text;
}

function renderSquareStatus(
  summary: ClusterSummary,
  sevColor: string,
  sevLabel: string,
  context: string,
  version: string,
  now: Date,
): string {
  const parts: string[] = [svgOpen(196, 196), background(196, 196)];
  parts.push(`<rect x="14" y="12" width="168" height="4" rx="2" fill="${sevColor}"/>`);
  parts.push(
    `<text x="16" y="37" font-family="${FONT}" font-size="11" font-weight="700" letter-spacing="1.2" fill="${COLOR.muted}">CLUSTER</text>`,
  );
  parts.push(`<rect x="130" y="22" width="52" height="20" rx="10" fill="${sevColor}" fill-opacity="0.16"/>`);
  parts.push(
    `<text x="156" y="36" text-anchor="middle" font-family="${FONT}" font-size="10" font-weight="800" fill="${sevColor}">${escapeXml(sevLabel)}</text>`,
  );
  parts.push(
    `<text x="16" y="55" font-family="${FONT}" font-size="10.5" fill="${COLOR.dim}">${escapeXml(context)}</text>`,
  );

  if (!summary.reachable) {
    parts.push(
      `<text x="16" y="96" font-family="${FONT}" font-size="25" font-weight="800" fill="${COLOR.error}">OFFLINE</text>`,
    );
    const lines = wrapText(summary.error ?? 'API server non raggiungibile', 29, 3);
    lines.forEach((line, index) => {
      parts.push(
        `<text x="16" y="${118 + index * 13}" font-family="${FONT}" font-size="9.5" fill="${COLOR.muted}">${escapeXml(line)}</text>`,
      );
    });
    parts.push(
      `<text x="180" y="183" text-anchor="end" font-family="${FONT}" font-size="9" fill="${COLOR.dim}">${clockTime(now)}</text>`,
    );
    parts.push('</svg>');
    return parts.join('');
  }

  const nodesValue = `${summary.nodes.ready}/${summary.nodes.total}`;
  const nodesColor = summary.nodes.ready < summary.nodes.total ? COLOR.error : COLOR.text;
  parts.push(
    `<text x="16" y="92" font-family="${FONT}" font-size="30" font-weight="800" fill="${nodesColor}">${escapeXml(nodesValue)}</text>`,
  );
  parts.push(
    `<text x="16" y="108" font-family="${FONT}" font-size="9" font-weight="700" letter-spacing="0.8" fill="${COLOR.muted}">NODES</text>`,
  );
  parts.push(
    `<text x="108" y="92" font-family="${FONT}" font-size="30" font-weight="800" fill="${COLOR.text}">${summary.pods.total}</text>`,
  );
  parts.push(
    `<text x="108" y="108" font-family="${FONT}" font-size="9" font-weight="700" letter-spacing="0.8" fill="${COLOR.muted}">PODS</text>`,
  );
  parts.push(`<line x1="14" y1="121" x2="182" y2="121" stroke="${COLOR.stroke}" stroke-width="1"/>`);

  const issuesColor = severityValueColor(summary.pods.issues, COLOR.warn, COLOR.ok, summary.pods.failed > 0);
  const issuesFill = summary.pods.failed > 0 ? COLOR.error : issuesColor;
  parts.push(
    `<text x="16" y="147" font-family="${FONT}" font-size="24" font-weight="800" fill="${issuesFill}">${summary.pods.issues}</text>`,
  );
  parts.push(
    `<text x="16" y="162" font-family="${FONT}" font-size="9" font-weight="700" letter-spacing="0.8" fill="${COLOR.muted}">ISSUES</text>`,
  );
  const warningsColor = summary.warnings > 0 ? COLOR.warn : COLOR.ok;
  parts.push(
    `<text x="108" y="147" font-family="${FONT}" font-size="24" font-weight="800" fill="${warningsColor}">${summary.warnings}</text>`,
  );
  parts.push(
    `<text x="108" y="162" font-family="${FONT}" font-size="9" font-weight="700" letter-spacing="0.8" fill="${COLOR.muted}">WARNINGS</text>`,
  );
  parts.push(
    `<text x="16" y="183" font-family="${MONO}" font-size="9" fill="${COLOR.dim}">${escapeXml(version)}</text>`,
  );
  parts.push(
    `<text x="180" y="183" text-anchor="end" font-family="${FONT}" font-size="9" fill="${COLOR.dim}">${clockTime(now)}</text>`,
  );
  parts.push('</svg>');
  return parts.join('');
}

function renderWideStatus(
  summary: ClusterSummary,
  sevColor: string,
  sevLabel: string,
  context: string,
  version: string,
  now: Date,
): string {
  const parts: string[] = [svgOpen(452, 196), background(452, 196)];
  parts.push(`<rect x="16" y="12" width="420" height="4" rx="2" fill="${sevColor}"/>`);
  parts.push(
    `<text x="20" y="42" font-family="${FONT}" font-size="11" font-weight="700" letter-spacing="1.6" fill="${COLOR.muted}">CLUSTER</text>`,
  );
  parts.push(`<rect x="352" y="24" width="80" height="24" rx="12" fill="${sevColor}" fill-opacity="0.16"/>`);
  parts.push(
    `<text x="392" y="40" text-anchor="middle" font-family="${FONT}" font-size="11" font-weight="800" fill="${sevColor}">${escapeXml(sevLabel)}</text>`,
  );
  parts.push(
    `<text x="20" y="76" font-family="${FONT}" font-size="23" font-weight="800" fill="${COLOR.text}">${escapeXml(context)}</text>`,
  );
  if (version) {
    parts.push(
      `<text x="20" y="98" font-family="${MONO}" font-size="11" fill="${COLOR.muted}">${escapeXml(version)}</text>`,
    );
  }

  if (!summary.reachable) {
    parts.push(
      `<text x="204" y="88" font-family="${FONT}" font-size="27" font-weight="800" fill="${COLOR.error}">OFFLINE</text>`,
    );
    const lines = wrapText(summary.error ?? 'API server non raggiungibile', 42, 2);
    lines.forEach((line, index) => {
      parts.push(
        `<text x="204" y="${112 + index * 15}" font-family="${FONT}" font-size="10.5" fill="${COLOR.muted}">${escapeXml(line)}</text>`,
      );
    });
    parts.push(
      `<text x="20" y="178" font-family="${FONT}" font-size="10" fill="${COLOR.dim}">API OFFLINE</text>`,
    );
    parts.push(
      `<text x="432" y="178" text-anchor="end" font-family="${FONT}" font-size="10" fill="${COLOR.dim}">${clockTime(now)}</text>`,
    );
    parts.push('</svg>');
    return parts.join('');
  }

  const nodeColor = summary.nodes.ready < summary.nodes.total ? COLOR.error : COLOR.text;
  const issueFill = summary.pods.failed > 0 ? COLOR.error : summary.pods.issues > 0 ? COLOR.warn : COLOR.ok;
  const warnFill = summary.warnings > 0 ? COLOR.warn : COLOR.ok;

  parts.push(`<line x1="190" y1="56" x2="190" y2="118" stroke="${COLOR.stroke}" stroke-width="1"/>`);
  parts.push(`<line x1="262" y1="56" x2="262" y2="118" stroke="${COLOR.stroke}" stroke-width="1"/>`);
  parts.push(`<line x1="330" y1="56" x2="330" y2="118" stroke="${COLOR.stroke}" stroke-width="1"/>`);
  parts.push(`<line x1="390" y1="56" x2="390" y2="118" stroke="${COLOR.stroke}" stroke-width="1"/>`);

  parts.push(
    `<text x="204" y="86" font-family="${FONT}" font-size="30" font-weight="800" fill="${nodeColor}">${summary.nodes.ready}/${summary.nodes.total}</text>`,
  );
  parts.push(
    `<text x="204" y="106" font-family="${FONT}" font-size="10" font-weight="700" letter-spacing="1" fill="${COLOR.muted}">NODES</text>`,
  );
  parts.push(
    `<text x="274" y="86" font-family="${FONT}" font-size="30" font-weight="800" fill="${COLOR.text}">${summary.pods.total}</text>`,
  );
  parts.push(
    `<text x="274" y="106" font-family="${FONT}" font-size="10" font-weight="700" letter-spacing="1" fill="${COLOR.muted}">PODS</text>`,
  );
  parts.push(
    `<text x="342" y="86" font-family="${FONT}" font-size="30" font-weight="800" fill="${issueFill}">${summary.pods.issues}</text>`,
  );
  parts.push(
    `<text x="342" y="106" font-family="${FONT}" font-size="10" font-weight="700" letter-spacing="1" fill="${COLOR.muted}">ISSUES</text>`,
  );
  parts.push(
    `<text x="402" y="86" font-family="${FONT}" font-size="30" font-weight="800" fill="${warnFill}">${summary.warnings}</text>`,
  );
  parts.push(
    `<text x="402" y="106" font-family="${FONT}" font-size="10" font-weight="700" letter-spacing="1" fill="${COLOR.muted}">WARN</text>`,
  );

  parts.push(`<line x1="16" y1="132" x2="436" y2="132" stroke="${COLOR.stroke}" stroke-width="1"/>`);
  parts.push(
    `<text x="20" y="158" font-family="${FONT}" font-size="11" fill="${COLOR.muted}">${summary.nodes.ready < summary.nodes.total ? `${summary.nodes.total - summary.nodes.ready} node${summary.nodes.total - summary.nodes.ready === 1 ? '' : 's'} not Ready` : 'All nodes Ready'}</text>`,
  );
  parts.push(
    `<text x="432" y="158" text-anchor="end" font-family="${FONT}" font-size="11" fill="${COLOR.muted}">updated ${clockTime(now)}</text>`,
  );
  parts.push(
    `<text x="20" y="179" font-family="${MONO}" font-size="10" fill="${COLOR.dim}">${escapeXml(clipText(summary.server ?? '', 44))}</text>`,
  );
  parts.push('</svg>');
  return parts.join('');
}

export interface ActionCardOptions {
  wide: boolean;
  icon: ActionIcon;
  title: string;
  subtitle?: string;
  footer?: string;
  tone?: Tone;
}

export function renderActionCard(options: ActionCardOptions): string {
  const tone = options.tone ?? 'idle';
  const toneColor = TONE_COLOR[tone];
  if (options.wide) return renderWideAction(options, toneColor);
  return renderSquareAction(options, toneColor);
}

function iconMarkup(icon: ActionIcon, color: string, cx: number, cy: number, scale: number): string {
  const def = ICON_PATHS[icon];
  const tx = cx - 12 * scale;
  const ty = cy - 12 * scale;
  const style = def.filled
    ? `fill="${color}" stroke="none"`
    : `fill="none" stroke="${color}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"`;
  return `<g transform="translate(${tx} ${ty}) scale(${scale})" ${style}>${def.paths}</g>`;
}

function renderSquareAction(options: ActionCardOptions, toneColor: string): string {
  const parts: string[] = [svgOpen(196, 196), background(196, 196)];
  parts.push(`<rect x="14" y="12" width="168" height="4" rx="2" fill="${toneColor}"/>`);
  parts.push(`<circle cx="98" cy="64" r="27" fill="${toneColor}" fill-opacity="0.14" stroke="${toneColor}" stroke-opacity="0.45" stroke-width="1.5"/>`);
  parts.push(iconMarkup(options.icon, toneColor, 98, 64, 1.35));

  const title = clipText(options.title, 18);
  const titleSize = fitFontSize(title, 172, 17, 12);
  parts.push(
    `<text x="98" y="${titleSize >= 16 ? 116 : 114}" text-anchor="middle" font-family="${FONT}" font-size="${titleSize}" font-weight="800" fill="${COLOR.text}">${escapeXml(title)}</text>`,
  );
  if (options.subtitle) {
    parts.push(
      `<text x="98" y="137" text-anchor="middle" font-family="${FONT}" font-size="11.5" fill="${COLOR.muted}">${escapeXml(clipText(options.subtitle, 24))}</text>`,
    );
  }
  if (options.footer) {
    parts.push(
      `<text x="98" y="173" text-anchor="middle" font-family="${FONT}" font-size="10.5" font-weight="600" fill="${options.tone && options.tone !== 'idle' ? toneColor : COLOR.dim}">${escapeXml(clipText(options.footer, 30))}</text>`,
    );
  }
  parts.push('</svg>');
  return parts.join('');
}

function renderWideAction(options: ActionCardOptions, toneColor: string): string {
  const parts: string[] = [svgOpen(452, 196), background(452, 196)];
  parts.push(`<rect x="16" y="12" width="420" height="4" rx="2" fill="${toneColor}"/>`);
  parts.push(`<circle cx="64" cy="98" r="34" fill="${toneColor}" fill-opacity="0.14" stroke="${toneColor}" stroke-opacity="0.45" stroke-width="1.5"/>`);
  parts.push(iconMarkup(options.icon, toneColor, 64, 98, 1.65));

  const title = clipText(options.title, 28);
  const titleSize = fitFontSize(title, 330, 26, 15);
  parts.push(
    `<text x="116" y="80" font-family="${FONT}" font-size="${titleSize}" font-weight="800" fill="${COLOR.text}">${escapeXml(title)}</text>`,
  );
  if (options.subtitle) {
    parts.push(
      `<text x="116" y="108" font-family="${FONT}" font-size="14" fill="${COLOR.muted}">${escapeXml(clipText(options.subtitle, 42))}</text>`,
    );
  }
  if (options.footer) {
    parts.push(
      `<text x="116" y="140" font-family="${FONT}" font-size="12" font-weight="600" fill="${options.tone && options.tone !== 'idle' ? toneColor : COLOR.dim}">${escapeXml(clipText(options.footer, 52))}</text>`,
    );
  }
  parts.push('</svg>');
  return parts.join('');
}

export function svgToDataUrl(svg: string): string {
  return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
}

// ---------------------------------------------------------------- dashboard card

const DASH_COLOR = {
  cpu: '#38bdf8',
  ram: '#a78bfa',
  disk: '#fb923c',
  ok: '#34d399',
  warn: '#fbbf24',
  error: '#f87171',
};

function dashboardDefs(): string {
  return (
    `<defs>` +
    `<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">` +
    `<stop offset="0" stop-color="${COLOR.bg0}"/><stop offset="1" stop-color="${COLOR.bg1}"/>` +
    `</linearGradient>` +
    `<linearGradient id="k8sblue" x1="0" y1="0" x2="1" y2="1">` +
    `<stop offset="0" stop-color="#4b8bf5"/><stop offset="0.5" stop-color="#326ce5"/><stop offset="1" stop-color="#1e3a8a"/>` +
    `</linearGradient>` +
    `</defs>`
  );
}

function k8sLogoBadge(x: number, y: number, size: number): string {
  const radius = Math.round(size * 0.24 * 10) / 10;
  const inner = size * 0.62;
  const scale = inner / 24;
  const tx = Math.round((x + (size - inner) / 2) * 100) / 100;
  const ty = Math.round((y + (size - inner) / 2) * 100) / 100;
  return (
    `<rect x="${x}" y="${y}" width="${size}" height="${size}" rx="${radius}" fill="url(#k8sblue)"/>` +
    `<rect x="${x + 0.75}" y="${y + 0.75}" width="${size - 1.5}" height="${size - 1.5}" rx="${radius - 0.75}" fill="none" stroke="#ffffff" stroke-opacity="0.22" stroke-width="1.5"/>` +
    `<g transform="translate(${tx} ${ty}) scale(${Math.round(scale * 1000) / 1000})"><path d="${KUBERNETES_LOGO_PATH}" fill="#ffffff"/></g>`
  );
}

function wholePercent(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '--';
  return `${Math.round(Math.min(100, Math.max(0, value)))}%`;
}

export interface DashboardCardOptions {
  data: DashboardMetrics;
  wide: boolean;
  now?: Date;
}

/**
 * D200 dashboard card: Kubernetes logo + CPU / RAM / Storage % + nodes running
 * (Ready/total). Wide layout is 452x196, square fallback is 196x196.
 */
export function renderDashboardCard(options: DashboardCardOptions): string {
  const { data, wide } = options;
  const now = options.now ?? new Date();
  const metrics = data.metrics;
  const hasCore = metrics.cpuPercent !== null || metrics.ramPercent !== null || metrics.diskPercent !== null;
  const tone =
    !data.cluster || (!data.ok && !hasCore)
      ? DASH_COLOR.error
      : metrics.nodes.total > 0 && metrics.nodes.ready < metrics.nodes.total
        ? DASH_COLOR.error
        : data.ok
          ? DASH_COLOR.ok
          : DASH_COLOR.warn;
  const context = clipText(data.cluster?.context || 'cluster', wide ? 13 : 12);
  const version = clipText(data.cluster?.version || '', wide ? 17 : 16);
  const cpu = wholePercent(metrics.cpuPercent);
  const ram = wholePercent(metrics.ramPercent);
  const disk = wholePercent(metrics.diskPercent);
  const nodes = metrics.nodes.total > 0 ? `${metrics.nodes.ready}/${metrics.nodes.total}` : '--/--';
  const nodesColor = metrics.nodes.total > 0 && metrics.nodes.ready < metrics.nodes.total ? DASH_COLOR.error : DASH_COLOR.ok;
  const time = clockTime(now);

  if (wide) {
    const parts: string[] = [svgOpen(452, 196), dashboardDefs(), `<rect width="452" height="196" rx="18" fill="url(#bg)"/>`];
    parts.push(`<rect x="16" y="12" width="420" height="4" rx="2" fill="${tone}"/>`);
    parts.push(k8sLogoBadge(18, 53, 72));
    parts.push(
      `<text x="101" y="68" font-family="${FONT}" font-size="10.5" font-weight="700" letter-spacing="1.5" fill="${COLOR.muted}">KUBERNETES</text>`,
    );
    parts.push(
      `<text x="101" y="92" font-family="${FONT}" font-size="22" font-weight="800" fill="${COLOR.text}">${escapeXml(context)}</text>`,
    );
    if (version) {
      parts.push(
        `<text x="101" y="112" font-family="${MONO}" font-size="10" fill="${COLOR.muted}">${escapeXml(version)}</text>`,
      );
    }

    const percentNumber = (value: number | null | undefined): string => {
      if (value === null || value === undefined || !Number.isFinite(value)) return '--';
      return String(Math.round(Math.min(100, Math.max(0, value))));
    };
    const columns = [
      { x: 202, label: 'CPU', text: percentNumber(metrics.cpuPercent), percent: true, color: DASH_COLOR.cpu },
      { x: 262, label: 'RAM', text: percentNumber(metrics.ramPercent), percent: true, color: DASH_COLOR.ram },
      { x: 322, label: 'STORAGE', text: percentNumber(metrics.diskPercent), percent: true, color: DASH_COLOR.disk },
      { x: 382, label: 'NODES', text: nodes, percent: false, color: nodesColor },
    ];
    for (const dividerX of [192, 252, 312, 372]) {
      parts.push(
        `<line x1="${dividerX}" y1="56" x2="${dividerX}" y2="120" stroke="${COLOR.stroke}" stroke-width="1"/>`,
      );
    }
    for (const column of columns) {
      parts.push(
        `<text x="${column.x}" y="82" font-family="${FONT}" font-size="10" font-weight="700" letter-spacing="1" fill="${COLOR.muted}">${column.label}</text>`,
      );
      if (column.percent && column.text !== '--') {
        const numberSize = column.text.length >= 3 ? 24 : 29;
        parts.push(
          `<text x="${column.x}" y="114" font-family="${FONT}" font-weight="800" fill="${column.color}">` +
            `<tspan font-size="${numberSize}">${column.text}</tspan>` +
            `<tspan font-size="15" fill-opacity="0.8">%</tspan></text>`,
        );
      } else {
        const size = fitFontSize(column.text, 52, 27, 16);
        parts.push(
          `<text x="${column.x}" y="114" font-family="${FONT}" font-size="${size}" font-weight="800" fill="${column.color}">${escapeXml(column.text)}</text>`,
        );
      }
    }
    parts.push(`<line x1="20" y1="138" x2="436" y2="138" stroke="${COLOR.stroke}" stroke-width="1"/>`);
    const dashboardStale = Boolean(data.stale && Object.values(data.stale).some(Boolean));
    parts.push(
      `<text x="20" y="163" font-family="${FONT}" font-size="9.5" fill="${dashboardStale ? '#fbbf24' : COLOR.dim}">${dashboardStale ? 'non aggiornato · ultimo dato valido' : 'CPU · RAM · storage: Prometheus · nodes: Kubernetes API'}</text>`,
    );
    parts.push(
      `<text x="436" y="163" text-anchor="end" font-family="${FONT}" font-size="9.5" fill="${COLOR.dim}">updated ${time}</text>`,
    );
    parts.push('</svg>');
    return parts.join('');
  }

  // Square fallback (196x196)
  const parts: string[] = [svgOpen(196, 196), dashboardDefs(), `<rect width="196" height="196" rx="18" fill="url(#bg)"/>`];
  parts.push(`<rect x="14" y="12" width="168" height="4" rx="2" fill="${tone}"/>`);
  parts.push(k8sLogoBadge(14, 25, 42));
  parts.push(
    `<text x="65" y="36" font-family="${FONT}" font-size="9.5" font-weight="700" letter-spacing="1.1" fill="${COLOR.muted}">KUBERNETES</text>`,
  );
  parts.push(
    `<text x="65" y="51" font-family="${FONT}" font-size="13.5" font-weight="800" fill="${COLOR.text}">${escapeXml(context)}</text>`,
  );
  if (version) {
    parts.push(
      `<text x="65" y="63" font-family="${MONO}" font-size="8" fill="${COLOR.dim}">${escapeXml(version)}</text>`,
    );
  }
  parts.push(`<line x1="14" y1="126" x2="182" y2="126" stroke="${COLOR.stroke}" stroke-width="1"/>`);
  parts.push(`<line x1="98" y1="78" x2="98" y2="180" stroke="${COLOR.stroke}" stroke-width="1"/>`);
  const grid = [
    { x: 16, labelY: 88, valueY: 114, label: 'CPU', value: cpu, color: DASH_COLOR.cpu },
    { x: 106, labelY: 88, valueY: 114, label: 'RAM', value: ram, color: DASH_COLOR.ram },
    { x: 16, labelY: 144, valueY: 172, label: 'STORAGE', value: disk, color: DASH_COLOR.disk },
    { x: 106, labelY: 144, valueY: 172, label: 'NODES', value: nodes, color: nodesColor },
  ];
  for (const cell of grid) {
    parts.push(
      `<text x="${cell.x}" y="${cell.labelY}" font-family="${FONT}" font-size="9.5" font-weight="700" letter-spacing="1" fill="${COLOR.muted}">${cell.label}</text>`,
    );
    const size = fitFontSize(cell.value, 76, 28, 16);
    parts.push(
      `<text x="${cell.x}" y="${cell.valueY}" font-family="${FONT}" font-size="${size}" font-weight="800" fill="${cell.color}">${escapeXml(cell.value)}</text>`,
    );
  }
  parts.push('</svg>');
  return parts.join('');
}

// ---------------------------------------------------------------- metric tiles

export type MetricKind = 'cpu' | 'ram' | 'disk' | 'nodes' | 'pods';

const METRIC_META: Record<
  MetricKind,
  { color: string; label: string; wideLabel: string; wideDescription: string; squareSub: string }
> = {
  cpu: {
    color: '#38bdf8',
    label: 'CPU',
    wideLabel: 'CPU',
    wideDescription: 'media cluster · ultimi 30 s',
    squareSub: 'media cluster · ultimi 30 s',
  },
  ram: {
    color: '#a78bfa',
    label: 'RAM',
    wideLabel: 'RAM',
    wideDescription: 'memoria utilizzata · tutti i nodi',
    squareSub: 'memoria usata',
  },
  disk: {
    color: '#fb923c',
    label: 'STORAGE',
    wideLabel: 'STORAGE',
    wideDescription: 'filesystem root · media nodi',
    squareSub: 'filesystem root',
  },
  nodes: {
    color: '#34d399',
    label: 'NODI',
    wideLabel: 'NODI RUNNING',
    wideDescription: 'nodi Ready sul totale',
    squareSub: 'nodi running',
  },
  pods: {
    color: '#f472b6',
    label: 'POD ATTIVI',
    wideLabel: 'POD ATTIVI',
    wideDescription: 'pod in esecuzione in questo momento',
    squareSub: 'in esecuzione ora',
  },
};

interface MetricDisplay {
  text: string;
  fraction: number;
  available: boolean;
  color: string;
}

function metricDisplay(metric: MetricKind, data: DashboardMetrics): MetricDisplay {
  const meta = METRIC_META[metric];
  if (metric === 'pods') {
    const count = data.metrics.podsRunning;
    if (count === null || count === undefined || !Number.isFinite(count)) {
      return { text: '--', fraction: 0, available: false, color: meta.color };
    }
    return { text: String(Math.max(0, Math.round(count))), fraction: 0, available: true, color: meta.color };
  }
  if (metric === 'nodes') {
    const { ready, total } = data.metrics.nodes;
    if (total <= 0) return { text: '--/--', fraction: 0, available: false, color: meta.color };
    const fraction = Math.min(1, Math.max(0, ready / total));
    return {
      text: `${ready}/${total}`,
      fraction,
      available: true,
      color: ready < total ? DASH_COLOR.error : meta.color,
    };
  }
  const raw = metric === 'cpu' ? data.metrics.cpuPercent : metric === 'ram' ? data.metrics.ramPercent : data.metrics.diskPercent;
  if (raw === null || raw === undefined || !Number.isFinite(raw)) {
    return { text: '--', fraction: 0, available: false, color: meta.color };
  }
  const clamped = Math.min(100, Math.max(0, raw));
  return { text: `${Math.round(clamped)}%`, fraction: clamped / 100, available: true, color: meta.color };
}

function ringArc(cx: number, cy: number, r: number, strokeWidth: number, fraction: number, color: string): string {
  const circumference = 2 * Math.PI * r;
  const base = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${COLOR.stroke}" stroke-width="${strokeWidth}"/>`;
  if (fraction <= 0) return base;
  const offset = circumference * (1 - Math.min(1, fraction));
  return (
    base +
    `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${color}" stroke-width="${strokeWidth}" stroke-linecap="round" ` +
    `stroke-dasharray="${circumference.toFixed(2)}" stroke-dashoffset="${offset.toFixed(2)}" transform="rotate(-90 ${cx} ${cy})"/>`
  );
}

export interface MetricTileOptions {
  metric: MetricKind;
  data: DashboardMetrics;
  wide: boolean;
  now?: Date;
}

/**
 * One metric per key: CPU %, RAM %, Storage %, nodes running (Ready/total) or active pods.
 * Square keys get a ring gauge, the wide key gets a horizontal card with ring.
 */
export function renderMetricTile(options: MetricTileOptions): string {
  const { metric, data, wide } = options;
  const now = options.now ?? new Date();
  const meta = METRIC_META[metric];
  const display = metricDisplay(metric, data);
  const color = display.color;
  const time = clockTime(now);
  const stale = Boolean(data.stale?.[metric]);

  if (metric === 'pods') {
    if (wide) {
      const parts: string[] = [svgOpen(452, 196), background(452, 196)];
      parts.push(`<rect x="16" y="12" width="420" height="4" rx="2" fill="${color}"/>`);
      parts.push(
        `<circle cx="86" cy="104" r="52" fill="${color}" fill-opacity="0.12" stroke="${color}" stroke-opacity="0.45" stroke-width="2"/>`,
      );
      const size = fitFontSize(display.text, 80, 44, 20);
      parts.push(
        `<text x="86" y="${(104 + size * 0.35).toFixed(1)}" text-anchor="middle" font-family="${FONT}" font-size="${size}" font-weight="800" fill="${display.available ? COLOR.text : COLOR.dim}">${escapeXml(display.text)}</text>`,
      );
      parts.push(
        `<text x="164" y="82" font-family="${FONT}" font-size="26" font-weight="800" fill="${color}">${escapeXml(meta.wideLabel)}</text>`,
      );
      parts.push(
        `<text x="164" y="110" font-family="${FONT}" font-size="13" fill="${COLOR.muted}">${escapeXml(meta.wideDescription)}</text>`,
      );
      parts.push(
        `<text x="164" y="170" font-family="${FONT}" font-size="10" fill="${stale ? '#fbbf24' : COLOR.dim}">${stale ? 'non aggiornato · dati precedenti' : `aggiornato ${time}`}</text>`,
      );
      parts.push('</svg>');
      return parts.join('');
    }
    const parts: string[] = [svgOpen(196, 196), background(196, 196)];
    parts.push(`<rect x="14" y="12" width="168" height="4" rx="2" fill="${color}"/>`);
    parts.push(
      `<text x="16" y="38" font-family="${FONT}" font-size="12.5" font-weight="800" letter-spacing="1.5" fill="${color}">${escapeXml(meta.label)}</text>`,
    );
    parts.push(
      `<circle cx="98" cy="104" r="50" fill="${color}" fill-opacity="0.12" stroke="${color}" stroke-opacity="0.45" stroke-width="2"/>`,
    );
    const valueSize = fitFontSize(display.text, 78, 44, 20);
    parts.push(
      `<text x="98" y="${(104 + valueSize * 0.35).toFixed(1)}" text-anchor="middle" font-family="${FONT}" font-size="${valueSize}" font-weight="800" fill="${display.available ? COLOR.text : COLOR.dim}">${escapeXml(display.text)}</text>`,
    );
    parts.push(
      `<text x="98" y="178" text-anchor="middle" font-family="${FONT}" font-size="10.5" fill="${stale ? '#fbbf24' : COLOR.dim}">${escapeXml(stale ? 'non aggiornato' : meta.squareSub)}</text>`,
    );
    parts.push('</svg>');
    return parts.join('');
  }

  if (wide) {
    const parts: string[] = [svgOpen(452, 196), background(452, 196)];
    parts.push(`<rect x="16" y="12" width="420" height="4" rx="2" fill="${color}"/>`);
    parts.push(ringArc(86, 104, 48, 10, display.fraction, color));
    const percentMetric = metric !== 'nodes';
    const size = fitFontSize(display.text, percentMetric ? 82 : 70, percentMetric ? 30 : 34, 15);
    parts.push(
      `<text x="86" y="${(104 + size * 0.35).toFixed(1)}" text-anchor="middle" font-family="${FONT}" font-size="${size}" font-weight="800" fill="${metric === 'nodes' ? color : display.available ? COLOR.text : COLOR.dim}">${escapeXml(display.text)}</text>`,
    );

    parts.push(
      `<text x="164" y="82" font-family="${FONT}" font-size="26" font-weight="800" fill="${color}">${escapeXml(meta.wideLabel)}</text>`,
    );
    let description = meta.wideDescription;
    if (metric === 'nodes' && data.metrics.nodes.total > 0) {
      const { ready, total } = data.metrics.nodes;
      description = `${ready} ${ready === 1 ? 'nodo' : 'nodi'} su ${total} ${total === 1 ? 'è Ready' : 'sono Ready'}`;
    }
    parts.push(
      `<text x="164" y="110" font-family="${FONT}" font-size="13" fill="${COLOR.muted}">${escapeXml(description)}</text>`,
    );

    if (metric === 'nodes') {
      const { ready, total } = data.metrics.nodes;
      const count = total > 0 ? total : 0;
      for (let i = 0; i < count && i < 14; i += 1) {
        const cx = 168 + i * 19;
        const fill = total > 0 ? (i < ready ? DASH_COLOR.ok : DASH_COLOR.error) : '#334155';
        parts.push(`<circle cx="${cx}" cy="137" r="6" fill="${fill}"/>`);
      }
    } else {
      const barWidth = 248;
      parts.push(
        `<rect x="164" y="132" width="${barWidth}" height="9" rx="4.5" fill="${COLOR.stroke}"/>`,
      );
      if (display.available && display.fraction > 0) {
        const filled = Math.max(5, Math.round(barWidth * display.fraction));
        parts.push(`<rect x="164" y="132" width="${filled}" height="9" rx="4.5" fill="${color}"/>`);
      }
    }

    parts.push(
      `<text x="164" y="170" font-family="${FONT}" font-size="10" fill="${stale ? '#fbbf24' : COLOR.dim}">${stale ? 'non aggiornato · dati precedenti' : `aggiornato ${time}`}</text>`,
    );
    parts.push('</svg>');
    return parts.join('');
  }

  // Square key (196x196)
  const parts: string[] = [svgOpen(196, 196), background(196, 196)];
  parts.push(`<rect x="14" y="12" width="168" height="4" rx="2" fill="${color}"/>`);
  parts.push(
    `<text x="16" y="38" font-family="${FONT}" font-size="12.5" font-weight="800" letter-spacing="1.5" fill="${color}">${escapeXml(meta.label)}</text>`,
  );
  parts.push(ringArc(98, 103, 44, 10, display.fraction, color));
  const percentMetric = metric !== 'nodes';
  const valueSize = fitFontSize(display.text, percentMetric ? 74 : 68, percentMetric ? 27 : 32, 15);
  parts.push(
    `<text x="98" y="${(103 + valueSize * 0.35).toFixed(1)}" text-anchor="middle" font-family="${FONT}" font-size="${valueSize}" font-weight="800" fill="${metric === 'nodes' ? color : display.available ? COLOR.text : COLOR.dim}">${escapeXml(display.text)}</text>`,
  );
  parts.push(
    `<text x="98" y="178" text-anchor="middle" font-family="${FONT}" font-size="10.5" fill="${stale ? '#fbbf24' : COLOR.dim}">${escapeXml(stale ? 'non aggiornato' : meta.squareSub)}</text>`,
  );
  parts.push('</svg>');
  return parts.join('');
}
