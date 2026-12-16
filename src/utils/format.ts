import type {
  AddOn,
  BahanBaku,
  HoldOrder,
  Karyawan,
  Kategori,
  LogStok,
  MenuAddOnCrossRef,
  MenuItem,
  PengeluaranKas,
  Profile,
  ResepAddOn,
  ResepMenu,
  ShiftKasir,
  Transaksi,
  WasteLog,
} from '../lib/supabase';
export {
  getExplicitOrderNumber,
  resolveOrderNumber,
  type OrderNumberFields,
} from '../lib/supabase';

export function formatRupiah(amount: number | null | undefined): string {
  const num = Number(amount ?? 0);
  if (!Number.isFinite(num)) return 'Rp 0';
  const sign = num < 0 ? '-' : '';
  const abs = Math.round(Math.abs(num));
  return `${sign}Rp ${abs.toLocaleString('id-ID')}`;
}

export function formatSignedRupiah(amount: number | null | undefined): string {
  const num = Number(amount ?? 0);
  if (!Number.isFinite(num) || Math.round(num) === 0) return 'Rp 0';
  const sign = num > 0 ? '+' : '-';
  const abs = Math.round(Math.abs(num));
  return `${sign}Rp ${abs.toLocaleString('id-ID')}`;
}

export function formatNumber(amount: number | null | undefined): string {
  const num = Number(amount ?? 0);
  if (!Number.isFinite(num)) return '0';
  return num.toLocaleString('id-ID', { maximumFractionDigits: 2 });
}

/**
 * Normalizes Unix timestamp (supports both seconds and milliseconds from Android POS)
 */
export function normalizeTimestamp(ts: number | string | null | undefined): number {
  const num = Number(ts ?? 0);
  if (!Number.isFinite(num) || num <= 0) return 0;
  // Timestamps < 1 trillion are in seconds
  return num < 1_000_000_000_000 ? num * 1000 : num;
}

export function getSortableTimeMs(value: unknown): number {
  if (typeof value === 'number') return normalizeTimestamp(value);
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return 0;
    const numeric = Number(trimmed);
    if (Number.isFinite(numeric) && numeric > 0) return normalizeTimestamp(numeric);
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

export function formatDateTime(ts: number | string | null | undefined): string {
  const ms = getSortableTimeMs(ts);
  if (!ms) return '-';
  return new Intl.DateTimeFormat('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(ms));
}

export function formatElapsedDuration(ts: number | string | null | undefined): string {
  const ms = getSortableTimeMs(ts);
  if (!ms) return '-';
  const diffMs = Math.max(0, Date.now() - ms);
  const totalMinutes = Math.floor(diffMs / 60_000);
  if (totalMinutes < 1) return 'Baru saja';
  if (totalMinutes < 60) return `${totalMinutes} mnt`;
  const totalHours = Math.floor(totalMinutes / 60);
  const remMinutes = totalMinutes % 60;
  if (totalHours < 24) {
    return remMinutes > 0 ? `${totalHours} jam ${remMinutes} mnt` : `${totalHours} jam`;
  }
  const days = Math.floor(totalHours / 24);
  const remHours = totalHours % 24;
  return remHours > 0 ? `${days} hari ${remHours} jam` : `${days} hari`;
}

export function toLocalDateInput(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function parseLocalDateBoundary(dateStr: string, endOfDay: boolean): number | null {
  if (!dateStr) return null;
  const [y, m, d] = dateStr.split('-').map(Number);
  if (!y || !m || !d) return null;
  return endOfDay
    ? new Date(y, m - 1, d, 23, 59, 59, 999).getTime()
    : new Date(y, m - 1, d, 0, 0, 0, 0).getTime();
}

export function formatDateKey(ts: number | string | null | undefined): string {
  const ms = getSortableTimeMs(ts);
  if (!ms) return '';
  const d = new Date(ms);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function formatHourKey(ts: number | string | null | undefined): string {
  const ms = getSortableTimeMs(ts);
  if (!ms) return '';
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:00`;
}

export function formatShortDateLabel(dateKey: string): string {
  if (!dateKey) return '';
  if (/^\d{2}:\d{2}$/.test(dateKey)) return dateKey;
  const [y, m, d] = dateKey.split('-').map(Number);
  if (!y || !m || !d) return dateKey;
  return new Intl.DateTimeFormat('id-ID', {
    day: '2-digit',
    month: 'short',
  }).format(new Date(y, m - 1, d));
}

export type PaymentCategory = 'Tunai' | 'QRIS' | 'Transfer' | 'Lainnya';

export function normalizePaymentMethodCategory(rawMethod: string | null | undefined): PaymentCategory {
  const norm = (rawMethod ?? '').trim().toUpperCase();
  if (!norm || norm === 'TUNAI' || norm === 'CASH' || norm.includes('TUNAI') || norm.includes('CASH')) {
    return 'Tunai';
  }
  if (norm.includes('QRIS') || norm === 'QR' || norm.includes('QR PAY')) {
    return 'QRIS';
  }
  if (
    norm.includes('TRANSFER') ||
    norm.includes('BANK') ||
    norm.includes('BCA') ||
    norm.includes('BRI') ||
    norm.includes('BNI') ||
    norm.includes('MANDIRI') ||
    norm.includes('EDC') ||
    norm.includes('DEBIT')
  ) {
    return 'Transfer';
  }
  return 'Lainnya';
}

export function computeTransaksiFinancials(t: Transaksi): {
  subtotal: number;
  diskon: number;
  keteranganDiskon: string;
  pajak: number;
  service: number;
  pembulatanRupiah: number;
  totalBayar: number;
  totalHpp: number;
  labaKotor: number;
} {
  const totalBayar = Number(t.total_bayar ?? t.total ?? 0);
  const totalHpp = Number(t.total_hpp ?? t.total_modal ?? 0);
  const diskon = Math.max(0, Number(t.diskon ?? 0));
  const keteranganDiskon = (t.keterangan_diskon ?? '').trim();
  const pajak = Number(t.pajak ?? 0);
  const service = Number(t.service ?? t.service_charge ?? 0);
  const rawPembulatan = Number(t.pembulatan_rupiah ?? 0);
  const pembulatanRupiah = Number.isFinite(rawPembulatan) ? rawPembulatan : 0;
  const rawSubtotal = Number(t.subtotal ?? 0);
  const fallbackSubtotal = Math.max(
    0,
    totalBayar - pajak - service - pembulatanRupiah + diskon
  );
  const subtotal = rawSubtotal > 0 ? rawSubtotal : fallbackSubtotal;
  const labaKotor = t.is_void ? 0 : subtotal - diskon - totalHpp;
  return {
    subtotal,
    diskon,
    keteranganDiskon,
    pajak,
    service,
    pembulatanRupiah,
    totalBayar,
    totalHpp,
    labaKotor,
  };
}

export interface ParsedReceiptAddOn {
  id?: string;
  local_id?: number;
  add_on_id?: string;
  add_on_local_id?: number;
  nama: string;
  harga?: number;
  qty?: number;
}

export interface ParsedReceiptItem {
  menu_id?: string;
  menu_local_id?: number;
  nama: string;
  qty: number;
  harga: number;
  subtotal: number;
  hpp?: number;
  pakai_resep?: boolean;
  is_produk_jadi?: boolean;
  catatan?: string;
  add_ons?: ParsedReceiptAddOn[];
}

export function parseTransaksiItems(itemsJson: string | null | undefined): {
  items: ParsedReceiptItem[];
  parseError: boolean;
} {
  if (!itemsJson || !itemsJson.trim()) {
    return { items: [], parseError: false };
  }
  try {
    const parsed = JSON.parse(itemsJson);
    const arr = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.items)
        ? parsed.items
        : [];
    const items: ParsedReceiptItem[] = arr.map((raw: Record<string, unknown>) => {
      const qty = Number(raw.qty ?? raw.jumlah ?? raw.quantity ?? 1) || 1;
      const baseHarga = Number(
        raw.harga ??
          raw.harga_jual ??
          raw.hargaJual ??
          raw.price ??
          raw.unit_price ??
          (raw.hargaMenu !== undefined
            ? Number(raw.hargaMenu ?? 0) + Number(raw.hargaTambahanAddOn ?? 0)
            : 0)
      );
      const harga = Number.isFinite(baseHarga) ? baseHarga : 0;
      const subtotalRaw = Number(raw.subtotal ?? raw.total ?? raw.total_harga ?? 0);
      const subtotal = subtotalRaw > 0 ? subtotalRaw : harga * qty;
      const nama = String(
        raw.nama ?? raw.nama_menu ?? raw.namaMenu ?? raw.menu_name ?? raw.name ?? 'Menu'
      );
      const hppVal = raw.hpp !== undefined ? Number(raw.hpp) : undefined;
      const catatan = raw.catatan ?? raw.note ?? raw.notes;

      const menuIdRaw = raw.menu_id ?? raw.menuId ?? raw.id;
      const menuLocalIdRaw =
        raw.menu_local_id ??
        raw.menuLocalId ??
        raw.local_id ??
        raw.localId ??
        (typeof raw.menuId === 'number' ? raw.menuId : undefined);
      const menuLocalIdNum = Number(menuLocalIdRaw);

      const rawAddOns = Array.isArray(raw.add_ons)
        ? raw.add_ons
        : Array.isArray(raw.addons)
          ? raw.addons
          : Array.isArray(raw.topping)
            ? raw.topping
            : [];

      const parsedAddOnsFromArray: ParsedReceiptAddOn[] = rawAddOns
        .filter((a): a is Record<string, unknown> => Boolean(a && typeof a === 'object'))
        .map((a) => {
          const aoLocalNum = Number(
            a.add_on_local_id ?? a.addOnLocalId ?? a.local_id ?? a.localId
          );
          const aoQty = Number(a.qty ?? a.jumlah ?? 1);
          const aoHarga = Number(a.harga ?? a.harga_tambahan ?? a.price ?? 0);
          return {
            id: typeof a.id === 'string' ? a.id : undefined,
            add_on_id:
              typeof a.add_on_id === 'string'
                ? a.add_on_id
                : typeof a.addOnId === 'string'
                  ? a.addOnId
                  : undefined,
            local_id: Number.isFinite(aoLocalNum) && aoLocalNum > 0 ? aoLocalNum : undefined,
            add_on_local_id:
              Number.isFinite(aoLocalNum) && aoLocalNum > 0 ? aoLocalNum : undefined,
            nama: String(a.nama ?? a.name ?? 'Add-on'),
            harga: Number.isFinite(aoHarga) ? aoHarga : undefined,
            qty: Number.isFinite(aoQty) && aoQty > 0 ? aoQty : 1,
          };
        });

      const addOnsFromSummary: ParsedReceiptAddOn[] =
        parsedAddOnsFromArray.length === 0 &&
        typeof raw.addOnsSummary === 'string' &&
        raw.addOnsSummary.trim()
          ? raw.addOnsSummary
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
              .map((name) => ({ nama: name }))
          : [];

      const addOns =
        parsedAddOnsFromArray.length > 0 ? parsedAddOnsFromArray : addOnsFromSummary;

      const pakaiResepVal =
        typeof raw.pakai_resep === 'boolean'
          ? raw.pakai_resep
          : typeof raw.pakaiResep === 'boolean'
            ? raw.pakaiResep
            : undefined;

      const isProdukJadiVal =
        typeof raw.is_produk_jadi === 'boolean'
          ? raw.is_produk_jadi
          : typeof raw.isProdukJadi === 'boolean'
            ? raw.isProdukJadi
            : undefined;

      return {
        menu_id: typeof menuIdRaw === 'string' ? menuIdRaw : undefined,
        menu_local_id:
          Number.isFinite(menuLocalIdNum) && menuLocalIdNum > 0 ? menuLocalIdNum : undefined,
        nama,
        qty,
        harga: harga > 0 ? harga : qty > 0 ? Math.round(subtotal / qty) : 0,
        subtotal,
        hpp: Number.isFinite(hppVal) ? hppVal : undefined,
        pakai_resep: pakaiResepVal,
        is_produk_jadi: isProdukJadiVal,
        catatan: typeof catatan === 'string' && catatan.trim() ? catatan.trim() : undefined,
        add_ons: addOns.length > 0 ? addOns : undefined,
      };
    });
    return { items, parseError: false };
  } catch {
    return { items: [], parseError: true };
  }
}

export function getLowStockThreshold(satuan: string): number {
  const unit = (satuan || '').trim().toLowerCase();
  if (['gram', 'gr', 'g', 'ml', 'cc'].includes(unit)) return 500;
  if (['kg', 'kilogram', 'l', 'liter', 'ltr', 'galon'].includes(unit)) return 2;
  if (['pack', 'pak', 'botol', 'btl', 'kaleng', 'dus', 'box', 'karton'].includes(unit)) return 3;
  return 10;
}

export function isLowStock(
  stok: number,
  satuan: string,
  customThreshold?: number | null
): boolean {
  const parsedCustom = Number(customThreshold ?? NaN);
  const threshold =
    customThreshold !== undefined &&
    customThreshold !== null &&
    Number.isFinite(parsedCustom) &&
    parsedCustom >= 0
      ? parsedCustom
      : getLowStockThreshold(satuan);
  return Number(stok ?? 0) <= threshold;
}

export function downloadCsv(filename: string, headers: string[], rows: (string | number)[][]): void {
  const escapeCell = (cell: string | number) => {
    const str = String(cell ?? '');
    if (/[",\n\r]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };
  const csvContent =
    '\uFEFF' +
    [headers.map(escapeCell).join(','), ...rows.map((r) => r.map(escapeCell).join(','))].join('\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function downloadJsonBackup(payload: {
  exported_at: string;
  user_email: string;
  profile: Profile | null;
  menus: MenuItem[];
  kategori?: Kategori[];
  karyawan?: Karyawan[];
  bahan_baku: BahanBaku[];
  resep_menu?: ResepMenu[];
  add_ons?: AddOn[];
  resep_add_on?: ResepAddOn[];
  menu_add_on_cross_ref?: MenuAddOnCrossRef[];
  transaksi: Transaksi[];
  pengeluaran_kas?: PengeluaranKas[];
  waste_log?: WasteLog[];
  shift_kasir?: ShiftKasir[];
  log_stok?: LogStok[];
  hold_orders?: HoldOrder[];
}): void {
  const json = JSON.stringify(payload, null, 2);
  const blob = new Blob([json], { type: 'application/json;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const dateStamp = new Date().toISOString().slice(0, 10);
  const storeSlug = (payload.profile?.nama_toko || 'qilo-pos')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', `backup-${storeSlug || 'qilo-pos'}-${dateStamp}.json`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export interface AggregatedProductSale {
  key: string;
  nama: string;
  kategori: string;
  qty: number;
  omzet: number;
  hpp: number;
  profit: number;
}

export function aggregateProductSales(
  transaksiList: Transaksi[],
  menus: MenuItem[]
): AggregatedProductSale[] {
  const prodMap = new Map<string, AggregatedProductSale>();

  for (const trx of transaksiList) {
    if (trx.is_void) continue;
    const { items } = parseTransaksiItems(trx.items_json);
    if (items.length === 0) continue;

    const fin = computeTransaksiFinancials(trx);
    const rawItemsOmzet = items.reduce((sum, it) => sum + Number(it.subtotal ?? 0), 0);

    for (const item of items) {
      const matchedMenu = menus.find(
        (m) =>
          (item.menu_id && m.id === item.menu_id) ||
          (item.menu_local_id && m.local_id === item.menu_local_id) ||
          m.nama.trim().toLowerCase() === item.nama.trim().toLowerCase()
      );
      const nama = (matchedMenu?.nama ?? item.nama ?? 'Menu').trim();
      const kategori = (matchedMenu?.kategori || 'Umum').trim() || 'Umum';
      const key = `${nama.toLowerCase()}::${kategori.toLowerCase()}`;
      const qty = Math.max(0, Number(item.qty ?? 0));
      const itemOmzet = Number(item.subtotal ?? item.harga * qty);

      let itemHpp = 0;
      if (item.hpp !== undefined && Number.isFinite(item.hpp)) {
        itemHpp = Math.max(0, Number(item.hpp)) * qty;
      } else if (matchedMenu && Number(matchedMenu.hpp ?? 0) > 0) {
        itemHpp = Number(matchedMenu.hpp) * qty;
      } else if (fin.totalHpp > 0 && rawItemsOmzet > 0) {
        itemHpp = (fin.totalHpp * itemOmzet) / rawItemsOmzet;
      }

      const existing = prodMap.get(key) ?? {
        key,
        nama,
        kategori,
        qty: 0,
        omzet: 0,
        hpp: 0,
        profit: 0,
      };
      existing.qty += qty;
      existing.omzet += itemOmzet;
      existing.hpp += itemHpp;
      existing.profit += itemOmzet - itemHpp;
      prodMap.set(key, existing);
    }
  }

  return Array.from(prodMap.values());
}

