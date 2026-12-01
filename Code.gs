const P = PropertiesService.getScriptProperties(), C = CacheService.getScriptCache();
const HEAD = {
  Master_RA: ['NSM', 'Nama Madrasah', 'Jenjang', 'Kecamatan'],
  Pendaftaran: ['Kode', 'Waktu', 'NSM', 'Madrasah', 'Kecamatan', 'Nama', 'Jabatan', 'No HP', 'ID Sesi'],
  Jadwal: ['ID', 'Nama Sesi', 'Tanggal', 'Mulai', 'Selesai', 'Tempat', 'Kapasitas']
};
const sh = n => SpreadsheetApp.getActive().getSheetByName(n);
const rows = n => sh(n).getDataRange().getDisplayValues().slice(1).filter(r => r[0]);

// Jalankan SEKALI dari editor: membuat sheet + akun admin default
function setup() {
  const ss = SpreadsheetApp.getActive();
  for (const n in HEAD) {
    const s = ss.getSheetByName(n) || ss.insertSheet(n);
    s.getRange(1, 1, 1, HEAD[n].length).setValues([HEAD[n]]).setFontWeight('bold');
    s.getRange(2, 1, s.getMaxRows() - 1, HEAD[n].length).setNumberFormat('@');
    s.setFrozenRows(1);
  }
  if (!P.getProperty('ADMIN_USER')) P.setProperties({ ADMIN_USER: 'admin', ADMIN_PASS: 'admin123', OPEN: 'true' });
}

function doGet(e) {
  const page = e && e.parameter && e.parameter.page === 'admin' ? 'admin' : 'daftar';
  const html = HtmlService.createHtmlOutputFromFile('Index').getContent().replace('__PAGE__', page);
  return HtmlService.createHtmlOutput(html).setTitle('Pendaftaran Pelatihan RDM')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

/* ---------- Publik ---------- */
function getInit() {
  return {
    buka: P.getProperty('OPEN') === 'true',
    ras: rows('Master_RA').map(r => [r[0], r[1], r[3]]),
    taken: rows('Pendaftaran').map(r => r[2])
  };
}

function daftar(d) {
  const nama = (d.nama || '').trim(), jab = (d.jabatan || '').trim();
  const hp = String(d.hp || '').replace(/\D/g, '').replace(/^62/, '0');
  if (nama.length < 3 || !jab) throw new Error('Nama dan jabatan wajib diisi');
  if (!/^08\d{8,12}$/.test(hp)) throw new Error('Nomor HP tidak valid (contoh: 081234567890)');
  if (P.getProperty('OPEN') !== 'true') throw new Error('Pendaftaran sedang ditutup');
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const ra = rows('Master_RA').find(r => r[0] === String(d.nsm));
    if (!ra) throw new Error('Madrasah tidak ditemukan');
    if (rows('Pendaftaran').some(r => r[2] === ra[0]))
      throw new Error('RA ini sudah terdaftar. Satu RA hanya dapat mendaftarkan satu peserta.');
    const n = (+P.getProperty('N') || 0) + 1; P.setProperty('N', n);
    const kode = 'RDM-' + Utilities.formatString('%03d', n);
    sh('Pendaftaran').appendRow([kode, Utilities.formatDate(new Date(), 'Asia/Jakarta', 'yyyy-MM-dd HH:mm'),
      ra[0], ra[1], ra[3], nama, jab, hp, '']);
    return { kode, ra: ra[1] };
  } finally { lock.releaseLock(); }
}

/* ---------- Admin ---------- */
function login(u, p) {
  if (+C.get('fail') >= 5) throw new Error('Terlalu banyak percobaan, coba lagi 10 menit lagi');
  if (u === P.getProperty('ADMIN_USER') && p === P.getProperty('ADMIN_PASS')) {
    const t = Utilities.getUuid(); C.put('t' + t, '1', 21600); return t;
  }
  C.put('fail', String((+C.get('fail') || 0) + 1), 600);
  throw new Error('Username atau password salah');
}
const auth = t => { if (!t || !C.get('t' + t)) throw new Error('AUTH'); };
function mut(t, f) {
  auth(t); const l = LockService.getScriptLock(); l.waitLock(20000);
  try { return f(); } finally { l.releaseLock(); }
}
function del(n, c, v) {
  const s = sh(n), d = s.getDataRange().getDisplayValues();
  for (let i = d.length - 1; i > 0; i--) if (d[i][c] === v) { s.deleteRow(i + 1); return; }
}

function adminData(t) {
  auth(t);
  return { buka: P.getProperty('OPEN') === 'true', master: rows('Master_RA'), pend: rows('Pendaftaran'), jadwal: rows('Jadwal') };
}
function setBuka(t, b) { auth(t); P.setProperty('OPEN', String(!!b)); }

function saveSesi(t, s) {
  return mut(t, () => {
    if (!s.nama || !s.tgl || !s.mulai || !s.selesai || !s.tempat || !(+s.kap > 0)) throw new Error('Lengkapi semua data sesi');
    sh('Jadwal').appendRow(['S' + Date.now(), s.nama, s.tgl, s.mulai, s.selesai, s.tempat, String(s.kap)]);
  });
}
function delSesi(t, id) {
  return mut(t, () => {
    del('Jadwal', 0, id);
    const s = sh('Pendaftaran'), r = s.getLastRow();
    if (r > 1) {
      const rg = s.getRange(2, 9, r - 1, 1);
      rg.setValues(rg.getValues().map(x => [x[0] === id ? '' : x[0]]));
    }
  });
}
function delDaftar(t, kode) { return mut(t, () => del('Pendaftaran', 0, kode)); }

// id kosong = lepas jadwal
function assign(t, kodes, id) {
  return mut(t, () => {
    const s = sh('Pendaftaran'), d = s.getDataRange().getDisplayValues().slice(1);
    if (id) {
      const j = rows('Jadwal').find(r => r[0] === id);
      if (!j) throw new Error('Sesi tidak ditemukan');
      const ada = d.filter(r => r[8] === id && !kodes.includes(r[0])).length;
      if (ada + kodes.length > +j[6]) throw new Error('Melebihi kapasitas sesi (' + j[6] + ' orang)');
    }
    if (d.length) s.getRange(2, 9, d.length, 1).setValues(d.map(r => [kodes.includes(r[0]) ? id : r[8]]));
  });
}

// Penjadwalan kolektif: o = {kecs:[], sesi:[]}. Kosong = semua. Peserta diurutkan per kecamatan lalu diisi ke sesi sampai kapasitas penuh.
function autoAssign(t, o) {
  return mut(t, () => {
    const s = sh('Pendaftaran'), d = s.getDataRange().getDisplayValues().slice(1);
    const js = rows('Jadwal').filter(j => !o.sesi.length || o.sesi.includes(j[0])).sort((a, b) => (a[2] + a[3]).localeCompare(b[2] + b[3]));
    if (!js.length) throw new Error('Pilih minimal satu sesi');
    const free = js.map(j => ({ id: j[0], n: +j[6] - d.filter(r => r[8] === j[0]).length }));
    const cand = d.filter(r => !r[8] && (!o.kecs.length || o.kecs.includes(r[4])))
      .sort((a, b) => a[4].localeCompare(b[4]) || a[3].localeCompare(b[3]));
    const map = {}; let i = 0, done = 0;
    for (const r of cand) {
      while (i < free.length && free[i].n <= 0) i++;
      if (i >= free.length) break;
      map[r[0]] = free[i].id; free[i].n--; done++;
    }
    if (done) s.getRange(2, 9, d.length, 1).setValues(d.map(r => [map[r[0]] || r[8]]));
    return { done, left: cand.length - done };
  });
}

// Admin: tambah pendaftar langsung. Satu RA boleh lebih dari satu peserta, dan tetap bisa dipakai saat pendaftaran ditutup.
function adminTambah(t, d) {
  return mut(t, () => {
    const ra = rows('Master_RA').find(r => r[0] === String(d.nsm));
    if (!ra) throw new Error('Madrasah tidak ditemukan');
    const ps = d.peserta || [];
    if (!ps.length) throw new Error('Isi minimal satu peserta');
    if (ps.length > 20) throw new Error('Maksimal 20 peserta sekali input');
    const seen = new Set(rows('Pendaftaran').filter(r => r[2] === ra[0]).map(r => (r[5] + '|' + r[7]).toLowerCase()));
    const now = Utilities.formatDate(new Date(), 'Asia/Jakarta', 'yyyy-MM-dd HH:mm'), out = [];
    let n = +P.getProperty('N') || 0;
    ps.forEach((p, i) => {
      const no = 'Peserta ' + (i + 1) + ': ';
      const nama = String(p.nama || '').trim(), jab = String(p.jabatan || '').trim();
      const hp = String(p.hp || '').replace(/\D/g, '').replace(/^62/, '0');
      if (nama.length < 3 || !jab) throw new Error(no + 'nama dan jabatan wajib diisi');
      if (!/^08\d{8,12}$/.test(hp)) throw new Error(no + 'nomor HP tidak valid (contoh: 081234567890)');
      const key = (nama + '|' + hp).toLowerCase();
      if (seen.has(key)) throw new Error(no + nama + ' sudah terdaftar di RA ini');
      seen.add(key);
      out.push(['RDM-' + Utilities.formatString('%03d', ++n), now, ra[0], ra[1], ra[3], nama, jab, hp, '']);
    });
    const s = sh('Pendaftaran');
    s.getRange(s.getLastRow() + 1, 1, out.length, 9).setNumberFormat('@').setValues(out);
    P.setProperty('N', String(n));
    return { ra: ra[1], kodes: out.map(r => r[0]) };
  });
}
