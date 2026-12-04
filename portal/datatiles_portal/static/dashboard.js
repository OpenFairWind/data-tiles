/* Administrator dashboard: polls /admin/stats.json and draws dependency-free canvas charts. */
(() => {
  const $ = id => document.getElementById(id);
  const css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  let timer = null;

  const bytes = n => { const u = ['B', 'KiB', 'MiB', 'GiB', 'TiB']; let i = 0; while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; } return `${n.toFixed(i ? 1 : 0)} ${u[i]}`; };
  const duration = s => { const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60); return `${d ? d + 'd ' : ''}${h}h ${m}m`; };
  const set = (id, text) => { $(id).textContent = text; };

  function rows(dl, pairs) {
    dl.replaceChildren(...pairs.flatMap(([label, value]) => {
      const dt = document.createElement('dt'); dt.className = 'col-6 fw-normal text-body-secondary'; dt.textContent = label;
      const dd = document.createElement('dd'); dd.className = 'col-6 mb-1 text-end'; dd.textContent = value ?? '—';
      return [dt, dd];
    }));
  }

  function table(id, items) {
    const body = $(id);
    const max = Math.max(1, ...items.map(i => i.count));
    body.replaceChildren(...items.map(item => {
      const tr = document.createElement('tr');
      const name = document.createElement('td'); name.className = 'text-truncate'; name.style.maxWidth = '12rem'; name.textContent = item.name; name.title = item.name;
      const bar = document.createElement('td'); bar.style.width = '40%';
      bar.innerHTML = '<div class="progress" style="height:6px"><div class="progress-bar"></div></div>';
      bar.querySelector('.progress-bar').style.width = `${100 * item.count / max}%`;
      bar.querySelector('.progress-bar').style.background = css('--dt-primary');
      const count = document.createElement('td'); count.className = 'text-end'; count.textContent = item.count.toLocaleString();
      tr.append(name, bar, count);
      return tr;
    }));
    if (!items.length) body.innerHTML = '<tr><td class="text-body-secondary">No data</td></tr>';
  }

  function chart(canvas, series, keys, colors) {
    const ratio = window.devicePixelRatio || 1, w = canvas.clientWidth, h = canvas.clientHeight;
    canvas.width = w * ratio; canvas.height = h * ratio;
    const ctx = canvas.getContext('2d'); ctx.scale(ratio, ratio); ctx.clearRect(0, 0, w, h);
    const pad = { l: 48, r: 10, t: 10, b: 22 }, iw = w - pad.l - pad.r, ih = h - pad.t - pad.b;
    const max = Math.max(1, ...series.flatMap(p => keys.map(k => p[k])));
    ctx.font = '11px system-ui'; ctx.fillStyle = css('--bs-secondary-color') || '#777'; ctx.strokeStyle = css('--dt-border') || '#ddd';
    for (let i = 0; i <= 4; i++) {
      const y = pad.t + ih - ih * i / 4; ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(w - pad.r, y); ctx.stroke();
      ctx.fillText((max * i / 4).toFixed(max < 10 ? 1 : 0), 4, y + 4);
    }
    if (series.length > 1) {
      const first = new Date(series[0].t * 1000), last = new Date(series.at(-1).t * 1000);
      const fmt = d => d.toISOString().slice(series.at(-1).t - series[0].t > 86400 ? 5 : 11, 16).replace('T', ' ');
      ctx.fillText(fmt(first), pad.l, h - 6); const text = fmt(last); ctx.fillText(text, w - pad.r - ctx.measureText(text).width, h - 6);
    }
    keys.forEach((key, index) => {
      ctx.beginPath(); ctx.strokeStyle = colors[index]; ctx.lineWidth = 2;
      series.forEach((p, i) => { const x = pad.l + (series.length > 1 ? iw * i / (series.length - 1) : 0), y = pad.t + ih - ih * p[key] / max; i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
      ctx.stroke();
      ctx.fillStyle = colors[index]; ctx.fillRect(pad.l + 8 + index * 90, pad.t, 10, 10);
      ctx.fillStyle = css('--bs-body-color'); ctx.fillText(key.replace('_ms', ''), pad.l + 22 + index * 90, pad.t + 9);
    });
  }

  async function refresh() {
    let data;
    try {
      const response = await fetch(`/admin/stats.json?window=${$('window').value}`, { credentials: 'same-origin', cache: 'no-store' });
      if (!response.ok) throw new Error(response.status);
      data = await response.json();
    } catch (error) { set('updated', `refresh failed (${error.message})`); return; }
    const r = data.requests, host = data.host, up = data.upstream, acc = data.accounts;
    set('k-total', r.total.toLocaleString()); set('k-rps', r.rps.toFixed(2));
    set('k-p50', `${r.p50_ms} ms`); set('k-p95', `${r.p95_ms} ms`); set('k-p99', `${r.p99_ms} ms`);
    set('k-errors', `${(r.error_rate * 100).toFixed(2)} %`); set('k-bytes', bytes(r.bytes_out));
    set('k-clients', r.unique_clients.toLocaleString()); set('k-keys', r.active_keys.toLocaleString()); set('k-limited', r.rate_limited.toLocaleString());
    set('bucket', `${Math.round(r.bucket / 60)}-minute intervals · avg ${r.avg_ms} ms (upstream ${r.avg_upstream_ms} ms)`);
    chart($('chartRequests'), r.series, ['requests', 'errors'], [css('--dt-primary'), css('--dt-danger')]);
    chart($('chartLatency'), r.series, ['avg_ms', 'max_ms'], [css('--dt-info'), css('--dt-warning')]);
    const m = up.metrics || {};
    rows($('upstream'), [
      ['Endpoint', up.url], ['Version', up.version], ['Health', up.health?.status ? `${up.health.status} · ${up.health.ms} ms` : up.health?.error],
      ['Readiness', up.ready?.status ? `${up.ready.status} · ${up.ready.ms} ms` : up.ready?.error],
      ['Render threads / worker', up.render_threads_per_worker], ['Max in-flight / worker', up.max_inflight_renders_per_worker],
      ['Worker requests', m.datatiles_requests], ['Worker renders', m.datatiles_renders], ['Worker in-flight', m.datatiles_inflight],
      ['Worker rejections', m.datatiles_rejections],
    ]);
    const memory = host.memory ? `${bytes(host.memory.total - host.memory.available)} / ${bytes(host.memory.total)}` : '—';
    const disks = Object.entries(host.disks || {}).map(([label, d]) => [`Disk ${label}`, d.error ? d.error : `${bytes(d.used)} / ${bytes(d.total)} (${(100 * d.used / d.total).toFixed(0)} %)`]);
    rows($('host'), [['CPUs', host.cpu_count], ['Load 1/5/15 min', host.load_avg ? host.load_avg.join(' / ') : '—'], ['Memory used', memory],
      ['Portal process RSS', host.process_rss ? bytes(host.process_rss) : '—'], ['Portal uptime', duration(host.uptime_s)], ...disks,
      ['Log queue / dropped', `${r.queued_log_entries} / ${r.dropped_log_entries}`]]);
    rows($('accounts'), [['Users', acc.users], ['Active', acc.users_active], ['Unverified', acc.users_unverified],
      ...Object.entries(acc.keys).map(([status, n]) => [`Keys ${status}`, n])]);
    for (const id of ['top_products', 'top_variables', 'top_kinds', 'top_access', 'top_keys', 'top_clients']) table(id, r[id]);
    table('status_classes', Object.entries(r.status_classes).map(([name, count]) => ({ name, count })));
    set('updated', `updated ${new Date(data.generated_at * 1000).toLocaleTimeString()}`);
  }

  function schedule() { clearInterval(timer); if ($('auto').checked) timer = setInterval(() => { if (!document.hidden) refresh(); }, 10000); }
  $('window').addEventListener('change', refresh);
  $('auto').addEventListener('change', schedule);
  window.addEventListener('resize', () => refresh());
  refresh(); schedule();
})();
