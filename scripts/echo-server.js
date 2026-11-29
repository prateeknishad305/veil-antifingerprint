#!/usr/bin/env node
/**
 * Local header echo server — verify what your browser actually sends.
 *
 *   node scripts/echo-server.js 8787
 *   then open http://127.0.0.1:8787
 *
 * Nothing leaves your machine: the page shows the request headers the browser
 * sent, so you can confirm the User-Agent / Sec-CH-UA headers really were
 * rewritten (and that Accept-Language was NOT, because browsers forbid it).
 */
const http = require('http');

const port = Number(process.argv[2] || 8787);

const server = http.createServer((req, res) => {
  const rows = Object.entries(req.headers)
    .map(([k, v]) => `<tr><th>${k}</th><td>${Array.isArray(v) ? v.join(', ') : v}</td></tr>`)
    .join('\n');

  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(`<!doctype html><meta charset="utf-8">
  <title>Veil — request headers</title>
  <style>
    body{font:14px/1.5 system-ui,sans-serif;background:#0e1116;color:#e6edf3;margin:0;padding:32px}
    h1{font-size:18px}
    table{border-collapse:collapse;margin-top:16px;width:100%;max-width:900px}
    th{text-align:left;padding:6px 12px 6px 0;color:#9aa7b4;font-weight:500;vertical-align:top;white-space:nowrap}
    td{padding:6px 0;font-family:ui-monospace,monospace;font-size:12px;word-break:break-all}
    tr{border-bottom:1px solid #2a323d}
  </style>
  <h1>Request headers received by your machine</h1>
  <table>${rows}</table>`);
});

server.listen(port, '127.0.0.1', () => {
  console.log(`Veil header echo listening on http://127.0.0.1:${port}`);
});
