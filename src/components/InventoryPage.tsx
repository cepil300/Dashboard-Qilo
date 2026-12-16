import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  ArrowUpCircle,
  Boxes,
  CheckCircle2,
  ClipboardCheck,
  Coffee,
  Download,
  Edit3,
  History,
  ListChecks,
  Loader2,
  Package,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import {
  adaptiveMutate,
  BAHAN_BAKU_CATEGORIES,
  catatPengeluaranKas,
  catatWasteLog,
  clearBahanMinStockOverride,
  deleteByForeignKeys,
  deleteRecord,
  generateCloudId,
  generateLocalId,
  getErrorMessage,
  getMenuLowStockThreshold,
  insertLogStok,
  isMenuAvailable,
  normalizeBahanBakuFields,
  normalizeBahanKategori,
  normalizeBahanSatuan,
  sesuaikanStokBahan,
  sesuaikanStokMenu,
  STANDARD_BAHAN_UNITS,
  supabase,
  updateRecordExact,
  writeBahanMinStockOverride,
  type BahanBaku,
  type LogStok,
  type MenuItem,
  type WasteLog,
} from '../lib/supabase';
import {
  downloadCsv,
  formatDateTime,
  formatNumber,
  formatRupiah,
  getLowStockThreshold,
  getSortableTimeMs,
  normalizeTimestamp,
} from '../utils/format';
import { ConfirmModal } from './ConfirmModal';
import { SearchDropdown, type SearchDropdownOption } from './SearchDropdown';

interface InventoryPageProps {
  userId: string;
  bahanBaku: BahanBaku[];
  menus?: MenuItem[];
  logStok?: LogStok[];
  wasteLog?: WasteLog[];
  loading: boolean;
  syncing?: boolean;
  onRefresh: () => Promise<void>;
  onManualRefresh?: () => Promise<void>;
  onNotify: (type: 'success' | 'error' | 'info', message: string) => void;
}

type InventorySubTab = 'bahan' | 'opname_massal' | 'mutasi' | 'produk_jadi';
type StockFilterMode = 'all' | 'critical' | 'low' | 'empty';
type BulkOpnameFilter = 'all' | 'filled' | 'diff' | 'critical';
type LogActivityCategory = 'ALL' | 'MASUK' | 'KELUAR' | 'OPNAME' | 'KOREKSI' | 'WASTE';

const PACKAGING_SUGGESTIONS = ['Botol', 'Pack', 'Dus', 'Karton', 'Kaleng', 'Box', 'Pouch'];
const OPNAME_REASON_OPTIONS = [
  'Audit Stok Rutin',
  'Barang Rusak / Basi / Tumpah',
  'Susut / Penyusutan Alami',
  'Salah Input / Koreksi Pencatatan',
  'Penyesuaian Selisih Offline',
  'Lainnya',
];

interface BahanFormState {
  id: string | null;
  cloud_id: string | null;
  local_id: number | null;
  nama: string;
  kategori: string;
  satuan: string;
  pakai_kemasan: boolean;
  nama_kemasan: string;
  isi_per_kemasan: string;
  qty_beli: string;
  total_harga_beli: string;
  stok_curah: string;
  curah_cost_mode: 'total' | 'unit';
  total_harga_curah: string;
  harga_modal_satuan: string;
  stok_minimum: string;
}

const EMPTY_BAHAN: BahanFormState = {
  id: null,
  cloud_id: null,
  local_id: null,
  nama: '',
  kategori: '',
  satuan: '',
  pakai_kemasan: false,
  nama_kemasan: '',
  isi_per_kemasan: '',
  qty_beli: '',
  total_harga_beli: '',
  stok_curah: '',
  curah_cost_mode: 'total',
  total_harga_curah: '',
  harga_modal_satuan: '',
  stok_minimum: '',
};

function formatRupiahPrecise(amount: number | null | undefined): string {
  const num = Number(amount ?? 0);
  if (!Number.isFinite(num)) return 'Rp 0';
  const sign = num < 0 ? '-' : '';
  const rounded = Math.round(Math.abs(num) * 100) / 100;
  return `${sign}Rp ${rounded.toLocaleString('id-ID', { maximumFractionDigits: 2 })}`;
}

function getBahanThreshold(
  item: Pick<BahanBaku, 'satuan' | 'stok_minimum' | 'batas_stok_menipis' | 'min_stok'>
): number {
  const customMin = Number(
    item.stok_minimum ?? item.batas_stok_menipis ?? item.min_stok ?? 0
  );
  if (Number.isFinite(customMin) && customMin >= 0) return customMin;
  return getLowStockThreshold(item.satuan);
}

function isBahanCritical(item: BahanBaku): boolean {
  return Number(item.stok ?? 0) <= getBahanThreshold(item);
}

function isBahanLowOnly(item: BahanBaku): boolean {
  const stok = Number(item.stok ?? 0);
  return stok > 0 && stok <= getBahanThreshold(item);
}

function isBahanEmptyOrMinus(item: BahanBaku): boolean {
  return Number(item.stok ?? 0) <= 0;
}

function getLogDelta(log: LogStok): number {
  return Number(log.jumlah_perubahan ?? log.perubahan ?? 0);
}

function getRawLogActivity(log: LogStok): string {
  return (log.jenis_aktivitas ?? log.tipe ?? 'PENYESUAIAN').trim();
}

function classifyLogActivity(log: LogStok): {
  category: Exclude<LogActivityCategory, 'ALL'>;
  label: string;
  badgeClass: string;
  raw: string;
} {
  const raw = getRawLogActivity(log);
  const norm = raw.toUpperCase();
  const delta = getLogDelta(log);

  if (
    norm.includes('OPNAME') ||
    norm.includes('AUDIT') ||
    norm.includes('STOCK_OPNAME') ||
    norm.includes('STOK_OPNAME')
  ) {
    return {
      category: 'OPNAME',
      label: 'Stock Opname',
      badgeClass: 'bg-indigo-50 border-indigo-200 text-indigo-700',
      raw,
    };
  }

  if (
    norm.includes('MASUK') ||
    norm.includes('RESTOCK') ||
    norm.includes('BELANJA') ||
    norm.includes('KULAKAN') ||
    norm.includes('PEMBELIAN') ||
    norm === 'IN'
  ) {
    return {
      category: 'MASUK',
      label: 'Restock / Masuk',
      badgeClass: 'bg-emerald-50 border-emerald-200 text-emerald-700',
      raw,
    };
  }

  if (
    norm.includes('TERJUAL') ||
    norm.includes('KELUAR') ||
    norm.includes('PENJUALAN') ||
    norm.includes('TRANSAKSI') ||
    norm.includes('RESEP') ||
    norm.includes('PAKAI') ||
    norm.includes('SALE') ||
    norm === 'OUT'
  ) {
    return {
      category: 'KELUAR',
      label: 'Terjual / Keluar',
      badgeClass: 'bg-rose-50 border-rose-200 text-rose-700',
      raw,
    };
  }

  if (norm.includes('WASTE') || norm.includes('RUSAK')) {
    return {
      category: 'KOREKSI',
      label: 'Koreksi · Waste',
      badgeClass: 'bg-amber-50 border-amber-200 text-amber-800',
      raw,
    };
  }

  if (norm.includes('VOID')) {
    return {
      category: 'KOREKSI',
      label: 'Koreksi · Void',
      badgeClass: 'bg-amber-50 border-amber-200 text-amber-800',
      raw,
    };
  }

  if (norm.includes('KOREKSI') || norm.includes('PENYESUAIAN') || norm.includes('ADJUST')) {
    return {
      category: 'KOREKSI',
      label: 'Koreksi',
      badgeClass: 'bg-amber-50 border-amber-200 text-amber-800',
      raw,
    };
  }

  return delta >= 0
    ? {
        category: 'MASUK',
        label: 'Restock / Masuk',
        badgeClass: 'bg-emerald-50 border-emerald-200 text-emerald-700',
        raw,
      }
    : {
        category: 'KOREKSI',
        label: 'Koreksi',
        badgeClass: 'bg-amber-50 border-amber-200 text-amber-800',
        raw,
      };
}

function getLogNote(log: LogStok): string {
  return (log.catatan ?? log.keterangan ?? getRawLogActivity(log) ?? 'Perubahan stok').trim();
}

function getLogTime(log: LogStok): number {
  return getSortableTimeMs(log.waktu ?? log.tanggal ?? log.created_at ?? log.updated_at);
}

function getWasteQty(w: WasteLog): number {
  return Number(w.jumlah ?? w.qty ?? 0);
}

function getWasteLoss(w: WasteLog): number {
  return Number(w.total_kerugian ?? w.nilai_kerugian ?? w.estimasi_kerugian ?? 0);
}

function getWasteNote(w: WasteLog): string {
  return (w.keterangan ?? w.alasan ?? w.catatan ?? '-').trim() || '-';
}

function getWasteActor(w: WasteLog): string {
  return (w.oleh ?? (w as WasteLog & { nama_kasir?: string | null }).nama_kasir ?? 'Kasir').trim();
}

function getWasteTime(w: WasteLog): number {
  return getSortableTimeMs(w.waktu ?? w.tanggal ?? w.created_at ?? w.updated_at);
}

function findBahanForLog(log: LogStok, list: BahanBaku[]): BahanBaku | undefined {
  const logBahanId = log.bahan_id ?? log.bahan_baku_id ?? null;
  const logLocalId = log.bahan_local_id ?? log.bahan_baku_local_id ?? null;
  return list.find(
    (b) =>
      (Boolean(logBahanId) && (b.id === logBahanId || b.cloud_id === logBahanId)) ||
      (logLocalId !== null && logLocalId !== undefined && b.local_id === logLocalId) ||
      (Boolean(log.nama_item) &&
        (b.nama || '').trim().toLowerCase() === (log.nama_item || '').trim().toLowerCase())
  );
}

function formatLogQuantityDisplay(
  log: LogStok,
  bahanList: BahanBaku[]
): { baseText: string; packagingText: string | null; satuan: string } {
  const delta = getLogDelta(log);
  const matchedBahan = findBahanForLog(log, bahanList);
  const satuan = (log.satuan || matchedBahan?.satuan || (log.menu_id ? 'pcs' : '')).trim();
  const sign = delta > 0 ? '+' : '';
  const baseText = `${sign}${formatNumber(delta)}${satuan ? ` ${satuan}` : ''}`;

  const qtyKemasan = Number(log.qty_kemasan ?? 0);
  const isiPerKemasan = Number(log.isi_per_kemasan ?? 0);
  if (
    Number.isFinite(qtyKemasan) &&
    qtyKemasan > 0 &&
    Number.isFinite(isiPerKemasan) &&
    isiPerKemasan > 0
  ) {
    const namaKemasan = (matchedBahan?.nama_kemasan || '').trim() || 'Kemasan';
    const packagingText = `${formatNumber(qtyKemasan)} ${namaKemasan} @ ${formatNumber(isiPerKemasan)}${
      satuan ? ` ${satuan}` : ''
    }`;
    return { baseText, packagingText, satuan };
  }

  return { baseText, packagingText: null, satuan };
}

export function InventoryPage({
  userId,
  bahanBaku,
  menus = [],
  logStok = [],
  wasteLog = [],
  loading,
  syncing = false,
  onRefresh,
  onManualRefresh,
  onNotify,
}: InventoryPageProps) {
  const [activeSubTab, setActiveSubTab] = useState<InventorySubTab>('bahan');
  const [searchQuery, setSearchQuery] = useState('');
  const [stockFilter, setStockFilter] = useState<StockFilterMode>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');

  // Direct log_stok & waste_log state for Mutasi tab (synced with Supabase & parent props)
  const [remoteLogs, setRemoteLogs] = useState<LogStok[] | null>(null);
  const [remoteWasteLogs, setRemoteWasteLogs] = useState<WasteLog[] | null>(null);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [logSearchQuery, setLogSearchQuery] = useState('');
  const [logActivityFilter, setLogActivityFilter] = useState<LogActivityCategory>('ALL');

  // Add / Edit Bahan modal
  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState<BahanFormState>(EMPTY_BAHAN);
  const [savingForm, setSavingForm] = useState(false);

  // Restock Bahan modal (supports both row-specific and global dropdown selection)
  const [restockOpen, setRestockOpen] = useState(false);
  const [restockBahanId, setRestockBahanId] = useState('');
  const [restockPakaiKemasan, setRestockPakaiKemasan] = useState(false);
  const [restockQtyKemasan, setRestockQtyKemasan] = useState('');
  const [restockQtyLangsung, setRestockQtyLangsung] = useState('');
  const [restockCostMode, setRestockCostMode] = useState<'total' | 'unit'>('total');
  const [restockTotalHargaBeli, setRestockTotalHargaBeli] = useState('');
  const [restockHargaSatuan, setRestockHargaSatuan] = useState('');
  const [restockCatatan, setRestockCatatan] = useState('');
  const [catatKasKulakan, setCatatKasKulakan] = useState(false);
  const [savingRestock, setSavingRestock] = useState(false);

  // Stock Opname Bahan modal (supports both row-specific and global dropdown selection)
  const [opnameOpen, setOpnameOpen] = useState(false);
  const [opnameBahanId, setOpnameBahanId] = useState('');
  const [opnameActualInput, setOpnameActualInput] = useState('');
  const [opnameReason, setOpnameReason] = useState(OPNAME_REASON_OPTIONS[0]);
  const [opnameNote, setOpnameNote] = useState('');
  const [savingOpname, setSavingOpname] = useState(false);

  // Stock Opname Massal state
  const [bulkOpnameTargetType, setBulkOpnameTargetType] = useState<'bahan' | 'produk_jadi'>('bahan');
  const [bulkOpnameInputs, setBulkOpnameInputs] = useState<Record<string, string>>({});
  const [bulkOpnameSearch, setBulkOpnameSearch] = useState('');
  const [bulkOpnameFilter, setBulkOpnameFilter] = useState<BulkOpnameFilter>('all');
  const [bulkOpnameReason, setBulkOpnameReason] = useState(OPNAME_REASON_OPTIONS[0]);
  const [bulkOpnameNote, setBulkOpnameNote] = useState('');
  const [bulkOpnameIncludeZero, setBulkOpnameIncludeZero] = useState(true);
  const [savingBulkOpname, setSavingBulkOpname] = useState(false);
  const [bulkOpnameProgress, setBulkOpnameProgress] = useState<{
    current: number;
    total: number;
  } | null>(null);

  // Produk Jadi Restock / Opname modals (inside Stok & Bahan Baku)
  const [menuRestockTarget, setMenuRestockTarget] = useState<MenuItem | null>(null);
  const [menuRestockQty, setMenuRestockQty] = useState('');
  const [menuRestockCatatan, setMenuRestockCatatan] = useState('');
  const [menuRestockCatatKas, setMenuRestockCatatKas] = useState(false);
  const [menuRestockHarga, setMenuRestockHarga] = useState('');
  const [savingMenuRestock, setSavingMenuRestock] = useState(false);

  const [menuOpnameTarget, setMenuOpnameTarget] = useState<MenuItem | null>(null);
  const [menuOpnameActual, setMenuOpnameActual] = useState('');
  const [menuOpnameReason, setMenuOpnameReason] = useState(OPNAME_REASON_OPTIONS[0]);
  const [menuOpnameNote, setMenuOpnameNote] = useState('');
  const [savingMenuOpname, setSavingMenuOpname] = useState(false);

  const [menuEditTarget, setMenuEditTarget] = useState<MenuItem | null>(null);
  const [menuEditNama, setMenuEditNama] = useState('');
  const [menuEditKategori, setMenuEditKategori] = useState('');
  const [menuEditHargaJual, setMenuEditHargaJual] = useState('');
  const [menuEditHpp, setMenuEditHpp] = useState('');
  const [menuEditStok, setMenuEditStok] = useState('');
  const [menuEditStokMin, setMenuEditStokMin] = useState('5');
  const [menuEditAvailable, setMenuEditAvailable] = useState(true);
  const [savingMenuEdit, setSavingMenuEdit] = useState(false);

  const [deleteMenuTarget, setDeleteMenuTarget] = useState<MenuItem | null>(null);
  const [deletingMenu, setDeletingMenu] = useState(false);

  // Delete confirmation
  const [deleteTarget, setDeleteTarget] = useState<BahanBaku | null>(null);
  const [deleting, setDeleting] = useState(false);

  // Waste Log modal
  const [wasteOpen, setWasteOpen] = useState(false);
  const [wasteSourceType, setWasteSourceType] = useState<'manual' | 'bahan' | 'menu'>('bahan');
  const [wasteSourceId, setWasteSourceId] = useState('');
  const [wasteNamaItem, setWasteNamaItem] = useState('');
  const [wasteJumlah, setWasteJumlah] = useState('');
  const [wasteSatuan, setWasteSatuan] = useState('');
  const [wasteKerugian, setWasteKerugian] = useState('');
  const [wasteKeterangan, setWasteKeterangan] = useState('');
  const [wasteDeductStock, setWasteDeductStock] = useState(true);
  const [savingWaste, setSavingWaste] = useState(false);
  const [deleteWasteTarget, setDeleteWasteTarget] = useState<WasteLog | null>(null);
  const [deletingWaste, setDeletingWaste] = useState(false);

  const fetchFreshLogStok = useCallback(async () => {
    if (!userId) return;
    setLoadingLogs(true);
    try {
      const fetchAllRemoteLogs = async (): Promise<LogStok[]> => {
        const allRows: LogStok[] = [];
        const pageSize = 1000;
        for (let page = 0; page < 5; page += 1) {
          const from = page * pageSize;
          const to = from + pageSize - 1;
          const { data, error } = await supabase
            .from('log_stok')
            .select('*')
            .eq('user_id', userId)
            .range(from, to);
          if (error) throw error;
          const batch = (data as LogStok[]) ?? [];
          allRows.push(...batch);
          if (batch.length < pageSize) break;
        }
        return allRows;
      };

      const fetchAllRemoteWaste = async (): Promise<WasteLog[]> => {
        const allRows: WasteLog[] = [];
        const pageSize = 1000;
        for (let page = 0; page < 5; page += 1) {
          const from = page * pageSize;
          const to = from + pageSize - 1;
          const { data, error } = await supabase
            .from('waste_log')
            .select('*')
            .eq('user_id', userId)
            .range(from, to);
          if (error) throw error;
          const batch = (data as WasteLog[]) ?? [];
          allRows.push(...batch);
          if (batch.length < pageSize) break;
        }
        return allRows;
      };

      const [allRows, allWasteRows] = await Promise.all([
        fetchAllRemoteLogs(),
        fetchAllRemoteWaste(),
      ]);

      const normalized = allRows
        .map((l) => ({
          ...l,
          bahan_local_id: l.bahan_local_id ?? l.bahan_baku_local_id ?? null,
          qty_kemasan:
            l.qty_kemasan !== undefined && l.qty_kemasan !== null ? Number(l.qty_kemasan) : null,
          isi_per_kemasan:
            l.isi_per_kemasan !== undefined && l.isi_per_kemasan !== null
              ? Number(l.isi_per_kemasan)
              : null,
        }))
        .sort((a, b) => getLogTime(b) - getLogTime(a));

      const normalizedWaste = allWasteRows
        .map((w) => ({
          ...w,
          bahan_local_id: w.bahan_local_id ?? w.bahan_baku_local_id ?? null,
          total_kerugian: w.total_kerugian ?? w.nilai_kerugian ?? w.estimasi_kerugian ?? 0,
          keterangan: w.keterangan ?? w.alasan ?? w.catatan ?? null,
        }))
        .sort((a, b) => getWasteTime(b) - getWasteTime(a));

      setRemoteLogs(normalized);
      setRemoteWasteLogs(normalizedWaste);
    } catch (err: unknown) {
      onNotify('error', getErrorMessage(err, 'Gagal memuat riwayat mutasi stok dari server.'));
    } finally {
      setLoadingLogs(false);
    }
  }, [userId, onNotify]);

  useEffect(() => {
    if (activeSubTab === 'mutasi') {
      void fetchFreshLogStok();
    }
  }, [activeSubTab, fetchFreshLogStok]);

  // Keep remoteLogs & remoteWasteLogs aligned when parent props update after mutations
  useEffect(() => {
    setRemoteLogs(null);
  }, [logStok]);

  useEffect(() => {
    setRemoteWasteLogs(null);
  }, [wasteLog]);

  const effectiveLogs = useMemo(() => {
    const source = remoteLogs ?? logStok;
    return [...source].sort((a, b) => {
      const diff = getLogTime(b) - getLogTime(a);
      if (diff !== 0) return diff;
      return normalizeTimestamp(b.updated_at) - normalizeTimestamp(a.updated_at);
    });
  }, [remoteLogs, logStok]);

  const effectiveWasteLogs = useMemo(() => {
    const source = remoteWasteLogs ?? wasteLog;
    return [...source].sort((a, b) => {
      const diff = getWasteTime(b) - getWasteTime(a);
      if (diff !== 0) return diff;
      return normalizeTimestamp(b.updated_at) - normalizeTimestamp(a.updated_at);
    });
  }, [remoteWasteLogs, wasteLog]);

  const produkJadiMenus = useMemo(
    () => menus.filter((m) => m.is_produk_jadi || m.pakai_resep === false),
    [menus]
  );

  const retailCategorySuggestions = useMemo(() => {
    const set = new Set<string>(['Umum', 'Minuman', 'Makanan', 'Snack', 'Merchandise']);
    menus.forEach((m) => {
      const cat = (m.kategori || '').trim();
      if (cat) set.add(cat);
    });
    return Array.from(set);
  }, [menus]);

  const unitDropdownOptions = useMemo<SearchDropdownOption[]>(() => {
    const base: SearchDropdownOption[] = STANDARD_BAHAN_UNITS.map((u) => ({
      value: u,
      label: u,
    }));
    const normalizedCurrent = form.satuan.trim()
      ? normalizeBahanSatuan(form.satuan, '')
      : '';
    if (
      normalizedCurrent &&
      !(STANDARD_BAHAN_UNITS as readonly string[]).includes(normalizedCurrent)
    ) {
      base.push({ value: normalizedCurrent, label: normalizedCurrent });
    }
    return base;
  }, [form.satuan]);

  const packagingDropdownOptions = useMemo<SearchDropdownOption[]>(
    () => PACKAGING_SUGGESTIONS.map((p) => ({ value: p, label: p })),
    []
  );

  const bahanKategoriDropdownOptions = useMemo<SearchDropdownOption[]>(() => {
    const base: SearchDropdownOption[] = BAHAN_BAKU_CATEGORIES.map((cat) => ({
      value: cat,
      label: cat,
    }));
    if (
      form.kategori &&
      !(BAHAN_BAKU_CATEGORIES as readonly string[]).includes(form.kategori)
    ) {
      base.push({ value: form.kategori, label: form.kategori });
    }
    return base;
  }, [form.kategori]);

  const opnameReasonDropdownOptions = useMemo<SearchDropdownOption[]>(
    () => OPNAME_REASON_OPTIONS.map((r) => ({ value: r, label: r })),
    []
  );

  const restockBahanOptions = useMemo<SearchDropdownOption[]>(
    () =>
      bahanBaku.map((b) => ({
        value: b.id,
        label: b.nama,
        sublabel: `Stok: ${formatNumber(b.stok)} ${b.satuan} · ${formatRupiahPrecise(b.harga_modal_satuan)}/${b.satuan}`,
        keywords: `${b.kategori ?? ''} ${b.satuan ?? ''}`,
      })),
    [bahanBaku]
  );

  const opnameBahanOptions = useMemo<SearchDropdownOption[]>(
    () =>
      bahanBaku.map((b) => ({
        value: b.id,
        label: b.nama,
        sublabel: `Sistem: ${formatNumber(b.stok)} ${b.satuan}`,
        keywords: `${b.kategori ?? ''} ${b.satuan ?? ''}`,
      })),
    [bahanBaku]
  );

  const retailMenuOptions = useMemo<SearchDropdownOption[]>(
    () =>
      produkJadiMenus.map((m) => ({
        value: m.id,
        label: m.nama,
        sublabel: `Stok: ${formatNumber(m.stok_langsung)} pcs`,
        keywords: m.kategori ?? '',
      })),
    [produkJadiMenus]
  );

  const wasteSourceTypeOptions = useMemo<SearchDropdownOption[]>(
    () => [
      { value: 'bahan', label: `Bahan Baku (${bahanBaku.length})` },
      { value: 'menu', label: `Menu Produk Retail (${produkJadiMenus.length})` },
      { value: 'manual', label: 'Input Manual' },
    ],
    [bahanBaku.length, produkJadiMenus.length]
  );

  const summary = useMemo(() => {
    let totalAsset = 0;
    let criticalCount = 0;
    let lowOnlyCount = 0;
    let emptyCount = 0;
    let minusCount = 0;
    let packagingCount = 0;

    for (const item of bahanBaku) {
      const stok = Number(item.stok ?? 0);
      const harga = Number(item.harga_modal_satuan ?? item.harga_beli_per_satuan ?? 0);
      totalAsset += stok * harga;
      if (item.pakai_kemasan) packagingCount += 1;
      if (isBahanCritical(item)) criticalCount += 1;
      if (isBahanLowOnly(item)) lowOnlyCount += 1;
      if (isBahanEmptyOrMinus(item)) {
        emptyCount += 1;
        if (stok < 0) minusCount += 1;
      }
    }

    return {
      totalItems: bahanBaku.length,
      totalAsset,
      criticalCount,
      lowOnlyCount,
      emptyCount,
      minusCount,
      packagingCount,
      curahCount: bahanBaku.length - packagingCount,
    };
  }, [bahanBaku]);

  const produkJadiSummary = useMemo(() => {
    let criticalCount = 0;
    let lowOnlyCount = 0;
    let emptyCount = 0;

    for (const m of produkJadiMenus) {
      const stok = Number(m.stok_langsung ?? m.stok ?? 0);
      const lowThreshold = getMenuLowStockThreshold(m);
      if (stok <= lowThreshold) criticalCount += 1;
      if (stok > 0 && stok <= lowThreshold) lowOnlyCount += 1;
      if (stok <= 0) emptyCount += 1;
    }

    return {
      totalItems: produkJadiMenus.length,
      criticalCount,
      lowOnlyCount,
      emptyCount,
    };
  }, [produkJadiMenus]);

  const bahanCategorySummary = useMemo(() => {
    const counts = new Map<string, number>();
    for (const cat of BAHAN_BAKU_CATEGORIES) {
      counts.set(cat, 0);
    }
    for (const item of bahanBaku) {
      const cat = normalizeBahanKategori(item.kategori);
      counts.set(cat, (counts.get(cat) ?? 0) + 1);
    }
    const extraCategories = Array.from(counts.keys()).filter(
      (cat) => !(BAHAN_BAKU_CATEGORIES as readonly string[]).includes(cat)
    );
    return {
      counts,
      options: [...BAHAN_BAKU_CATEGORIES, ...extraCategories],
    };
  }, [bahanBaku]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return bahanBaku.filter((item) => {
      if (stockFilter === 'critical' && !isBahanCritical(item)) return false;
      if (stockFilter === 'low' && !isBahanLowOnly(item)) return false;
      if (stockFilter === 'empty' && !isBahanEmptyOrMinus(item)) return false;

      const kategori = normalizeBahanKategori(item.kategori);
      if (categoryFilter !== 'ALL' && kategori !== categoryFilter) return false;

      if (!q) return true;
      return (
        (item.nama || '').toLowerCase().includes(q) ||
        kategori.toLowerCase().includes(q) ||
        (item.satuan || '').toLowerCase().includes(q) ||
        (item.pakai_kemasan && (item.nama_kemasan || '').toLowerCase().includes(q))
      );
    });
  }, [bahanBaku, searchQuery, stockFilter, categoryFilter]);

  const filteredProdukJadi = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return produkJadiMenus.filter((m) => {
      const stok = Number(m.stok_langsung ?? m.stok ?? 0);
      const lowThreshold = getMenuLowStockThreshold(m);
      if (stockFilter === 'critical' && stok > lowThreshold) return false;
      if (stockFilter === 'low' && (stok <= 0 || stok > lowThreshold)) return false;
      if (stockFilter === 'empty' && stok > 0) return false;
      if (!q) return true;
      return (
        (m.nama || '').toLowerCase().includes(q) ||
        (m.kategori || '').toLowerCase().includes(q)
      );
    });
  }, [produkJadiMenus, searchQuery, stockFilter]);

  const filteredLogs = useMemo(() => {
    const q = logSearchQuery.trim().toLowerCase();
    return effectiveLogs.filter((log) => {
      const classified = classifyLogActivity(log);
      if (logActivityFilter !== 'ALL' && classified.category !== logActivityFilter) {
        return false;
      }
      if (!q) return true;
      const matchedBahan = findBahanForLog(log, bahanBaku);
      const nama = (log.nama_item || matchedBahan?.nama || '').toLowerCase();
      const note = getLogNote(log).toLowerCase();
      const oleh = (log.oleh || '').toLowerCase();
      const ref = `${log.referensi ?? ''} ${log.no_order ?? ''}`.toLowerCase();
      return (
        nama.includes(q) ||
        note.includes(q) ||
        oleh.includes(q) ||
        ref.includes(q) ||
        classified.label.toLowerCase().includes(q)
      );
    });
  }, [effectiveLogs, logSearchQuery, logActivityFilter, bahanBaku]);

  const logCounts = useMemo(() => {
    const counts = {
      ALL: effectiveLogs.length,
      MASUK: 0,
      KELUAR: 0,
      OPNAME: 0,
      KOREKSI: 0,
      WASTE: effectiveWasteLogs.length,
    };
    for (const log of effectiveLogs) {
      const { category } = classifyLogActivity(log);
      counts[category] += 1;
    }
    return counts;
  }, [effectiveLogs, effectiveWasteLogs.length]);

  const filteredWasteLogs = useMemo(() => {
    const q = logSearchQuery.trim().toLowerCase();
    if (!q) return effectiveWasteLogs;
    return effectiveWasteLogs.filter((w) => {
      const nama = (w.nama_item || '').toLowerCase();
      const satuan = (w.satuan || '').toLowerCase();
      const note = getWasteNote(w).toLowerCase();
      const actor = getWasteActor(w).toLowerCase();
      return (
        nama.includes(q) ||
        satuan.includes(q) ||
        note.includes(q) ||
        actor.includes(q)
      );
    });
  }, [effectiveWasteLogs, logSearchQuery]);

  const filteredWasteTotalLoss = useMemo(
    () => filteredWasteLogs.reduce((acc, w) => acc + getWasteLoss(w), 0),
    [filteredWasteLogs]
  );

  const negativeStockItems = useMemo(() => {
    const bahanNeg = bahanBaku
      .filter((item) => Number(item.stok ?? 0) < 0)
      .map((item) => ({
        key: `bahan-${item.id}`,
        type: 'bahan' as const,
        bahan: item,
        nama: item.nama,
        satuan: item.satuan || 'unit',
        stok: Number(item.stok ?? 0),
      }));
    const menuNeg = produkJadiMenus
      .filter((m) => Number(m.stok_langsung ?? 0) < 0)
      .map((m) => ({
        key: `menu-${m.id}`,
        type: 'menu' as const,
        menu: m,
        nama: m.nama,
        satuan: 'pcs',
        stok: Number(m.stok_langsung ?? 0),
      }));
    return [...bahanNeg, ...menuNeg];
  }, [bahanBaku, produkJadiMenus]);

  const activeBulkTargetType: 'bahan' | 'produk_jadi' =
    bulkOpnameTargetType === 'produk_jadi' && produkJadiMenus.length > 0 ? 'produk_jadi' : 'bahan';

  const bulkOpnameItems = useMemo(() => {
    if (activeBulkTargetType === 'produk_jadi') {
      return produkJadiMenus.map((m) => {
        const stokSistem = Number(m.stok_langsung ?? m.stok ?? 0);
        const unitCost = Number(m.hpp ?? 0);
        return {
          key: `produk_jadi:${m.id}`,
          type: 'produk_jadi' as const,
          id: m.id,
          localId: m.local_id ?? null,
          nama: m.nama,
          kategori: m.kategori || 'Produk Jadi',
          satuan: 'pcs',
          stokSistem,
          unitCost,
          threshold: 5,
          isCritical: stokSistem <= 5,
          pkg: null as ReturnType<typeof normalizeBahanBakuFields> | null,
        };
      });
    }

    return bahanBaku.map((b) => {
      const stokSistem = Number(b.stok ?? 0);
      const unitCost = Number(b.harga_modal_satuan ?? b.harga_beli_per_satuan ?? 0);
      const threshold = getBahanThreshold(b);
      return {
        key: `bahan:${b.id}`,
        type: 'bahan' as const,
        id: b.id,
        localId: b.local_id ?? null,
        nama: b.nama,
        kategori: `Batas min: > ${formatNumber(threshold)} ${b.satuan}`,
        satuan: b.satuan || 'unit',
        stokSistem,
        unitCost,
        threshold,
        isCritical: isBahanCritical(b),
        pkg: normalizeBahanBakuFields(b),
      };
    });
  }, [activeBulkTargetType, bahanBaku, produkJadiMenus]);

  const bulkOpnameEvaluated = useMemo(() => {
    return bulkOpnameItems.map((item) => {
      const rawInput = bulkOpnameInputs[item.key] ?? '';
      const trimmed = rawInput.trim();
      const parsed = Number(trimmed);
      const isFilled = trimmed !== '' && Number.isFinite(parsed);
      const stokAktual = isFilled ? parsed : item.stokSistem;
      const selisih = isFilled ? stokAktual - item.stokSistem : 0;
      const hasDiff = isFilled && Math.abs(selisih) > 1e-6;
      const dampakNilai = hasDiff ? selisih * item.unitCost : 0;

      return {
        ...item,
        rawInput,
        isFilled,
        stokAktual,
        selisih,
        hasDiff,
        dampakNilai,
      };
    });
  }, [bulkOpnameItems, bulkOpnameInputs]);

  const bulkOpnameSummary = useMemo(() => {
    let filledCount = 0;
    let diffCount = 0;
    let surplusCount = 0;
    let deficitCount = 0;
    let zeroDiffCount = 0;
    let criticalCount = 0;
    let netValueImpact = 0;

    const actionableItems: typeof bulkOpnameEvaluated = [];

    for (const row of bulkOpnameEvaluated) {
      if (row.isCritical) criticalCount += 1;
      if (!row.isFilled) continue;

      filledCount += 1;
      if (row.hasDiff) {
        diffCount += 1;
        if (row.selisih > 0) surplusCount += 1;
        else deficitCount += 1;
        netValueImpact += row.dampakNilai;
        actionableItems.push(row);
      } else {
        zeroDiffCount += 1;
        if (bulkOpnameIncludeZero) {
          actionableItems.push(row);
        }
      }
    }

    return {
      totalItems: bulkOpnameEvaluated.length,
      filledCount,
      diffCount,
      surplusCount,
      deficitCount,
      zeroDiffCount,
      criticalCount,
      netValueImpact,
      actionableItems,
    };
  }, [bulkOpnameEvaluated, bulkOpnameIncludeZero]);

  const filteredBulkOpnameRows = useMemo(() => {
    const q = bulkOpnameSearch.trim().toLowerCase();
    return bulkOpnameEvaluated.filter((row) => {
      if (bulkOpnameFilter === 'filled' && !row.isFilled) return false;
      if (bulkOpnameFilter === 'diff' && !row.hasDiff) return false;
      if (bulkOpnameFilter === 'critical' && !row.isCritical) return false;

      if (!q) return true;
      return (
        row.nama.toLowerCase().includes(q) ||
        row.satuan.toLowerCase().includes(q) ||
        row.kategori.toLowerCase().includes(q) ||
        Boolean(row.pkg?.pakai_kemasan && row.pkg.nama_kemasan.toLowerCase().includes(q))
      );
    });
  }, [bulkOpnameEvaluated, bulkOpnameSearch, bulkOpnameFilter]);

  const handleBulkOpnameInputChange = (key: string, value: string) => {
    setBulkOpnameInputs((prev) => ({
      ...prev,
      [key]: value,
    }));
  };

  const handleBulkFillAllSystem = () => {
    if (filteredBulkOpnameRows.length === 0) return;
    setBulkOpnameInputs((prev) => {
      const next = { ...prev };
      for (const row of filteredBulkOpnameRows) {
        next[row.key] = String(row.stokSistem);
      }
      return next;
    });
    onNotify(
      'info',
      `${filteredBulkOpnameRows.length} item diisi sama dengan stok sistem. Silakan ubah item yang memiliki selisih fisik.`
    );
  };

  const handleBulkClearInputs = () => {
    const prefix = `${activeBulkTargetType}:`;
    setBulkOpnameInputs((prev) => {
      const next: Record<string, string> = {};
      for (const [k, v] of Object.entries(prev)) {
        if (!k.startsWith(prefix)) next[k] = v;
      }
      return next;
    });
  };

  const handleSaveBulkOpname = async () => {
    const targets = bulkOpnameSummary.actionableItems;
    if (targets.length === 0) {
      onNotify(
        'error',
        bulkOpnameSummary.filledCount === 0
          ? 'Isi stok fisik aktual minimal pada 1 baris sebelum menyimpan.'
          : 'Tidak ada item dengan selisih stok untuk disimpan. Centang opsi catat selisih 0 jika ingin mencatat audit sesuai.'
      );
      return;
    }

    const detail = bulkOpnameNote.trim();
    const baseNote =
      activeBulkTargetType === 'produk_jadi'
        ? `Stock Opname Massal Produk (${bulkOpnameReason})`
        : `Stock Opname Massal (${bulkOpnameReason})`;
    const keterangan = detail ? `${baseNote}: ${detail}` : baseNote;

    setSavingBulkOpname(true);
    setBulkOpnameProgress({ current: 0, total: targets.length });

    const succeededKeys = new Set<string>();
    const errors: string[] = [];

    try {
      for (let i = 0; i < targets.length; i += 1) {
        const row = targets[i];
        setBulkOpnameProgress({ current: i + 1, total: targets.length });
        try {
          if (row.type === 'bahan') {
            if (row.hasDiff) {
              await sesuaikanStokBahan({
                userId,
                bahanId: row.id,
                delta: row.selisih,
                jenisAktivitas: 'STOCK_OPNAME',
                cloudId: generateCloudId(),
                keterangan,
              });
            } else {
              await insertLogStok({
                userId,
                bahanId: row.id,
                bahanLocalId: row.localId,
                namaItem: row.nama,
                satuan: row.satuan,
                jenisAktivitas: 'STOCK_OPNAME',
                jumlahPerubahan: 0,
                stokSebelum: row.stokSistem,
                stokSesudah: row.stokAktual,
                oleh: 'Owner (Backoffice)',
                keterangan: `${keterangan} · Stok fisik sesuai`,
              });
            }
          } else if (row.hasDiff) {
            await sesuaikanStokMenu({
              userId,
              menuId: row.id,
              delta: row.selisih,
              jenisAktivitas: 'STOCK_OPNAME',
              cloudId: generateCloudId(),
              keterangan,
            });
          } else {
            await insertLogStok({
              userId,
              menuId: row.id,
              menuLocalId: row.localId,
              namaItem: row.nama,
              satuan: 'pcs',
              jenisAktivitas: 'STOCK_OPNAME',
              jumlahPerubahan: 0,
              stokSebelum: row.stokSistem,
              stokSesudah: row.stokAktual,
              oleh: 'Owner (Backoffice)',
              keterangan: `${keterangan} · Stok fisik sesuai`,
            });
          }
          succeededKeys.add(row.key);
        } catch (err: unknown) {
          errors.push(`${row.nama}: ${getErrorMessage(err, 'Gagal menyimpan')}`);
        }
      }

      if (succeededKeys.size > 0) {
        setBulkOpnameInputs((prev) => {
          const next = { ...prev };
          for (const key of succeededKeys) {
            delete next[key];
          }
          return next;
        });
        await onRefresh();
      }

      if (errors.length === 0) {
        onNotify(
          'success',
          `Stock opname massal selesai! ${succeededKeys.size} item berhasil disesuaikan & dicatat ke log stok.`
        );
        setBulkOpnameNote('');
      } else if (succeededKeys.size > 0) {
        onNotify(
          'info',
          `${succeededKeys.size} item tersimpan, ${errors.length} gagal (${errors[0]}). Item yang gagal masih tersimpan di input untuk dicoba ulang.`
        );
      } else {
        onNotify('error', errors[0] || 'Gagal menyimpan stock opname massal.');
      }
    } finally {
      setSavingBulkOpname(false);
      setBulkOpnameProgress(null);
    }
  };

  const formPreview = useMemo(() => {
    const satuanLabel = form.satuan.trim() || 'pcs';
    const parsedMin = Number(form.stok_minimum);
    const stokMinimum =
      form.stok_minimum.trim() !== '' && Number.isFinite(parsedMin) && parsedMin >= 0
        ? parsedMin
        : getLowStockThreshold(satuanLabel);

    if (form.pakai_kemasan) {
      const isiParsed = Number(form.isi_per_kemasan);
      const isiValid = Number.isFinite(isiParsed) && isiParsed > 0;
      const isi = isiValid ? isiParsed : 1;
      const qtyParsed = Number(form.qty_beli);
      const qty = Number.isFinite(qtyParsed) ? qtyParsed : 0;
      const totalHarga = Math.max(0, Number(form.total_harga_beli) || 0);
      const totalStok = qty * isi;
      const modalSatuan =
        totalStok > 0 ? Math.max(0, Number((totalHarga / totalStok).toFixed(2))) : 0;

      return {
        satuanLabel,
        stokMinimum,
        isi,
        isiValid,
        qty,
        totalStok,
        totalHarga,
        modalSatuan,
      };
    }

    const stokParsed = Number(form.stok_curah);
    const totalStok = Number.isFinite(stokParsed) ? stokParsed : 0;
    if (form.curah_cost_mode === 'total') {
      const totalHarga = Math.max(0, Number(form.total_harga_curah) || 0);
      const modalSatuan =
        totalStok > 0 ? Math.max(0, Number((totalHarga / totalStok).toFixed(2))) : 0;
      return {
        satuanLabel,
        stokMinimum,
        isi: 1,
        isiValid: true,
        qty: totalStok,
        totalStok,
        totalHarga,
        modalSatuan,
      };
    }

    const unitCost = Math.max(0, Number(form.harga_modal_satuan) || 0);
    const modalSatuan = Number(unitCost.toFixed(2));
    return {
      satuanLabel,
      stokMinimum,
      isi: 1,
      isiValid: true,
      qty: totalStok,
      totalStok,
      totalHarga: Math.max(0, totalStok * modalSatuan),
      modalSatuan,
    };
  }, [form]);

  const handleExportStockCsv = () => {
    if (bahanBaku.length === 0 && produkJadiMenus.length === 0) {
      onNotify('info', 'Belum ada data stok bahan baku atau produk jadi untuk diekspor.');
      return;
    }

    const headers = [
      'Tipe Item',
      'Nama Item',
      'Kategori',
      'Sisa Stok',
      'Satuan',
      'Batas Minimum',
      'Mode Kemasan',
      'Harga Modal WAC / Satuan (Rp)',
      'Nilai Aset (Rp)',
      'Status Stok',
    ];

    const rows: (string | number)[][] = [];
    for (const item of bahanBaku) {
      const stok = Number(item.stok ?? 0);
      const modal = Number(item.harga_modal_satuan ?? 0);
      const threshold = getBahanThreshold(item);
      const kategori = normalizeBahanKategori(item.kategori);
      const kemasanInfo =
        item.pakai_kemasan && item.isi_per_kemasan > 1
          ? `1 ${item.nama_kemasan || 'Kemasan'} = ${formatNumber(item.isi_per_kemasan)} ${item.satuan}`
          : 'Curah / Satuan Dasar';
      const status =
        stok < 0
          ? 'Stok Minus (Selisih Offline)'
          : stok === 0
            ? 'Stok Habis'
            : stok <= threshold
              ? 'Stok Menipis'
              : 'Aman';
      rows.push([
        'Bahan Baku',
        item.nama,
        kategori,
        stok,
        item.satuan || 'unit',
        threshold,
        kemasanInfo,
        modal,
        Math.round(stok * modal),
        status,
      ]);
    }

    for (const m of produkJadiMenus) {
      const stok = Number(m.stok_langsung ?? 0);
      const hpp = Number(m.hpp ?? 0);
      const status =
        stok < 0
          ? 'Stok Minus (Selisih Offline)'
          : stok === 0
            ? 'Stok Habis'
            : stok <= 5
              ? 'Stok Menipis'
              : 'Aman';
      rows.push([
        'Produk Jadi',
        m.nama,
        m.kategori || 'Produk Jadi',
        stok,
        'pcs',
        5,
        'Produk Jadi',
        hpp,
        Math.round(stok * hpp),
        status,
      ]);
    }

    const stamp = new Date().toISOString().slice(0, 10);
    downloadCsv(`laporan-stok-qilo-${stamp}.csv`, headers, rows);
    onNotify('success', `Berhasil mengekspor ${rows.length} item stok ke CSV.`);
  };

  const handleExportLogStokCsv = () => {
    if (filteredLogs.length === 0) {
      onNotify('info', 'Belum ada riwayat mutasi stok untuk diekspor.');
      return;
    }

    const headers = [
      'Waktu',
      'Nama Bahan / Item',
      'Jenis Aktivitas',
      'Perubahan Jumlah',
      'Detail Kemasan',
      'Stok Sebelum',
      'Stok Akhir',
      'Oleh',
      'Keterangan / Referensi',
    ];

    const rows = filteredLogs.map((log) => {
      const qtyDisplay = formatLogQuantityDisplay(log, bahanBaku);
      const classified = classifyLogActivity(log);
      const refText = [getLogNote(log), log.no_order || log.referensi ? `Ref: ${log.no_order || log.referensi}` : '']
        .filter(Boolean)
        .join(' · ');
      return [
        formatDateTime(getLogTime(log)),
        log.nama_item || findBahanForLog(log, bahanBaku)?.nama || '-',
        classified.label,
        qtyDisplay.baseText,
        qtyDisplay.packagingText || '-',
        log.stok_sebelum ?? '-',
        log.stok_sesudah ?? '-',
        log.oleh || '-',
        refText,
      ];
    });

    const stamp = new Date().toISOString().slice(0, 10);
    downloadCsv(`riwayat-mutasi-stok-qilo-${stamp}.csv`, headers, rows);
    onNotify('success', `Berhasil mengekspor ${filteredLogs.length} baris mutasi stok ke CSV.`);
  };

  const handleExportWasteLogCsv = () => {
    if (filteredWasteLogs.length === 0) {
      onNotify('info', 'Belum ada histori waste untuk diekspor.');
      return;
    }

    const headers = [
      'Waktu',
      'Nama Item',
      'Jumlah',
      'Satuan',
      'Estimasi Kerugian (Rp)',
      'Oleh',
      'Keterangan',
    ];

    const rows = filteredWasteLogs.map((w) => [
      formatDateTime(getWasteTime(w)),
      w.nama_item || '-',
      getWasteQty(w),
      w.satuan || '-',
      getWasteLoss(w),
      getWasteActor(w),
      getWasteNote(w),
    ]);

    const stamp = new Date().toISOString().slice(0, 10);
    downloadCsv(`histori-waste-qilo-${stamp}.csv`, headers, rows);
    onNotify('success', `Berhasil mengekspor ${filteredWasteLogs.length} catatan waste ke CSV.`);
  };

  const openAddModal = () => {
    setForm(EMPTY_BAHAN);
    setFormOpen(true);
  };

  const openEditModal = (item: BahanBaku) => {
    const normalizedPkg = normalizeBahanBakuFields(item);
    const currentStok = Number(item.stok ?? 0);
    const currentCost = Math.max(0, Number(item.harga_modal_satuan ?? 0));
    const isi = normalizedPkg.isi_per_kemasan > 0 ? normalizedPkg.isi_per_kemasan : 1;
    const qtyFromStok = Number((currentStok / isi).toFixed(4));
    const totalNilai = Math.max(0, Math.round(currentStok * currentCost));

    setForm({
      id: item.id,
      cloud_id: item.cloud_id ?? null,
      local_id: item.local_id ?? null,
      nama: item.nama || '',
      kategori: normalizeBahanKategori(item.kategori),
      satuan: normalizeBahanSatuan(item.satuan ?? item.unit, 'gram'),
      pakai_kemasan: normalizedPkg.pakai_kemasan,
      nama_kemasan: normalizedPkg.pakai_kemasan ? normalizedPkg.nama_kemasan : '',
      isi_per_kemasan: String(normalizedPkg.pakai_kemasan ? isi : 1000),
      qty_beli: String(qtyFromStok),
      total_harga_beli: String(totalNilai),
      stok_curah: String(currentStok),
      curah_cost_mode: 'unit',
      total_harga_curah: String(totalNilai),
      harga_modal_satuan: String(currentCost),
      stok_minimum: String(getBahanThreshold(item)),
    });
    setFormOpen(true);
  };

  const handleToggleFormKemasan = (nextChecked: boolean) => {
    setForm((prev) => {
      if (nextChecked === prev.pakai_kemasan) return prev;
      if (nextChecked) {
        const isiNum = Number(prev.isi_per_kemasan);
        const hasIsi = prev.isi_per_kemasan.trim() !== '' && Number.isFinite(isiNum) && isiNum > 0;
        const isi = hasIsi ? isiNum : 1000;
        const curahStok = Number(prev.stok_curah);
        const hasCurahStok = prev.stok_curah.trim() !== '' && Number.isFinite(curahStok);
        const derivedQty = hasCurahStok
          ? String(Number((curahStok / isi).toFixed(4)))
          : prev.qty_beli;
        const curahTotal =
          prev.curah_cost_mode === 'total'
            ? prev.total_harga_curah
            : hasCurahStok && Number(prev.harga_modal_satuan) > 0
              ? String(Math.round(curahStok * Number(prev.harga_modal_satuan)))
              : prev.total_harga_beli;

        return {
          ...prev,
          pakai_kemasan: true,
          isi_per_kemasan: hasIsi ? String(isiNum) : prev.isi_per_kemasan,
          qty_beli: derivedQty,
          total_harga_beli: curahTotal || prev.total_harga_beli,
        };
      }

      const isiNum = Number(prev.isi_per_kemasan);
      const isi = Number.isFinite(isiNum) && isiNum > 0 ? isiNum : 1;
      const qtyNum = Number(prev.qty_beli);
      const hasQty = prev.qty_beli.trim() !== '' && Number.isFinite(qtyNum);
      const derivedStok = hasQty ? qtyNum * isi : Number(prev.stok_curah) || 0;
      const totalHarga = Number(prev.total_harga_beli) || 0;
      const derivedUnitCost =
        derivedStok > 0 && totalHarga > 0
          ? String(Number((totalHarga / derivedStok).toFixed(2)))
          : prev.harga_modal_satuan;

      return {
        ...prev,
        pakai_kemasan: false,
        stok_curah: hasQty ? String(derivedStok) : prev.stok_curah,
        total_harga_curah: prev.total_harga_beli || prev.total_harga_curah,
        harga_modal_satuan: derivedUnitCost,
      };
    });
  };

  const applyRestockSelection = (item: BahanBaku) => {
    const normalizedPkg = normalizeBahanBakuFields(item);
    setRestockBahanId(item.id);
    setRestockPakaiKemasan(normalizedPkg.pakai_kemasan);
    setRestockQtyKemasan('');
    setRestockQtyLangsung('');
    setRestockCostMode('total');
    setRestockTotalHargaBeli('');
    setRestockHargaSatuan('');
    setRestockCatatan('');
    setCatatKasKulakan(false);
  };

  const openRestockModal = (target?: BahanBaku) => {
    if (bahanBaku.length === 0) {
      onNotify('info', 'Tambahkan minimal 1 bahan baku terlebih dahulu sebelum melakukan restock.');
      return;
    }
    if (target) {
      applyRestockSelection(target);
    } else {
      setRestockBahanId('');
      setRestockPakaiKemasan(false);
      setRestockQtyKemasan('');
      setRestockQtyLangsung('');
      setRestockCostMode('total');
      setRestockTotalHargaBeli('');
      setRestockHargaSatuan('');
      setRestockCatatan('');
      setCatatKasKulakan(false);
    }
    setRestockOpen(true);
  };

  const applyOpnameSelection = (item: BahanBaku) => {
    setOpnameBahanId(item.id);
    setOpnameActualInput(String(Number(item.stok ?? 0)));
    setOpnameReason(OPNAME_REASON_OPTIONS[0]);
    setOpnameNote('');
  };

  const openOpnameModal = (target?: BahanBaku) => {
    if (bahanBaku.length === 0) {
      onNotify('info', 'Belum ada bahan baku yang dapat dilakukan stock opname.');
      return;
    }
    if (target) {
      applyOpnameSelection(target);
    } else {
      setOpnameBahanId('');
      setOpnameActualInput('');
      setOpnameReason(OPNAME_REASON_OPTIONS[0]);
      setOpnameNote('');
    }
    setOpnameOpen(true);
  };

  const restockTarget = useMemo(
    () => bahanBaku.find((b) => b.id === restockBahanId) ?? null,
    [bahanBaku, restockBahanId]
  );

  const opnameTarget = useMemo(
    () => bahanBaku.find((b) => b.id === opnameBahanId) ?? null,
    [bahanBaku, opnameBahanId]
  );

  const handleSaveBahan = async (e: FormEvent) => {
    e.preventDefault();
    const nama = form.nama.trim();
    const rawKategori = form.kategori.trim();
    const rawSatuan = form.satuan.trim();

    if (!nama) {
      onNotify('error', 'Nama bahan baku tidak boleh kosong.');
      return;
    }

    if (!rawSatuan) {
      onNotify('error', 'Satuan dasar bahan baku tidak boleh kosong.');
      return;
    }

    if (!rawKategori) {
      onNotify('error', 'Pilih kategori bahan baku terlebih dahulu.');
      return;
    }

    const kategori = normalizeBahanKategori(rawKategori);
    const satuan = normalizeBahanSatuan(rawSatuan, 'gram');

    if (form.pakai_kemasan && !formPreview.isiValid) {
      onNotify('error', 'Isi per kemasan harus lebih dari 0.');
      return;
    }

    const pkgFields = normalizeBahanBakuFields({
      pakai_kemasan: form.pakai_kemasan,
      nama_kemasan: form.nama_kemasan,
      isi_per_kemasan: form.pakai_kemasan ? formPreview.isi : 1,
    });

    const stok = Number.isFinite(formPreview.totalStok) ? formPreview.totalStok : 0;
    const hargaModal = Math.max(0, formPreview.modalSatuan);
    const stokMinimum = Math.max(0, Number(formPreview.stokMinimum) || 0);

    setSavingForm(true);
    try {
      const existingItem = form.id ? bahanBaku.find((b) => b.id === form.id) : undefined;
      const cloudId = form.cloud_id || existingItem?.cloud_id || form.id || generateCloudId();
      const localId = form.local_id ?? existingItem?.local_id ?? generateLocalId();
      const targetId = form.id ?? cloudId;
      const nowIso = new Date().toISOString();

      let minStockSavedToCloud = false;

      if (form.id) {
        const existingStok = Number(existingItem?.stok ?? 0);
        const stockChanged =
          Boolean(existingItem) && Math.abs(stok - existingStok) > 1e-6;

        const updatePayload: Record<string, unknown> = {
          cloud_id: cloudId,
          local_id: localId,
          nama,
          kategori,
          satuan,
          unit: satuan,
          stok_minimum: stokMinimum,
          batas_stok_menipis: stokMinimum,
          harga_modal_satuan: hargaModal,
          pakai_kemasan: pkgFields.pakai_kemasan,
          nama_kemasan: pkgFields.nama_kemasan,
          isi_per_kemasan: pkgFields.isi_per_kemasan,
          updated_at: nowIso,
        };
        if (!stockChanged) {
          updatePayload.stok = existingItem ? existingStok : stok;
        }

        const updatedRow = await updateRecordExact(
          'bahan_baku',
          {
            id: form.id,
            cloud_id: existingItem?.cloud_id ?? form.cloud_id,
            local_id: existingItem?.local_id ?? form.local_id,
          },
          userId,
          updatePayload,
          { aliasOverrides: { stok_minimum: 'min_stok', satuan: 'unit' } }
        );

        const resolvedIdentity = {
          id: String(updatedRow.id ?? form.id),
          cloud_id:
            typeof updatedRow.cloud_id === 'string'
              ? updatedRow.cloud_id
              : existingItem?.cloud_id ?? cloudId,
          local_id:
            typeof updatedRow.local_id === 'number'
              ? updatedRow.local_id
              : existingItem?.local_id ?? localId,
        };
        minStockSavedToCloud =
          'stok_minimum' in updatedRow ||
          'batas_stok_menipis' in updatedRow ||
          'min_stok' in updatedRow;
        if (minStockSavedToCloud) {
          clearBahanMinStockOverride(userId, resolvedIdentity);
        } else {
          writeBahanMinStockOverride(userId, resolvedIdentity, stokMinimum);
        }

        if (stockChanged && existingItem) {
          const delta = stok - existingStok;
          await sesuaikanStokBahan({
            userId,
            bahanId: String(updatedRow.id || form.id),
            delta,
            hargaModalBaru: hargaModal,
            jenisAktivitas: delta >= 0 ? 'MASUK' : 'PENYESUAIAN',
            cloudId: generateCloudId(),
            keterangan: `Penyesuaian stok "${nama}" dari form Edit Bahan Baku`,
          });
        }
      } else {
        const insertedRows = await adaptiveMutate(
          'insert',
          'bahan_baku',
          {
            id: targetId,
            cloud_id: cloudId,
            local_id: localId,
            user_id: userId,
            nama,
            kategori,
            satuan,
            unit: satuan,
            stok,
            stok_minimum: stokMinimum,
            batas_stok_menipis: stokMinimum,
            harga_modal_satuan: hargaModal,
            pakai_kemasan: pkgFields.pakai_kemasan,
            nama_kemasan: pkgFields.nama_kemasan,
            isi_per_kemasan: pkgFields.isi_per_kemasan,
            updated_at: nowIso,
          },
          { aliasOverrides: { stok_minimum: 'min_stok', satuan: 'unit' }, returning: true }
        );
        const insertedRow = insertedRows[0] ?? {};
        const resolvedIdentity = {
          id: typeof insertedRow.id === 'string' ? insertedRow.id : targetId,
          cloud_id:
            typeof insertedRow.cloud_id === 'string' ? insertedRow.cloud_id : cloudId,
          local_id:
            typeof insertedRow.local_id === 'number' ? insertedRow.local_id : localId,
        };
        minStockSavedToCloud =
          'stok_minimum' in insertedRow ||
          'batas_stok_menipis' in insertedRow ||
          'min_stok' in insertedRow;
        if (minStockSavedToCloud) {
          clearBahanMinStockOverride(userId, resolvedIdentity);
        } else {
          writeBahanMinStockOverride(userId, resolvedIdentity, stokMinimum);
        }

        if (stok > 0) {
          await insertLogStok({
            userId,
            bahanId: targetId,
            bahanLocalId: localId,
            namaItem: nama,
            satuan,
            jenisAktivitas: 'MASUK',
            jumlahPerubahan: stok,
            stokSebelum: 0,
            stokSesudah: stok,
            qtyKemasan: pkgFields.pakai_kemasan ? formPreview.qty : null,
            isiPerKemasan: pkgFields.pakai_kemasan ? pkgFields.isi_per_kemasan : null,
            oleh: 'Owner (Backoffice)',
            keterangan: `Stok awal bahan baku "${nama}"`,
          });
        }
      }

      await onRefresh();
      setFormOpen(false);
      onNotify(
        'success',
        !minStockSavedToCloud
          ? `Bahan baku "${nama}" disimpan (batas stok menipis ${formatNumber(stokMinimum)} ${satuan} tersimpan lokal karena kolom stok_minimum belum ada di Supabase).`
          : form.id
            ? `Bahan baku "${nama}" berhasil diperbarui.`
            : `Bahan baku "${nama}" berhasil ditambahkan.`
      );
    } catch (err: unknown) {
      onNotify('error', getErrorMessage(err, 'Gagal menyimpan bahan baku.'));
    } finally {
      setSavingForm(false);
    }
  };

  const restockPreview = useMemo(() => {
    if (!restockTarget) return null;
    const pkg = normalizeBahanBakuFields(restockTarget);
    const stokLama = Number(restockTarget.stok ?? 0);
    const hargaModalLama = Math.max(
      0,
      Number(restockTarget.harga_modal_satuan ?? restockTarget.harga_beli_per_satuan ?? 0)
    );
    const isiPerKemasan = pkg.isi_per_kemasan > 0 ? pkg.isi_per_kemasan : 1;
    const namaKemasan = pkg.nama_kemasan || 'Kemasan';

    const qtyKemasan = Math.max(0, Number(restockQtyKemasan) || 0);
    const qtyLangsung = Math.max(0, Number(restockQtyLangsung) || 0);
    const totalStokMasuk = restockPakaiKemasan ? qtyKemasan * isiPerKemasan : qtyLangsung;

    const inputTotal = Math.max(0, Number(restockTotalHargaBeli) || 0);
    const inputUnit = Math.max(0, Number(restockHargaSatuan) || 0);
    const totalHargaBeliBaru =
      restockCostMode === 'total' ? inputTotal : totalStokMasuk * inputUnit;

    const modalMasukSatuan =
      totalStokMasuk > 0
        ? Math.max(0, Number((totalHargaBeliBaru / totalStokMasuk).toFixed(2)))
        : restockCostMode === 'unit'
          ? inputUnit
          : 0;

    // Formula WAC selaras Android Qilo POS Kasir:
    // jika stok_lama <= 0, gunakan harga beli baru;
    // jika stok_lama > 0: ((stok_lama * harga_lama) + total_biaya_baru) / (stok_lama + qty_masuk)
    const wacRaw =
      totalStokMasuk > 0
        ? stokLama <= 0
          ? modalMasukSatuan
          : (stokLama * hargaModalLama + totalHargaBeliBaru) / (stokLama + totalStokMasuk)
        : hargaModalLama;
    const wacBaru = Math.max(0, Number(wacRaw.toFixed(2)));
    const stokBaru = stokLama + totalStokMasuk;

    return {
      isItemPakaiKemasan: pkg.pakai_kemasan,
      stokLama,
      hargaModalLama,
      isiPerKemasan,
      namaKemasan,
      qtyKemasan,
      qtyLangsung,
      totalHargaBeliBaru,
      totalStokMasuk,
      wacBaru,
      stokBaru,
      modalMasukSatuan,
    };
  }, [
    restockTarget,
    restockPakaiKemasan,
    restockQtyKemasan,
    restockQtyLangsung,
    restockCostMode,
    restockTotalHargaBeli,
    restockHargaSatuan,
  ]);

  const handleSaveRestock = async (e: FormEvent) => {
    e.preventDefault();
    if (!restockTarget || !restockPreview) return;

    if (restockPreview.totalStokMasuk <= 0) {
      onNotify(
        'error',
        restockPakaiKemasan
          ? `Qty beli ${restockPreview.namaKemasan} harus lebih dari 0.`
          : 'Jumlah stok masuk harus lebih dari 0.'
      );
      return;
    }

    const supplierOrNote = restockCatatan.trim();
    const baseNote = restockPakaiKemasan
      ? `Restock ${formatNumber(restockPreview.qtyKemasan)} ${restockPreview.namaKemasan} (@ ${formatNumber(
          restockPreview.isiPerKemasan
        )} ${restockTarget.satuan})`
      : `Restock ${restockTarget.nama} (+${formatNumber(restockPreview.totalStokMasuk)} ${
          restockTarget.satuan
        })`;
    const logNote = supplierOrNote ? `${baseNote} · ${supplierOrNote}` : baseNote;

    setSavingRestock(true);
    try {
      const restockCloudId = generateCloudId();
      await sesuaikanStokBahan({
        userId,
        bahanId: restockTarget.id,
        delta: restockPreview.totalStokMasuk,
        hargaModalBaru: restockPreview.wacBaru,
        qtyKemasan: restockPakaiKemasan ? restockPreview.qtyKemasan : null,
        isiPerKemasan: restockPakaiKemasan ? restockPreview.isiPerKemasan : null,
        jenisAktivitas: 'MASUK',
        cloudId: restockCloudId,
        keterangan: logNote,
      });

      if (catatKasKulakan && restockPreview.totalHargaBeliBaru > 0) {
        const kasBase = restockPakaiKemasan
          ? `Belanja ${restockTarget.nama} (${formatNumber(restockPreview.qtyKemasan)} ${
              restockPreview.namaKemasan
            } @ ${formatNumber(restockPreview.isiPerKemasan)} ${restockTarget.satuan})`
          : `Belanja ${restockTarget.nama} (+${formatNumber(restockPreview.totalStokMasuk)} ${
              restockTarget.satuan
            })`;
        const kasNote = supplierOrNote ? `${kasBase} · ${supplierOrNote}` : kasBase;

        try {
          await catatPengeluaranKas({
            userId,
            kategori: 'BAHAN',
            keterangan: kasNote,
            jumlah: Math.round(restockPreview.totalHargaBeliBaru),
            oleh: 'Owner (Backoffice)',
            waktu: Date.now(),
            cloudId: generateCloudId(),
          });
        } catch (kasErr: unknown) {
          const kasMsg = getErrorMessage(kasErr, 'Gagal mencatat pengeluaran kas kulakan.');
          onNotify('info', `Stok bertambah, namun catatan pengeluaran kas gagal: ${kasMsg}`);
        }
      }

      await onRefresh();
      if (activeSubTab === 'mutasi') {
        await fetchFreshLogStok();
      }
      onNotify(
        'success',
        `Restock "${restockTarget.nama}" +${formatNumber(restockPreview.totalStokMasuk)} ${
          restockTarget.satuan
        } berhasil. Modal WAC diperbarui.`
      );
      setRestockOpen(false);
    } catch (err: unknown) {
      onNotify('error', getErrorMessage(err, 'Gagal memperbarui stok bahan.'));
    } finally {
      setSavingRestock(false);
    }
  };

  const opnamePreview = useMemo(() => {
    if (!opnameTarget) return null;
    const stokSistem = Number(opnameTarget.stok ?? 0);
    const parsedActual = Number(opnameActualInput);
    const isValid = opnameActualInput.trim() !== '' && Number.isFinite(parsedActual);
    const stokAktual = isValid ? parsedActual : stokSistem;
    const selisih = stokAktual - stokSistem;
    const unitCost = Number(
      opnameTarget.harga_modal_satuan ?? opnameTarget.harga_beli_per_satuan ?? 0
    );
    const dampakNilai = selisih * unitCost;
    const pkg = normalizeBahanBakuFields(opnameTarget);

    return {
      stokSistem,
      stokAktual,
      selisih,
      isValid,
      dampakNilai,
      pkg,
    };
  }, [opnameTarget, opnameActualInput]);

  const handleSaveOpname = async (e: FormEvent) => {
    e.preventDefault();
    if (!opnameTarget || !opnamePreview || !opnamePreview.isValid) {
      onNotify('error', 'Masukkan jumlah stok fisik aktual yang valid.');
      return;
    }

    const detail = opnameNote.trim();
    const keterangan = detail
      ? `Stock Opname (${opnameReason}): ${detail}`
      : `Stock Opname (${opnameReason})`;

    setSavingOpname(true);
    try {
      const delta = opnamePreview.selisih;
      if (Math.abs(delta) > 1e-6) {
        await sesuaikanStokBahan({
          userId,
          bahanId: opnameTarget.id,
          delta,
          jenisAktivitas: 'STOCK_OPNAME',
          cloudId: generateCloudId(),
          keterangan,
        });
      } else {
        await insertLogStok({
          userId,
          bahanId: opnameTarget.id,
          bahanLocalId: opnameTarget.local_id ?? null,
          namaItem: opnameTarget.nama,
          satuan: opnameTarget.satuan,
          jenisAktivitas: 'STOCK_OPNAME',
          jumlahPerubahan: 0,
          stokSebelum: opnamePreview.stokSistem,
          stokSesudah: opnamePreview.stokAktual,
          oleh: 'Owner (Backoffice)',
          keterangan: `${keterangan} · Stok fisik sesuai`,
        });
      }

      await onRefresh();
      if (activeSubTab === 'mutasi') {
        await fetchFreshLogStok();
      }
      onNotify(
        'success',
        Math.abs(delta) > 1e-6
          ? `Stock opname "${opnameTarget.nama}" disimpan (selisih ${delta > 0 ? '+' : ''}${formatNumber(
              delta
            )} ${opnameTarget.satuan}).`
          : `Stock opname "${opnameTarget.nama}" tercatat sesuai (${formatNumber(
              opnamePreview.stokAktual
            )} ${opnameTarget.satuan}).`
      );
      setOpnameOpen(false);
    } catch (err: unknown) {
      onNotify('error', getErrorMessage(err, 'Gagal menyimpan hasil stock opname.'));
    } finally {
      setSavingOpname(false);
    }
  };

  // Produk Jadi handlers inside Stok & Bahan Baku
  const openMenuRestockModal = (menu: MenuItem) => {
    setMenuRestockTarget(menu);
    setMenuRestockQty('');
    setMenuRestockCatatan('');
    setMenuRestockCatatKas(false);
    setMenuRestockHarga(String(Math.max(0, Number(menu.hpp ?? 0))));
  };

  const handleSaveMenuRestock = async (e: FormEvent) => {
    e.preventDefault();
    if (!menuRestockTarget) return;
    const qty = Math.max(0, Number(menuRestockQty) || 0);
    if (qty <= 0) {
      onNotify('error', 'Jumlah tambahan stok harus lebih dari 0.');
      return;
    }

    const extraNote = menuRestockCatatan.trim();
    const logNote = extraNote
      ? `Restock produk jadi "${menuRestockTarget.nama}" (+${formatNumber(qty)} pcs) · ${extraNote}`
      : `Restock produk jadi "${menuRestockTarget.nama}" (+${formatNumber(qty)} pcs)`;

    setSavingMenuRestock(true);
    try {
      await sesuaikanStokMenu({
        userId,
        menuId: menuRestockTarget.id,
        delta: qty,
        jenisAktivitas: 'MASUK',
        cloudId: generateCloudId(),
        keterangan: logNote,
      });

      if (menuRestockCatatKas) {
        const unitCost = Math.max(0, Number(menuRestockHarga) || 0);
        const totalExpense = Math.round(qty * unitCost);
        if (totalExpense > 0) {
          try {
            await catatPengeluaranKas({
              userId,
              kategori: 'BAHAN',
              keterangan: extraNote
                ? `Kulakan ${menuRestockTarget.nama} (+${formatNumber(qty)} pcs) · ${extraNote}`
                : `Kulakan ${menuRestockTarget.nama} (+${formatNumber(qty)} pcs)`,
              jumlah: totalExpense,
              oleh: 'Owner (Backoffice)',
              waktu: Date.now(),
              cloudId: generateCloudId(),
            });
          } catch (kasErr: unknown) {
            onNotify(
              'info',
              `Stok produk bertambah, namun catatan kas gagal: ${getErrorMessage(kasErr, 'Error kas')}`
            );
          }
        }
      }

      await onRefresh();
      onNotify(
        'success',
        `Stok "${menuRestockTarget.nama}" bertambah +${formatNumber(qty)} pcs.`
      );
      setMenuRestockTarget(null);
    } catch (err: unknown) {
      onNotify('error', getErrorMessage(err, 'Gagal menambah stok produk jadi.'));
    } finally {
      setSavingMenuRestock(false);
    }
  };

  const openMenuOpnameModal = (menu: MenuItem) => {
    setMenuOpnameTarget(menu);
    setMenuOpnameActual(String(Number(menu.stok_langsung ?? menu.stok ?? 0)));
    setMenuOpnameReason(OPNAME_REASON_OPTIONS[0]);
    setMenuOpnameNote('');
  };

  const handleSaveMenuOpname = async (e: FormEvent) => {
    e.preventDefault();
    if (!menuOpnameTarget) return;
    const aktual = Number(menuOpnameActual);
    if (menuOpnameActual.trim() === '' || !Number.isFinite(aktual)) {
      onNotify('error', 'Masukkan stok fisik aktual produk yang valid.');
      return;
    }

    const stokSistem = Number(menuOpnameTarget.stok_langsung ?? menuOpnameTarget.stok ?? 0);
    const delta = aktual - stokSistem;
    const detail = menuOpnameNote.trim();
    const keterangan = detail
      ? `Stock Opname Produk (${menuOpnameReason}): ${detail}`
      : `Stock Opname Produk (${menuOpnameReason})`;

    setSavingMenuOpname(true);
    try {
      if (Math.abs(delta) > 1e-6) {
        await sesuaikanStokMenu({
          userId,
          menuId: menuOpnameTarget.id,
          delta,
          jenisAktivitas: 'STOCK_OPNAME',
          cloudId: generateCloudId(),
          keterangan,
        });
      } else {
        await insertLogStok({
          userId,
          menuId: menuOpnameTarget.id,
          menuLocalId: menuOpnameTarget.local_id ?? null,
          namaItem: menuOpnameTarget.nama,
          satuan: 'pcs',
          jenisAktivitas: 'STOCK_OPNAME',
          jumlahPerubahan: 0,
          stokSebelum: stokSistem,
          stokSesudah: aktual,
          oleh: 'Owner (Backoffice)',
          keterangan: `${keterangan} · Stok fisik sesuai`,
        });
      }

      await onRefresh();
      onNotify('success', `Stock opname "${menuOpnameTarget.nama}" berhasil disimpan.`);
      setMenuOpnameTarget(null);
    } catch (err: unknown) {
      onNotify('error', getErrorMessage(err, 'Gagal menyimpan stock opname produk.'));
    } finally {
      setSavingMenuOpname(false);
    }
  };

  const openMenuEditModal = (menu: MenuItem) => {
    setMenuEditTarget(menu);
    setMenuEditNama(menu.nama || '');
    setMenuEditKategori(menu.kategori || 'Umum');
    setMenuEditHargaJual(String(menu.harga_jual ?? 0));
    setMenuEditHpp(String(menu.hpp ?? 0));
    setMenuEditStok(String(Number(menu.stok_langsung ?? menu.stok ?? 0)));
    setMenuEditStokMin(String(getMenuLowStockThreshold(menu)));
    setMenuEditAvailable(isMenuAvailable(menu));
  };

  const handleSaveMenuEdit = async (e: FormEvent) => {
    e.preventDefault();
    if (!menuEditTarget) return;

    const nama = menuEditNama.trim();
    const kategori = menuEditKategori.trim() || 'Umum';
    const hargaJual = Math.max(0, Math.round(Number(menuEditHargaJual) || 0));
    const hpp = Math.max(0, Math.round(Number(menuEditHpp) || 0));
    const parsedStok = Number(menuEditStok);
    const stokBaru = Number.isFinite(parsedStok) ? parsedStok : 0;
    const parsedStokMin = Number(menuEditStokMin);
    const stokMinimum =
      Number.isFinite(parsedStokMin) && parsedStokMin >= 0 ? parsedStokMin : 5;

    if (!nama) {
      onNotify('error', 'Nama produk retail tidak boleh kosong.');
      return;
    }

    setSavingMenuEdit(true);
    try {
      const prevStok = Number(menuEditTarget.stok_langsung ?? menuEditTarget.stok ?? 0);
      const stockChanged = stokBaru !== prevStok;
      const nowIso = new Date().toISOString();

      const updatePayload: Record<string, unknown> = {
        nama,
        kategori,
        harga_jual: hargaJual,
        hpp,
        stok_minimum: stokMinimum,
        is_available: menuEditAvailable,
        aktif: menuEditAvailable,
        updated_at: nowIso,
      };

      if (!stockChanged) {
        updatePayload.stok_langsung = stokBaru;
      }

      const updatedRow = await updateRecordExact(
        'menus',
        {
          id: menuEditTarget.id,
          cloud_id: menuEditTarget.cloud_id ?? null,
          local_id: menuEditTarget.local_id ?? null,
        },
        userId,
        updatePayload,
        { aliasOverrides: { is_available: 'aktif', stok_minimum: 'min_stok' } }
      );

      if (stockChanged) {
        const targetId = String(updatedRow.id || menuEditTarget.id);
        await sesuaikanStokMenu({
          userId,
          menuId: targetId,
          delta: stokBaru - prevStok,
          cloudId: generateCloudId(),
          keterangan: `Penyesuaian stok produk retail "${nama}" dari Stock Bahan & Produk`,
        });
      }

      await onRefresh();
      onNotify('success', `Produk retail "${nama}" berhasil diperbarui.`);
      setMenuEditTarget(null);
    } catch (err: unknown) {
      onNotify('error', getErrorMessage(err, 'Gagal memperbarui produk retail.'));
    } finally {
      setSavingMenuEdit(false);
    }
  };

  const handleConfirmDeleteMenu = async () => {
    if (!deleteMenuTarget) return;
    setDeletingMenu(true);
    try {
      await deleteByForeignKeys('resep_menu', userId, [
        { column: 'menu_id', value: deleteMenuTarget.id },
        { column: 'menu_local_id', value: deleteMenuTarget.local_id },
      ]);
      await deleteByForeignKeys('menu_add_on_cross_ref', userId, [
        { column: 'menu_id', value: deleteMenuTarget.id },
        { column: 'menu_local_id', value: deleteMenuTarget.local_id },
      ]);
      await deleteRecord('menus', deleteMenuTarget, userId);

      await onRefresh();
      onNotify('success', `Produk retail "${deleteMenuTarget.nama}" berhasil dihapus.`);
      setDeleteMenuTarget(null);
    } catch (err: unknown) {
      onNotify('error', getErrorMessage(err, 'Gagal menghapus produk retail.'));
    } finally {
      setDeletingMenu(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await deleteByForeignKeys('resep_menu', userId, [
        { column: 'bahan_id', value: deleteTarget.id },
        { column: 'bahan_baku_id', value: deleteTarget.id },
        { column: 'bahan_local_id', value: deleteTarget.local_id },
        { column: 'bahan_baku_local_id', value: deleteTarget.local_id },
      ]);
      await deleteByForeignKeys('resep_add_on', userId, [
        { column: 'bahan_id', value: deleteTarget.id },
        { column: 'bahan_baku_id', value: deleteTarget.id },
        { column: 'bahan_local_id', value: deleteTarget.local_id },
        { column: 'bahan_baku_local_id', value: deleteTarget.local_id },
      ]);
      await deleteRecord('bahan_baku', deleteTarget, userId);

      await onRefresh();
      onNotify('success', `Bahan "${deleteTarget.nama}" berhasil dihapus.`);
      setDeleteTarget(null);
    } catch (err: unknown) {
      onNotify('error', getErrorMessage(err, 'Gagal menghapus bahan baku.'));
    } finally {
      setDeleting(false);
    }
  };

  const openWasteModal = (targetBahan?: BahanBaku) => {
    if (targetBahan) {
      setWasteSourceType('bahan');
      setWasteSourceId(targetBahan.id);
      setWasteNamaItem(targetBahan.nama);
      setWasteSatuan(targetBahan.satuan || '');
      setWasteJumlah('1');
      setWasteKerugian(String(Math.round(Number(targetBahan.harga_modal_satuan ?? 0))));
    } else {
      setWasteSourceType(bahanBaku.length > 0 ? 'bahan' : 'manual');
      setWasteSourceId('');
      setWasteNamaItem('');
      setWasteSatuan('');
      setWasteJumlah('');
      setWasteKerugian('');
    }
    setWasteKeterangan('');
    setWasteDeductStock(true);
    setWasteOpen(true);
  };

  const openMenuWasteModal = (menu: MenuItem) => {
    setWasteSourceType('menu');
    setWasteSourceId(menu.id);
    setWasteNamaItem(menu.nama);
    setWasteSatuan('pcs');
    setWasteJumlah('1');
    setWasteKerugian(String(Math.round(Number(menu.hpp ?? 0))));
    setWasteKeterangan('');
    setWasteDeductStock(true);
    setWasteOpen(true);
  };

  const handleSaveWaste = async (e: FormEvent) => {
    e.preventDefault();
    const namaItem = wasteNamaItem.trim();
    const qty = Number(wasteJumlah) || 0;
    const kerugian = Math.max(0, Math.round(Number(wasteKerugian) || 0));

    if (!namaItem) {
      onNotify('error', 'Nama item waste tidak boleh kosong.');
      return;
    }
    if (qty <= 0) {
      onNotify('error', 'Jumlah item waste harus lebih dari 0.');
      return;
    }

    setSavingWaste(true);
    try {
      const selectedBahan =
        wasteSourceType === 'bahan' ? bahanBaku.find((b) => b.id === wasteSourceId) : undefined;
      const selectedMenu =
        wasteSourceType === 'menu' ? menus.find((m) => m.id === wasteSourceId) : undefined;

      const wasteCloudId = generateCloudId();
      await catatWasteLog({
        userId,
        bahanId: selectedBahan?.id ?? null,
        bahanLocalId: selectedBahan?.local_id ?? null,
        menuId: selectedMenu?.id ?? null,
        menuLocalId: selectedMenu?.local_id ?? null,
        namaItem,
        satuan: wasteSatuan.trim() || 'pcs',
        jumlah: qty,
        totalKerugian: kerugian,
        keterangan: wasteKeterangan.trim() || 'Waste / barang rusak dari Web Backoffice',
        oleh: 'Owner (Backoffice)',
        waktu: Date.now(),
        cloudId: wasteCloudId,
      });

      if (wasteDeductStock && selectedBahan) {
        await sesuaikanStokBahan({
          userId,
          bahanId: selectedBahan.id,
          delta: -qty,
          cloudId: generateCloudId(),
          jenisAktivitas: 'WASTE',
          keterangan: `Waste ${namaItem}: ${wasteKeterangan.trim() || 'Barang rusak/terbuang'}`,
        });
      } else if (
        wasteDeductStock &&
        selectedMenu &&
        (selectedMenu.is_produk_jadi || selectedMenu.pakai_resep === false)
      ) {
        await sesuaikanStokMenu({
          userId,
          menuId: selectedMenu.id,
          delta: -qty,
          cloudId: generateCloudId(),
          jenisAktivitas: 'WASTE',
          keterangan: `Waste ${namaItem}: ${wasteKeterangan.trim() || 'Barang rusak/terbuang'}`,
        });
      }

      await onRefresh();
      onNotify('success', `Waste "${namaItem}" (${formatRupiah(kerugian)}) berhasil dicatat.`);
      setWasteOpen(false);
    } catch (err: unknown) {
      onNotify('error', getErrorMessage(err, 'Gagal mencatat waste log.'));
    } finally {
      setSavingWaste(false);
    }
  };

  const handleConfirmDeleteWaste = async () => {
    if (!deleteWasteTarget || !userId) return;
    setDeletingWaste(true);
    try {
      await deleteRecord('waste_log', deleteWasteTarget, userId);
      await onRefresh();
      onNotify(
        'success',
        `Catatan waste "${deleteWasteTarget.nama_item || 'Waste'}" berhasil dihapus.`
      );
      setDeleteWasteTarget(null);
    } catch (err: unknown) {
      onNotify('error', getErrorMessage(err, 'Gagal menghapus catatan waste.'));
    } finally {
      setDeletingWaste(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-[#0F172A] tracking-tight">
            Stok &amp; Bahan Baku
          </h1>
          <p className="text-sm text-[#475569] mt-1">
            Pusat restock kulakan (WAC), stock opname fisik, aset inventori, dan riwayat mutasi stok yang tersinkron ke kasir Android.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start lg:self-auto">
          <button
            type="button"
            onClick={() => {
              if (onManualRefresh) {
                void onManualRefresh();
              } else {
                void onRefresh();
              }
              if (activeSubTab === 'mutasi') {
                void fetchFreshLogStok();
              }
            }}
            disabled={syncing || loading || loadingLogs}
            className="inline-flex items-center gap-2 px-3 py-2.5 bg-white hover:bg-[#E8F7FE] text-[#0077AD] border border-[#CBD9E6] text-xs sm:text-sm font-semibold rounded-xl transition-colors whitespace-nowrap disabled:opacity-60"
          >
            <RefreshCw
              className={`w-4 h-4 text-[#00A2E8] ${syncing || loadingLogs ? 'animate-spin' : ''}`}
            />
            Refresh
          </button>

          <button
            type="button"
            onClick={
              activeSubTab === 'mutasi'
                ? logActivityFilter === 'WASTE'
                  ? handleExportWasteLogCsv
                  : handleExportLogStokCsv
                : handleExportStockCsv
            }
            className="inline-flex items-center gap-2 px-3 py-2.5 bg-white hover:bg-[#E8F7FE] text-[#0077AD] border border-[#CBD9E6] text-xs sm:text-sm font-semibold rounded-xl transition-colors whitespace-nowrap"
          >
            <Download className="w-4 h-4 text-[#00A2E8]" />
            {activeSubTab === 'mutasi'
              ? logActivityFilter === 'WASTE'
                ? 'Ekspor Waste CSV'
                : 'Ekspor Log CSV'
              : 'Ekspor Stok CSV'}
          </button>

          <button
            type="button"
            onClick={() => openOpnameModal()}
            className="inline-flex items-center gap-2 px-3 py-2.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 text-xs sm:text-sm font-semibold rounded-xl transition-colors whitespace-nowrap"
          >
            <ClipboardCheck className="w-4 h-4 text-indigo-600" />
            Stock Opname
          </button>

          <button
            type="button"
            onClick={() => setActiveSubTab('opname_massal')}
            className={`inline-flex items-center gap-2 px-3 py-2.5 border text-xs sm:text-sm font-semibold rounded-xl transition-colors whitespace-nowrap ${
              activeSubTab === 'opname_massal'
                ? 'bg-indigo-600 border-indigo-600 text-white'
                : 'bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border-indigo-200'
            }`}
          >
            <ListChecks className="w-4 h-4" />
            Opname Massal
          </button>

          <button
            type="button"
            onClick={() => openRestockModal()}
            className="inline-flex items-center gap-2 px-3 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs sm:text-sm font-semibold rounded-xl transition-colors whitespace-nowrap"
          >
            <ArrowUpCircle className="w-4 h-4" />
            Restock Bahan
          </button>

          <button
            type="button"
            onClick={() => openWasteModal()}
            className="inline-flex items-center gap-2 px-3 py-2.5 bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 text-xs sm:text-sm font-semibold rounded-xl transition-colors whitespace-nowrap"
          >
            <AlertTriangle className="w-4 h-4 text-amber-600" />
            Waste
          </button>

          <button
            type="button"
            onClick={openAddModal}
            className="inline-flex items-center justify-center gap-2 px-3.5 py-2.5 bg-[#00A2E8] hover:bg-[#008AC7] text-white text-xs sm:text-sm font-semibold rounded-xl transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="w-4 h-4" />
            Tambah Bahan
          </button>
        </div>
      </div>

      {/* Negative Stock Offline Warning Card */}
      {negativeStockItems.length > 0 && (
        <div
          role="alert"
          className="bg-red-50 border border-red-300 rounded-2xl p-4 sm:p-5 text-red-900 space-y-2.5"
        >
          <div className="flex items-center gap-2 text-sm font-bold text-red-800">
            <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
            <span>Peringatan Selisih Stok Offline ({negativeStockItems.length} item minus)</span>
          </div>
          <ul className="space-y-2 text-sm text-red-800">
            {negativeStockItems.map((item) => (
              <li
                key={item.key}
                className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 leading-relaxed"
              >
                <span>
                  Stok <span className="font-semibold">{item.nama}</span> minus (
                  <span className="font-mono font-bold">
                    {formatNumber(item.stok)} {item.satuan}
                  </span>
                  ). Harap cek fisik barang atau sesuaikan via Stock Opname.
                </span>
                <button
                  type="button"
                  onClick={() =>
                    item.type === 'bahan'
                      ? openOpnameModal(item.bahan)
                      : openMenuOpnameModal(item.menu)
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold bg-white hover:bg-red-100 text-red-700 border border-red-300 rounded-lg self-start sm:self-auto shrink-0"
                >
                  <ClipboardCheck className="w-3.5 h-3.5" />
                  Sesuaikan Opname
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Inventory KPI Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-[#DCE7F0] rounded-2xl p-5">
          <span className="text-xs font-medium text-[#475569]">Total Jenis Bahan Baku</span>
          <p className="mt-2 text-2xl font-bold text-[#0F172A] font-mono tabular-nums">
            {summary.totalItems}
          </p>
          <span className="text-[11px] text-[#64748B] block mt-1">
            {summary.packagingCount} pakai kemasan · {summary.curahCount} curah
          </span>
        </div>

        <div className="bg-white border border-[#DCE7F0] rounded-2xl p-5">
          <span className="text-xs font-medium text-[#475569]">Total Nilai Aset Stok</span>
          <p className="mt-2 text-2xl font-bold text-[#0077AD] font-mono tabular-nums">
            {formatRupiah(summary.totalAsset)}
          </p>
          <span className="text-[11px] text-[#64748B] block mt-1">
            Berdasarkan harga rata-rata WAC
          </span>
        </div>

        <button
          type="button"
          onClick={() => {
            setActiveSubTab('bahan');
            setStockFilter((prev) => (prev === 'low' ? 'all' : 'low'));
          }}
          className={`text-left bg-white border rounded-2xl p-5 transition-colors ${
            stockFilter === 'low' && activeSubTab === 'bahan'
              ? 'border-amber-400 ring-2 ring-amber-200'
              : 'border-[#DCE7F0] hover:border-amber-300'
          }`}
        >
          <span className="text-xs font-medium text-[#475569]">Peringatan Stok Menipis</span>
          <p
            className={`mt-2 text-2xl font-bold font-mono tabular-nums ${
              summary.lowOnlyCount > 0 ? 'text-amber-700' : 'text-emerald-700'
            }`}
          >
            {summary.lowOnlyCount} bahan
          </p>
          <span className="text-[11px] text-[#64748B] block mt-1">
            Di bawah batas minimum · Klik untuk filter
          </span>
        </button>

        <button
          type="button"
          onClick={() => {
            setActiveSubTab('bahan');
            setStockFilter((prev) => (prev === 'empty' ? 'all' : 'empty'));
          }}
          className={`text-left bg-white border rounded-2xl p-5 transition-colors ${
            stockFilter === 'empty' && activeSubTab === 'bahan'
              ? 'border-red-400 ring-2 ring-red-200'
              : 'border-[#DCE7F0] hover:border-red-300'
          }`}
        >
          <span className="text-xs font-medium text-[#475569]">Stok Habis / Minus</span>
          <p
            className={`mt-2 text-2xl font-bold font-mono tabular-nums ${
              summary.emptyCount > 0 ? 'text-red-600' : 'text-emerald-700'
            }`}
          >
            {summary.emptyCount} bahan
          </p>
          <span className="text-[11px] text-[#64748B] block mt-1">
            {summary.minusCount > 0
              ? `${summary.minusCount} item minus offline · Klik untuk filter`
              : 'Stok <= 0 · Klik untuk filter'}
          </span>
        </button>
      </div>

      {/* Sub-Tabs Navigation */}
      <div className="bg-white border border-[#DCE7F0] rounded-2xl p-1.5 inline-flex flex-wrap items-center gap-1">
        <button
          type="button"
          onClick={() => setActiveSubTab('bahan')}
          className={`inline-flex items-center gap-2 px-4 py-2 text-xs sm:text-sm font-semibold rounded-xl transition-colors ${
            activeSubTab === 'bahan'
              ? 'bg-[#00A2E8] text-white'
              : 'text-[#475569] hover:text-[#0F172A] hover:bg-[#F4F8FB]'
          }`}
        >
          <Package className="w-4 h-4" />
          <span>Stock Bahan Baku</span>
          <span
            className={`px-1.5 py-0.5 text-[11px] font-mono rounded-md ${
              activeSubTab === 'bahan'
                ? 'bg-white/20 text-white'
                : 'bg-[#F4F8FB] text-[#0077AD]'
            }`}
          >
            {bahanBaku.length}
          </span>
        </button>

        {produkJadiMenus.length > 0 && (
          <button
            type="button"
            onClick={() => setActiveSubTab('produk_jadi')}
            className={`inline-flex items-center gap-2 px-4 py-2 text-xs sm:text-sm font-semibold rounded-xl transition-colors ${
              activeSubTab === 'produk_jadi'
                ? 'bg-[#00A2E8] text-white'
                : 'text-[#475569] hover:text-[#0F172A] hover:bg-[#F4F8FB]'
            }`}
          >
            <Coffee className="w-4 h-4" />
            <span>Stok Produk Retail</span>
            <span
              className={`px-1.5 py-0.5 text-[11px] font-mono rounded-md ${
                activeSubTab === 'produk_jadi'
                  ? 'bg-white/20 text-white'
                  : 'bg-[#F4F8FB] text-[#0077AD]'
              }`}
            >
              {produkJadiMenus.length}
            </span>
          </button>
        )}

        <button
          type="button"
          onClick={() => setActiveSubTab('opname_massal')}
          className={`inline-flex items-center gap-2 px-4 py-2 text-xs sm:text-sm font-semibold rounded-xl transition-colors ${
            activeSubTab === 'opname_massal'
              ? 'bg-indigo-600 text-white'
              : 'text-[#475569] hover:text-[#0F172A] hover:bg-[#F4F8FB]'
          }`}
        >
          <ListChecks className="w-4 h-4" />
          <span>Stock Opname Massal</span>
          <span
            className={`px-1.5 py-0.5 text-[11px] font-mono rounded-md ${
              activeSubTab === 'opname_massal'
                ? 'bg-white/20 text-white'
                : bulkOpnameSummary.filledCount > 0
                  ? 'bg-indigo-100 text-indigo-700'
                  : 'bg-[#F4F8FB] text-[#0077AD]'
            }`}
          >
            {bulkOpnameSummary.filledCount > 0
              ? `${bulkOpnameSummary.filledCount} diisi`
              : bulkOpnameSummary.totalItems}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setActiveSubTab('mutasi')}
          className={`inline-flex items-center gap-2 px-4 py-2 text-xs sm:text-sm font-semibold rounded-xl transition-colors ${
            activeSubTab === 'mutasi'
              ? 'bg-[#00A2E8] text-white'
              : 'text-[#475569] hover:text-[#0F172A] hover:bg-[#F4F8FB]'
          }`}
        >
          <History className="w-4 h-4" />
          <span>Riwayat Mutasi Stok</span>
          <span
            className={`px-1.5 py-0.5 text-[11px] font-mono rounded-md ${
              activeSubTab === 'mutasi'
                ? 'bg-white/20 text-white'
                : 'bg-[#F4F8FB] text-[#0077AD]'
            }`}
          >
            {effectiveLogs.length}
          </span>
        </button>
      </div>

      {/* TAB 1: STOCK BAHAN BAKU */}
      {activeSubTab === 'bahan' && (
        <div className="space-y-4">
          {/* Search, Stock Filters & Category Filters */}
          <div className="bg-white border border-[#DCE7F0] rounded-2xl p-4 space-y-3">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div className="relative flex-1 max-w-md">
                <Search className="w-4 h-4 text-[#64748B] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Cari nama bahan baku, kategori, satuan, atau kemasan..."
                  className="w-full pl-10 pr-9 py-2 text-sm bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-[#0F172A] placeholder:text-[#94A3B8] focus:outline-none focus:bg-white focus:border-[#00A2E8]"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    aria-label="Hapus pencarian bahan"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 text-[#64748B] hover:text-[#0F172A]"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1 p-1 bg-[#F4F8FB] border border-[#DCE7F0] rounded-xl self-start lg:self-auto">
                <button
                  type="button"
                  onClick={() => setStockFilter('all')}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap ${
                    stockFilter === 'all'
                      ? 'bg-white text-[#0077AD] shadow-xs border border-[#DCE7F0]'
                      : 'text-[#475569] hover:text-[#0F172A]'
                  }`}
                >
                  Semua ({summary.totalItems})
                </button>
                <button
                  type="button"
                  onClick={() => setStockFilter('low')}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap ${
                    stockFilter === 'low'
                      ? 'bg-amber-600 text-white'
                      : 'text-[#475569] hover:text-amber-700'
                  }`}
                >
                  Stok Menipis ({summary.lowOnlyCount})
                </button>
                <button
                  type="button"
                  onClick={() => setStockFilter('empty')}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap ${
                    stockFilter === 'empty'
                      ? 'bg-red-600 text-white'
                      : 'text-[#475569] hover:text-red-700'
                  }`}
                >
                  Habis / Minus ({summary.emptyCount})
                </button>
                <button
                  type="button"
                  onClick={() => setStockFilter('critical')}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap ${
                    stockFilter === 'critical'
                      ? 'bg-[#00A2E8] text-white'
                      : 'text-[#475569] hover:text-[#0F172A]'
                  }`}
                >
                  Menipis &amp; Habis ({summary.criticalCount})
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 pt-2.5 border-t border-[#E6EEF5]">
              <span className="text-xs font-semibold text-[#64748B] mr-1">Kategori:</span>
              <button
                type="button"
                onClick={() => setCategoryFilter('ALL')}
                className={`px-3 py-1.5 text-xs font-semibold rounded-lg border transition-colors whitespace-nowrap ${
                  categoryFilter === 'ALL'
                    ? 'bg-[#00A2E8] text-white border-[#00A2E8]'
                    : 'bg-[#F4F8FB] text-[#475569] border-[#DCE7F0] hover:text-[#0F172A] hover:border-[#B6CFE3]'
                }`}
              >
                Semua ({bahanBaku.length})
              </button>
              {bahanCategorySummary.options.map((cat) => {
                const count = bahanCategorySummary.counts.get(cat) ?? 0;
                const active = categoryFilter === cat;
                return (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setCategoryFilter(cat)}
                    className={`px-3 py-1.5 text-xs font-semibold rounded-lg border transition-colors whitespace-nowrap ${
                      active
                        ? 'bg-[#00A2E8] text-white border-[#00A2E8]'
                        : 'bg-[#F4F8FB] text-[#475569] border-[#DCE7F0] hover:text-[#0F172A] hover:border-[#B6CFE3]'
                    }`}
                  >
                    {cat} ({count})
                  </button>
                );
              })}
            </div>
          </div>

          {/* Raw Material Table */}
          <div className="bg-white border border-[#DCE7F0] rounded-2xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#E6EEF5] bg-[#F4F8FB]/70 text-xs font-semibold text-[#475569]">
                    <th className="py-3.5 px-5 whitespace-nowrap">Nama Bahan</th>
                    <th className="py-3.5 px-4 whitespace-nowrap">Sisa Stok &amp; Status</th>
                    <th className="py-3.5 px-4 text-right whitespace-nowrap">Harga Modal (WAC)</th>
                    <th className="py-3.5 px-4 text-right whitespace-nowrap">Total Nilai Aset</th>
                    <th className="py-3.5 px-5 text-right whitespace-nowrap">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EAF1F7] text-sm">
                  {loading ? (
                    Array.from({ length: 5 }).map((_, i) => (
                      <tr key={i} className="animate-pulse">
                        <td className="py-3.5 px-5">
                          <div className="h-4 w-36 bg-[#E4EDF5] rounded" />
                        </td>
                        <td className="py-3.5 px-4">
                          <div className="h-4 w-32 bg-[#E4EDF5] rounded" />
                        </td>
                        <td className="py-3.5 px-4">
                          <div className="h-4 w-24 bg-[#E4EDF5] rounded ml-auto" />
                        </td>
                        <td className="py-3.5 px-4">
                          <div className="h-4 w-28 bg-[#E4EDF5] rounded ml-auto" />
                        </td>
                        <td className="py-3.5 px-5">
                          <div className="h-7 w-44 bg-[#E4EDF5] rounded ml-auto" />
                        </td>
                      </tr>
                    ))
                  ) : filteredItems.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-14 px-6 text-center">
                        <Package className="w-9 h-9 text-[#00A2E8]/60 mx-auto mb-2.5" />
                        <p className="text-sm font-semibold text-[#0F172A]">
                          {bahanBaku.length === 0
                            ? 'Belum ada bahan baku tercatat'
                            : 'Tidak ada bahan baku yang cocok'}
                        </p>
                        <p className="text-xs text-[#64748B] mt-1">
                          {bahanBaku.length === 0
                            ? 'Tambahkan bahan baku seperti biji kopi, susu segar, atau sirup untuk mulai memantau inventori.'
                            : 'Coba ubah filter kritis atau kata kunci pencarian.'}
                        </p>
                      </td>
                    </tr>
                  ) : (
                    filteredItems.map((item) => {
                      const stok = Number(item.stok ?? 0);
                      const hargaModal = Number(
                        item.harga_modal_satuan ?? item.harga_beli_per_satuan ?? 0
                      );
                      const nilaiAset = stok * hargaModal;
                      const threshold = getBahanThreshold(item);
                      const isMinus = stok < 0;
                      const isEmpty = stok === 0;
                      const isLow = stok > 0 && stok <= threshold;
                      const pkg = normalizeBahanBakuFields(item);
                      const kategori = normalizeBahanKategori(item.kategori);
                      const showPkgInfo = pkg.pakai_kemasan && pkg.isi_per_kemasan > 1;
                      const sisaKemasan = (stok / pkg.isi_per_kemasan).toFixed(1);

                      return (
                        <tr key={item.id} className="hover:bg-[#F4F8FB] transition-colors">
                          <td className="py-3.5 px-5 font-semibold text-[#0F172A] whitespace-nowrap">
                            <div>{item.nama}</div>
                            <div className="mt-1 flex flex-wrap items-center gap-1.5">
                              <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-[#E8F7FE] border border-[#CBEAF9] text-[11px] font-semibold text-[#0077AD]">
                                {kategori}
                              </span>
                              <span className="text-[11px] font-normal text-[#64748B]">
                                Batas min: &le; {formatNumber(threshold)} {item.satuan}
                              </span>
                            </div>
                          </td>
                          <td className="py-3.5 px-4 whitespace-nowrap">
                            <div className="flex flex-wrap items-center gap-2">
                              <span
                                className={`font-mono tabular-nums font-semibold ${
                                  isMinus || isEmpty
                                    ? 'text-red-700'
                                    : isLow
                                      ? 'text-amber-700'
                                      : 'text-[#0F172A]'
                                }`}
                              >
                                {formatNumber(stok)} {item.satuan}
                              </span>
                              {isMinus ? (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-xs font-semibold bg-red-600 border-red-600 text-white">
                                  <AlertTriangle className="w-3 h-3" />
                                  Stok Minus
                                </span>
                              ) : isEmpty ? (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-xs font-semibold bg-red-50 border-red-200 text-red-700">
                                  <AlertTriangle className="w-3 h-3" />
                                  Habis
                                </span>
                              ) : isLow ? (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-xs font-semibold bg-amber-50 border-amber-200 text-amber-800">
                                  <AlertTriangle className="w-3 h-3" />
                                  Stok Menipis
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-xs font-semibold bg-emerald-50 border-emerald-200 text-emerald-700">
                                  <CheckCircle2 className="w-3 h-3" />
                                  Aman
                                </span>
                              )}
                            </div>
                            {showPkgInfo && (
                              <div className="mt-1 inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-[#F4F8FB] border border-[#DCE7F0] text-[11px] font-medium text-[#475569]">
                                <Boxes className="w-3 h-3 text-[#00A2E8] shrink-0" />
                                <span>
                                  1 {pkg.nama_kemasan} = {formatNumber(pkg.isi_per_kemasan)}{' '}
                                  {item.satuan} • Sisa ≈ {sisaKemasan} {pkg.nama_kemasan}
                                </span>
                              </div>
                            )}
                          </td>
                          <td className="py-3.5 px-4 text-right font-mono tabular-nums text-[#475569] whitespace-nowrap">
                            {formatRupiahPrecise(hargaModal)} / {item.satuan}
                          </td>
                          <td className="py-3.5 px-4 text-right font-mono tabular-nums font-semibold text-[#0F172A] whitespace-nowrap">
                            {formatRupiah(nilaiAset)}
                          </td>
                          <td className="py-3.5 px-5 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => openRestockModal(item)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg transition-colors whitespace-nowrap"
                              >
                                <ArrowUpCircle className="w-3.5 h-3.5" />
                                Restock
                              </button>
                              <button
                                type="button"
                                onClick={() => openOpnameModal(item)}
                                title={`Stock opname ${item.nama}`}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 rounded-lg transition-colors whitespace-nowrap"
                              >
                                <ClipboardCheck className="w-3.5 h-3.5 text-indigo-600" />
                                Opname
                              </button>
                              <button
                                type="button"
                                onClick={() => openWasteModal(item)}
                                title={`Catat waste ${item.nama}`}
                                className="inline-flex items-center gap-1 px-2 py-1.5 text-xs font-semibold text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-200 rounded-lg transition-colors whitespace-nowrap"
                              >
                                <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
                                Waste
                              </button>
                              <button
                                type="button"
                                onClick={() => openEditModal(item)}
                                title="Edit bahan"
                                aria-label={`Edit ${item.nama}`}
                                className="p-1.5 text-[#475569] hover:text-[#0077AD] hover:bg-[#E8F7FE] rounded-lg transition-colors"
                              >
                                <Edit3 className="w-4 h-4" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setDeleteTarget(item)}
                                title="Hapus bahan"
                                aria-label={`Hapus ${item.nama}`}
                                className="p-1.5 text-[#64748B] hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: STOCK OPNAME MASSAL */}
      {activeSubTab === 'opname_massal' && (
        <div className="space-y-4">
          {/* Global Bulk Opname Configuration & Summary */}
          <div className="bg-white border border-[#DCE7F0] rounded-2xl p-4 sm:p-5 space-y-4">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <ListChecks className="w-5 h-5 text-indigo-600" />
                  <h2 className="text-base font-bold text-[#0F172A]">Stock Opname Massal</h2>
                </div>
                <p className="text-xs text-[#475569] mt-0.5">
                  Hitung &amp; sesuaikan stok fisik banyak item sekaligus dalam satu kali simpan. Baris yang dikosongkan tidak akan diubah.
                </p>
              </div>

              {produkJadiMenus.length > 0 && (
                <div className="inline-flex items-center gap-1 p-1 bg-[#F4F8FB] border border-[#DCE7F0] rounded-xl self-start lg:self-auto">
                  <button
                    type="button"
                    onClick={() => setBulkOpnameTargetType('bahan')}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors ${
                      activeBulkTargetType === 'bahan'
                        ? 'bg-white text-[#0077AD] shadow-xs border border-[#DCE7F0]'
                        : 'text-[#475569] hover:text-[#0F172A]'
                    }`}
                  >
                    <Package className="w-3.5 h-3.5" />
                    Bahan Baku ({bahanBaku.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setBulkOpnameTargetType('produk_jadi')}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors ${
                      activeBulkTargetType === 'produk_jadi'
                        ? 'bg-white text-[#0077AD] shadow-xs border border-[#DCE7F0]'
                        : 'text-[#475569] hover:text-[#0F172A]'
                    }`}
                  >
                    <Coffee className="w-3.5 h-3.5" />
                    Produk Retail ({produkJadiMenus.length})
                  </button>
                </div>
              )}
            </div>

            {/* Alasan, Catatan, Opsi */}
            <div className="grid grid-cols-1 md:grid-cols-12 gap-3 pt-1">
              <div className="md:col-span-4">
                <label
                  htmlFor="bulk-opname-reason"
                  className="block text-xs font-semibold text-[#475569] mb-1"
                >
                  Alasan Opname Massal
                </label>
                <SearchDropdown
                  id="bulk-opname-reason"
                  value={bulkOpnameReason}
                  onChange={setBulkOpnameReason}
                  options={opnameReasonDropdownOptions}
                  searchable={false}
                  disabled={savingBulkOpname}
                  placeholder="Pilih alasan opname..."
                />
              </div>

              <div className="md:col-span-5">
                <label
                  htmlFor="bulk-opname-note"
                  className="block text-xs font-semibold text-[#475569] mb-1"
                >
                  Catatan Global <span className="font-normal text-[#64748B]">(opsional)</span>
                </label>
                <input
                  id="bulk-opname-note"
                  type="text"
                  value={bulkOpnameNote}
                  onChange={(e) => setBulkOpnameNote(e.target.value)}
                  disabled={savingBulkOpname}
                  placeholder="Contoh: Opname tutup toko mingguan / Shift malam"
                  className="w-full px-3 py-2 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm text-[#0F172A] focus:outline-none focus:bg-white focus:border-[#00A2E8]"
                />
              </div>

              <div className="md:col-span-3 flex items-end">
                <label className="w-full flex items-center gap-2 px-3 py-2 rounded-xl bg-[#F4F8FB] border border-[#DCE7F0] cursor-pointer text-xs text-[#475569]">
                  <input
                    type="checkbox"
                    checked={bulkOpnameIncludeZero}
                    onChange={(e) => setBulkOpnameIncludeZero(e.target.checked)}
                    disabled={savingBulkOpname}
                    className="rounded border-[#CBD9E6] text-indigo-600 focus:ring-indigo-600"
                  />
                  <span>Catat juga selisih 0 (sesuai)</span>
                </label>
              </div>
            </div>

            {/* Live Summary Bar */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 pt-1">
              <div className="p-3 rounded-xl bg-[#F4F8FB] border border-[#E6EEF5]">
                <span className="text-[11px] font-medium text-[#64748B] block">Item Diisi</span>
                <span className="text-base font-bold font-mono tabular-nums text-[#0F172A]">
                  {bulkOpnameSummary.filledCount}{' '}
                  <span className="text-xs font-normal text-[#64748B]">
                    / {bulkOpnameSummary.totalItems} item
                  </span>
                </span>
              </div>

              <div className="p-3 rounded-xl bg-[#F4F8FB] border border-[#E6EEF5]">
                <span className="text-[11px] font-medium text-[#64748B] block">Ada Selisih</span>
                <div className="flex items-baseline gap-2">
                  <span className="text-base font-bold font-mono tabular-nums text-indigo-700">
                    {bulkOpnameSummary.diffCount} item
                  </span>
                  {bulkOpnameSummary.diffCount > 0 && (
                    <span className="text-[11px] font-mono text-[#64748B]">
                      (+{bulkOpnameSummary.surplusCount} / -{bulkOpnameSummary.deficitCount})
                    </span>
                  )}
                </div>
              </div>

              <div className="p-3 rounded-xl bg-[#F4F8FB] border border-[#E6EEF5]">
                <span className="text-[11px] font-medium text-[#64748B] block">
                  Dampak Nilai Selisih
                </span>
                <span
                  className={`text-base font-bold font-mono tabular-nums ${
                    bulkOpnameSummary.netValueImpact > 0
                      ? 'text-emerald-700'
                      : bulkOpnameSummary.netValueImpact < 0
                        ? 'text-red-600'
                        : 'text-[#0F172A]'
                  }`}
                >
                  {bulkOpnameSummary.netValueImpact > 0 ? '+' : ''}
                  {formatRupiah(bulkOpnameSummary.netValueImpact)}
                </span>
              </div>

              <div className="p-3 rounded-xl bg-indigo-50/70 border border-indigo-200 flex items-center justify-between gap-2">
                <div>
                  <span className="text-[11px] font-medium text-indigo-700 block">
                    Siap Disimpan
                  </span>
                  <span className="text-base font-bold font-mono tabular-nums text-indigo-900">
                    {bulkOpnameSummary.actionableItems.length} item
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => void handleSaveBulkOpname()}
                  disabled={savingBulkOpname || bulkOpnameSummary.actionableItems.length === 0}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-xl transition-colors disabled:opacity-50 whitespace-nowrap"
                >
                  {savingBulkOpname && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Simpan
                </button>
              </div>
            </div>
          </div>

          {/* Search, Filter & Quick Fill Toolbar */}
          <div className="bg-white border border-[#DCE7F0] rounded-2xl p-4 flex flex-col xl:flex-row xl:items-center justify-between gap-3">
            <div className="flex flex-col sm:flex-row sm:items-center gap-3 flex-1">
              <div className="relative flex-1 max-w-sm">
                <Search className="w-4 h-4 text-[#64748B] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={bulkOpnameSearch}
                  onChange={(e) => setBulkOpnameSearch(e.target.value)}
                  placeholder="Cari nama item atau satuan..."
                  className="w-full pl-10 pr-9 py-2 text-sm bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-[#0F172A] placeholder:text-[#94A3B8] focus:outline-none focus:bg-white focus:border-[#00A2E8]"
                />
                {bulkOpnameSearch && (
                  <button
                    type="button"
                    onClick={() => setBulkOpnameSearch('')}
                    aria-label="Hapus pencarian opname"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 text-[#64748B] hover:text-[#0F172A]"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1 p-1 bg-[#F4F8FB] border border-[#DCE7F0] rounded-xl self-start">
                {(
                  [
                    { id: 'all', label: `Semua (${bulkOpnameSummary.totalItems})` },
                    { id: 'filled', label: `Sudah Diisi (${bulkOpnameSummary.filledCount})` },
                    { id: 'diff', label: `Ada Selisih (${bulkOpnameSummary.diffCount})` },
                    { id: 'critical', label: `Stok Kritis (${bulkOpnameSummary.criticalCount})` },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setBulkOpnameFilter(opt.id)}
                    className={`px-2.5 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap ${
                      bulkOpnameFilter === opt.id
                        ? 'bg-white text-[#0077AD] shadow-xs border border-[#DCE7F0]'
                        : 'text-[#475569] hover:text-[#0F172A]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleBulkFillAllSystem}
                disabled={savingBulkOpname || filteredBulkOpnameRows.length === 0}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-[#0077AD] bg-[#E8F7FE] hover:bg-[#D8F0FC] border border-[#CBEAF9] rounded-xl transition-colors disabled:opacity-50"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                Isi Semua = Stok Sistem
              </button>
              <button
                type="button"
                onClick={handleBulkClearInputs}
                disabled={savingBulkOpname || bulkOpnameSummary.filledCount === 0}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-[#475569] bg-[#F4F8FB] hover:bg-[#E6EEF5] border border-[#CBD9E6] rounded-xl transition-colors disabled:opacity-50"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Kosongkan Input
              </button>
            </div>
          </div>

          {/* Bulk Opname Table */}
          <div className="bg-white border border-[#DCE7F0] rounded-2xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#E6EEF5] bg-[#F4F8FB]/70 text-xs font-semibold text-[#475569]">
                    <th className="py-3.5 px-5 whitespace-nowrap">
                      {activeBulkTargetType === 'produk_jadi' ? 'Nama Produk Retail' : 'Nama Bahan'}
                    </th>
                    <th className="py-3.5 px-4 whitespace-nowrap">Stok Sistem</th>
                    <th className="py-3.5 px-4 whitespace-nowrap">Stok Fisik Aktual</th>
                    <th className="py-3.5 px-4 text-right whitespace-nowrap">Selisih</th>
                    <th className="py-3.5 px-5 text-right whitespace-nowrap">Dampak Nilai</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EAF1F7] text-sm">
                  {filteredBulkOpnameRows.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-14 px-6 text-center">
                        <ListChecks className="w-9 h-9 text-indigo-400 mx-auto mb-2.5" />
                        <p className="text-sm font-semibold text-[#0F172A]">
                          {bulkOpnameSummary.totalItems === 0
                            ? 'Belum ada item inventori untuk di-opname'
                            : 'Tidak ada item yang cocok dengan filter'}
                        </p>
                        <p className="text-xs text-[#64748B] mt-1">
                          Ubah filter atau kata kunci pencarian untuk melihat daftar item.
                        </p>
                      </td>
                    </tr>
                  ) : (
                    filteredBulkOpnameRows.map((row) => {
                      const isMinus = row.stokSistem < 0;
                      const isEmpty = row.stokSistem === 0;
                      const isLow = row.stokSistem > 0 && row.isCritical;
                      const showPkgInfo = Boolean(
                        row.pkg && row.pkg.pakai_kemasan && row.pkg.isi_per_kemasan > 1
                      );

                      return (
                        <tr
                          key={row.key}
                          className={`transition-colors ${
                            row.hasDiff
                              ? row.selisih > 0
                                ? 'bg-emerald-50/40 hover:bg-emerald-50/70'
                                : 'bg-red-50/40 hover:bg-red-50/70'
                              : row.isFilled
                                ? 'bg-indigo-50/30 hover:bg-indigo-50/50'
                                : 'hover:bg-[#F4F8FB]'
                          }`}
                        >
                          <td className="py-3.5 px-5 whitespace-nowrap">
                            <div className="font-semibold text-[#0F172A]">{row.nama}</div>
                            <span className="text-[11px] text-[#64748B] block">{row.kategori}</span>
                          </td>

                          <td className="py-3.5 px-4 whitespace-nowrap">
                            <div className="flex items-center gap-2">
                              <span
                                className={`font-mono tabular-nums font-semibold ${
                                  isMinus || isEmpty
                                    ? 'text-red-700'
                                    : isLow
                                      ? 'text-amber-700'
                                      : 'text-[#0F172A]'
                                }`}
                              >
                                {formatNumber(row.stokSistem)} {row.satuan}
                              </span>
                              {isMinus ? (
                                <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-red-600 text-white">
                                  Minus
                                </span>
                              ) : isEmpty ? (
                                <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-red-50 border border-red-200 text-red-700">
                                  Habis
                                </span>
                              ) : isLow ? (
                                <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-50 border border-amber-200 text-amber-800">
                                  Menipis
                                </span>
                              ) : null}
                            </div>
                            {showPkgInfo && row.pkg && (
                              <span className="text-[11px] text-[#64748B] block mt-0.5">
                                ≈ {(row.stokSistem / row.pkg.isi_per_kemasan).toFixed(1)}{' '}
                                {row.pkg.nama_kemasan}
                              </span>
                            )}
                          </td>

                          <td className="py-3.5 px-4 whitespace-nowrap">
                            <div className="flex items-center gap-1.5">
                              <div className="relative w-36">
                                <input
                                  type="number"
                                  step="any"
                                  value={row.rawInput}
                                  disabled={savingBulkOpname}
                                  onChange={(e) =>
                                    handleBulkOpnameInputChange(row.key, e.target.value)
                                  }
                                  placeholder={formatNumber(row.stokSistem)}
                                  aria-label={`Stok fisik aktual ${row.nama}`}
                                  className="w-full px-3 py-1.5 pr-12 text-sm font-mono tabular-nums bg-white border border-[#CBD9E6] rounded-lg text-[#0F172A] placeholder:text-[#94A3B8] focus:outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500"
                                />
                                <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[11px] text-[#64748B] pointer-events-none">
                                  {row.satuan}
                                </span>
                              </div>
                              <button
                                type="button"
                                onClick={() =>
                                  handleBulkOpnameInputChange(row.key, String(row.stokSistem))
                                }
                                disabled={savingBulkOpname}
                                title={`Samakan dengan stok sistem (${formatNumber(row.stokSistem)} ${row.satuan})`}
                                className="px-2 py-1.5 text-[11px] font-semibold text-[#0077AD] bg-[#F4F8FB] hover:bg-[#E8F7FE] border border-[#CBD9E6] rounded-lg transition-colors"
                              >
                                = Sistem
                              </button>
                              {row.isFilled && (
                                <button
                                  type="button"
                                  onClick={() => handleBulkOpnameInputChange(row.key, '')}
                                  disabled={savingBulkOpname}
                                  title="Kosongkan input baris ini"
                                  aria-label={`Kosongkan ${row.nama}`}
                                  className="p-1.5 text-[#64748B] hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                                >
                                  <X className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                            {showPkgInfo && row.pkg && row.isFilled && (
                              <span className="text-[11px] text-[#475569] block mt-1">
                                ≈ {(row.stokAktual / row.pkg.isi_per_kemasan).toFixed(2)}{' '}
                                {row.pkg.nama_kemasan}
                              </span>
                            )}
                          </td>

                          <td className="py-3.5 px-4 text-right whitespace-nowrap">
                            {!row.isFilled ? (
                              <span className="text-xs text-[#94A3B8]">Belum diisi</span>
                            ) : row.hasDiff ? (
                              <span
                                className={`inline-flex items-center px-2.5 py-0.5 rounded-md border text-xs font-mono tabular-nums font-bold ${
                                  row.selisih > 0
                                    ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                                    : 'bg-red-50 border-red-200 text-red-700'
                                }`}
                              >
                                {row.selisih > 0 ? '+' : ''}
                                {formatNumber(row.selisih)} {row.satuan}
                              </span>
                            ) : (
                              <span className="inline-flex items-center px-2.5 py-0.5 rounded-md border text-xs font-semibold bg-[#F4F8FB] border-[#DCE7F0] text-[#475569]">
                                0 (Sesuai)
                              </span>
                            )}
                          </td>

                          <td className="py-3.5 px-5 text-right font-mono tabular-nums whitespace-nowrap">
                            {row.hasDiff && Math.abs(row.dampakNilai) >= 1 ? (
                              <span
                                className={`text-xs font-semibold ${
                                  row.dampakNilai > 0 ? 'text-emerald-700' : 'text-red-600'
                                }`}
                              >
                                {row.dampakNilai > 0 ? '+' : ''}
                                {formatRupiah(row.dampakNilai)}
                              </span>
                            ) : (
                              <span className="text-xs text-[#94A3B8]">-</span>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            {/* Footer Action Bar */}
            <div className="px-5 py-4 bg-[#F4F8FB] border-t border-[#E6EEF5] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="text-xs text-[#475569]">
                {savingBulkOpname && bulkOpnameProgress ? (
                  <span className="inline-flex items-center gap-2 font-semibold text-indigo-700">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    Menyimpan item {bulkOpnameProgress.current} dari {bulkOpnameProgress.total}...
                  </span>
                ) : (
                  <span>
                    Hanya item yang sudah diisi angka akan diproses. Baris kosong tetap dipertahankan sesuai stok sistem.
                  </span>
                )}
              </div>

              <button
                type="button"
                onClick={() => void handleSaveBulkOpname()}
                disabled={savingBulkOpname || bulkOpnameSummary.actionableItems.length === 0}
                className="inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-xl transition-colors disabled:opacity-50 shrink-0"
              >
                {savingBulkOpname ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <ClipboardCheck className="w-4 h-4" />
                )}
                Simpan Stock Opname Massal ({bulkOpnameSummary.actionableItems.length} item)
              </button>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: RIWAYAT MUTASI STOK */}
      {activeSubTab === 'mutasi' && (
        <div className="space-y-4">
          <div className="bg-white border border-[#DCE7F0] rounded-2xl p-4 flex flex-col xl:flex-row xl:items-center justify-between gap-3">
            <div className="relative flex-1 max-w-md">
              <Search className="w-4 h-4 text-[#64748B] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={logSearchQuery}
                onChange={(e) => setLogSearchQuery(e.target.value)}
                placeholder="Cari nama bahan, keterangan, atau referensi order..."
                className="w-full pl-10 pr-9 py-2 text-sm bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-[#0F172A] placeholder:text-[#94A3B8] focus:outline-none focus:bg-white focus:border-[#00A2E8]"
              />
              {logSearchQuery && (
                <button
                  type="button"
                  onClick={() => setLogSearchQuery('')}
                  aria-label="Hapus pencarian mutasi"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 text-[#64748B] hover:text-[#0F172A]"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1 p-1 bg-[#F4F8FB] border border-[#DCE7F0] rounded-xl self-start xl:self-auto">
              {(
                [
                  { id: 'ALL', label: `Semua (${logCounts.ALL})` },
                  { id: 'MASUK', label: `Restock / Masuk (${logCounts.MASUK})` },
                  { id: 'KELUAR', label: `Terjual / Keluar (${logCounts.KELUAR})` },
                  { id: 'OPNAME', label: `Stock Opname (${logCounts.OPNAME})` },
                  { id: 'KOREKSI', label: `Koreksi (${logCounts.KOREKSI})` },
                  { id: 'WASTE', label: `Waste (${logCounts.WASTE})` },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setLogActivityFilter(opt.id)}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap ${
                    logActivityFilter === opt.id
                      ? opt.id === 'WASTE'
                        ? 'bg-amber-50 text-amber-800 shadow-xs border border-amber-200'
                        : 'bg-white text-[#0077AD] shadow-xs border border-[#DCE7F0]'
                      : 'text-[#475569] hover:text-[#0F172A]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {logActivityFilter === 'WASTE' ? (
            <section className="bg-white border border-[#DCE7F0] rounded-2xl overflow-hidden">
              <div className="px-5 py-4 border-b border-[#E6EEF5] flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <AlertTriangle className="w-4 h-4 text-amber-600" />
                  <div>
                    <h2 className="text-sm font-semibold text-[#0F172A]">
                      Histori Waste / Barang Rusak (<code className="font-mono text-xs">waste_log</code>)
                    </h2>
                    <p className="text-xs text-[#64748B]">
                      Menampilkan {filteredWasteLogs.length} dari {effectiveWasteLogs.length} catatan waste · Total estimasi kerugian:{' '}
                      <span className="font-mono font-bold text-amber-700">
                        {formatRupiah(filteredWasteTotalLoss)}
                      </span>
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => openWasteModal()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-amber-600 hover:bg-amber-700 rounded-lg transition-colors"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Catat Waste
                  </button>
                  <button
                    type="button"
                    onClick={() => void fetchFreshLogStok()}
                    disabled={loadingLogs}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[#0077AD] bg-[#F4F8FB] hover:bg-[#E8F7FE] border border-[#CBD9E6] rounded-lg transition-colors disabled:opacity-60"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${loadingLogs ? 'animate-spin' : ''}`} />
                    Muat Ulang Log
                  </button>
                  <button
                    type="button"
                    onClick={handleExportWasteLogCsv}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[#0077AD] bg-[#F4F8FB] hover:bg-[#E8F7FE] border border-[#CBD9E6] rounded-lg transition-colors"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Ekspor Waste CSV
                  </button>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-[#E6EEF5] bg-[#F4F8FB]/70 text-xs font-semibold text-[#475569]">
                      <th className="py-3.5 px-5 whitespace-nowrap">Waktu</th>
                      <th className="py-3.5 px-4 whitespace-nowrap">Nama Item</th>
                      <th className="py-3.5 px-4 text-right whitespace-nowrap">Jumlah</th>
                      <th className="py-3.5 px-4 text-right whitespace-nowrap">Estimasi Kerugian</th>
                      <th className="py-3.5 px-4 whitespace-nowrap">Keterangan &amp; Petugas</th>
                      <th className="py-3.5 px-5 text-right whitespace-nowrap">Aksi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EAF1F7] text-sm">
                    {loadingLogs && effectiveWasteLogs.length === 0 ? (
                      Array.from({ length: 4 }).map((_, i) => (
                        <tr key={i} className="animate-pulse">
                          <td className="py-3.5 px-5"><div className="h-4 w-28 bg-[#E4EDF5] rounded" /></td>
                          <td className="py-3.5 px-4"><div className="h-4 w-32 bg-[#E4EDF5] rounded" /></td>
                          <td className="py-3.5 px-4"><div className="h-4 w-20 bg-[#E4EDF5] rounded ml-auto" /></td>
                          <td className="py-3.5 px-4"><div className="h-4 w-24 bg-[#E4EDF5] rounded ml-auto" /></td>
                          <td className="py-3.5 px-4"><div className="h-4 w-48 bg-[#E4EDF5] rounded" /></td>
                          <td className="py-3.5 px-5"><div className="h-6 w-8 bg-[#E4EDF5] rounded ml-auto" /></td>
                        </tr>
                      ))
                    ) : filteredWasteLogs.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="py-14 px-6 text-center">
                          <AlertTriangle className="w-9 h-9 text-amber-500/70 mx-auto mb-2.5" />
                          <p className="text-sm font-semibold text-[#0F172A]">
                            {effectiveWasteLogs.length === 0
                              ? 'Belum ada histori waste / barang rusak'
                              : 'Tidak ada histori waste yang cocok'}
                          </p>
                          <p className="text-xs text-[#64748B] mt-1">
                            {effectiveWasteLogs.length === 0
                              ? 'Catat bahan basi, tumpah, atau produk rusak melalui tombol Waste agar kerugian dan pengurangan stok terekam rapi.'
                              : 'Coba ubah kata kunci pencarian untuk melihat catatan waste lainnya.'}
                          </p>
                          {effectiveWasteLogs.length === 0 && (
                            <button
                              type="button"
                              onClick={() => openWasteModal()}
                              className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-amber-600 hover:bg-amber-700 rounded-xl transition-colors"
                            >
                              <Plus className="w-4 h-4" />
                              Catat Waste Baru
                            </button>
                          )}
                        </td>
                      </tr>
                    ) : (
                      filteredWasteLogs.map((w) => {
                        const ts = getWasteTime(w);
                        const qty = getWasteQty(w);
                        const loss = getWasteLoss(w);
                        const sourceBadge = w.bahan_id || w.bahan_local_id
                          ? 'Bahan Baku'
                          : w.menu_id || w.menu_local_id
                            ? 'Produk Retail'
                            : 'Manual';

                        return (
                          <tr key={w.id} className="hover:bg-[#F4F8FB] transition-colors">
                            <td className="py-3.5 px-5 text-xs font-mono text-[#475569] whitespace-nowrap">
                              {ts > 0 ? formatDateTime(ts) : '-'}
                            </td>
                            <td className="py-3.5 px-4 font-semibold text-[#0F172A] whitespace-nowrap">
                              <div>{w.nama_item || '-'}</div>
                              <span className="inline-block mt-0.5 px-1.5 py-0.5 text-[10px] font-medium bg-[#F4F8FB] border border-[#DCE7F0] text-[#475569] rounded">
                                {sourceBadge}
                              </span>
                            </td>
                            <td className="py-3.5 px-4 text-right font-mono tabular-nums font-bold text-red-600 whitespace-nowrap">
                              -{formatNumber(qty)} {w.satuan || ''}
                            </td>
                            <td className="py-3.5 px-4 text-right font-mono tabular-nums font-semibold text-amber-700 whitespace-nowrap">
                              {formatRupiah(loss)}
                            </td>
                            <td className="py-3.5 px-4 text-xs text-[#475569] max-w-md">
                              <p className="text-[#0F172A] leading-relaxed">{getWasteNote(w)}</p>
                              <span className="block mt-0.5 text-[11px] text-[#64748B]">
                                Oleh: {getWasteActor(w)}
                              </span>
                            </td>
                            <td className="py-3.5 px-5 text-right whitespace-nowrap">
                              <button
                                type="button"
                                onClick={() => setDeleteWasteTarget(w)}
                                aria-label={`Hapus catatan waste ${w.nama_item || w.id}`}
                                className="p-1.5 text-[#64748B] hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                  {filteredWasteLogs.length > 0 && (
                    <tfoot>
                      <tr className="border-t border-[#DCE7F0] bg-[#F4F8FB] text-xs font-semibold text-[#0F172A]">
                        <td colSpan={3} className="py-3 px-5">
                          Total ({formatNumber(filteredWasteLogs.length)} catatan waste)
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-sm font-bold text-amber-700 whitespace-nowrap">
                          {formatRupiah(filteredWasteTotalLoss)}
                        </td>
                        <td colSpan={2} className="py-3 px-4" />
                      </tr>
                    </tfoot>
                  )}
                </table>
              </div>
            </section>
          ) : (
          <section className="bg-white border border-[#DCE7F0] rounded-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-[#E6EEF5] flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <History className="w-4 h-4 text-[#00A2E8]" />
                <div>
                  <h2 className="text-sm font-semibold text-[#0F172A]">
                    Riwayat Mutasi Stok (<code className="font-mono text-xs">log_stok</code>)
                  </h2>
                  <p className="text-xs text-[#64748B]">
                    Menampilkan {filteredLogs.length} dari {effectiveLogs.length} aktivitas stok toko
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void fetchFreshLogStok()}
                  disabled={loadingLogs}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[#0077AD] bg-[#F4F8FB] hover:bg-[#E8F7FE] border border-[#CBD9E6] rounded-lg transition-colors disabled:opacity-60"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingLogs ? 'animate-spin' : ''}`} />
                  Muat Ulang Log
                </button>
                <button
                  type="button"
                  onClick={handleExportLogStokCsv}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[#0077AD] bg-[#F4F8FB] hover:bg-[#E8F7FE] border border-[#CBD9E6] rounded-lg transition-colors"
                >
                  <Download className="w-3.5 h-3.5" />
                  Ekspor Log CSV
                </button>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#E6EEF5] bg-[#F4F8FB]/70 text-xs font-semibold text-[#475569]">
                    <th className="py-3.5 px-5 whitespace-nowrap">Waktu</th>
                    <th className="py-3.5 px-4 whitespace-nowrap">Nama Bahan Baku</th>
                    <th className="py-3.5 px-4 whitespace-nowrap">Jenis Aktivitas</th>
                    <th className="py-3.5 px-4 text-right whitespace-nowrap">Perubahan Jumlah</th>
                    <th className="py-3.5 px-4 text-right whitespace-nowrap">Stok Akhir</th>
                    <th className="py-3.5 px-5 whitespace-nowrap">Keterangan / Referensi Order</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EAF1F7] text-sm">
                  {loadingLogs && effectiveLogs.length === 0 ? (
                    Array.from({ length: 5 }).map((_, i) => (
                      <tr key={i} className="animate-pulse">
                        <td className="py-3.5 px-5">
                          <div className="h-4 w-28 bg-[#E4EDF5] rounded" />
                        </td>
                        <td className="py-3.5 px-4">
                          <div className="h-4 w-32 bg-[#E4EDF5] rounded" />
                        </td>
                        <td className="py-3.5 px-4">
                          <div className="h-5 w-24 bg-[#E4EDF5] rounded" />
                        </td>
                        <td className="py-3.5 px-4">
                          <div className="h-4 w-20 bg-[#E4EDF5] rounded ml-auto" />
                        </td>
                        <td className="py-3.5 px-4">
                          <div className="h-4 w-20 bg-[#E4EDF5] rounded ml-auto" />
                        </td>
                        <td className="py-3.5 px-5">
                          <div className="h-4 w-48 bg-[#E4EDF5] rounded" />
                        </td>
                      </tr>
                    ))
                  ) : filteredLogs.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-14 px-6 text-center">
                        <History className="w-9 h-9 text-[#00A2E8]/60 mx-auto mb-2.5" />
                        <p className="text-sm font-semibold text-[#0F172A]">
                          {effectiveLogs.length === 0
                            ? 'Belum ada riwayat mutasi stok'
                            : 'Tidak ada mutasi stok yang cocok'}
                        </p>
                        <p className="text-xs text-[#64748B] mt-1">
                          {effectiveLogs.length === 0
                            ? 'Aktivitas restock, penjualan kasir, stock opname, maupun waste akan otomatis tercatat di sini.'
                            : 'Coba ubah filter jenis aktivitas atau kata kunci pencarian.'}
                        </p>
                      </td>
                    </tr>
                  ) : (
                    filteredLogs.map((log) => {
                      const delta = getLogDelta(log);
                      const ts = getLogTime(log);
                      const classified = classifyLogActivity(log);
                      const matchedBahan = findBahanForLog(log, bahanBaku);
                      const qtyDisplay = formatLogQuantityDisplay(log, bahanBaku);
                      const stokAkhir =
                        log.stok_sesudah !== undefined && log.stok_sesudah !== null
                          ? Number(log.stok_sesudah)
                          : null;
                      const stokSebelum =
                        log.stok_sebelum !== undefined && log.stok_sebelum !== null
                          ? Number(log.stok_sebelum)
                          : null;
                      const refBadge = (log.no_order || log.referensi || '').trim();

                      return (
                        <tr key={log.id} className="hover:bg-[#F4F8FB] transition-colors">
                          <td className="py-3.5 px-5 text-xs font-mono text-[#475569] whitespace-nowrap">
                            {ts > 0 ? formatDateTime(ts) : '-'}
                          </td>
                          <td className="py-3.5 px-4 font-semibold text-[#0F172A] whitespace-nowrap">
                            <div>{log.nama_item || matchedBahan?.nama || 'Penyesuaian Stok'}</div>
                            {qtyDisplay.packagingText && (
                              <span className="text-[11px] font-normal text-[#64748B] block">
                                {qtyDisplay.packagingText}
                              </span>
                            )}
                          </td>
                          <td className="py-3.5 px-4 whitespace-nowrap">
                            <span
                              title={`Kode raw: ${classified.raw}`}
                              className={`inline-flex items-center px-2.5 py-0.5 rounded-md border text-xs font-semibold ${classified.badgeClass}`}
                            >
                              {classified.label}
                            </span>
                          </td>
                          <td className="py-3.5 px-4 text-right font-mono tabular-nums font-bold whitespace-nowrap">
                            <span
                              className={
                                delta > 0
                                  ? 'text-emerald-700'
                                  : delta < 0
                                    ? 'text-red-600'
                                    : 'text-[#475569]'
                              }
                            >
                              {qtyDisplay.baseText}
                            </span>
                          </td>
                          <td className="py-3.5 px-4 text-right whitespace-nowrap">
                            {stokAkhir !== null ? (
                              <div>
                                <span className="font-mono tabular-nums font-semibold text-[#0F172A]">
                                  {formatNumber(stokAkhir)}
                                  {qtyDisplay.satuan ? ` ${qtyDisplay.satuan}` : ''}
                                </span>
                                {stokSebelum !== null && (
                                  <span className="block text-[11px] font-mono text-[#64748B]">
                                    dari {formatNumber(stokSebelum)}
                                  </span>
                                )}
                              </div>
                            ) : (
                              <span className="text-xs text-[#64748B]">-</span>
                            )}
                          </td>
                          <td className="py-3.5 px-5 text-xs text-[#475569] max-w-md">
                            <p className="text-[#0F172A] leading-relaxed">{getLogNote(log)}</p>
                            {(refBadge || log.oleh) && (
                              <div className="flex flex-wrap items-center gap-2 mt-0.5 text-[11px] text-[#64748B]">
                                {refBadge && (
                                  <span className="font-mono font-semibold text-[#0077AD]">
                                    Ref: {refBadge}
                                  </span>
                                )}
                                {log.oleh && <span>Oleh: {log.oleh}</span>}
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </section>
          )}
        </div>
      )}

      {/* TAB 3: STOK PRODUK RETAIL */}
      {activeSubTab === 'produk_jadi' && (
        <div className="space-y-4">
          <div className="bg-white border border-[#DCE7F0] rounded-2xl p-4 space-y-2.5">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div className="relative flex-1 max-w-md">
                <Search className="w-4 h-4 text-[#64748B] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Cari produk retail atau kategori..."
                  className="w-full pl-10 pr-9 py-2 text-sm bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-[#0F172A] placeholder:text-[#94A3B8] focus:outline-none focus:bg-white focus:border-[#00A2E8]"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    aria-label="Hapus pencarian produk"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 text-[#64748B] hover:text-[#0F172A]"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1 p-1 bg-[#F4F8FB] border border-[#DCE7F0] rounded-xl self-start lg:self-auto">
                <button
                  type="button"
                  onClick={() => setStockFilter('all')}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap ${
                    stockFilter === 'all'
                      ? 'bg-white text-[#0077AD] shadow-xs border border-[#DCE7F0]'
                      : 'text-[#475569] hover:text-[#0F172A]'
                  }`}
                >
                  Semua ({produkJadiSummary.totalItems})
                </button>
                <button
                  type="button"
                  onClick={() => setStockFilter('low')}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap ${
                    stockFilter === 'low'
                      ? 'bg-amber-600 text-white'
                      : 'text-[#475569] hover:text-amber-700'
                  }`}
                >
                  Stok Menipis ({produkJadiSummary.lowOnlyCount})
                </button>
                <button
                  type="button"
                  onClick={() => setStockFilter('empty')}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap ${
                    stockFilter === 'empty'
                      ? 'bg-red-600 text-white'
                      : 'text-[#475569] hover:text-red-700'
                  }`}
                >
                  Habis / Minus ({produkJadiSummary.emptyCount})
                </button>
                <button
                  type="button"
                  onClick={() => setStockFilter('critical')}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap ${
                    stockFilter === 'critical'
                      ? 'bg-[#00A2E8] text-white'
                      : 'text-[#475569] hover:text-[#0F172A]'
                  }`}
                >
                  Menipis &amp; Habis ({produkJadiSummary.criticalCount})
                </button>
              </div>
            </div>
            <p className="text-xs text-[#64748B]">
              Restock dan stock opname produk retail dilakukan terpusat di sini.
            </p>
          </div>

          <div className="bg-white border border-[#DCE7F0] rounded-2xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#E6EEF5] bg-[#F4F8FB]/70 text-xs font-semibold text-[#475569]">
                    <th className="py-3.5 px-5 whitespace-nowrap">Nama Produk Retail</th>
                    <th className="py-3.5 px-4 whitespace-nowrap">Kategori</th>
                    <th className="py-3.5 px-4 whitespace-nowrap">Sisa Stok (Pcs)</th>
                    <th className="py-3.5 px-4 text-right whitespace-nowrap">HPP / Pcs</th>
                    <th className="py-3.5 px-4 text-right whitespace-nowrap">Nilai Aset</th>
                    <th className="py-3.5 px-5 text-right whitespace-nowrap">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EAF1F7] text-sm">
                  {filteredProdukJadi.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-12 px-6 text-center text-xs text-[#64748B]">
                        Tidak ada produk retail yang sesuai dengan pencarian/filter.
                      </td>
                    </tr>
                  ) : (
                    filteredProdukJadi.map((m) => {
                      const stok = Number(m.stok_langsung ?? m.stok ?? 0);
                      const hpp = Number(m.hpp ?? 0);
                      const lowThreshold = getMenuLowStockThreshold(m);
                      const isMinus = stok < 0;
                      const isEmpty = stok === 0;
                      const isLow = stok > 0 && stok <= lowThreshold;
                      return (
                        <tr key={m.id} className="hover:bg-[#F4F8FB] transition-colors">
                          <td className="py-3.5 px-5 font-semibold text-[#0F172A] whitespace-nowrap">
                            {m.nama}
                          </td>
                          <td className="py-3.5 px-4 text-[#475569] whitespace-nowrap">
                            {m.kategori || '-'}
                          </td>
                          <td className="py-3.5 px-4 whitespace-nowrap">
                            <div className="flex items-center gap-2">
                              <span
                                className={`font-mono tabular-nums font-semibold ${
                                  isMinus || isEmpty
                                    ? 'text-red-700'
                                    : isLow
                                      ? 'text-amber-700'
                                      : 'text-[#0F172A]'
                                }`}
                              >
                                {formatNumber(stok)} pcs
                              </span>
                              <span
                                className={`inline-flex items-center px-2 py-0.5 rounded-md border text-xs font-semibold ${
                                  isMinus
                                    ? 'bg-red-600 border-red-600 text-white'
                                    : isEmpty
                                      ? 'bg-red-50 border-red-200 text-red-700'
                                      : isLow
                                        ? 'bg-amber-50 border-amber-200 text-amber-800'
                                        : 'bg-emerald-50 border-emerald-200 text-emerald-700'
                                }`}
                              >
                                {isMinus
                                  ? 'Minus'
                                  : isEmpty
                                    ? 'Habis'
                                    : isLow
                                      ? 'Menipis'
                                      : 'Aman'}
                              </span>
                            </div>
                            <span className="text-[11px] text-[#64748B] block mt-0.5">
                              Batas menipis: &le; {formatNumber(lowThreshold)} pcs
                            </span>
                          </td>
                          <td className="py-3.5 px-4 text-right font-mono tabular-nums text-[#475569] whitespace-nowrap">
                            {formatRupiah(hpp)}
                          </td>
                          <td className="py-3.5 px-4 text-right font-mono tabular-nums font-semibold text-[#0F172A] whitespace-nowrap">
                            {formatRupiah(stok * hpp)}
                          </td>
                          <td className="py-3.5 px-5 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => openMenuRestockModal(m)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg transition-colors whitespace-nowrap"
                              >
                                <ArrowUpCircle className="w-3.5 h-3.5" />
                                Restock
                              </button>
                              <button
                                type="button"
                                onClick={() => openMenuOpnameModal(m)}
                                title={`Stock opname ${m.nama}`}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 rounded-lg transition-colors whitespace-nowrap"
                              >
                                <ClipboardCheck className="w-3.5 h-3.5 text-indigo-600" />
                                Opname
                              </button>
                              <button
                                type="button"
                                onClick={() => openMenuWasteModal(m)}
                                title={`Catat waste ${m.nama}`}
                                className="inline-flex items-center gap-1 px-2 py-1.5 text-xs font-semibold text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-200 rounded-lg transition-colors whitespace-nowrap"
                              >
                                <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
                                Waste
                              </button>
                              <button
                                type="button"
                                onClick={() => openMenuEditModal(m)}
                                title="Edit produk retail"
                                aria-label={`Edit ${m.nama}`}
                                className="p-1.5 text-[#475569] hover:text-[#0077AD] hover:bg-[#E8F7FE] rounded-lg transition-colors"
                              >
                                <Edit3 className="w-4 h-4" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setDeleteMenuTarget(m)}
                                title="Hapus produk retail"
                                aria-label={`Hapus ${m.nama}`}
                                className="p-1.5 text-[#64748B] hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Add / Edit Bahan Modal */}
      {formOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-[#0F172A]/45 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="bahan-modal-title"
        >
          <div className="w-full max-w-5xl bg-white border border-[#DCE7F0] rounded-2xl shadow-xl overflow-hidden max-h-[94vh] flex flex-col">
            <div className="flex items-center justify-between px-5 sm:px-6 py-3.5 border-b border-[#E6EEF5] shrink-0">
              <h2 id="bahan-modal-title" className="text-lg font-bold text-[#0F172A]">
                {form.id ? 'Edit Bahan Baku' : 'Tambah Bahan Baku'}
              </h2>
              <button
                type="button"
                onClick={() => setFormOpen(false)}
                disabled={savingForm}
                aria-label="Tutup form bahan"
                className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#F4F8FB] transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveBahan} className="flex-1 flex flex-col min-h-0">
              <div className="flex-1 overflow-y-auto p-5 sm:p-6">
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
                  {/* Kolom Kiri: Identitas, Satuan, Batas Menipis, Kategori & Mode Kemasan */}
                  <div className="lg:col-span-6 space-y-3.5">
                    <div>
                      <label
                        htmlFor="bahan-nama"
                        className="block text-sm font-medium text-[#0F172A] mb-1"
                      >
                        Nama Bahan Baku
                      </label>
                      <input
                        id="bahan-nama"
                        type="text"
                        required
                        value={form.nama}
                        onChange={(e) => setForm((f) => ({ ...f, nama: e.target.value }))}
                        placeholder="Contoh: Sirup Vanilla / Susu UHT"
                        className="w-full px-3.5 py-2 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm text-[#0F172A] focus:outline-none focus:bg-white focus:border-[#00A2E8]"
                      />
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label
                          htmlFor="bahan-satuan"
                          className="block text-sm font-medium text-[#0F172A] mb-1"
                        >
                          Satuan Dasar
                        </label>
                        <SearchDropdown
                          id="bahan-satuan"
                          value={form.satuan}
                          onChange={(nextSatuan) =>
                            setForm((f) => ({
                              ...f,
                              satuan: nextSatuan,
                            }))
                          }
                          options={unitDropdownOptions}
                          allowCustom
                          clearable
                          required
                          placeholder="Pilih satuan (gram, kg, ml, pcs)..."
                        />
                      </div>

                      <div>
                        <label
                          htmlFor="bahan-kategori"
                          className="block text-sm font-medium text-[#0F172A] mb-1"
                        >
                          Kategori Bahan Baku
                        </label>
                        <SearchDropdown
                          id="bahan-kategori"
                          value={form.kategori}
                          onChange={(val) => setForm((f) => ({ ...f, kategori: val }))}
                          options={bahanKategoriDropdownOptions}
                          searchable={false}
                          required
                          placeholder="Pilih kategori bahan..."
                        />
                      </div>
                    </div>

                    <div>
                      <label
                        htmlFor="bahan-stok-minimum"
                        className="block text-sm font-medium text-[#0F172A] mb-1"
                      >
                        Batas Stok Menipis ({form.satuan.trim() || 'unit'})
                      </label>
                      <input
                        id="bahan-stok-minimum"
                        type="number"
                        min="0"
                        step="any"
                        value={form.stok_minimum}
                        onChange={(e) => setForm((f) => ({ ...f, stok_minimum: e.target.value }))}
                        placeholder={
                          form.satuan.trim()
                            ? `Otomatis: ${getLowStockThreshold(form.satuan)}`
                            : 'Contoh: 100'
                        }
                        className="w-full px-3.5 py-2 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm font-mono tabular-nums text-[#0F172A] focus:outline-none focus:bg-white focus:border-[#00A2E8]"
                      />
                      <p className="text-[11px] text-[#64748B] mt-1">
                        Notifikasi stok menipis aktif saat sisa stok &le; batas ini.
                      </p>
                    </div>

                    {/* Toggle Switch: Beli per Kemasan */}
                    <div className="flex items-center justify-between gap-3 p-3 rounded-xl bg-[#F4F8FB] border border-[#DCE7F0]">
                      <div className="min-w-0">
                        <span className="text-sm font-semibold text-[#0F172A] block">
                          Beli per Kemasan (Botol / Pack / Dus)
                        </span>
                        <span className="text-[11px] text-[#64748B] block mt-0.5 leading-snug">
                          {form.pakai_kemasan
                            ? 'Stok & modal otomatis dikonversi dari qty kemasan ke satuan dasar.'
                            : 'Input langsung stok & modal dalam satuan dasar (curah/timbangan).'}
                        </span>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={form.pakai_kemasan}
                        aria-label="Beli per Kemasan"
                        onClick={() => handleToggleFormKemasan(!form.pakai_kemasan)}
                        className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors focus:outline-none focus:ring-2 focus:ring-[#00A2E8] focus:ring-offset-2 ${
                          form.pakai_kemasan ? 'bg-[#00A2E8]' : 'bg-[#CBD5E1]'
                        }`}
                      >
                        <span
                          className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-xs transition-transform ${
                            form.pakai_kemasan ? 'translate-x-5' : 'translate-x-0'
                          }`}
                        />
                      </button>
                    </div>
                  </div>

                  {/* Kolom Kanan: Input Stok, Harga Beli & Pratinjau Kalkulasi */}
                  <div className="lg:col-span-6 space-y-3.5">
                    {form.pakai_kemasan ? (
                      <div className="space-y-3.5">
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div>
                            <label
                              htmlFor="bahan-nama-kemasan"
                              className="block text-sm font-medium text-[#0F172A] mb-1"
                            >
                              Nama Kemasan{' '}
                              <span className="text-xs font-normal text-[#64748B]">(opsional)</span>
                            </label>
                            <SearchDropdown
                              id="bahan-nama-kemasan"
                              value={form.nama_kemasan}
                              onChange={(val) => setForm((f) => ({ ...f, nama_kemasan: val }))}
                              options={packagingDropdownOptions}
                              allowCustom
                              clearable
                              placeholder="Pilih atau ketik kemasan (Botol / Pack / Dus)..."
                            />
                          </div>
                          <div>
                            <label
                              htmlFor="bahan-isi-kemasan"
                              className="block text-sm font-medium text-[#0F172A] mb-1"
                            >
                              Isi per {form.nama_kemasan.trim() || 'Kemasan'} ({formPreview.satuanLabel})
                            </label>
                            <input
                              id="bahan-isi-kemasan"
                              type="number"
                              min="0.01"
                              step="any"
                              required
                              value={form.isi_per_kemasan}
                              onChange={(e) =>
                                setForm((f) => ({ ...f, isi_per_kemasan: e.target.value }))
                              }
                              placeholder="1000"
                              className="w-full px-3.5 py-2 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm font-mono tabular-nums text-[#0F172A] focus:outline-none focus:bg-white focus:border-[#00A2E8]"
                            />
                          </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div>
                            <label
                              htmlFor="bahan-qty-beli"
                              className="block text-sm font-medium text-[#0F172A] mb-1"
                            >
                              Qty Beli ({form.nama_kemasan.trim() || 'Kemasan'})
                            </label>
                            <input
                              id="bahan-qty-beli"
                              type="number"
                              step="any"
                              required
                              value={form.qty_beli}
                              onChange={(e) => setForm((f) => ({ ...f, qty_beli: e.target.value }))}
                              placeholder="1"
                              className="w-full px-3.5 py-2 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm font-mono tabular-nums text-[#0F172A] focus:outline-none focus:bg-white focus:border-[#00A2E8]"
                            />
                          </div>
                          <div>
                            <label
                              htmlFor="bahan-total-harga"
                              className="block text-sm font-medium text-[#0F172A] mb-1"
                            >
                              Total Harga Beli (Rp)
                            </label>
                            <input
                              id="bahan-total-harga"
                              type="number"
                              min="0"
                              step="1"
                              required
                              value={form.total_harga_beli}
                              onChange={(e) =>
                                setForm((f) => ({ ...f, total_harga_beli: e.target.value }))
                              }
                              placeholder="30000"
                              className="w-full px-3.5 py-2 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm font-mono tabular-nums text-[#0F172A] focus:outline-none focus:bg-white focus:border-[#00A2E8]"
                            />
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-3.5">
                        <div>
                          <label
                            htmlFor="bahan-stok"
                            className="block text-sm font-medium text-[#0F172A] mb-1"
                          >
                            {form.id
                              ? `Stok Saat Ini (${formPreview.satuanLabel})`
                              : `Stok Awal (${formPreview.satuanLabel})`}
                          </label>
                          <input
                            id="bahan-stok"
                            type="number"
                            step="any"
                            required
                            value={form.stok_curah}
                            onChange={(e) => setForm((f) => ({ ...f, stok_curah: e.target.value }))}
                            placeholder="1000"
                            className="w-full px-3.5 py-2 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm font-mono tabular-nums text-[#0F172A] focus:outline-none focus:bg-white focus:border-[#00A2E8]"
                          />
                        </div>

                        <div>
                          <div className="flex items-center justify-between mb-1">
                            <label
                              htmlFor="bahan-harga-curah"
                              className="block text-sm font-medium text-[#0F172A]"
                            >
                              {form.curah_cost_mode === 'total'
                                ? 'Total Harga Beli Awal (Rp)'
                                : `Harga Modal / ${formPreview.satuanLabel} (Rp)`}
                            </label>
                            <button
                              type="button"
                              onClick={() =>
                                setForm((f) => ({
                                  ...f,
                                  curah_cost_mode: f.curah_cost_mode === 'total' ? 'unit' : 'total',
                                }))
                              }
                              className="text-[11px] font-semibold text-[#0077AD] hover:underline"
                            >
                              {form.curah_cost_mode === 'total'
                                ? 'Isi Modal/Satuan'
                                : 'Isi Total Beli'}
                            </button>
                          </div>

                          {form.curah_cost_mode === 'total' ? (
                            <input
                              id="bahan-harga-curah"
                              type="number"
                              min="0"
                              step="1"
                              required
                              value={form.total_harga_curah}
                              onChange={(e) =>
                                setForm((f) => ({ ...f, total_harga_curah: e.target.value }))
                              }
                              placeholder="25000"
                              className="w-full px-3.5 py-2 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm font-mono tabular-nums text-[#0F172A] focus:outline-none focus:bg-white focus:border-[#00A2E8]"
                            />
                          ) : (
                            <input
                              id="bahan-harga-curah"
                              type="number"
                              min="0"
                              step="any"
                              required
                              value={form.harga_modal_satuan}
                              onChange={(e) =>
                                setForm((f) => ({ ...f, harga_modal_satuan: e.target.value }))
                              }
                              placeholder="250"
                              className="w-full px-3.5 py-2 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm font-mono tabular-nums text-[#0F172A] focus:outline-none focus:bg-white focus:border-[#00A2E8]"
                            />
                          )}
                        </div>
                      </div>
                    )}

                    {/* Real-time Calculation Preview Box */}
                    <div className="p-3.5 rounded-xl bg-[#E8F7FE]/70 border border-[#CBEAF9] space-y-1.5 text-sm">
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-xs font-medium text-[#475569]">Total Stok Tercatat</span>
                        <span className="font-mono tabular-nums font-bold text-[#0F172A]">
                          {formatNumber(formPreview.totalStok)} {formPreview.satuanLabel}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-xs font-medium text-[#475569]">Modal Satuan</span>
                        <span className="font-mono tabular-nums font-bold text-[#0077AD]">
                          {formatRupiahPrecise(formPreview.modalSatuan)} / {formPreview.satuanLabel}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-xs font-medium text-[#475569]">
                          Peringatan Stok Menipis
                        </span>
                        <span className="font-mono tabular-nums font-semibold text-amber-700">
                          &le; {formatNumber(formPreview.stokMinimum)} {formPreview.satuanLabel}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              <div className="px-5 sm:px-6 py-3.5 bg-[#F4F8FB] border-t border-[#E6EEF5] flex items-center justify-end gap-2.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setFormOpen(false)}
                  disabled={savingForm}
                  className="px-4 py-2 text-sm font-medium text-[#0F172A] bg-white border border-[#CBD9E6] rounded-xl hover:bg-[#F4F8FB] transition-colors"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={savingForm}
                  className="inline-flex items-center gap-2 px-5 py-2 text-sm font-semibold text-white bg-[#00A2E8] hover:bg-[#008AC7] rounded-xl transition-colors disabled:opacity-60"
                >
                  {savingForm && <Loader2 className="w-4 h-4 animate-spin" />}
                  {form.id ? 'Simpan Perubahan' : 'Simpan Bahan'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Restock / Kulakan Bahan Baku Modal (Global + Per Baris + WAC) */}
      {restockOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0F172A]/45 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="restock-modal-title"
        >
          <div className="w-full max-w-md bg-white border border-[#DCE7F0] rounded-2xl shadow-xl overflow-hidden max-h-[92vh] flex flex-col">
            <div className="flex items-start justify-between gap-4 px-6 py-4 border-b border-[#E6EEF5] shrink-0">
              <div>
                <h2 id="restock-modal-title" className="text-lg font-bold text-[#0F172A]">
                  Restock / Belanja Bahan Baku
                </h2>
                <p className="text-xs text-[#475569] mt-0.5">
                  Otomatis hitung harga modal rata-rata tertimbang (WAC)
                </p>
              </div>
              <button
                type="button"
                onClick={() => setRestockOpen(false)}
                disabled={savingRestock}
                aria-label="Tutup form restock"
                className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#F4F8FB] transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveRestock} className="flex-1 overflow-y-auto">
              <div className="p-6 space-y-4">
                <div>
                  <label
                    htmlFor="restock-bahan-select"
                    className="block text-sm font-medium text-[#0F172A] mb-1.5"
                  >
                    Pilih Bahan Baku
                  </label>
                  <SearchDropdown
                    id="restock-bahan-select"
                    value={restockBahanId}
                    onChange={(nextId) => {
                      const next = bahanBaku.find((b) => b.id === nextId);
                      if (next) applyRestockSelection(next);
                    }}
                    options={restockBahanOptions}
                    searchable
                    required
                    placeholder="Cari & pilih bahan baku..."
                    searchPlaceholder="Cari nama atau kategori bahan..."
                  />
                </div>

                {!restockTarget || !restockPreview ? (
                  <div className="p-4 rounded-xl bg-[#F4F8FB] border border-dashed border-[#CBD9E6] text-xs text-[#64748B] text-center">
                    Pilih bahan baku di atas untuk melihat stok lama, modal WAC, dan mencatat restock.
                  </div>
                ) : (
                  <>
                <div className="grid grid-cols-2 gap-3 p-3.5 rounded-xl bg-[#F4F8FB] border border-[#E6EEF5] text-xs">
                  <div>
                    <span className="text-[#64748B] block">Stok Lama</span>
                    <span className="font-mono font-semibold text-[#0F172A] text-sm">
                      {formatNumber(restockPreview.stokLama)} {restockTarget.satuan}
                    </span>
                    {restockPreview.isItemPakaiKemasan && restockPreview.isiPerKemasan > 1 && (
                      <span className="text-[11px] text-[#64748B] block mt-0.5">
                        ≈ {(restockPreview.stokLama / restockPreview.isiPerKemasan).toFixed(1)}{' '}
                        {restockPreview.namaKemasan}
                      </span>
                    )}
                  </div>
                  <div>
                    <span className="text-[#64748B] block">Modal Rata-Rata Lama</span>
                    <span className="font-mono font-semibold text-[#0F172A] text-sm">
                      {formatRupiahPrecise(restockPreview.hargaModalLama)} / {restockTarget.satuan}
                    </span>
                  </div>
                </div>

                {/* Toggle kemasan vs eceran/curah */}
                {restockPreview.isItemPakaiKemasan && (
                  <div className="flex items-center justify-between gap-3 p-3 rounded-xl bg-[#F4F8FB] border border-[#DCE7F0]">
                    <div className="min-w-0">
                      <span className="text-xs font-semibold text-[#0F172A] block">
                        Beli dalam Kemasan ({restockPreview.namaKemasan})
                      </span>
                      <span className="text-[11px] text-[#64748B] block">
                        {restockPakaiKemasan
                          ? `1 ${restockPreview.namaKemasan} = ${formatNumber(
                              restockPreview.isiPerKemasan
                            )} ${restockTarget.satuan}`
                          : `Mode satuan dasar: input langsung dalam ${restockTarget.satuan}`}
                      </span>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={restockPakaiKemasan}
                      aria-label="Beli dalam kemasan"
                      onClick={() => setRestockPakaiKemasan((prev) => !prev)}
                      className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors focus:outline-none focus:ring-2 focus:ring-[#00A2E8] focus:ring-offset-2 ${
                        restockPakaiKemasan ? 'bg-[#00A2E8]' : 'bg-[#CBD5E1]'
                      }`}
                    >
                      <span
                        className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-xs transition-transform ${
                          restockPakaiKemasan ? 'translate-x-5' : 'translate-x-0'
                        }`}
                      />
                    </button>
                  </div>
                )}

                {restockPakaiKemasan ? (
                  <div>
                    <label
                      htmlFor="restock-qty-kemasan"
                      className="block text-sm font-medium text-[#0F172A] mb-1.5"
                    >
                      Jumlah Stok Masuk ({restockPreview.namaKemasan})
                    </label>
                    <input
                      id="restock-qty-kemasan"
                      type="number"
                      min="0.01"
                      step="any"
                      required
                      value={restockQtyKemasan}
                      onChange={(e) => setRestockQtyKemasan(e.target.value)}
                      placeholder="Contoh: 2"
                      className="w-full px-3.5 py-2.5 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm font-mono tabular-nums text-[#0F172A] focus:outline-none focus:bg-white focus:border-[#00A2E8]"
                    />
                    <p className="text-[11px] text-[#64748B] mt-1">
                      Total stok masuk:{' '}
                      <span className="font-mono font-semibold text-[#0F172A]">
                        +{formatNumber(restockPreview.totalStokMasuk)} {restockTarget.satuan}
                      </span>{' '}
                      ({formatNumber(restockPreview.qtyKemasan)} ×{' '}
                      {formatNumber(restockPreview.isiPerKemasan)} {restockTarget.satuan})
                    </p>
                  </div>
                ) : (
                  <div>
                    <label
                      htmlFor="restock-qty"
                      className="block text-sm font-medium text-[#0F172A] mb-1.5"
                    >
                      Jumlah Stok Masuk ({restockTarget.satuan})
                    </label>
                    <input
                      id="restock-qty"
                      type="number"
                      min="0.01"
                      step="any"
                      required
                      value={restockQtyLangsung}
                      onChange={(e) => setRestockQtyLangsung(e.target.value)}
                      placeholder="Contoh: 1000"
                      className="w-full px-3.5 py-2.5 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm font-mono tabular-nums text-[#0F172A] focus:outline-none focus:bg-white focus:border-[#00A2E8]"
                    />
                  </div>
                )}

                <div>
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <label
                      htmlFor="restock-cost"
                      className="block text-sm font-medium text-[#0F172A]"
                    >
                      {restockCostMode === 'total'
                        ? 'Total Biaya Pembelian (Rp)'
                        : `Harga Beli per ${restockTarget.satuan} (Rp)`}
                    </label>
                    <button
                      type="button"
                      onClick={() =>
                        setRestockCostMode((prev) => (prev === 'total' ? 'unit' : 'total'))
                      }
                      className="text-[11px] font-semibold text-[#0077AD] hover:underline"
                    >
                      {restockCostMode === 'total'
                        ? `Input Harga / ${restockTarget.satuan}`
                        : 'Input Total Biaya'}
                    </button>
                  </div>

                  {restockCostMode === 'total' ? (
                    <input
                      id="restock-cost"
                      type="number"
                      min="0"
                      step="1"
                      required
                      value={restockTotalHargaBeli}
                      onChange={(e) => setRestockTotalHargaBeli(e.target.value)}
                      placeholder="Contoh: 60000"
                      className="w-full px-3.5 py-2.5 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm font-mono tabular-nums text-[#0F172A] focus:outline-none focus:bg-white focus:border-[#00A2E8]"
                    />
                  ) : (
                    <input
                      id="restock-cost"
                      type="number"
                      min="0"
                      step="any"
                      required
                      value={restockHargaSatuan}
                      onChange={(e) => setRestockHargaSatuan(e.target.value)}
                      placeholder="Contoh: 60"
                      className="w-full px-3.5 py-2.5 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm font-mono tabular-nums text-[#0F172A] focus:outline-none focus:bg-white focus:border-[#00A2E8]"
                    />
                  )}

                  {restockPreview.totalStokMasuk > 0 && (
                    <p className="text-[11px] text-[#64748B] mt-1">
                      {restockCostMode === 'total' ? 'Harga beli batch ini:' : 'Total biaya batch:'}{' '}
                      <span className="font-mono font-semibold text-[#0F172A]">
                        {restockCostMode === 'total'
                          ? `${formatRupiahPrecise(restockPreview.modalMasukSatuan)} / ${
                              restockTarget.satuan
                            }`
                          : formatRupiah(restockPreview.totalHargaBeliBaru)}
                      </span>
                    </p>
                  )}
                </div>

                <div>
                  <label
                    htmlFor="restock-catatan"
                    className="block text-sm font-medium text-[#0F172A] mb-1.5"
                  >
                    Catatan / Supplier{' '}
                    <span className="text-xs font-normal text-[#64748B]">(opsional)</span>
                  </label>
                  <input
                    id="restock-catatan"
                    type="text"
                    value={restockCatatan}
                    onChange={(e) => setRestockCatatan(e.target.value)}
                    placeholder="Contoh: Supplier Kopi Nusantara / Nota #012"
                    className="w-full px-3.5 py-2.5 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm text-[#0F172A] focus:outline-none focus:bg-white focus:border-[#00A2E8]"
                  />
                </div>

                <label className="flex items-start gap-2.5 p-3 rounded-xl bg-[#F4F8FB] border border-[#E6EEF5] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={catatKasKulakan}
                    onChange={(e) => setCatatKasKulakan(e.target.checked)}
                    className="mt-0.5 rounded border-[#CBD9E6] text-[#00A2E8] focus:ring-[#00A2E8]"
                  />
                  <span className="text-xs text-[#475569] leading-relaxed">
                    Catat sebagai{' '}
                    <span className="font-semibold text-[#0F172A]">Pengeluaran Kas Kulakan</span> (
                    {formatRupiah(restockPreview.totalHargaBeliBaru)}).
                  </span>
                </label>

                {/* Preview Stok & WAC Comparison */}
                <div className="p-3.5 rounded-xl bg-[#E8F7FE]/70 border border-[#CBEAF9] space-y-2 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#475569]">Stok Lama → Stok Baru</span>
                    <span className="font-mono tabular-nums font-bold text-[#0F172A] text-right">
                      {formatNumber(restockPreview.stokLama)} →{' '}
                      {formatNumber(restockPreview.stokBaru)} {restockTarget.satuan}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#475569]">Modal Lama → Modal Baru (WAC)</span>
                    <span className="font-mono tabular-nums font-bold text-[#0077AD] text-right">
                      {formatRupiahPrecise(restockPreview.hargaModalLama)} →{' '}
                      {formatRupiahPrecise(restockPreview.wacBaru)} / {restockTarget.satuan}
                    </span>
                  </div>
                  {restockPreview.stokLama <= 0 && restockPreview.totalStokMasuk > 0 && (
                    <span className="block text-[11px] text-[#0077AD]">
                      * Karena stok lama &le; 0, harga modal baru langsung mengikuti harga beli terbaru.
                    </span>
                  )}
                </div>
                  </>
                )}
              </div>

              <div className="px-6 py-4 bg-[#F4F8FB] border-t border-[#E6EEF5] flex items-center justify-end gap-2.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setRestockOpen(false)}
                  disabled={savingRestock}
                  className="px-4 py-2 text-sm font-medium text-[#0F172A] bg-white border border-[#CBD9E6] rounded-xl hover:bg-[#F4F8FB] transition-colors"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={savingRestock || !restockTarget}
                  className="inline-flex items-center gap-2 px-5 py-2 text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl transition-colors disabled:opacity-60"
                >
                  {savingRestock && <Loader2 className="w-4 h-4 animate-spin" />}
                  Simpan Restock
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Stock Opname Bahan Baku Modal */}
      {opnameOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0F172A]/45 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="opname-modal-title"
        >
          <div className="w-full max-w-md bg-white border border-[#DCE7F0] rounded-2xl shadow-xl overflow-hidden max-h-[92vh] flex flex-col">
            <div className="flex items-start justify-between gap-4 px-6 py-4 border-b border-[#E6EEF5] shrink-0">
              <div>
                <h2 id="opname-modal-title" className="text-lg font-bold text-[#0F172A]">
                  Stock Opname Bahan Baku
                </h2>
                <p className="text-xs text-[#475569] mt-0.5">
                  Cocokkan stok tercatat di sistem dengan hasil hitung fisik aktual
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setOpnameOpen(false);
                    setBulkOpnameTargetType('bahan');
                    setActiveSubTab('opname_massal');
                  }}
                  disabled={savingOpname}
                  className="mt-1.5 inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 hover:text-indigo-800 hover:underline"
                >
                  <ListChecks className="w-3.5 h-3.5" />
                  Butuh hitung banyak item sekaligus? Buka Stock Opname Massal
                </button>
              </div>
              <button
                type="button"
                onClick={() => setOpnameOpen(false)}
                disabled={savingOpname}
                aria-label="Tutup form stock opname"
                className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#F4F8FB] transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveOpname} className="flex-1 overflow-y-auto">
              <div className="p-6 space-y-4">
                <div>
                  <label
                    htmlFor="opname-bahan-select"
                    className="block text-sm font-medium text-[#0F172A] mb-1.5"
                  >
                    Pilih Bahan Baku
                  </label>
                  <SearchDropdown
                    id="opname-bahan-select"
                    value={opnameBahanId}
                    onChange={(nextId) => {
                      const next = bahanBaku.find((b) => b.id === nextId);
                      if (next) applyOpnameSelection(next);
                    }}
                    options={opnameBahanOptions}
                    searchable
                    required
                    placeholder="Cari & pilih bahan baku..."
                    searchPlaceholder="Cari nama bahan baku..."
                  />
                </div>

                {!opnameTarget || !opnamePreview ? (
                  <div className="p-4 rounded-xl bg-[#F4F8FB] border border-dashed border-[#CBD9E6] text-xs text-[#64748B] text-center">
                    Pilih bahan baku di atas untuk melihat stok tercatat di sistem dan mencatat hasil hitung fisik.
                  </div>
                ) : (
                  <>
                <div className="p-3.5 rounded-xl bg-[#F4F8FB] border border-[#E6EEF5] flex items-center justify-between gap-3 text-xs">
                  <div>
                    <span className="text-[#64748B] block">Stok Tercatat di Sistem</span>
                    <span className="font-mono font-bold text-[#0F172A] text-base">
                      {formatNumber(opnamePreview.stokSistem)} {opnameTarget.satuan}
                    </span>
                    {opnamePreview.pkg.pakai_kemasan && opnamePreview.pkg.isi_per_kemasan > 1 && (
                      <span className="text-[11px] text-[#64748B] block">
                        ≈ {(opnamePreview.stokSistem / opnamePreview.pkg.isi_per_kemasan).toFixed(1)}{' '}
                        {opnamePreview.pkg.nama_kemasan}
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => setOpnameActualInput(String(opnamePreview.stokSistem))}
                    className="px-2.5 py-1.5 text-[11px] font-semibold text-[#0077AD] bg-white hover:bg-[#E8F7FE] border border-[#CBD9E6] rounded-lg shrink-0"
                  >
                    Samakan Sistem
                  </button>
                </div>

                <div>
                  <label
                    htmlFor="opname-actual"
                    className="block text-sm font-medium text-[#0F172A] mb-1.5"
                  >
                    Stok Fisik Aktual ({opnameTarget.satuan})
                  </label>
                  <input
                    id="opname-actual"
                    type="number"
                    step="any"
                    required
                    value={opnameActualInput}
                    onChange={(e) => setOpnameActualInput(e.target.value)}
                    placeholder="Masukkan jumlah stok fisik hasil hitung..."
                    className="w-full px-3.5 py-2.5 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm font-mono tabular-nums text-[#0F172A] focus:outline-none focus:bg-white focus:border-[#00A2E8]"
                  />
                  {opnamePreview.pkg.pakai_kemasan &&
                    opnamePreview.pkg.isi_per_kemasan > 1 &&
                    opnamePreview.isValid && (
                      <p className="text-[11px] text-[#64748B] mt-1">
                        Setara dengan ≈{' '}
                        <span className="font-mono font-semibold text-[#0F172A]">
                          {(opnamePreview.stokAktual / opnamePreview.pkg.isi_per_kemasan).toFixed(2)}{' '}
                          {opnamePreview.pkg.nama_kemasan}
                        </span>
                      </p>
                    )}
                </div>

                {/* Kalkulasi Otomatis Selisih */}
                <div
                  className={`p-3.5 rounded-xl border text-xs space-y-1.5 ${
                    opnamePreview.selisih > 1e-6
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                      : opnamePreview.selisih < -1e-6
                        ? 'bg-red-50 border-red-200 text-red-900'
                        : 'bg-[#F4F8FB] border-[#DCE7F0] text-[#475569]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold">Selisih (Fisik - Sistem)</span>
                    <span className="font-mono tabular-nums font-bold text-sm">
                      {opnamePreview.selisih > 0 ? '+' : ''}
                      {formatNumber(opnamePreview.selisih)} {opnameTarget.satuan}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span>
                      {opnamePreview.selisih > 1e-6
                        ? 'Surplus (stok fisik lebih banyak dari sistem)'
                        : opnamePreview.selisih < -1e-6
                          ? 'Defisit (stok fisik lebih sedikit dari sistem)'
                          : 'Sesuai (tidak ada selisih stok)'}
                    </span>
                    {Math.abs(opnamePreview.dampakNilai) >= 1 && (
                      <span className="font-mono font-semibold">
                        Dampak: {opnamePreview.dampakNilai > 0 ? '+' : ''}
                        {formatRupiah(opnamePreview.dampakNilai)}
                      </span>
                    )}
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="opname-reason"
                    className="block text-sm font-medium text-[#0F172A] mb-1.5"
                  >
                    Alasan / Keterangan Opname
                  </label>
                  <SearchDropdown
                    id="opname-reason"
                    value={opnameReason}
                    onChange={setOpnameReason}
                    options={opnameReasonDropdownOptions}
                    searchable={false}
                    placeholder="Pilih alasan opname..."
                  />
                </div>

                <div>
                  <label
                    htmlFor="opname-note"
                    className="block text-sm font-medium text-[#0F172A] mb-1.5"
                  >
                    Catatan Tambahan{' '}
                    <span className="text-xs font-normal text-[#64748B]">(opsional)</span>
                  </label>
                  <input
                    id="opname-note"
                    type="text"
                    value={opnameNote}
                    onChange={(e) => setOpnameNote(e.target.value)}
                    placeholder="Contoh: Cek rak penyimpanan shift malam"
                    className="w-full px-3.5 py-2.5 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm text-[#0F172A] focus:outline-none focus:bg-white focus:border-[#00A2E8]"
                  />
                </div>
                  </>
                )}
              </div>

              <div className="px-6 py-4 bg-[#F4F8FB] border-t border-[#E6EEF5] flex items-center justify-end gap-2.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setOpnameOpen(false)}
                  disabled={savingOpname}
                  className="px-4 py-2 text-sm font-medium text-[#0F172A] bg-white border border-[#CBD9E6] rounded-xl hover:bg-[#F4F8FB] transition-colors"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={savingOpname || !opnameTarget}
                  className="inline-flex items-center gap-2 px-5 py-2 text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-xl transition-colors disabled:opacity-60"
                >
                  {savingOpname && <Loader2 className="w-4 h-4 animate-spin" />}
                  Simpan Stock Opname
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Restock Produk Jadi Modal (terpusat di Stok & Bahan Baku) */}
      {menuRestockTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0F172A]/45 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="inv-menu-restock-title"
        >
          <div className="w-full max-w-md bg-white border border-[#DCE7F0] rounded-2xl shadow-xl overflow-hidden">
            <div className="flex items-start justify-between gap-4 px-6 py-4 border-b border-[#E6EEF5]">
              <div>
                <h2 id="inv-menu-restock-title" className="text-lg font-bold text-[#0F172A]">
                  Restock Produk Retail
                </h2>
                <p className="text-xs text-[#475569] mt-0.5">{menuRestockTarget.nama}</p>
              </div>
              <button
                type="button"
                onClick={() => setMenuRestockTarget(null)}
                disabled={savingMenuRestock}
                aria-label="Tutup form restock produk retail"
                className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#F4F8FB]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveMenuRestock}>
              <div className="p-6 space-y-4">
                <div className="p-3.5 rounded-xl bg-[#F4F8FB] border border-[#E6EEF5] flex items-center justify-between text-xs">
                  <span className="text-[#64748B]">Stok Saat Ini</span>
                  <span className="font-mono font-semibold text-[#0F172A] text-sm">
                    {formatNumber(menuRestockTarget.stok_langsung)} pcs
                  </span>
                </div>

                <div>
                  <label
                    htmlFor="inv-menu-restock-qty"
                    className="block text-sm font-medium text-[#0F172A] mb-1.5"
                  >
                    Jumlah Stok Masuk (Pcs)
                  </label>
                  <input
                    id="inv-menu-restock-qty"
                    type="number"
                    min="1"
                    step="any"
                    required
                    value={menuRestockQty}
                    onChange={(e) => setMenuRestockQty(e.target.value)}
                    placeholder="Contoh: 24"
                    className="w-full px-3.5 py-2.5 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm font-mono tabular-nums text-[#0F172A]"
                  />
                </div>

                <div>
                  <label
                    htmlFor="inv-menu-restock-note"
                    className="block text-sm font-medium text-[#0F172A] mb-1.5"
                  >
                    Catatan / Supplier{' '}
                    <span className="text-xs font-normal text-[#64748B]">(opsional)</span>
                  </label>
                  <input
                    id="inv-menu-restock-note"
                    type="text"
                    value={menuRestockCatatan}
                    onChange={(e) => setMenuRestockCatatan(e.target.value)}
                    placeholder="Contoh: Supplier Minuman / Nota #11"
                    className="w-full px-3.5 py-2.5 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm text-[#0F172A]"
                  />
                </div>

                <label className="flex items-start gap-2.5 p-3 rounded-xl bg-[#F4F8FB] border border-[#E6EEF5] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={menuRestockCatatKas}
                    onChange={(e) => setMenuRestockCatatKas(e.target.checked)}
                    className="mt-0.5 rounded border-[#CBD9E6] text-[#00A2E8] focus:ring-[#00A2E8]"
                  />
                  <span className="text-xs text-[#475569] leading-relaxed">
                    Catat sebagai{' '}
                    <span className="font-semibold text-[#0F172A]">Pengeluaran Kas Kulakan</span>.
                  </span>
                </label>

                {menuRestockCatatKas && (
                  <div>
                    <label
                      htmlFor="inv-menu-restock-cost"
                      className="block text-sm font-medium text-[#0F172A] mb-1.5"
                    >
                      Harga Beli per Pcs (Rp)
                    </label>
                    <input
                      id="inv-menu-restock-cost"
                      type="number"
                      min="0"
                      step="1"
                      required
                      value={menuRestockHarga}
                      onChange={(e) => setMenuRestockHarga(e.target.value)}
                      className="w-full px-3.5 py-2.5 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm font-mono tabular-nums text-[#0F172A]"
                    />
                  </div>
                )}
              </div>

              <div className="px-6 py-4 bg-[#F4F8FB] border-t border-[#E6EEF5] flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => setMenuRestockTarget(null)}
                  disabled={savingMenuRestock}
                  className="px-4 py-2 text-sm font-medium text-[#0F172A] bg-white border border-[#CBD9E6] rounded-xl"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={savingMenuRestock}
                  className="inline-flex items-center gap-2 px-5 py-2 text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl disabled:opacity-60"
                >
                  {savingMenuRestock && <Loader2 className="w-4 h-4 animate-spin" />}
                  Simpan Restock
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Stock Opname Produk Jadi Modal */}
      {menuOpnameTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0F172A]/45 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="inv-menu-opname-title"
        >
          <div className="w-full max-w-md bg-white border border-[#DCE7F0] rounded-2xl shadow-xl overflow-hidden">
            <div className="flex items-start justify-between gap-4 px-6 py-4 border-b border-[#E6EEF5]">
              <div>
                <h2 id="inv-menu-opname-title" className="text-lg font-bold text-[#0F172A]">
                  Stock Opname Produk Retail
                </h2>
                <p className="text-xs text-[#475569] mt-0.5">{menuOpnameTarget.nama}</p>
              </div>
              <button
                type="button"
                onClick={() => setMenuOpnameTarget(null)}
                disabled={savingMenuOpname}
                aria-label="Tutup form opname produk retail"
                className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#F4F8FB]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveMenuOpname}>
              <div className="p-6 space-y-4">
                <div className="p-3.5 rounded-xl bg-[#F4F8FB] border border-[#E6EEF5] flex items-center justify-between text-xs">
                  <span className="text-[#64748B]">Stok Tercatat di Sistem</span>
                  <span className="font-mono font-bold text-[#0F172A] text-sm">
                    {formatNumber(menuOpnameTarget.stok_langsung)} pcs
                  </span>
                </div>

                <div>
                  <label
                    htmlFor="inv-menu-opname-actual"
                    className="block text-sm font-medium text-[#0F172A] mb-1.5"
                  >
                    Stok Fisik Aktual (Pcs)
                  </label>
                  <input
                    id="inv-menu-opname-actual"
                    type="number"
                    step="any"
                    required
                    value={menuOpnameActual}
                    onChange={(e) => setMenuOpnameActual(e.target.value)}
                    className="w-full px-3.5 py-2.5 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm font-mono tabular-nums text-[#0F172A]"
                  />
                </div>

                {menuOpnameActual.trim() !== '' && Number.isFinite(Number(menuOpnameActual)) && (
                  <div className="p-3 rounded-xl bg-[#E8F7FE]/70 border border-[#CBEAF9] flex items-center justify-between text-xs">
                    <span className="text-[#475569]">Selisih (Fisik - Sistem)</span>
                    <span className="font-mono font-bold text-[#0077AD]">
                      {Number(menuOpnameActual) - Number(menuOpnameTarget.stok_langsung ?? 0) > 0
                        ? '+'
                        : ''}
                      {formatNumber(
                        Number(menuOpnameActual) - Number(menuOpnameTarget.stok_langsung ?? 0)
                      )}{' '}
                      pcs
                    </span>
                  </div>
                )}

                <div>
                  <label
                    htmlFor="inv-menu-opname-reason"
                    className="block text-sm font-medium text-[#0F172A] mb-1.5"
                  >
                    Alasan Opname
                  </label>
                  <SearchDropdown
                    id="inv-menu-opname-reason"
                    value={menuOpnameReason}
                    onChange={setMenuOpnameReason}
                    options={opnameReasonDropdownOptions}
                    searchable={false}
                    placeholder="Pilih alasan opname..."
                  />
                </div>

                <div>
                  <label
                    htmlFor="inv-menu-opname-note"
                    className="block text-sm font-medium text-[#0F172A] mb-1.5"
                  >
                    Catatan Tambahan{' '}
                    <span className="text-xs font-normal text-[#64748B]">(opsional)</span>
                  </label>
                  <input
                    id="inv-menu-opname-note"
                    type="text"
                    value={menuOpnameNote}
                    onChange={(e) => setMenuOpnameNote(e.target.value)}
                    placeholder="Keterangan tambahan..."
                    className="w-full px-3.5 py-2.5 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm text-[#0F172A]"
                  />
                </div>
              </div>

              <div className="px-6 py-4 bg-[#F4F8FB] border-t border-[#E6EEF5] flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => setMenuOpnameTarget(null)}
                  disabled={savingMenuOpname}
                  className="px-4 py-2 text-sm font-medium text-[#0F172A] bg-white border border-[#CBD9E6] rounded-xl"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={savingMenuOpname}
                  className="inline-flex items-center gap-2 px-5 py-2 text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-xl disabled:opacity-60"
                >
                  {savingMenuOpname && <Loader2 className="w-4 h-4 animate-spin" />}
                  Simpan Opname
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Produk Retail Modal */}
      {menuEditTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0F172A]/45 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="inv-menu-edit-title"
        >
          <div className="w-full max-w-md bg-white border border-[#DCE7F0] rounded-2xl shadow-xl overflow-hidden max-h-[92vh] flex flex-col">
            <div className="flex items-start justify-between gap-4 px-6 py-4 border-b border-[#E6EEF5] shrink-0">
              <div>
                <h2 id="inv-menu-edit-title" className="text-lg font-bold text-[#0F172A]">
                  Edit Produk Retail
                </h2>
                <p className="text-xs text-[#475569] mt-0.5">{menuEditTarget.nama}</p>
              </div>
              <button
                type="button"
                onClick={() => setMenuEditTarget(null)}
                disabled={savingMenuEdit}
                aria-label="Tutup form edit produk retail"
                className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#F4F8FB]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveMenuEdit} className="flex-1 overflow-y-auto">
              <div className="p-6 space-y-4">
                <div>
                  <label
                    htmlFor="inv-menu-edit-nama"
                    className="block text-sm font-medium text-[#0F172A] mb-1.5"
                  >
                    Nama Produk Retail
                  </label>
                  <input
                    id="inv-menu-edit-nama"
                    type="text"
                    required
                    value={menuEditNama}
                    onChange={(e) => setMenuEditNama(e.target.value)}
                    placeholder="Contoh: Air Mineral 600ml"
                    className="w-full px-3.5 py-2.5 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm text-[#0F172A] focus:outline-none focus:bg-white focus:border-[#00A2E8]"
                  />
                </div>

                <div>
                  <label
                    htmlFor="inv-menu-edit-kategori"
                    className="block text-sm font-medium text-[#0F172A] mb-1.5"
                  >
                    Kategori
                  </label>
                  <SearchDropdown
                    id="inv-menu-edit-kategori"
                    value={menuEditKategori}
                    onChange={setMenuEditKategori}
                    options={retailCategorySuggestions.map((cat) => ({ value: cat, label: cat }))}
                    allowCustom
                    clearable
                    placeholder="Pilih atau ketik kategori..."
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor="inv-menu-edit-harga"
                      className="block text-sm font-medium text-[#0F172A] mb-1.5"
                    >
                      Harga Jual (Rp)
                    </label>
                    <input
                      id="inv-menu-edit-harga"
                      type="number"
                      min="0"
                      step="1"
                      required
                      value={menuEditHargaJual}
                      onChange={(e) => setMenuEditHargaJual(e.target.value)}
                      className="w-full px-3.5 py-2.5 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm font-mono tabular-nums text-[#0F172A] focus:outline-none focus:bg-white focus:border-[#00A2E8]"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="inv-menu-edit-hpp"
                      className="block text-sm font-medium text-[#0F172A] mb-1.5"
                    >
                      HPP / Modal (Rp)
                    </label>
                    <input
                      id="inv-menu-edit-hpp"
                      type="number"
                      min="0"
                      step="1"
                      required
                      value={menuEditHpp}
                      onChange={(e) => setMenuEditHpp(e.target.value)}
                      className="w-full px-3.5 py-2.5 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm font-mono tabular-nums text-[#0F172A] focus:outline-none focus:bg-white focus:border-[#00A2E8]"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor="inv-menu-edit-stok"
                      className="block text-sm font-medium text-[#0F172A] mb-1.5"
                    >
                      Stok Langsung (Pcs)
                    </label>
                    <input
                      id="inv-menu-edit-stok"
                      type="number"
                      step="any"
                      required
                      value={menuEditStok}
                      onChange={(e) => setMenuEditStok(e.target.value)}
                      className="w-full px-3.5 py-2.5 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm font-mono tabular-nums text-[#0F172A] focus:outline-none focus:bg-white focus:border-[#00A2E8]"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="inv-menu-edit-stok-min"
                      className="block text-sm font-medium text-[#0F172A] mb-1.5"
                    >
                      Batas Trigger Stok Menipis (Pcs)
                    </label>
                    <input
                      id="inv-menu-edit-stok-min"
                      type="number"
                      min="0"
                      step="any"
                      required
                      value={menuEditStokMin}
                      onChange={(e) => setMenuEditStokMin(e.target.value)}
                      className="w-full px-3.5 py-2.5 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm font-mono tabular-nums text-[#0F172A] focus:outline-none focus:bg-white focus:border-[#00A2E8]"
                    />
                  </div>
                </div>

                <label className="flex items-start gap-2.5 p-3 rounded-xl bg-[#F4F8FB] border border-[#E6EEF5] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={menuEditAvailable}
                    onChange={(e) => setMenuEditAvailable(e.target.checked)}
                    className="mt-0.5 rounded border-[#CBD9E6] text-[#00A2E8] focus:ring-[#00A2E8]"
                  />
                  <span className="text-xs text-[#475569] leading-relaxed">
                    <span className="font-semibold text-[#0F172A] block">
                      Produk Aktif / Dijual
                    </span>
                    Tampilkan di kasir dan menu online jika stok masih tersedia.
                  </span>
                </label>
              </div>

              <div className="px-6 py-4 bg-[#F4F8FB] border-t border-[#E6EEF5] flex items-center justify-end gap-2.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setMenuEditTarget(null)}
                  disabled={savingMenuEdit}
                  className="px-4 py-2 text-sm font-medium text-[#0F172A] bg-white border border-[#CBD9E6] rounded-xl hover:bg-[#F4F8FB]"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={savingMenuEdit}
                  className="inline-flex items-center gap-2 px-5 py-2 text-sm font-semibold text-white bg-[#00A2E8] hover:bg-[#008EC9] rounded-xl disabled:opacity-60"
                >
                  {savingMenuEdit && <Loader2 className="w-4 h-4 animate-spin" />}
                  Simpan Perubahan
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Waste Log Modal */}
      {wasteOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0F172A]/45 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="inv-waste-modal-title"
        >
          <div className="w-full max-w-md bg-white border border-[#DCE7F0] rounded-2xl shadow-xl overflow-hidden max-h-[92vh] flex flex-col">
            <div className="flex items-center justify-between px-6 py-4 border-b border-[#E6EEF5] shrink-0">
              <div>
                <h2 id="inv-waste-modal-title" className="text-lg font-bold text-[#0F172A]">
                  Catat Waste / Barang Rusak
                </h2>
                <p className="text-xs text-[#64748B] mt-0.5">
                  Tersinkron ke <code className="font-mono">waste_log</code> &amp;{' '}
                  <code className="font-mono">log_stok</code>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setWasteOpen(false)}
                disabled={savingWaste}
                aria-label="Tutup form waste"
                className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#F4F8FB] transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveWaste} className="flex-1 overflow-y-auto">
              <div className="p-6 space-y-4">
                <div>
                  <label
                    htmlFor="inv-waste-source-type"
                    className="block text-sm font-medium text-[#0F172A] mb-1.5"
                  >
                    Sumber Item
                  </label>
                  <SearchDropdown
                    id="inv-waste-source-type"
                    value={wasteSourceType}
                    onChange={(val) => {
                      const nextType = val as 'manual' | 'bahan' | 'menu';
                      setWasteSourceType(nextType);
                      setWasteSourceId('');
                      setWasteNamaItem('');
                      setWasteSatuan(nextType === 'menu' ? 'pcs' : '');
                      setWasteKerugian('');
                    }}
                    options={wasteSourceTypeOptions}
                    searchable={false}
                  />
                </div>

                {wasteSourceType === 'bahan' && bahanBaku.length > 0 && (
                  <div>
                    <label
                      htmlFor="inv-waste-bahan-select"
                      className="block text-sm font-medium text-[#0F172A] mb-1.5"
                    >
                      Pilih Bahan Baku
                    </label>
                    <SearchDropdown
                      id="inv-waste-bahan-select"
                      value={wasteSourceId}
                      onChange={(nextId) => {
                        const b = bahanBaku.find((item) => item.id === nextId);
                        setWasteSourceId(nextId);
                        if (b) {
                          const qtyNum = Number(wasteJumlah) || 1;
                          setWasteNamaItem(b.nama);
                          setWasteSatuan(b.satuan || '');
                          if (!wasteJumlah.trim()) setWasteJumlah('1');
                          setWasteKerugian(
                            String(Math.round(qtyNum * Number(b.harga_modal_satuan ?? 0)))
                          );
                        }
                      }}
                      options={restockBahanOptions}
                      searchable
                      placeholder="Cari & pilih bahan baku..."
                      searchPlaceholder="Cari nama bahan baku..."
                    />
                  </div>
                )}

                {wasteSourceType === 'menu' && (
                  <div>
                    <label
                      htmlFor="inv-waste-menu-select"
                      className="block text-sm font-medium text-[#0F172A] mb-1.5"
                    >
                      Pilih Produk Retail
                    </label>
                    <SearchDropdown
                      id="inv-waste-menu-select"
                      value={wasteSourceId}
                      onChange={(nextId) => {
                        const m = menus.find((item) => item.id === nextId);
                        setWasteSourceId(nextId);
                        if (m) {
                          const qtyNum = Number(wasteJumlah) || 1;
                          setWasteNamaItem(m.nama);
                          setWasteSatuan('pcs');
                          if (!wasteJumlah.trim()) setWasteJumlah('1');
                          setWasteKerugian(String(Math.round(qtyNum * Number(m.hpp ?? 0))));
                        }
                      }}
                      options={retailMenuOptions}
                      searchable
                      placeholder="Cari & pilih produk retail..."
                      searchPlaceholder="Cari nama produk retail..."
                    />
                  </div>
                )}

                <div>
                  <label
                    htmlFor="inv-waste-nama"
                    className="block text-sm font-medium text-[#0F172A] mb-1.5"
                  >
                    Nama Item
                  </label>
                  <input
                    id="inv-waste-nama"
                    type="text"
                    required
                    value={wasteNamaItem}
                    onChange={(e) => setWasteNamaItem(e.target.value)}
                    placeholder="Contoh: Susu Segar Basi / Biji Kopi Tumpah"
                    className="w-full px-3.5 py-2.5 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm text-[#0F172A]"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor="inv-waste-qty"
                      className="block text-sm font-medium text-[#0F172A] mb-1.5"
                    >
                      Jumlah
                    </label>
                    <input
                      id="inv-waste-qty"
                      type="number"
                      min="0.01"
                      step="any"
                      required
                      value={wasteJumlah}
                      onChange={(e) => {
                        const nextQty = e.target.value;
                        setWasteJumlah(nextQty);
                        const qtyNum = Number(nextQty) || 0;
                        if (wasteSourceType === 'bahan') {
                          const b = bahanBaku.find((item) => item.id === wasteSourceId);
                          if (b) {
                            setWasteKerugian(
                              String(Math.round(qtyNum * Number(b.harga_modal_satuan ?? 0)))
                            );
                          }
                        } else if (wasteSourceType === 'menu') {
                          const m = menus.find((item) => item.id === wasteSourceId);
                          if (m) {
                            setWasteKerugian(String(Math.round(qtyNum * Number(m.hpp ?? 0))));
                          }
                        }
                      }}
                      className="w-full px-3.5 py-2.5 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm font-mono tabular-nums text-[#0F172A]"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="inv-waste-satuan"
                      className="block text-sm font-medium text-[#0F172A] mb-1.5"
                    >
                      Satuan
                    </label>
                    <input
                      id="inv-waste-satuan"
                      type="text"
                      required
                      value={wasteSatuan}
                      onChange={(e) => setWasteSatuan(e.target.value)}
                      className="w-full px-3.5 py-2.5 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm text-[#0F172A]"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="inv-waste-kerugian"
                    className="block text-sm font-medium text-[#0F172A] mb-1.5"
                  >
                    Estimasi Kerugian (Rp)
                  </label>
                  <input
                    id="inv-waste-kerugian"
                    type="number"
                    min="0"
                    step="1"
                    required
                    value={wasteKerugian}
                    onChange={(e) => setWasteKerugian(e.target.value)}
                    placeholder="25000"
                    className="w-full px-3.5 py-2.5 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm font-mono tabular-nums text-[#0F172A]"
                  />
                </div>

                <div>
                  <label
                    htmlFor="inv-waste-keterangan"
                    className="block text-sm font-medium text-[#0F172A] mb-1.5"
                  >
                    Keterangan / Penyebab
                  </label>
                  <input
                    id="inv-waste-keterangan"
                    type="text"
                    value={wasteKeterangan}
                    onChange={(e) => setWasteKeterangan(e.target.value)}
                    placeholder="Contoh: Tumpah saat persiapan / kedaluwarsa"
                    className="w-full px-3.5 py-2.5 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm text-[#0F172A]"
                  />
                </div>

                {(wasteSourceType === 'bahan' || wasteSourceType === 'menu') && wasteSourceId && (
                  <label className="flex items-start gap-2.5 p-3 rounded-xl bg-[#F4F8FB] border border-[#E6EEF5] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={wasteDeductStock}
                      onChange={(e) => setWasteDeductStock(e.target.checked)}
                      className="mt-0.5 rounded border-[#CBD9E6] text-[#00A2E8] focus:ring-[#00A2E8]"
                    />
                    <span className="text-xs text-[#475569] leading-relaxed">
                      Kurangi stok item ini secara otomatis dan catat di{' '}
                      <code className="font-mono">log_stok</code>.
                    </span>
                  </label>
                )}
              </div>

              <div className="px-6 py-4 bg-[#F4F8FB] border-t border-[#E6EEF5] flex items-center justify-end gap-2.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setWasteOpen(false)}
                  disabled={savingWaste}
                  className="px-4 py-2 text-sm font-medium text-[#0F172A] bg-white border border-[#CBD9E6] rounded-xl hover:bg-[#F4F8FB] transition-colors"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={savingWaste}
                  className="inline-flex items-center gap-2 px-5 py-2 text-sm font-semibold text-white bg-amber-600 hover:bg-amber-700 rounded-xl transition-colors disabled:opacity-60"
                >
                  {savingWaste && <Loader2 className="w-4 h-4 animate-spin" />}
                  Simpan Waste Log
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Confirmation */}
      <ConfirmModal
        open={Boolean(deleteTarget)}
        title="Hapus Bahan Baku?"
        description={`Bahan "${deleteTarget?.nama ?? ''}" akan dihapus permanen dari inventori.`}
        confirmLabel="Ya, Hapus Bahan"
        loading={deleting}
        onConfirm={handleConfirmDelete}
        onCancel={() => setDeleteTarget(null)}
      />

      {/* Delete Produk Retail Confirmation */}
      <ConfirmModal
        open={Boolean(deleteMenuTarget)}
        title="Hapus Produk Retail?"
        description={`Produk retail "${deleteMenuTarget?.nama ?? ''}" akan dihapus permanen dari daftar menu dan stok.`}
        confirmLabel="Ya, Hapus Produk"
        loading={deletingMenu}
        onConfirm={handleConfirmDeleteMenu}
        onCancel={() => setDeleteMenuTarget(null)}
      />

      {/* Delete Waste Confirmation */}
      <ConfirmModal
        open={Boolean(deleteWasteTarget)}
        title="Hapus Catatan Waste?"
        description={`Catatan waste "${deleteWasteTarget?.nama_item ?? ''}" senilai ${formatRupiah(
          deleteWasteTarget ? getWasteLoss(deleteWasteTarget) : 0
        )} akan dihapus dari laporan.`}
        confirmLabel="Ya, Hapus"
        loading={deletingWaste}
        onConfirm={handleConfirmDeleteWaste}
        onCancel={() => setDeleteWasteTarget(null)}
      />
    </div>
  );
}
