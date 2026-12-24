/**
 * Penjaga URL untuk semua fetch sisi server yang alamatnya datang dari browser.
 *
 * Tanpa ini, siapa pun yang bisa memanggil API kita bisa menyuruh server menembak
 * alamat jaringan internal (mis. 169.254.169.254 milik cloud metadata) dan
 * memulangkan isinya lewat teks artikel atau gambar di PDF.
 *
 * Pemeriksaan nama host saja TIDAK CUKUP: `localtest.me` dan `*.nip.io` adalah
 * nama biasa yang resolve ke 127.0.0.1. Karena itu alamatnya di-resolve dulu,
 * lalu nomor IP hasilnya yang diperiksa.
 *
 * Satu berkas supaya tidak ada route yang lupa memakainya — /api/export dulu lupa.
 */
import { lookup } from 'node:dns/promises';

// ---------- pemeriksaan nomor IP ----------

const keAngka = (v4: string) =>
  v4.split('.').reduce((n, oktet) => n * 256 + Number(oktet), 0) >>> 0;

const dalamBlok = (ip: number, blok: string) => {
  const [alamat, bit] = blok.split('/');
  const topeng = Number(bit) === 0 ? 0 : (0xffffffff << (32 - Number(bit))) >>> 0;
  return (ip & topeng) >>> 0 === (keAngka(alamat) & topeng) >>> 0;
};

/** Rentang yang tidak boleh disentuh dari internet publik. */
const BLOK_V4 = [
  '0.0.0.0/8',        // "alamat ini"
  '10.0.0.0/8',       // privat
  '100.64.0.0/10',    // CGNAT
  '127.0.0.0/8',      // loopback
  '169.254.0.0/16',   // link-local & metadata cloud
  '172.16.0.0/12',    // privat
  '192.0.0.0/24',     // IETF
  '192.0.2.0/24',     // dokumentasi TEST-NET-1
  '192.88.99.0/24',   // 6to4 relay anycast
  '192.168.0.0/16',   // privat
  '198.18.0.0/15',    // benchmark
  '198.51.100.0/24',  // dokumentasi TEST-NET-2
  '203.0.113.0/24',   // dokumentasi TEST-NET-3
  '224.0.0.0/4',      // multicast
  '240.0.0.0/4',      // dicadangkan
];

function ipv4Ketat(v4: string): boolean {
  const bagian = v4.split('.');
  if (bagian.length !== 4) return false;
  return bagian.every((oktet) => /^(?:0|[1-9]\d{0,2})$/.test(oktet) && Number(oktet) <= 255);
}

export function ipTerlarang(ip: string): boolean {
  const bersih = ip.replace(/^\[|\]$/g, '').toLowerCase();
  if (!bersih || bersih.includes('%')) return true;

  if (bersih.includes(':')) {
    const v4Terpeta = bersih.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (v4Terpeta) return ipTerlarang(v4Terpeta[1]);
    if (bersih === '::' || bersih === '::1') return true;          // loopback
    if (/^f[cd]/.test(bersih)) return true;                        // ULA fc00::/7
    if (/^fe[89ab]/.test(bersih)) return true;                     // link-local fe80::/10
    if (/^2001:(?:0?db8:|0{1,4}:|:)/.test(bersih)) return true;     // dokumentasi & Teredo (termasuk bentuk terkompresi 2001::1)
    if (/^2001:0{0,3}2:/.test(bersih)) return true;                // benchmarking 2001:2::/48
    if (/^2001:0{0,2}[12][0-9a-f]:/.test(bersih)) return true;     // ORCHID / ORCHIDv2 2001:10::/28 & 2001:20::/28
    if (/^2002:/.test(bersih)) return true;                        // 6to4 (dapat menyelundupkan IPv4 privat)
    return !/^[23]/.test(bersih);                                  // selain global unicast: tolak
  }

  if (!ipv4Ketat(bersih)) return true;                             // bukan IPv4 desimal ketat 0..255
  return BLOK_V4.some((b) => dalamBlok(keAngka(bersih), b));
}

// ---------- pemeriksaan alamat ----------

/**
 * Pemeriksaan bentuk saja — murah, dipakai route untuk menolak lebih awal
 * dengan HTTP 400. Penegakan sebenarnya ada di fetchAman().
 */
export function urlAman(u: unknown): u is string {
  if (typeof u !== 'string') return false;
  try {
    const parsed = new URL(u);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    return !parsed.hostname.includes('%');
  } catch {
    return false;
  }
}

export const BATAS_DNS = 5000;

/**
 * dns.lookup() memakai resolver sistem operasi: tidak punya batas waktu sendiri
 * dan TIDAK menuruti AbortSignal milik pemanggil. Kalau resolvernya menggantung,
 * pemeriksaan ini ikut menggantung tanpa batas — batas 12 detik di extractor
 * baru berlaku setelah fetch dimulai. Karena itu dibatasi di sini.
 */
export async function lookupBerbatas(host: string, batas = BATAS_DNS) {
  let jam: NodeJS.Timeout;
  const kehabisanWaktu = new Promise<never>((_, tolak) => {
    jam = setTimeout(() => tolak(new Error('DNS kehabisan waktu')), batas);
    jam.unref?.();
  });
  try {
    return await Promise.race([lookup(host, { all: true }), kehabisanWaktu]);
  } finally {
    clearTimeout(jam!);
  }
}

/**
 * Bentuk + hasil resolve DNS. Ditolak kalau SATU saja alamatnya masuk rentang terlarang.
 *
 * FAIL-CLOSED: apa pun yang salah — domain tidak ada, DNS mati, DNS lambat,
 * jaringan putus — hasilnya `false`. Tidak pernah "ya sudah, lanjut saja".
 */
export async function alamatAman(u: string, batasDns = BATAS_DNS): Promise<boolean> {
  if (!urlAman(u)) return false;
  const { hostname } = new URL(u);
  const polos = hostname.replace(/^\[|\]$/g, '');

  // IP literal: langsung periksa, tidak perlu DNS.
  if (/^[\d.]+$/.test(polos) || polos.includes(':')) return !ipTerlarang(polos);

  try {
    const hasil = await lookupBerbatas(polos, batasDns);
    return hasil.length > 0 && !hasil.some((a) => ipTerlarang(a.address));
  } catch {
    return false;   // tidak bisa di-resolve = tidak dipakai
  }
}

/**
 * Pengganti fetch() untuk semua alamat yang datang dari browser.
 * Redirect diikuti manual supaya TIAP lompatan diperiksa — host yang diizinkan
 * tidak bisa dipakai sebagai batu loncatan ke 169.254.169.254.
 *
 * ponytail: masih ada celah DNS rebinding (alamat bisa berubah antara pemeriksaan
 * dan fetch). Menutupnya perlu menyambung langsung ke IP hasil resolve sambil
 * mengirim header Host — kerjakan kalau alat ini pernah dibuka ke jaringan luar.
 */
export async function fetchAman(
  url: string,
  init: RequestInit = {},
  maksLompatan = 4,
): Promise<Response> {
  let kini = url;
  const originAwal = (() => {
    try {
      return new URL(url).origin;
    } catch {
      return null;
    }
  })();
  let reqInit: RequestInit = { ...init };
  let kredensialDihapus = false;

  for (let i = 0; i <= maksLompatan; i++) {
    if (!(await alamatAman(kini))) throw new Error('alamat tidak diizinkan');

    if (i > 0 && originAwal) {
      const nextOrigin = new URL(kini).origin;
      if (nextOrigin !== originAwal) kredensialDihapus = true;
      if (kredensialDihapus && reqInit.headers) {
        const sanitized = new Headers(reqInit.headers);
        sanitized.delete('authorization');
        sanitized.delete('proxy-authorization');
        sanitized.delete('cookie');
        reqInit = { ...reqInit, headers: sanitized };
      }
    }

    const res = await fetch(kini, { ...reqInit, redirect: 'manual' });
    if (res.status < 300 || res.status > 399) return res;

    const tujuan = res.headers.get('location');
    if (!tujuan) return res;
    void res.body?.cancel();

    // Ikuti standar Fetch untuk redirect: 303 (selain GET/HEAD) dan 301/302 pada POST beralih ke GET tanpa body.
    const methodUpper = (reqInit.method ?? 'GET').toUpperCase();
    const shouldDowngradeToGet =
      (res.status === 303 && methodUpper !== 'GET' && methodUpper !== 'HEAD') ||
      ((res.status === 301 || res.status === 302) && methodUpper === 'POST');
    if (shouldDowngradeToGet) {
      const nextHeaders = reqInit.headers ? new Headers(reqInit.headers) : undefined;
      nextHeaders?.delete('content-type');
      nextHeaders?.delete('content-length');
      nextHeaders?.delete('content-encoding');
      nextHeaders?.delete('content-language');
      nextHeaders?.delete('content-location');
      reqInit = {
        ...reqInit,
        method: 'GET',
        body: undefined,
        ...(nextHeaders ? { headers: nextHeaders } : {}),
      };
    }

    kini = new URL(tujuan, kini).href;
  }

  throw new Error('terlalu banyak pengalihan');
}
