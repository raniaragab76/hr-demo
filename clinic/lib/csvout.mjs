// CSV output helpers. Everything is written as UTF-8 with a BOM so Excel opens
// Arabic correctly on a double click.
export function csvEscape(v) {
  const s = v === null || v === undefined ? '' : String(v);
  if (/[",\n\r;]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

export function toCsv(headers, rows) {
  const head = headers.map(csvEscape).join(',');
  const body = rows.map((r) => r.map(csvEscape).join(',')).join('\r\n');
  return '\uFEFF' + head + (body ? '\r\n' + body : '') + '\r\n';
}

export function sendCsv(res, filename, headers, rows) {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(toCsv(headers, rows));
}

// Date column -> YYYY-MM-DD. pg hands date columns back as JS Date at local
// midnight, so use local getters (toISOString would shift the day for UTC+).
export function d(v) {
  if (!v) return '';
  if (v instanceof Date) {
    const p = (n) => String(n).padStart(2, '0');
    return `${v.getFullYear()}-${p(v.getMonth() + 1)}-${p(v.getDate())}`;
  }
  return String(v).slice(0, 10);
}

// Money -> two decimals, no thousands separators (Excel-friendly).
export function m(v) {
  if (v === null || v === undefined || v === '') return '';
  return Number(v).toFixed(2);
}
