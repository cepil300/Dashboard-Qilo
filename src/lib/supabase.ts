import { createClient, type RealtimeChannel } from '@supabase/supabase-js';

const FALLBACK_SUPABASE_URL = 'https://rlroqjbuhqgiifszoutz.supabase.co';
const FALLBACK_SUPABASE_ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InJscm9xamJ1aHFnaWlmc3pvdXR6Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTYwODE3OTgsImV4cCI6MjExMTY1Nzc5OH0.6DBM0D25-3onaILhnossbEwHL73hPha-2xjX9VA5GWs';

function resolveSafeSupabaseUrl(rawUrl: unknown): string {
  const candidate = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (candidate) {
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return candidate;
      }
    } catch {
      // Invalid URL in env var; fallback below
    }
  }
  return FALLBACK_SUPABASE_URL;
}

function resolveSafeAnonKey(rawKey: unknown): string {
  const candidate = typeof rawKey === 'string' ? rawKey.trim() : '';
  return candidate || FALLBACK_SUPABASE_ANON_KEY;
}

export const APP_URL = 'https://dashboard.qilopos.web.id';
export const SUPABASE_URL = resolveSafeSupabaseUrl(import.meta.env?.VITE_SUPABASE_URL);
export const SUPABASE_ANON_KEY = resolveSafeAnonKey(import.meta.env?.VITE_SUPABASE_ANON_KEY);

// Cloud pull/push client with Realtime enabled for live Online Menu synchronization
export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
  realtime: {
    params: {
      eventsPerSecond: 10,
    },
  },
});

export const ONLINE_MENU_REALTIME_TABLES = [
  'menus',
  'bahan_baku',
  'kategori',
  'add_ons',
] as const;

export interface OnlineMenuRealtimeEvent {
  table: (typeof ONLINE_MENU_REALTIME_TABLES)[number] | 'profiles';
  eventType: 'INSERT' | 'UPDATE' | 'DELETE';
  newRecord: Record<string, unknown> | null;
  oldRecord: Record<string, unknown> | null;
}

export function subscribeOnlineMenuRealtime(
  ownerId: string,
  onTableChange: (event: OnlineMenuRealtimeEvent) => void
): RealtimeChannel {
  const cleanOwnerId = ownerId.trim();
  let channel = supabase.channel(`online-menu-realtime:${cleanOwnerId}`);

  for (const table of ONLINE_MENU_REALTIME_TABLES) {
    channel = channel.on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table,
        filter: `user_id=eq.${cleanOwnerId}`,
      },
      (payload) => {
        onTableChange({
          table,
          eventType: payload.eventType,
          newRecord:
            payload.new && typeof payload.new === 'object'
              ? (payload.new as Record<string, unknown>)
              : null,
          oldRecord:
            payload.old && typeof payload.old === 'object'
              ? (payload.old as Record<string, unknown>)
              : null,
        });
      }
    );
  }

  channel = channel.on(
    'postgres_changes',
    {
      event: 'UPDATE',
      schema: 'public',
      table: 'profiles',
      filter: `id=eq.${cleanOwnerId}`,
    },
    (payload) => {
      onTableChange({
        table: 'profiles',
        eventType: payload.eventType,
        newRecord:
          payload.new && typeof payload.new === 'object'
            ? (payload.new as Record<string, unknown>)
            : null,
        oldRecord:
          payload.old && typeof payload.old === 'object'
            ? (payload.old as Record<string, unknown>)
            : null,
      });
    }
  );

  return channel.subscribe();
}

export function generateCloudId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

let lastGeneratedLocalId = 0;

export function generateLocalId(): number {
  const now = Date.now();
  lastGeneratedLocalId = now > lastGeneratedLocalId ? now : lastGeneratedLocalId + 1;
  return lastGeneratedLocalId;
}

const QUEUE_CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

export function generateQueueCode(): string {
  let suffix = '';
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(4);
    crypto.getRandomValues(bytes);
    for (let i = 0; i < 4; i += 1) {
      suffix += QUEUE_CODE_ALPHABET[bytes[i] % QUEUE_CODE_ALPHABET.length];
    }
  } else {
    for (let i = 0; i < 4; i += 1) {
      suffix += QUEUE_CODE_ALPHABET[Math.floor(Math.random() * QUEUE_CODE_ALPHABET.length)];
    }
  }
  return `QL-${suffix}`;
}

export type OnlineMenuTheme = 'clean' | 'neobrutalism' | 'botanical';

export function normalizeOnlineMenuTheme(raw: unknown): OnlineMenuTheme {
  const val = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (val === 'neobrutalism' || val === 'neobrutalist' || val === 'neo' || val === 'n') {
    return 'neobrutalism';
  }
  if (
    val === 'botanical' ||
    val === 'forest' ||
    val === 'forest-botanical' ||
    val === 'forest_botanical' ||
    val === 'dirawa' ||
    val === 'b'
  ) {
    return 'botanical';
  }
  return 'clean';
}

export function readOnlineMenuTheme(userId: string): OnlineMenuTheme {
  if (typeof window === 'undefined' || !userId) return 'clean';
  try {
    return normalizeOnlineMenuTheme(window.localStorage.getItem(`qilo_online_menu_theme:${userId}`));
  } catch {
    return 'clean';
  }
}

export function writeOnlineMenuTheme(userId: string, theme: OnlineMenuTheme): void {
  if (typeof window === 'undefined' || !userId) return;
  try {
    window.localStorage.setItem(`qilo_online_menu_theme:${userId}`, theme);
  } catch {
    // Abaikan jika localStorage tidak tersedia
  }
}

export interface Profile {
  id: string;
  store_id?: string | null;
  username?: string | null;
  email?: string | null;
  nama_toko: string | null;
  nama_pemilik?: string | null;
  tagline_toko?: string | null;
  header_struk?: string | null;
  alamat_toko?: string | null;
  telepon_toko?: string | null;
  footer_struk?: string | null;
  lebar_kertas_struk?: string | number | null;
  tampilkan_logo?: boolean | null;
  tampilkan_tagline?: boolean | null;
  tampilkan_alamat?: boolean | null;
  tampilkan_telepon?: boolean | null;
  tampilkan_kasir?: boolean | null;
  tampilkan_footer?: boolean | null;
  pajak_aktif?: boolean | null;
  pajak_persen?: number | null;
  pajak_inklusif?: boolean | null;
  mode_pajak?: string | null;
  service_aktif?: boolean | null;
  service_persen?: number | null;
  service_inklusif?: boolean | null;
  mode_service?: string | null;
  metode_tunai_aktif?: boolean | null;
  tunai_aktif?: boolean | null;
  metode_qris_aktif?: boolean | null;
  qris_aktif?: boolean | null;
  metode_transfer_aktif?: boolean | null;
  transfer_aktif?: boolean | null;
  qris_payload?: string | null;
  payload_qris?: string | null;
  qris_merchant_payload?: string | null;
  qris_static?: string | null;
  bank_nama?: string | null;
  nama_bank?: string | null;
  bank_no_rekening?: string | null;
  no_rekening?: string | null;
  bank_atas_nama?: string | null;
  atas_nama_rekening?: string | null;
  online_menu_aktif?: boolean | null;
  online_order_aktif?: boolean | null;
  online_catatan_aktif?: boolean | null;
  online_meja_wajib?: boolean | null;
  online_catatan_aturan?: string | null;
  online_catatan_placeholder?: string | null;
  online_menu_theme?: OnlineMenuTheme | null;
  owner_pin: string | null;
  pin_owner?: string | null;
  pertanyaan_keamanan?: string | null;
  jawaban_keamanan?: string | null;
  cash_rounding_step?: 0 | 100 | 500 | null;
  cash_rounding_mode?: 'NEAREST' | 'DOWN' | 'UP' | null;
  updated_at: string | null;
}

export interface Karyawan {
  id: string;
  cloud_id?: string | null;
  local_id?: number | null;
  user_id: string;
  nama: string;
  peran?: string | null;
  role?: string | null;
  jabatan?: string | null;
  pin: string;
  aktif?: boolean | null;
  is_active?: boolean | null;
  updated_at?: string | null;
}

export interface Kategori {
  id: string;
  cloud_id?: string | null;
  local_id?: number | null;
  user_id: string;
  nama: string;
  urutan?: number | null;
  updated_at?: string | null;
}

export interface MenuItem {
  id: string;
  cloud_id?: string | null;
  local_id?: number | null;
  user_id: string;
  nama: string;
  kategori: string;
  kategori_id?: string | null;
  kategori_local_id?: number | null;
  harga_jual: number;
  hpp: number;
  harga_modal?: number | null;
  pakai_resep?: boolean | null;
  has_add_on?: boolean | null;
  is_produk_jadi: boolean;
  stok_langsung: number;
  stok?: number | null;
  stok_minimum?: number | null;
  min_stok?: number | null;
  aktif?: boolean | null;
  is_active?: boolean | null;
  is_available?: boolean | null;
  updated_at: string | null;
}

export const DEFAULT_RETAIL_LOW_STOCK_THRESHOLD = 5;

export function getMenuLowStockThreshold(
  menu: Pick<MenuItem, 'stok_minimum' | 'min_stok'> | null | undefined
): number {
  const raw = menu?.stok_minimum ?? menu?.min_stok;
  if (raw === undefined || raw === null) {
    return DEFAULT_RETAIL_LOW_STOCK_THRESHOLD;
  }
  const parsed = Number(raw);
  if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  return DEFAULT_RETAIL_LOW_STOCK_THRESHOLD;
}

function parseOptionalAvailabilityFlag(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') {
    const norm = value.trim().toLowerCase();
    if (['false', '0', 'no', 'off', 'nonaktif'].includes(norm)) return false;
    if (['true', '1', 'yes', 'on', 'aktif'].includes(norm)) return true;
  }
  return null;
}

export function isMenuAvailable(
  menu: Pick<MenuItem, 'is_available' | 'is_active' | 'aktif'> | null | undefined
): boolean {
  if (!menu) return false;
  const availableFlag = parseOptionalAvailabilityFlag(menu.is_available);
  const activeFlag = parseOptionalAvailabilityFlag(menu.is_active);
  const aktifFlag = parseOptionalAvailabilityFlag(menu.aktif);

  if (availableFlag === false || activeFlag === false || aktifFlag === false) {
    return false;
  }
  return true;
}

export const BAHAN_BAKU_CATEGORIES = [
  'Bahan Utama',
  'Pemanis',
  'Syrup & Saus',
  'Bubuk Minuman',
  'Pendukung & Cup',
] as const;

export type BahanBakuCategory = (typeof BAHAN_BAKU_CATEGORIES)[number];

export const DEFAULT_BAHAN_KATEGORI: BahanBakuCategory = 'Bahan Utama';

export function normalizeBahanKategori(kategori?: string | null): string {
  const trimmed = (kategori ?? '').trim();
  return trimmed || DEFAULT_BAHAN_KATEGORI;
}

export const STANDARD_BAHAN_UNITS = [
  'gram',
  'kg',
  'ml',
  'liter',
  'pcs',
  'biji',
  'pack',
  'botol',
  'sachet',
  'lembar',
] as const;

export function normalizeBahanSatuan(
  rawSatuan?: string | null,
  fallback = 'gram'
): string {
  const trimmed = (rawSatuan ?? '').trim();
  if (!trimmed) return fallback;
  const lower = trimmed.toLowerCase();
  if (['gram', 'grams', 'gr', 'g', 'gm'].includes(lower)) return 'gram';
  if (['kg', 'kgs', 'kilogram', 'kilo'].includes(lower)) return 'kg';
  if (['ml', 'cc', 'mililiter', 'milliliter'].includes(lower)) return 'ml';
  if (['l', 'ltr', 'liter', 'litre', 'liters'].includes(lower)) return 'liter';
  if (['pcs', 'pc', 'buah', 'bh', 'unit', 'potong', 'ptg'].includes(lower)) return 'pcs';
  if (['biji', 'bj', 'butir', 'btr'].includes(lower)) return 'biji';
  if (['pack', 'pak', 'pck', 'bungkus', 'bks'].includes(lower)) return 'pack';
  if (['botol', 'btl'].includes(lower)) return 'botol';
  if (['sachet', 'sch', 'saset'].includes(lower)) return 'sachet';
  if (['lembar', 'lbr', 'sheet'].includes(lower)) return 'lembar';
  return lower;
}

export interface BahanBaku {
  id: string;
  cloud_id?: string | null;
  local_id?: number | null;
  user_id: string;
  nama: string;
  kategori?: string | null;
  satuan: string;
  unit?: string | null;
  stok: number;
  stok_minimum?: number | null;
  batas_stok_menipis?: number | null;
  min_stok?: number | null;
  harga_modal_satuan: number;
  harga_beli_per_satuan?: number | null;
  pakai_kemasan: boolean;
  nama_kemasan: string;
  isi_per_kemasan: number;
  updated_at: string | null;
}

export function normalizeBahanBakuFields(raw: Partial<BahanBaku>): {
  pakai_kemasan: boolean;
  nama_kemasan: string;
  isi_per_kemasan: number;
} {
  const pakaiKemasan = Boolean(raw.pakai_kemasan ?? false);
  const namaKemasan = (raw.nama_kemasan ?? '').trim() || 'Kemasan';
  const isiParsed = Number(raw.isi_per_kemasan);
  const isiPerKemasan = Number.isFinite(isiParsed) && isiParsed > 0 ? isiParsed : 1;
  return {
    pakai_kemasan: pakaiKemasan,
    nama_kemasan: namaKemasan,
    isi_per_kemasan: pakaiKemasan ? isiPerKemasan : 1,
  };
}

function getBahanMinStockCacheKey(userId: string): string {
  return `qilo_bahan_min_stock:${userId}`;
}

function getBahanMinStockIdentityKeys(identity: {
  id?: string | null;
  cloud_id?: string | null;
  local_id?: number | null;
}): string[] {
  const keys: string[] = [];
  if (identity.id) keys.push(`id:${identity.id}`);
  if (identity.cloud_id) keys.push(`cloud:${identity.cloud_id}`);
  if (identity.local_id !== undefined && identity.local_id !== null) {
    keys.push(`local:${identity.local_id}`);
  }
  return keys;
}

function readBahanMinStockMap(userId: string): Record<string, number> {
  if (typeof window === 'undefined' || !userId) return {};
  try {
    const raw = window.localStorage.getItem(getBahanMinStockCacheKey(userId));
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, number>) : {};
  } catch {
    return {};
  }
}

export function readBahanMinStockOverride(
  userId: string | null | undefined,
  identity: { id?: string | null; cloud_id?: string | null; local_id?: number | null }
): number | null {
  if (!userId) return null;
  const map = readBahanMinStockMap(userId);
  for (const k of getBahanMinStockIdentityKeys(identity)) {
    const val = Number(map[k]);
    if (k in map && Number.isFinite(val) && val >= 0) {
      return val;
    }
  }
  return null;
}

export function writeBahanMinStockOverride(
  userId: string,
  identity: { id?: string | null; cloud_id?: string | null; local_id?: number | null },
  threshold: number
): void {
  if (typeof window === 'undefined' || !userId) return;
  const cleanVal = Number.isFinite(threshold) && threshold >= 0 ? threshold : 0;
  const map = readBahanMinStockMap(userId);
  for (const k of getBahanMinStockIdentityKeys(identity)) {
    map[k] = cleanVal;
  }
  try {
    window.localStorage.setItem(getBahanMinStockCacheKey(userId), JSON.stringify(map));
  } catch {
    // Abaikan jika storage penuh / mode privat
  }
}

export function clearBahanMinStockOverride(
  userId: string,
  identity: { id?: string | null; cloud_id?: string | null; local_id?: number | null }
): void {
  if (typeof window === 'undefined' || !userId) return;
  const map = readBahanMinStockMap(userId);
  let changed = false;
  for (const k of getBahanMinStockIdentityKeys(identity)) {
    if (k in map) {
      delete map[k];
      changed = true;
    }
  }
  if (!changed) return;
  try {
    window.localStorage.setItem(getBahanMinStockCacheKey(userId), JSON.stringify(map));
  } catch {
    // Abaikan jika storage penuh / mode privat
  }
}

export interface ResepMenu {
  id: string;
  cloud_id?: string | null;
  local_id?: number | null;
  user_id: string;
  menu_id?: string | null;
  menu_local_id?: number | null;
  bahan_id?: string | null;
  bahan_baku_id?: string | null;
  bahan_local_id?: number | null;
  bahan_baku_local_id?: number | null;
  jumlah?: number | null;
  jumlah_pakai?: number | null;
  takaran?: number | null;
  updated_at?: string | null;
}

export interface AddOn {
  id: string;
  cloud_id?: string | null;
  local_id?: number | null;
  user_id: string;
  nama: string;
  harga?: number | null;
  harga_tambahan?: number | null;
  aktif?: boolean | null;
  updated_at?: string | null;
}

export interface ResepAddOn {
  id: string;
  cloud_id?: string | null;
  local_id?: number | null;
  user_id: string;
  add_on_id?: string | null;
  add_on_local_id?: number | null;
  bahan_id?: string | null;
  bahan_baku_id?: string | null;
  bahan_local_id?: number | null;
  bahan_baku_local_id?: number | null;
  jumlah?: number | null;
  jumlah_pakai?: number | null;
  takaran?: number | null;
  updated_at?: string | null;
}

export interface MenuAddOnCrossRef {
  id: string;
  cloud_id?: string | null;
  local_id?: number | null;
  user_id: string;
  menu_id?: string | null;
  menu_local_id?: number | null;
  add_on_id?: string | null;
  add_on_local_id?: number | null;
  updated_at?: string | null;
}

export interface Transaksi {
  id: string;
  cloud_id?: string | null;
  local_id?: number | null;
  user_id: string;
  no_order?: string | null;
  nomor_order?: string | null;
  order_number?: string | null;
  kode_antrean?: string | null;
  no_transaksi?: string | null;
  nomor_struk?: string | null;
  catatan?: string | null;
  keterangan?: string | null;
  tanggal: number;
  waktu?: number | null;
  subtotal?: number | null;
  diskon?: number | null;
  keterangan_diskon?: string | null;
  pajak?: number | null;
  service?: number | null;
  service_charge?: number | null;
  pembulatan_rupiah?: number | null;
  total?: number | null;
  total_bayar: number;
  total_hpp: number;
  total_modal?: number | null;
  metode_bayar: string;
  metode_pembayaran?: string | null;
  nama_kasir: string;
  nama_pelanggan?: string | null;
  nomor_meja?: string | null;
  meja?: string | null;
  is_void?: boolean | null;
  alasan_void?: string | null;
  items_json: string;
  updated_at?: string | null;
}

export interface ShiftKasir {
  id: string;
  cloud_id?: string | null;
  local_id?: number | null;
  user_id: string;
  kasir_id?: string | null;
  karyawan_id?: string | null;
  kasir_local_id?: number | null;
  karyawan_local_id?: number | null;
  nama_kasir?: string | null;
  kasir?: string | null;
  nama_karyawan?: string | null;
  cashier_name?: string | null;
  kasir_nama?: string | null;
  opened_by?: string | null;
  nama_petugas?: string | null;
  petugas?: string | null;
  nama?: string | null;
  nama_perangkat?: string | null;
  device_name?: string | null;
  perangkat?: string | null;
  device?: string | null;
  nama_device?: string | null;
  terminal?: string | null;
  modal_awal?: number | null;
  total_penjualan?: number | null;
  total_penjualan_tunai?: number | null;
  total_penjualan_non_tunai?: number | null;
  total_pengeluaran?: number | null;
  pengeluaran_kas?: number | null;
  kas_akhir_sistem?: number | null;
  kas_sistem?: number | null;
  kas_diharapkan?: number | null;
  expected_cash?: number | null;
  kas_akhir_aktual?: number | null;
  kas_aktual?: number | null;
  actual_cash?: number | null;
  kas_fisik?: number | null;
  selisih_kas?: number | null;
  catatan?: string | null;
  status?: string | null;
  status_shift?: string | null;
  is_open?: boolean | number | string | null;
  is_closed?: boolean | number | string | null;
  closed?: boolean | number | string | null;
  aktif?: boolean | number | string | null;
  is_active?: boolean | number | string | null;
  waktu_buka?: string | number | null;
  waktu_mulai?: string | number | null;
  jam_buka?: string | number | null;
  open_time?: string | number | null;
  opened_at?: string | number | null;
  start_time?: string | number | null;
  waktu_tutup?: string | number | null;
  waktu_selesai?: string | number | null;
  jam_tutup?: string | number | null;
  close_time?: string | number | null;
  closed_at?: string | number | null;
  end_time?: string | number | null;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface LogStok {
  id: string;
  cloud_id?: string | null;
  local_id?: number | null;
  user_id: string;
  bahan_id?: string | null;
  bahan_baku_id?: string | null;
  bahan_local_id?: number | null;
  bahan_baku_local_id?: number | null;
  menu_id?: string | null;
  menu_local_id?: number | null;
  nama_item?: string | null;
  satuan?: string | null;
  jenis_aktivitas?: string | null;
  tipe?: string | null;
  jumlah_perubahan?: number | null;
  perubahan?: number | null;
  stok_sebelum?: number | null;
  stok_sesudah?: number | null;
  qty_kemasan?: number | null;
  isi_per_kemasan?: number | null;
  oleh?: string | null;
  waktu?: number | string | null;
  tanggal?: number | string | null;
  keterangan?: string | null;
  catatan?: string | null;
  referensi?: string | null;
  no_order?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface HoldOrder {
  id: string;
  cloud_id?: string | null;
  local_id?: number | null;
  user_id: string;
  no_order?: string | null;
  nomor_order?: string | null;
  order_number?: string | null;
  kode_antrean?: string | null;
  no_transaksi?: string | null;
  nomor_struk?: string | null;
  nama_pelanggan?: string | null;
  nomor_meja?: string | null;
  meja?: string | null;
  catatan?: string | null;
  keterangan?: string | null;
  items_json?: string | null;
  total_estimasi?: number | null;
  total?: number | null;
  waktu_simpan?: number | string | null;
  status?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface OrderNumberFields {
  no_order?: string | null;
  nomor_order?: string | null;
  order_number?: string | null;
  kode_antrean?: string | null;
  no_transaksi?: string | null;
  nomor_struk?: string | null;
  kode_order?: string | null;
  order_code?: string | null;
  no_bill?: string | null;
  nomor_bill?: string | null;
  kode_bill?: string | null;
  bill_number?: string | null;
  no_antrean?: string | null;
  nomor_antrean?: string | null;
  queue_code?: string | null;
  id?: string | null;
  cloud_id?: string | null;
  local_id?: number | null;
}

function readNonEmptyOrderField(value: unknown): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return null;
}

export function getExplicitOrderNumber(record: OrderNumberFields | null | undefined): string | null {
  if (!record) return null;
  return (
    readNonEmptyOrderField(record.no_order) ??
    readNonEmptyOrderField(record.nomor_order) ??
    readNonEmptyOrderField(record.order_number) ??
    readNonEmptyOrderField(record.kode_antrean) ??
    readNonEmptyOrderField(record.no_transaksi) ??
    readNonEmptyOrderField(record.nomor_struk) ??
    readNonEmptyOrderField(record.kode_order) ??
    readNonEmptyOrderField(record.order_code) ??
    readNonEmptyOrderField(record.no_bill) ??
    readNonEmptyOrderField(record.nomor_bill) ??
    readNonEmptyOrderField(record.kode_bill) ??
    readNonEmptyOrderField(record.bill_number) ??
    readNonEmptyOrderField(record.no_antrean) ??
    readNonEmptyOrderField(record.nomor_antrean) ??
    readNonEmptyOrderField(record.queue_code)
  );
}

export function resolveOrderNumber(record: OrderNumberFields | null | undefined): string {
  if (!record) return '-';
  const explicit = getExplicitOrderNumber(record);
  if (explicit) return explicit;

  const fallbackId =
    readNonEmptyOrderField(record.id) ??
    readNonEmptyOrderField(record.cloud_id) ??
    readNonEmptyOrderField(record.local_id);
  return fallbackId ?? '-';
}

export type ExpensePaymentMethod = 'Cash' | 'QRIS';

export function normalizeExpensePaymentMethod(
  raw: string | null | undefined
): ExpensePaymentMethod {
  const norm = (raw ?? '').trim().toUpperCase();
  if (norm === 'QRIS' || norm.includes('QRIS') || norm === 'QR' || norm.includes('QR PAY')) {
    return 'QRIS';
  }
  return 'Cash';
}

export interface PengeluaranKas {
  id: string;
  cloud_id?: string | null;
  local_id?: number | null;
  user_id: string;
  shift_id?: string | null;
  kategori_pengeluaran?: string | null;
  kategori_kas?: string | null;
  kategori?: string | null;
  metode_bayar?: string | null;
  metode_pembayaran?: string | null;
  sumber_dana?: string | null;
  metode?: string | null;
  keterangan: string;
  jumlah?: number | null;
  nominal?: number | null;
  oleh?: string | null;
  nama_kasir?: string | null;
  waktu?: number | string | null;
  tanggal?: number | string | null;
  created_at?: string | null;
  updated_at?: string | null;
}

export function getExpensePaymentMethod(p: Partial<PengeluaranKas>): ExpensePaymentMethod {
  return normalizeExpensePaymentMethod(
    p.metode_bayar ?? p.metode_pembayaran ?? p.sumber_dana ?? p.metode
  );
}

export interface WasteLog {
  id: string;
  cloud_id?: string | null;
  local_id?: number | null;
  user_id: string;
  item_id?: string | number | null;
  bahan_id?: string | null;
  bahan_local_id?: number | null;
  bahan_baku_local_id?: number | null;
  menu_id?: string | null;
  menu_local_id?: number | null;
  nama_item?: string | null;
  satuan?: string | null;
  jumlah?: number | null;
  qty?: number | null;
  total_kerugian?: number | null;
  nilai_kerugian?: number | null;
  estimasi_kerugian?: number | null;
  keterangan?: string | null;
  alasan?: string | null;
  catatan?: string | null;
  oleh?: string | null;
  waktu?: number | string | null;
  tanggal?: number | string | null;
  created_at?: string | null;
  updated_at?: string | null;
}

const COLUMN_ALIAS_MAP: Record<string, string> = {
  kategori_pengeluaran: 'kategori_kas',
  jumlah: 'nominal',
  waktu: 'tanggal',
  oleh: 'nama_kasir',
  aktif: 'is_active',
  bahan_id: 'bahan_baku_id',
  bahan_local_id: 'bahan_baku_local_id',
  jumlah_pakai: 'takaran',
  takaran: 'jumlah',
  harga: 'harga_tambahan',
  harga_modal_satuan: 'harga_beli_per_satuan',
  hpp: 'harga_modal',
  stok_langsung: 'stok',
  stok_minimum: 'min_stok',
  satuan: 'unit',
  pin_owner: 'owner_pin',
  perubahan: 'jumlah_perubahan',
  keterangan: 'catatan',
  total_kerugian: 'nilai_kerugian',
  nilai_kerugian: 'estimasi_kerugian',
  qris_payload: 'payload_qris',
  payload_qris: 'qris_merchant_payload',
  qris_merchant_payload: 'qris_static',
  bank_nama: 'nama_bank',
  bank_no_rekening: 'no_rekening',
  bank_atas_nama: 'atas_nama_rekening',
  metode_tunai_aktif: 'tunai_aktif',
  metode_qris_aktif: 'qris_aktif',
  metode_transfer_aktif: 'transfer_aktif',
  online_menu_aktif: 'online_order_aktif',
  online_catatan_aturan: 'online_catatan_placeholder',
  header_struk: 'tagline_toko',
  peran: 'role',
};

export function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === 'object' && err !== null) {
    const obj = err as { message?: unknown; details?: unknown; hint?: unknown };
    if (typeof obj.message === 'string' && obj.message.trim()) {
      const details =
        typeof obj.details === 'string' && obj.details.trim() ? ` (${obj.details.trim()})` : '';
      return `${obj.message.trim()}${details}`;
    }
  }
  if (typeof err === 'string' && err.trim()) return err.trim();
  return fallback;
}

function toThrownError(error: { code?: string; message?: string; details?: string; hint?: string }): Error {
  const msg = getErrorMessage(error, 'Terjadi kesalahan pada database.');
  return Object.assign(new Error(msg), error);
}

function extractMissingColumn(error: { code?: string; message?: string; details?: string } | null): string | null {
  if (!error) return null;
  const sources = [error.message || '', error.details || ''];
  for (const msg of sources) {
    if (!msg) continue;
    const pgrstMatch = msg.match(/Could not find the '([^']+)' column/i);
    if (pgrstMatch) return pgrstMatch[1];
    const pgMatch = msg.match(
      /column (?:[a-zA-Z0-9_]+\.)?"?([a-zA-Z0-9_]+)"?(?:\s+of relation\s+"?[a-zA-Z0-9_.]+"?)?\s+does not exist/i
    );
    if (pgMatch) return pgMatch[1];
  }
  return null;
}

function toSafeMenuNumber(value: unknown, fallback = 0): number {
  if (value === null || value === undefined || value === '') return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function sanitizeMenuMutationPayload(
  operation: 'insert' | 'upsert' | 'update',
  payload: Record<string, unknown>
): Record<string, unknown> {
  const working = { ...payload };
  const resolvedStok = toSafeMenuNumber(working.stok_langsung ?? working.stok, 0);
  const resolvedStokMin = Math.max(
    0,
    Math.round(toSafeMenuNumber(working.stok_minimum ?? working.min_stok, 0))
  );

  if (operation === 'insert' || operation === 'upsert') {
    working.stok_langsung = resolvedStok;
    working.stok = resolvedStok;
    working.stok_minimum = resolvedStokMin;
    if ('min_stok' in working) {
      working.min_stok = resolvedStokMin;
    }
  } else {
    if ('stok_langsung' in working) {
      working.stok_langsung = resolvedStok;
    }
    if ('stok' in working) {
      working.stok = toSafeMenuNumber(working.stok ?? working.stok_langsung, 0);
    }
    if ('stok_minimum' in working) {
      working.stok_minimum = resolvedStokMin;
    }
    if ('min_stok' in working) {
      working.min_stok = Math.max(
        0,
        Math.round(toSafeMenuNumber(working.min_stok ?? working.stok_minimum, 0))
      );
    }
  }

  return working;
}

function sanitizeBahanBakuMutationPayload(
  operation: 'insert' | 'upsert' | 'update',
  payload: Record<string, unknown>
): Record<string, unknown> {
  const working = { ...payload };
  const hasUnitField = 'satuan' in working || 'unit' in working;
  if (operation === 'insert' || operation === 'upsert' || hasUnitField) {
    const rawUnit =
      typeof working.satuan === 'string'
        ? working.satuan
        : typeof working.unit === 'string'
          ? working.unit
          : '';
    const normalizedSatuan = normalizeBahanSatuan(rawUnit, 'gram');
    working.satuan = normalizedSatuan;
    working.unit = normalizedSatuan;
  }

  const hasMinField =
    'stok_minimum' in working ||
    'batas_stok_menipis' in working ||
    'min_stok' in working;

  if (operation === 'insert' || operation === 'upsert' || hasMinField) {
    const resolvedMin = Math.max(
      0,
      toSafeMenuNumber(
        working.stok_minimum ?? working.batas_stok_menipis ?? working.min_stok,
        0
      )
    );
    working.stok_minimum = resolvedMin;
    working.batas_stok_menipis = resolvedMin;
    if ('min_stok' in working) {
      working.min_stok = resolvedMin;
    }
  }

  if (typeof working.updated_at !== 'string' || !working.updated_at.trim()) {
    working.updated_at = new Date().toISOString();
  }

  return working;
}

export async function adaptiveMutate(
  operation: 'insert' | 'upsert' | 'update',
  table: string,
  payload: Record<string, unknown>,
  options?: {
    onConflict?: string;
    eq?: Record<string, unknown>;
    aliasOverrides?: Record<string, string>;
    returning?: boolean;
  }
): Promise<Record<string, unknown>[]> {
  const working =
    table === 'menus'
      ? sanitizeMenuMutationPayload(operation, payload)
      : table === 'bahan_baku'
        ? sanitizeBahanBakuMutationPayload(operation, payload)
        : { ...payload };
  const aliases = { ...COLUMN_ALIAS_MAP, ...(options?.aliasOverrides ?? {}) };
  const maxAttempts = Math.max(40, Object.keys(working).length * 2 + 5);

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    let query;
    if (operation === 'insert') {
      const base = supabase.from(table).insert(working);
      query = options?.returning ? base.select('*') : base;
    } else if (operation === 'upsert') {
      const base = supabase
        .from(table)
        .upsert(working, options?.onConflict ? { onConflict: options.onConflict } : undefined);
      query = options?.returning ? base.select('*') : base;
    } else {
      let q = supabase.from(table).update(working);
      if (options?.eq) {
        for (const [k, v] of Object.entries(options.eq)) {
          q = q.eq(k, v);
        }
      }
      query = options?.returning ? q.select('*') : q;
    }

    const { data, error } = await query;
    if (!error) return Array.isArray(data) ? (data as Record<string, unknown>[]) : [];

    const missingCol = extractMissingColumn(error);
    if (missingCol && missingCol in working) {
      const val = working[missingCol];
      delete working[missingCol];

      const fallbackCol = aliases[missingCol];
      if (fallbackCol && !(fallbackCol in working)) {
        working[fallbackCol] = val;
      }
      if (Object.keys(working).length === 0) return [];
      continue;
    }

    if (error.code === '22P02' && error.message) {
      const intMatch = error.message.match(/invalid input syntax for type (?:integer|bigint|smallint):\s*"([^"]+)"/i);
      if (intMatch) {
        const badLiteral = intMatch[1];
        let recovered = false;
        for (const [key, val] of Object.entries(working)) {
          if (typeof val === 'string' && val === badLiteral) {
            const digitsMatch = val.match(/^-?\d+(?:\.\d+)?$/);
            if (digitsMatch) {
              working[key] = Math.round(Number(digitsMatch[0]));
              recovered = true;
            }
          } else if (typeof val === 'number' && String(val) === badLiteral && !Number.isInteger(val)) {
            working[key] = Math.round(val);
            recovered = true;
          }
        }
        if (recovered) continue;
      }
    }

    throw toThrownError(error);
  }

  throw new Error(`Gagal menyimpan data ke tabel ${table}: skema kolom tidak kompatibel.`);
}

export async function updateRecordExact(
  table: string,
  identity: { id?: string | null; cloud_id?: string | null; local_id?: number | null },
  userId: string,
  payload: Record<string, unknown>,
  options?: { aliasOverrides?: Record<string, string> }
): Promise<Record<string, unknown>> {
  const matchers: Array<{ column: string; value: string | number }> = [];
  if (identity.id) matchers.push({ column: 'id', value: identity.id });
  if (identity.cloud_id && identity.cloud_id !== identity.id) {
    matchers.push({ column: 'cloud_id', value: identity.cloud_id });
  }
  if (identity.local_id !== undefined && identity.local_id !== null) {
    matchers.push({ column: 'local_id', value: identity.local_id });
  }

  for (const matcher of matchers) {
    try {
      const rows = await adaptiveMutate('update', table, payload, {
        eq: { [matcher.column]: matcher.value, user_id: userId },
        aliasOverrides: options?.aliasOverrides,
        returning: true,
      });
      if (rows.length > 0) {
        return rows[0];
      }
    } catch (err: unknown) {
      const missingCol = extractMissingColumn(
        err as { code?: string; message?: string; details?: string } | null
      );
      if (missingCol === matcher.column) {
        continue;
      }
      if (missingCol === 'user_id') {
        const rows = await adaptiveMutate('update', table, payload, {
          eq: { [matcher.column]: matcher.value },
          aliasOverrides: options?.aliasOverrides,
          returning: true,
        });
        if (rows.length > 0) {
          return rows[0];
        }
        continue;
      }
      throw err;
    }
  }

  throw new Error(
    `Data pada tabel ${table} tidak ditemukan di cloud (mungkin sudah dihapus atau diubah dari perangkat lain). Silakan muat ulang data.`
  );
}

export async function insertLogStok(params: {
  userId: string;
  bahanId?: string | null;
  bahanLocalId?: number | null;
  menuId?: string | null;
  menuLocalId?: number | null;
  namaItem: string;
  satuan?: string | null;
  jenisAktivitas: string;
  jumlahPerubahan: number;
  stokSebelum: number;
  stokSesudah: number;
  qtyKemasan?: number | null;
  isiPerKemasan?: number | null;
  oleh?: string;
  keterangan?: string;
  waktu?: number;
  cloudId?: string;
}): Promise<{ cloudId: string; localId: number }> {
  const cloudId = params.cloudId ?? generateCloudId();
  const localId = generateLocalId();
  const nowMs = params.waktu ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();

  await adaptiveMutate(
    'insert',
    'log_stok',
    {
      id: cloudId,
      cloud_id: cloudId,
      local_id: localId,
      user_id: params.userId,
      bahan_id: params.bahanId ?? null,
      bahan_local_id: params.bahanLocalId ?? null,
      menu_id: params.menuId ?? null,
      menu_local_id: params.menuLocalId ?? null,
      nama_item: params.namaItem,
      satuan: params.satuan ?? null,
      jenis_aktivitas: params.jenisAktivitas,
      jumlah_perubahan: params.jumlahPerubahan,
      stok_sebelum: params.stokSebelum,
      stok_sesudah: params.stokSesudah,
      qty_kemasan: params.qtyKemasan ?? null,
      isi_per_kemasan: params.isiPerKemasan ?? null,
      oleh: params.oleh ?? 'Owner (Backoffice)',
      waktu: nowMs,
      keterangan: params.keterangan ?? 'Penyesuaian stok dari Web Backoffice',
      updated_at: nowIso,
    },
    { aliasOverrides: { keterangan: 'catatan', bahan_local_id: 'bahan_baku_local_id' } }
  );

  return { cloudId, localId };
}

export async function deleteRecord(
  table: string,
  record: { id?: string | null; cloud_id?: string | null; local_id?: number | null },
  userId: string
): Promise<void> {
  const deleteBy = async (column: string, value: string | number, withUserId: boolean): Promise<boolean> => {
    let q = supabase.from(table).delete().eq(column, value);
    if (withUserId) {
      q = q.eq('user_id', userId);
    }
    const { data, error } = await q.select('*');
    if (error) {
      const missingCol = extractMissingColumn(error);
      if (missingCol === 'user_id' && withUserId) {
        return deleteBy(column, value, false);
      }
      if (missingCol === column) {
        return false;
      }
      throw toThrownError(error);
    }
    return Boolean(data && data.length > 0);
  };

  if (record.id) {
    const deleted = await deleteBy('id', record.id, true);
    if (deleted) return;
  }

  if (record.cloud_id) {
    const deleted = await deleteBy('cloud_id', record.cloud_id, true);
    if (deleted) return;
  }

  if (record.local_id !== undefined && record.local_id !== null) {
    await deleteBy('local_id', record.local_id, true);
  }
}

export async function deleteByForeignKeys(
  table: string,
  userId: string,
  conditions: Array<{ column: string; value: string | number | null | undefined }>
): Promise<void> {
  const deleteCond = async (column: string, value: string | number, withUserId: boolean): Promise<void> => {
    let q = supabase.from(table).delete().eq(column, value);
    if (withUserId) {
      q = q.eq('user_id', userId);
    }
    const { error } = await q;
    if (error) {
      const missingCol = extractMissingColumn(error);
      if (missingCol === 'user_id' && withUserId) {
        await deleteCond(column, value, false);
        return;
      }
      if (missingCol === column) {
        return;
      }
      throw toThrownError(error);
    }
  };

  for (const cond of conditions) {
    if (cond.value === undefined || cond.value === null || cond.value === '') continue;
    await deleteCond(cond.column, cond.value, true);
  }
}

export interface AdjustBahanStockParams {
  userId: string;
  bahanId: string;
  delta: number;
  hargaModalBaru?: number;
  qtyKemasan?: number | null;
  isiPerKemasan?: number | null;
  cloudId?: string;
  oleh?: string;
  keterangan?: string;
  jenisAktivitas?: string;
  skipLog?: boolean;
}

export async function sesuaikanStokBahan(params: AdjustBahanStockParams): Promise<{
  cloudId: string;
  usedFallback: boolean;
}> {
  const cloudId = params.cloudId ?? generateCloudId();
  const keterangan = params.keterangan ?? 'Penyesuaian stok dari Web Backoffice';

  const { data: currentRow, error: readErr } = await supabase
    .from('bahan_baku')
    .select('*')
    .eq('id', params.bahanId)
    .eq('user_id', params.userId)
    .single();
  if (readErr) throw toThrownError(readErr);

  const typedRow = currentRow as BahanBaku;
  const currentStock = Number(typedRow?.stok ?? 0);
  const nextStock = currentStock + params.delta;
  const localId = typedRow?.local_id ?? null;

  let usedFallback = true;

  if (Math.abs(params.delta) > 1e-9) {
    const rpcCandidates: Array<Record<string, unknown>> = [
      ...(localId !== null
        ? [
            {
              p_user_id: params.userId,
              p_local_id: localId,
              p_delta: params.delta,
            },
          ]
        : []),
      {
        p_bahan_id: params.bahanId,
        p_user_id: params.userId,
        p_delta: params.delta,
        p_harga_modal_baru: params.hargaModalBaru ?? null,
        p_cloud_id: cloudId,
        p_keterangan: keterangan,
      },
      {
        p_bahan_id: params.bahanId,
        p_delta: params.delta,
        p_harga_modal_satuan: params.hargaModalBaru ?? null,
        p_cloud_id: cloudId,
      },
      {
        p_bahan_id: params.bahanId,
        p_jumlah: params.delta,
        p_cloud_id: cloudId,
      },
      {
        bahan_id: params.bahanId,
        delta: params.delta,
        cloud_id: cloudId,
      },
    ];

    for (const args of rpcCandidates) {
      const { error } = await supabase.rpc('sesuaikan_stok_bahan', args);
      if (!error) {
        usedFallback = false;
        break;
      }
      const isSignatureMismatch =
        error.code === 'PGRST202' ||
        error.message?.toLowerCase().includes('could not find the function');
      if (!isSignatureMismatch) {
        throw toThrownError(error);
      }
    }

    if (usedFallback) {
      const updatePayload: Record<string, unknown> = {
        stok: nextStock,
        cloud_id: typedRow?.cloud_id ?? params.bahanId,
        local_id: localId ?? generateLocalId(),
        updated_at: new Date().toISOString(),
      };
      if (params.hargaModalBaru !== undefined && Number.isFinite(params.hargaModalBaru)) {
        updatePayload.harga_modal_satuan = Math.max(0, Number(params.hargaModalBaru.toFixed(2)));
      }

      await adaptiveMutate('update', 'bahan_baku', updatePayload, {
        eq: { id: params.bahanId, user_id: params.userId },
      });
    } else if (params.hargaModalBaru !== undefined && Number.isFinite(params.hargaModalBaru)) {
      await adaptiveMutate(
        'update',
        'bahan_baku',
        {
          harga_modal_satuan: Math.max(0, Number(params.hargaModalBaru.toFixed(2))),
          updated_at: new Date().toISOString(),
        },
        { eq: { id: params.bahanId, user_id: params.userId } }
      );
    }
  } else if (params.hargaModalBaru !== undefined && Number.isFinite(params.hargaModalBaru)) {
    await adaptiveMutate(
      'update',
      'bahan_baku',
      {
        harga_modal_satuan: Math.max(0, Number(params.hargaModalBaru.toFixed(2))),
        updated_at: new Date().toISOString(),
      },
      { eq: { id: params.bahanId, user_id: params.userId } }
    );
  }

  if (!params.skipLog && (usedFallback || localId !== null)) {
    await insertLogStok({
      userId: params.userId,
      bahanId: params.bahanId,
      bahanLocalId: localId,
      namaItem: typedRow?.nama ?? 'Bahan Baku',
      satuan: typedRow?.satuan ?? null,
      jenisAktivitas:
        params.jenisAktivitas ?? (params.delta >= 0 ? 'MASUK' : 'PENYESUAIAN'),
      jumlahPerubahan: params.delta,
      stokSebelum: currentStock,
      stokSesudah: nextStock,
      qtyKemasan: params.qtyKemasan ?? null,
      isiPerKemasan: params.isiPerKemasan ?? null,
      oleh: params.oleh ?? 'Owner (Backoffice)',
      keterangan,
      cloudId,
    });
  }

  return { cloudId, usedFallback };
}

export interface AdjustMenuStockParams {
  userId: string;
  menuId: string;
  delta: number;
  cloudId?: string;
  oleh?: string;
  keterangan?: string;
  jenisAktivitas?: string;
  skipLog?: boolean;
}

export async function sesuaikanStokMenu(params: AdjustMenuStockParams): Promise<{
  cloudId: string;
  usedFallback: boolean;
}> {
  const cloudId = params.cloudId ?? generateCloudId();
  const keterangan = params.keterangan ?? 'Penyesuaian stok produk jadi dari Web Backoffice';

  const { data: currentRow, error: readErr } = await supabase
    .from('menus')
    .select('*')
    .eq('id', params.menuId)
    .eq('user_id', params.userId)
    .single();
  if (readErr) throw toThrownError(readErr);

  const typedRow = currentRow as MenuItem;
  const currentStock = Number(typedRow?.stok_langsung ?? typedRow?.stok ?? 0);
  const nextStock = currentStock + params.delta;
  const localId = typedRow?.local_id ?? null;

  let usedFallback = true;

  if (Math.abs(params.delta) > 1e-9) {
    const rpcCandidates: Array<Record<string, unknown>> = [
      ...(localId !== null
        ? [
            {
              p_user_id: params.userId,
              p_local_id: localId,
              p_delta: params.delta,
            },
          ]
        : []),
      {
        p_menu_id: params.menuId,
        p_user_id: params.userId,
        p_delta: params.delta,
        p_cloud_id: cloudId,
        p_keterangan: keterangan,
      },
      {
        p_menu_id: params.menuId,
        p_delta: params.delta,
        p_cloud_id: cloudId,
      },
      {
        p_menu_id: params.menuId,
        p_jumlah: params.delta,
        p_cloud_id: cloudId,
      },
      {
        menu_id: params.menuId,
        delta: params.delta,
        cloud_id: cloudId,
      },
    ];

    for (const args of rpcCandidates) {
      const { error } = await supabase.rpc('sesuaikan_stok_menu', args);
      if (!error) {
        usedFallback = false;
        break;
      }
      const isSignatureMismatch =
        error.code === 'PGRST202' ||
        error.message?.toLowerCase().includes('could not find the function');
      if (!isSignatureMismatch) {
        throw toThrownError(error);
      }
    }

    if (usedFallback) {
      await adaptiveMutate(
        'update',
        'menus',
        {
          stok_langsung: nextStock,
          cloud_id: typedRow?.cloud_id ?? params.menuId,
          local_id: localId ?? generateLocalId(),
          updated_at: new Date().toISOString(),
        },
        { eq: { id: params.menuId, user_id: params.userId } }
      );
    }
  }

  if (!params.skipLog && (usedFallback || localId !== null)) {
    await insertLogStok({
      userId: params.userId,
      menuId: params.menuId,
      menuLocalId: localId,
      namaItem: typedRow?.nama ?? 'Menu',
      satuan: 'pcs',
      jenisAktivitas:
        params.jenisAktivitas ?? (params.delta >= 0 ? 'MASUK' : 'PENYESUAIAN'),
      jumlahPerubahan: params.delta,
      stokSebelum: currentStock,
      stokSesudah: nextStock,
      oleh: params.oleh ?? 'Owner (Backoffice)',
      keterangan,
      cloudId,
    });
  }

  return { cloudId, usedFallback };
}

export async function catatPengeluaranKas(params: {
  userId: string;
  kategori: string;
  keterangan: string;
  jumlah: number;
  metodeBayar?: string | null;
  oleh?: string;
  waktu?: number;
  cloudId?: string;
  localId?: number;
  shiftId?: string | null;
}): Promise<{ cloudId: string; localId: number }> {
  const cloudId = params.cloudId ?? generateCloudId();
  const localId = params.localId ?? generateLocalId();
  const waktu = params.waktu ?? Date.now();
  const nowIso = new Date().toISOString();
  const metodeBayar = normalizeExpensePaymentMethod(params.metodeBayar);

  await adaptiveMutate(
    'insert',
    'pengeluaran_kas',
    {
      id: cloudId,
      cloud_id: cloudId,
      local_id: localId,
      user_id: params.userId,
      ...(params.shiftId ? { shift_id: params.shiftId } : {}),
      kategori_pengeluaran: params.kategori.trim() || 'OPERASIONAL',
      metode_bayar: metodeBayar,
      keterangan: params.keterangan.trim(),
      jumlah: Math.max(0, Math.round(params.jumlah)),
      oleh: params.oleh ?? 'Owner (Backoffice)',
      waktu,
      updated_at: nowIso,
    },
    {
      aliasOverrides: {
        kategori_pengeluaran: 'kategori_kas',
        metode_bayar: 'metode_pembayaran',
        metode_pembayaran: 'sumber_dana',
        sumber_dana: 'metode',
        jumlah: 'nominal',
        waktu: 'tanggal',
        oleh: 'nama_kasir',
      },
    }
  );

  return { cloudId, localId };
}

export async function catatWasteLog(params: {
  userId: string;
  bahanId?: string | null;
  bahanLocalId?: number | null;
  menuId?: string | null;
  menuLocalId?: number | null;
  namaItem: string;
  satuan: string;
  jumlah: number;
  totalKerugian: number;
  keterangan?: string;
  oleh?: string;
  waktu?: number;
  cloudId?: string;
  localId?: number;
}): Promise<{ cloudId: string; localId: number }> {
  const cloudId = params.cloudId ?? generateCloudId();
  const localId = params.localId ?? generateLocalId();
  const waktu = params.waktu ?? Date.now();
  const nowIso = new Date().toISOString();

  const resolvedStringItemId = params.bahanId || params.menuId || cloudId;
  const resolvedNumericItemId = params.bahanLocalId ?? params.menuLocalId ?? localId;

  const buildPayload = (itemId: string | number) => ({
    id: cloudId,
    cloud_id: cloudId,
    local_id: localId,
    user_id: params.userId,
    item_id: itemId,
    ...(params.bahanId ? { bahan_id: params.bahanId } : {}),
    ...(params.bahanLocalId ? { bahan_local_id: params.bahanLocalId } : {}),
    ...(params.menuId ? { menu_id: params.menuId } : {}),
    ...(params.menuLocalId ? { menu_local_id: params.menuLocalId } : {}),
    nama_item: params.namaItem.trim(),
    satuan: params.satuan.trim() || 'pcs',
    jumlah: params.jumlah,
    total_kerugian: Math.max(0, Math.round(params.totalKerugian)),
    keterangan: params.keterangan?.trim() || 'Pencatatan waste dari Web Backoffice',
    oleh: params.oleh ?? 'Owner (Backoffice)',
    waktu,
    updated_at: nowIso,
  });

  const mutateOpts = {
    aliasOverrides: {
      jumlah: 'qty',
      total_kerugian: 'nilai_kerugian',
      nilai_kerugian: 'estimasi_kerugian',
      waktu: 'tanggal',
      keterangan: 'alasan',
      alasan: 'catatan',
      bahan_local_id: 'bahan_baku_local_id',
      oleh: 'nama_kasir',
    },
  };

  try {
    await adaptiveMutate('insert', 'waste_log', buildPayload(resolvedStringItemId), mutateOpts);
  } catch (err: unknown) {
    const pgErr = err as { code?: string; message?: string } | null;
    const msg = (pgErr?.message || '').toLowerCase();
    if (
      pgErr?.code === '22P02' &&
      (msg.includes('integer') || msg.includes('bigint') || msg.includes('smallint'))
    ) {
      await adaptiveMutate('insert', 'waste_log', buildPayload(resolvedNumericItemId), mutateOpts);
    } else if (
      pgErr?.code === '22P02' &&
      msg.includes('uuid') &&
      resolvedStringItemId !== cloudId
    ) {
      await adaptiveMutate('insert', 'waste_log', buildPayload(cloudId), mutateOpts);
    } else {
      throw err;
    }
  }

  return { cloudId, localId };
}

function isMissingTableError(err: { code?: string; message?: string; details?: string } | null): boolean {
  if (!err) return false;
  const code = (err.code || '').toUpperCase();
  const msg = `${err.message || ''} ${err.details || ''}`.toLowerCase();
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    msg.includes('could not find the table') ||
    (msg.includes('relation') && msg.includes('does not exist'))
  );
}

export async function fetchPengaturanToko(userId: string): Promise<Partial<Profile> | null> {
  if (!userId) return null;
  try {
    const resByUser = await supabase
      .from('pengaturan_toko')
      .select('*')
      .eq('user_id', userId)
      .maybeSingle();

    if (!resByUser.error) {
      return (resByUser.data as Partial<Profile> | null) ?? null;
    }
    if (isMissingTableError(resByUser.error)) {
      return null;
    }

    const missingCol = extractMissingColumn(resByUser.error);
    if (missingCol === 'user_id') {
      const resById = await supabase
        .from('pengaturan_toko')
        .select('*')
        .eq('id', userId)
        .maybeSingle();
      if (!resById.error) {
        return (resById.data as Partial<Profile> | null) ?? null;
      }
    }
    return null;
  } catch {
    return null;
  }
}

export async function savePengaturanToko(
  userId: string,
  fields: Record<string, unknown>
): Promise<{ savedToProfiles: boolean; savedToPengaturanToko: boolean }> {
  let savedToProfiles = false;
  let savedToPengaturanToko = false;

  const { data: existingProfile, error: checkErr } = await supabase
    .from('profiles')
    .select('id')
    .eq('id', userId)
    .maybeSingle();
  if (checkErr) throw toThrownError(checkErr);

  if (existingProfile) {
    await adaptiveMutate('update', 'profiles', fields, { eq: { id: userId } });
  } else {
    await adaptiveMutate(
      'upsert',
      'profiles',
      { id: userId, ...fields },
      { onConflict: 'id' }
    );
  }
  savedToProfiles = true;

  // Sinkronisasi tambahan ke tabel pengaturan_toko apabila tersedia di skema Supabase
  try {
    const checkToko = await supabase
      .from('pengaturan_toko')
      .select('id')
      .eq('user_id', userId)
      .maybeSingle();

    if (!checkToko.error) {
      const existingToko = checkToko.data as { id?: string } | null;
      if (existingToko?.id) {
        await adaptiveMutate('update', 'pengaturan_toko', fields, {
          eq: { id: existingToko.id },
        });
      } else {
        await adaptiveMutate('insert', 'pengaturan_toko', {
          id: userId,
          cloud_id: userId,
          user_id: userId,
          ...fields,
        });
      }
      savedToPengaturanToko = true;
    } else if (!isMissingTableError(checkToko.error)) {
      const missingCol = extractMissingColumn(checkToko.error);
      if (missingCol === 'user_id') {
        const checkById = await supabase
          .from('pengaturan_toko')
          .select('id')
          .eq('id', userId)
          .maybeSingle();
        if (!checkById.error) {
          if (checkById.data) {
            await adaptiveMutate('update', 'pengaturan_toko', fields, { eq: { id: userId } });
          } else {
            await adaptiveMutate('upsert', 'pengaturan_toko', { id: userId, ...fields }, { onConflict: 'id' });
          }
          savedToPengaturanToko = true;
        }
      }
    }
  } catch {
    // Abaikan jika tabel pengaturan_toko belum ada di database
  }

  return { savedToProfiles, savedToPengaturanToko };
}

