'use strict';

const fs = require('fs');
const os = require('os');

function readCpuTimes() {
  const cpus = os.cpus() || [];
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    const t = (cpu && cpu.times) || {};
    idle += Number(t.idle) || 0;
    total += (Number(t.user) || 0) + (Number(t.nice) || 0) + (Number(t.sys) || 0) + (Number(t.irq) || 0) + (Number(t.idle) || 0);
  }
  return { idle, total };
}

function readLinuxMem() {
  try {
    const txt = fs.readFileSync('/proc/meminfo', 'utf8');
    const get = (key) => {
      const m = new RegExp('^' + key + ':\\s+(\\d+)\\s+kB', 'm').exec(txt);
      return m ? Number(m[1]) * 1024 : 0;
    };
    const total = get('MemTotal');
    const available = get('MemAvailable') || get('MemFree');
    if (total > 0) return { total, available };
  } catch { /* pas Linux */ }
  return null;
}

function clampPct(n) {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, Math.round(n * 10) / 10));
}

function humanBytes(n) {
  const v = Number(n) || 0;
  const units = ['o', 'Ko', 'Mo', 'Go', 'To'];
  let i = 0;
  let x = v;
  while (x >= 1024 && i < units.length - 1) { x /= 1024; i++; }
  return `${x >= 100 || i === 0 ? Math.round(x) : x.toFixed(1)} ${units[i]}`;
}

function createMetrics(dataDir) {
  let prev = readCpuTimes();
  let lastCpu = 0;

  function sampleCpu() {
    const next = readCpuTimes();
    const dTotal = next.total - prev.total;
    const dIdle = next.idle - prev.idle;
    prev = next;
    if (dTotal > 0) {
      lastCpu = clampPct((1 - dIdle / dTotal) * 100);
    }
    return lastCpu;
  }

  function memory() {
    let total = os.totalmem();
    let free = os.freemem();
    const linux = readLinuxMem();
    if (linux) {
      total = linux.total;
      free = linux.available;
    }
    const used = Math.max(0, total - free);
    return {
      totalBytes: total,
      usedBytes: used,
      freeBytes: free,
      percent: total > 0 ? clampPct((used / total) * 100) : 0,
      totalLabel: humanBytes(total),
      usedLabel: humanBytes(used),
      freeLabel: humanBytes(free),
    };
  }

  function disk() {
    try {
      const st = fs.statfsSync(dataDir);
      const bsize = Number(st.bsize) || 0;
      const total = bsize * Number(st.blocks);
      const free = bsize * Number(st.bavail != null ? st.bavail : st.bfree);
      const used = Math.max(0, total - free);
      return {
        totalBytes: total,
        usedBytes: used,
        freeBytes: free,
        percent: total > 0 ? clampPct((used / total) * 100) : 0,
        totalLabel: humanBytes(total),
        usedLabel: humanBytes(used),
        freeLabel: humanBytes(free),
      };
    } catch {
      return null;
    }
  }

  function networkAddresses() {
    const out = [];
    try {
      const ifaces = os.networkInterfaces();
      for (const [name, addrs] of Object.entries(ifaces)) {
        for (const a of addrs || []) {
          if (a && a.family === 'IPv4' && !a.internal) out.push({ iface: name, address: a.address });
        }
      }
    } catch { /* ignore */ }
    return out.slice(0, 6);
  }

  function snapshot() {
    const cpus = os.cpus() || [];
    const mem = memory();
    const dsk = disk();
    return {
      cpuPercent: sampleCpu(),
      cpuCores: cpus.length,
      cpuModel: (cpus[0] && cpus[0].model) ? String(cpus[0].model).trim() : 'Inconnu',
      loadAvg: os.loadavg().map(n => Math.round(n * 100) / 100),
      memory: mem,
      disk: dsk,
      uptimeSec: Math.round(os.uptime()),
      processUptimeSec: Math.round(process.uptime()),
      hostname: os.hostname(),
      platform: process.platform,
      arch: process.arch,
      osRelease: os.release(),
      nodeVersion: process.version,
      addresses: networkAddresses(),
    };
  }

  return { snapshot, sampleCpu, memory, disk };
}

module.exports = { createMetrics, humanBytes };
