import { useMemo, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  ArrowDownUp,
  Ban,
  Banknote,
  Calendar,
  Clock,
  CreditCard,
  Download,
  Edit3,
  FileText,
  Layers,
  Loader2,
  Package,
  PieChart,
  PlusCircle,
  Printer,
  QrCode,
  Receipt,
  ReceiptText,
  RefreshCw,
  Search,
  ShoppingBag,
  Trash2,
  TrendingUp,
  UserCheck,
  Wallet,
  X,
} from 'lucide-react';
import {
  adaptiveMutate,
  catatPengeluaranKas,
  catatWasteLog,
  deleteRecord,
  generateCloudId,
  generateLocalId,
  getErrorMessage,
  getExpensePaymentMethod,
  insertLogStok,
  sesuaikanStokBahan,
  sesuaikanStokMenu,
  updateRecordExact,
  type AddOn,
  type BahanBaku,
  type ExpensePaymentMethod,
  type HoldOrder,
  type Karyawan,
  type MenuItem,
  type PengeluaranKas,
  type ResepAddOn,
  type ResepMenu,
  type ShiftKasir,
  type Transaksi,
  type WasteLog,
} from '../lib/supabase';
import {
  aggregateProductSales,
  computeTransaksiFinancials,
  downloadCsv,
  formatDateKey,
  formatDateTime,
  formatElapsedDuration,
  formatHourKey,
  formatNumber,
  formatRupiah,
  formatShortDateLabel,
  formatSignedRupiah,
  getSortableTimeMs,
  normalizePaymentMethodCategory,
  normalizeTimestamp,
  parseLocalDateBoundary,
  parseTransaksiItems,
  resolveOrderNumber,
  toLocalDateInput,
  type PaymentCategory,
} from '../utils/format';
import { resolveHoldOrderCode, stripOrderCodeFromNote } from '../utils/menuAvailability';
import { generateFinancialPdfReport } from '../utils/pdfReport';
import { ConfirmModal } from './ConfirmModal';
import { ProductPerformanceSummary } from './ProductPerformanceSummary';
import { SalesChart, type DailySalesPoint } from './SalesChart';
import { SearchDropdown, type SearchDropdownOption } from './SearchDropdown';

type TimeRange = 'today' | 'yesterday' | '7d' | '30d' | 'month' | 'all' | 'custom';
type PaymentFilter = 'ALL' | 'Tunai' | 'QRIS' | 'Transfer';
type DashboardSubTab = 'ringkasan' | 'produk' | 'pengeluaran' | 'operasional' | 'transaksi';
type ProductSortBy = 'qty' | 'qty_asc' | 'profit' | 'profit_asc' | 'omzet';

interface DashboardPageProps {
  userId?: string;
  storeName?: string;
  storeAddress?: string;
  storePhone?: string;
  transaksi: Transaksi[];
  pengeluaranKas?: PengeluaranKas[];
  wasteLog?: WasteLog[];
  bahanBaku?: BahanBaku[];
  menus?: MenuItem[];
  resepMenu?: ResepMenu[];
  addOns?: AddOn[];
  resepAddOn?: ResepAddOn[];
  karyawan?: Karyawan[];
  shiftKasir?: ShiftKasir[];
  holdOrders?: HoldOrder[];
  loading: boolean;
  syncing?: boolean;
  onRefresh?: () => Promise<void>;
  onManualRefresh?: () => Promise<void>;
  onNotify: (type: 'success' | 'error' | 'info', message: string) => void;
}

const TIME_RANGES: { id: TimeRange; label: string }[] = [
  { id: 'today', label: 'Hari Ini' },
  { id: 'yesterday', label: 'Kemarin' },
  { id: '7d', label: '7 Hari Terakhir' },
  { id: '30d', label: '30 Hari Terakhir' },
  { id: 'month', label: 'Bulan Ini' },
  { id: 'all', label: 'Semua Waktu' },
  { id: 'custom', label: 'Rentang Kustom' },
];

const PAYMENT_FILTERS: { id: PaymentFilter; label: string }[] = [
  { id: 'ALL', label: 'Semua' },
  { id: 'Tunai', label: 'Tunai' },
  { id: 'QRIS', label: 'QRIS' },
  { id: 'Transfer', label: 'Transfer' },
];

const EXPENSE_CATEGORIES: Array<{ value: string; label: string }> = [
  { value: 'OPERASIONAL', label: 'OPERASIONAL — Listrik, Air, Operasional Kedai' },
  { value: 'BAHAN', label: 'BAHAN — Kulakan Bahan Baku / Es Batu' },
  { value: 'GAJI', label: 'GAJI — Gaji & Bonus Karyawan' },
  { value: 'LAINNYA', label: 'LAINNYA — Pengeluaran Lain-Lain' },
];

function getExpenseAmount(p: PengeluaranKas): number {
  return Number(p.jumlah ?? p.nominal ?? 0);
}

function getExpenseCategory(p: PengeluaranKas): string {
  return (p.kategori_pengeluaran ?? p.kategori_kas ?? p.kategori ?? 'OPERASIONAL').trim();
}

function getExpenseActor(p: PengeluaranKas): string {
  return (p.oleh ?? p.nama_kasir ?? 'Kasir').trim();
}

function getExpenseTime(p: PengeluaranKas): number {
  return getSortableTimeMs(p.waktu ?? p.tanggal ?? p.created_at);
}

function getExpenseCategoryBadgeClass(category: string): string {
  const upper = category.trim().toUpperCase();
  if (upper === 'BAHAN') return 'bg-sky-50 border-sky-200 text-[#0077AD]';
  if (upper === 'OPERASIONAL') return 'bg-amber-50 border-amber-200 text-amber-800';
  if (upper === 'GAJI') return 'bg-indigo-50 border-indigo-200 text-indigo-700';
  return 'bg-[#F4F8FB] border-[#DCE7F0] text-[#475569]';
}

function getExpensePaymentBadgeClass(method: ExpensePaymentMethod): string {
  if (method === 'QRIS') {
    return 'bg-sky-50 border-sky-200 text-[#0077AD]';
  }
  return 'bg-emerald-50 border-emerald-200 text-emerald-700';
}

function getWasteLoss(w: WasteLog): number {
  return Number(w.total_kerugian ?? w.nilai_kerugian ?? w.estimasi_kerugian ?? 0);
}

function getWasteQty(w: WasteLog): number {
  return Number(w.jumlah ?? w.qty ?? 0);
}

function getWasteNote(w: WasteLog): string {
  return (w.keterangan ?? w.alasan ?? w.catatan ?? '-').trim() || '-';
}

function getWasteTime(w: WasteLog): number {
  return getSortableTimeMs(w.waktu ?? w.tanggal ?? w.created_at);
}

function hasShiftClosedTime(value?: string | number | null): boolean {
  return getSortableTimeMs(value) > 86_400_000;
}

function parseOptionalBool(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (value === 1) return true;
    if (value === 0) return false;
    return null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim().toLowerCase();
    if (trimmed === 'true' || trimmed === '1' || trimmed === 'yes' || trimmed === 'y') return true;
    if (trimmed === 'false' || trimmed === '0' || trimmed === 'no' || trimmed === 'n') return false;
  }
  return null;
}

function getShiftOpenTime(s: ShiftKasir): string | number | null | undefined {
  return (
    s.waktu_buka ??
    s.waktu_mulai ??
    s.jam_buka ??
    s.open_time ??
    s.opened_at ??
    s.start_time ??
    s.created_at ??
    s.updated_at
  );
}

function getShiftCloseTimeRaw(s: ShiftKasir): string | number | null | undefined {
  return (
    s.waktu_tutup ??
    s.waktu_selesai ??
    s.jam_tutup ??
    s.close_time ??
    s.closed_at ??
    s.end_time
  );
}

function getShiftCloseTime(s: ShiftKasir): string | number | null {
  const raw = getShiftCloseTimeRaw(s);
  return hasShiftClosedTime(raw) ? raw ?? null : null;
}

function isShiftActive(s: ShiftKasir): boolean {
  if (hasShiftClosedTime(getShiftCloseTimeRaw(s))) {
    return false;
  }

  const isClosedFlag = parseOptionalBool(s.is_closed ?? s.closed);
  if (isClosedFlag === true) return false;

  const isOpenFlag = parseOptionalBool(s.is_open);
  if (isOpenFlag === false) return false;

  const activeFlag = parseOptionalBool(s.aktif ?? s.is_active);
  if (activeFlag === false) return false;

  const st = (s.status ?? s.status_shift ?? '').trim().toLowerCase();
  if (
    [
      'closed',
      'tutup',
      'selesai',
      'nonaktif',
      'inactive',
      'ended',
      'finished',
      '0',
      'false',
    ].includes(st)
  ) {
    return false;
  }
  if (
    [
      'open',
      'opened',
      'buka',
      'aktif',
      'active',
      'started',
      'running',
      'berjalan',
      'online',
      '1',
      'true',
    ].includes(st)
  ) {
    return true;
  }

  if (isClosedFlag !== null) return !isClosedFlag;
  if (isOpenFlag !== null) return isOpenFlag;
  if (activeFlag !== null) return activeFlag;

  return true;
}

function isShiftCashierDisabled(s: ShiftKasir, karyawanList: Karyawan[]): boolean {
  if (karyawanList.length === 0) return false;
  const matched = karyawanList.find(
    (k) =>
      (s.kasir_id && (k.id === s.kasir_id || k.cloud_id === s.kasir_id)) ||
      (s.karyawan_id && (k.id === s.karyawan_id || k.cloud_id === s.karyawan_id)) ||
      (s.kasir_local_id && k.local_id === s.kasir_local_id) ||
      (s.karyawan_local_id && k.local_id === s.karyawan_local_id)
  );
  if (matched) {
    return (matched.aktif ?? matched.is_active ?? true) === false;
  }
  const directName = (
    s.nama_kasir ??
    s.kasir ??
    s.nama_karyawan ??
    s.cashier_name ??
    s.kasir_nama ??
    s.opened_by ??
    s.nama_petugas ??
    s.petugas ??
    s.nama ??
    ''
  )
    .trim()
    .toLowerCase();
  if (!directName || directName === 'kasir') return false;
  const byName = karyawanList.filter((k) => k.nama.trim().toLowerCase() === directName);
  return byName.length > 0 && byName.every((k) => (k.aktif ?? k.is_active ?? true) === false);
}

function getShiftCashierName(s: ShiftKasir, karyawanList: Karyawan[] = []): string {
  const direct = (
    s.nama_kasir ??
    s.kasir ??
    s.nama_karyawan ??
    s.cashier_name ??
    s.kasir_nama ??
    s.opened_by ??
    s.nama_petugas ??
    s.petugas ??
    s.nama ??
    ''
  ).trim();
  if (direct) return direct;

  if (karyawanList.length > 0) {
    const matched = karyawanList.find(
      (k) =>
        (s.kasir_id && (k.id === s.kasir_id || k.cloud_id === s.kasir_id)) ||
        (s.karyawan_id && (k.id === s.karyawan_id || k.cloud_id === s.karyawan_id)) ||
        (s.kasir_local_id && k.local_id === s.kasir_local_id) ||
        (s.karyawan_local_id && k.local_id === s.karyawan_local_id)
    );
    if (matched?.nama?.trim()) return matched.nama.trim();
  }

  return 'Kasir';
}

function getShiftDeviceName(s: ShiftKasir): string {
  return (
    s.nama_perangkat ??
    s.device_name ??
    s.perangkat ??
    s.device ??
    s.nama_device ??
    s.terminal ??
    ''
  ).trim();
}

function formatTimeOnly(ts: number | string | null | undefined): string {
  const ms = getSortableTimeMs(ts);
  if (!ms) return '-';
  return new Intl.DateTimeFormat('id-ID', {
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(ms));
}

function formatDateOnly(ts: number | string | null | undefined): string {
  const ms = getSortableTimeMs(ts);
  if (!ms) return '-';
  return new Intl.DateTimeFormat('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(new Date(ms));
}

function computeShiftCashSummary(
  s: ShiftKasir,
  allExpenses: PengeluaranKas[],
  karyawanList: Karyawan[]
): {
  modalAwal: number;
  penjualanTunai: number;
  penjualanNonTunai: number;
  totalPenjualan: number;
  pengeluaranShift: number;
  pengeluaranCashShift: number;
  pengeluaranQrisShift: number;
  kasAkhirSistem: number;
  kasAkhirAktual: number | null;
  selisihKas: number | null;
  active: boolean;
} {
  const active = isShiftActive(s);
  const modalAwal = Number(s.modal_awal ?? 0);
  const penjualanTunai = Number(s.total_penjualan_tunai ?? 0);
  const penjualanNonTunai = Number(s.total_penjualan_non_tunai ?? 0);
  const totalPenjualan = Number(
    s.total_penjualan ?? penjualanTunai + penjualanNonTunai
  );

  const openMs = getSortableTimeMs(getShiftOpenTime(s));
  const closeMs = getSortableTimeMs(getShiftCloseTime(s)) || Date.now();
  const cashierLower = getShiftCashierName(s, karyawanList).trim().toLowerCase();
  const matchedExpenses = allExpenses.filter((p) => {
    if (p.shift_id && (p.shift_id === s.id || p.shift_id === s.cloud_id)) return true;
    if (!openMs) return false;
    const pMs = getExpenseTime(p);
    if (pMs < openMs || pMs > closeMs) return false;
    const actor = getExpenseActor(p).trim().toLowerCase();
    return !cashierLower || cashierLower === 'kasir' || actor === cashierLower;
  });

  let pengeluaranCashShift = 0;
  let pengeluaranQrisShift = 0;
  for (const p of matchedExpenses) {
    const amt = getExpenseAmount(p);
    if (getExpensePaymentMethod(p) === 'QRIS') {
      pengeluaranQrisShift += amt;
    } else {
      pengeluaranCashShift += amt;
    }
  }

  const explicitExpense = s.total_pengeluaran ?? s.pengeluaran_kas;
  const pengeluaranShift =
    explicitExpense !== undefined && explicitExpense !== null
      ? Number(explicitExpense)
      : pengeluaranCashShift + pengeluaranQrisShift;

  const explicitSystem =
    s.kas_akhir_sistem ?? s.kas_sistem ?? s.kas_diharapkan ?? s.expected_cash;
  const kasAkhirSistem =
    explicitSystem !== undefined && explicitSystem !== null
      ? Number(explicitSystem)
      : modalAwal +
        penjualanTunai -
        (matchedExpenses.length > 0 ? pengeluaranCashShift : pengeluaranShift);

  const explicitActual =
    s.kas_akhir_aktual ?? s.kas_aktual ?? s.actual_cash ?? s.kas_fisik;
  const hasExplicitSelisih = s.selisih_kas !== undefined && s.selisih_kas !== null;
  const rawSelisih = Number(s.selisih_kas ?? 0);

  let kasAkhirAktual: number | null = null;
  if (explicitActual !== undefined && explicitActual !== null) {
    kasAkhirAktual = Number(explicitActual);
  } else if (!active) {
    kasAkhirAktual = kasAkhirSistem + rawSelisih;
  }

  const selisihKas: number | null =
    kasAkhirAktual !== null
      ? hasExplicitSelisih
        ? rawSelisih
        : kasAkhirAktual - kasAkhirSistem
      : hasExplicitSelisih && !active
        ? rawSelisih
        : null;

  return {
    modalAwal,
    penjualanTunai,
    penjualanNonTunai,
    totalPenjualan,
    pengeluaranShift,
    pengeluaranCashShift,
    pengeluaranQrisShift,
    kasAkhirSistem,
    kasAkhirAktual,
    selisihKas,
    active,
  };
}

export function DashboardPage({
  userId,
  storeName,
  storeAddress,
  storePhone,
  transaksi,
  pengeluaranKas = [],
  wasteLog = [],
  bahanBaku = [],
  menus = [],
  resepMenu = [],
  addOns = [],
  resepAddOn = [],
  karyawan = [],
  shiftKasir = [],
  holdOrders = [],
  loading,
  syncing = false,
  onRefresh,
  onManualRefresh,
  onNotify,
}: DashboardPageProps) {
  const [range, setRange] = useState<TimeRange>('7d');
  const [customStart, setCustomStart] = useState<string>(() => {
    const d = new Date();
    d.setDate(d.getDate() - 6);
    return toLocalDateInput(d);
  });
  const [customEnd, setCustomEnd] = useState<string>(() => toLocalDateInput(new Date()));
  const [paymentFilter, setPaymentFilter] = useState<PaymentFilter>('ALL');
  const [globalSearch, setGlobalSearch] = useState('');
  const [subTab, setSubTab] = useState<DashboardSubTab>('ringkasan');
  const [productSearch, setProductSearch] = useState('');
  const [productSortBy, setProductSortBy] = useState<ProductSortBy>('qty');
  const [expenseCategoryFilter, setExpenseCategoryFilter] = useState<string>('ALL');
  const [expenseMethodFilter, setExpenseMethodFilter] = useState<'ALL' | ExpensePaymentMethod>('ALL');
  const [expenseSearch, setExpenseSearch] = useState('');
  const [exportingPdf, setExportingPdf] = useState(false);
  const [selectedReceipt, setSelectedReceipt] = useState<Transaksi | null>(null);

  // Void Transaction state inside Receipt Modal
  const [voidMode, setVoidMode] = useState(false);
  const [voidReason, setVoidReason] = useState('');
  const [voiding, setVoiding] = useState(false);

  // Cash Expense Modal & Delete state
  const [expenseOpen, setExpenseOpen] = useState(false);
  const [editingExpense, setEditingExpense] = useState<PengeluaranKas | null>(null);
  const [expenseKategori, setExpenseKategori] = useState('');
  const [expenseMetodeBayar, setExpenseMetodeBayar] = useState<ExpensePaymentMethod>('Cash');
  const [expenseKeterangan, setExpenseKeterangan] = useState('');
  const [expenseJumlah, setExpenseJumlah] = useState('');
  const [savingExpense, setSavingExpense] = useState(false);
  const [deleteExpenseTarget, setDeleteExpenseTarget] = useState<PengeluaranKas | null>(null);
  const [deletingExpense, setDeletingExpense] = useState(false);

  // Waste Log Modal & Delete state
  const [wasteOpen, setWasteOpen] = useState(false);
  const [wasteSourceType, setWasteSourceType] = useState<'manual' | 'bahan' | 'menu'>('manual');
  const [wasteSourceId, setWasteSourceId] = useState('');
  const [wasteNamaItem, setWasteNamaItem] = useState('');
  const [wasteSatuan, setWasteSatuan] = useState('');
  const [wasteJumlah, setWasteJumlah] = useState('');
  const [wasteKerugian, setWasteKerugian] = useState('');
  const [wasteKeterangan, setWasteKeterangan] = useState('');
  const [wasteDeductStock, setWasteDeductStock] = useState(true);
  const [savingWaste, setSavingWaste] = useState(false);
  const [deleteWasteTarget, setDeleteWasteTarget] = useState<WasteLog | null>(null);
  const [deletingWaste, setDeletingWaste] = useState(false);

  const expenseCategoryOptions = useMemo<SearchDropdownOption[]>(() => {
    const base = EXPENSE_CATEGORIES.map((cat) => ({ value: cat.value, label: cat.label }));
    if (expenseKategori && !EXPENSE_CATEGORIES.some((c) => c.value === expenseKategori)) {
      base.push({ value: expenseKategori, label: expenseKategori });
    }
    return base;
  }, [expenseKategori]);

  const wasteProdukJadiMenus = useMemo(
    () => menus.filter((m) => m.is_produk_jadi),
    [menus]
  );

  const wasteSourceTypeOptions = useMemo<SearchDropdownOption[]>(
    () => [
      { value: 'bahan', label: `Bahan Baku (${bahanBaku.length})` },
      { value: 'menu', label: `Menu Produk Jadi (${wasteProdukJadiMenus.length})` },
      { value: 'manual', label: 'Input Manual' },
    ],
    [bahanBaku.length, wasteProdukJadiMenus.length]
  );

  const wasteBahanOptions = useMemo<SearchDropdownOption[]>(
    () =>
      bahanBaku.map((b) => ({
        value: b.id,
        label: b.nama,
        sublabel: `Stok: ${formatNumber(b.stok)} ${b.satuan}`,
        keywords: `${b.kategori ?? ''} ${b.satuan ?? ''}`,
      })),
    [bahanBaku]
  );

  const wasteMenuOptions = useMemo<SearchDropdownOption[]>(
    () =>
      wasteProdukJadiMenus.map((m) => ({
        value: m.id,
        label: m.nama,
        sublabel: `Stok: ${formatNumber(m.stok_langsung)} pcs`,
        keywords: m.kategori ?? '',
      })),
    [wasteProdukJadiMenus]
  );

  // Hold Order Detail & Delete state
  const [selectedHoldOrder, setSelectedHoldOrder] = useState<HoldOrder | null>(null);
  const [deleteHoldTarget, setDeleteHoldTarget] = useState<HoldOrder | null>(null);
  const [deletingHold, setDeletingHold] = useState(false);

  // Shift Kasir Detail modal state
  const [selectedShift, setSelectedShift] = useState<ShiftKasir | null>(null);
  const [closeShiftTarget, setCloseShiftTarget] = useState<ShiftKasir | null>(null);
  const [closingShift, setClosingShift] = useState(false);

  const periodBounds = useMemo(() => {
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0).getTime();
    const endOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999).getTime();
    const startOfYesterday = startOfToday - 24 * 60 * 60 * 1000;
    const endOfYesterday = startOfToday - 1;
    const startOf7Days = startOfToday - 6 * 24 * 60 * 60 * 1000;
    const startOf30Days = startOfToday - 29 * 24 * 60 * 60 * 1000;
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0).getTime();

    const rawStartMs = range === 'custom' ? parseLocalDateBoundary(customStart, false) : null;
    const rawEndMs = range === 'custom' ? parseLocalDateBoundary(customEnd, true) : null;
    const customStartMs =
      rawStartMs !== null && rawEndMs !== null && rawStartMs > rawEndMs
        ? parseLocalDateBoundary(customEnd, false)
        : rawStartMs;
    const customEndMs =
      rawStartMs !== null && rawEndMs !== null && rawStartMs > rawEndMs
        ? parseLocalDateBoundary(customStart, true)
        : rawEndMs;

    let startMs: number | null = null;
    let endMs: number | null = null;
    let label = 'Semua Waktu';
    let pdfLabel = 'Semua Waktu';
    let pdfSlug = 'Semua_Waktu';

    if (range === 'today') {
      startMs = startOfToday;
      endMs = endOfToday;
      const dateStr = toLocalDateInput(now);
      label = `Hari Ini (${formatShortDateLabel(dateStr)})`;
      pdfLabel = `Hari Ini (${formatShortDateLabel(dateStr)} ${now.getFullYear()})`;
      pdfSlug = `Hari_Ini_${dateStr}`;
    } else if (range === 'yesterday') {
      startMs = startOfYesterday;
      endMs = endOfYesterday;
      const yDate = new Date(startOfYesterday);
      const dateStr = toLocalDateInput(yDate);
      label = `Kemarin (${formatShortDateLabel(dateStr)})`;
      pdfLabel = `Kemarin (${formatShortDateLabel(dateStr)} ${yDate.getFullYear()})`;
      pdfSlug = `Kemarin_${dateStr}`;
    } else if (range === '7d') {
      startMs = startOf7Days;
      endMs = endOfToday;
      const startStr = toLocalDateInput(new Date(startOf7Days));
      const endStr = toLocalDateInput(now);
      label = '7 Hari Terakhir';
      pdfLabel = `${formatShortDateLabel(startStr)} – ${formatShortDateLabel(endStr)} ${now.getFullYear()}`;
      pdfSlug = `${startStr}_sd_${endStr}`;
    } else if (range === '30d') {
      startMs = startOf30Days;
      endMs = endOfToday;
      const startStr = toLocalDateInput(new Date(startOf30Days));
      const endStr = toLocalDateInput(now);
      label = '30 Hari Terakhir';
      pdfLabel = `${formatShortDateLabel(startStr)} – ${formatShortDateLabel(endStr)} ${now.getFullYear()}`;
      pdfSlug = `${startStr}_sd_${endStr}`;
    } else if (range === 'month') {
      startMs = startOfMonth;
      endMs = endOfToday;
      const startStr = toLocalDateInput(new Date(startOfMonth));
      const endStr = toLocalDateInput(now);
      label = 'Bulan Ini';
      pdfLabel = `Bulan Ini (${formatShortDateLabel(startStr)} – ${formatShortDateLabel(endStr)} ${now.getFullYear()})`;
      pdfSlug = `Bulan_Ini_${startStr.slice(0, 7)}`;
    } else if (range === 'custom') {
      startMs = customStartMs;
      endMs = customEndMs;
      const sLabel = customStart ? formatShortDateLabel(customStart) : 'Awal';
      const eLabel = customEnd ? formatShortDateLabel(customEnd) : 'Sekarang';
      label = `${sLabel} – ${eLabel}`;
      pdfLabel = label;
      pdfSlug = `${customStart || 'awal'}_sd_${customEnd || 'akhir'}`;
    }

    const isSingleDay =
      range === 'today' ||
      range === 'yesterday' ||
      (range === 'custom' &&
        Boolean(customStart) &&
        Boolean(customEnd) &&
        customStart === customEnd);

    const monthlyAnchor =
      range === 'yesterday'
        ? new Date(startOfYesterday)
        : range === 'month'
          ? new Date(startOfMonth)
          : range === 'custom'
            ? new Date(customEndMs ?? customStartMs ?? now.getTime())
            : now;

    return {
      startMs,
      endMs,
      label,
      pdfLabel,
      pdfSlug,
      monthlyYear: monthlyAnchor.getFullYear(),
      monthlyMonth: monthlyAnchor.getMonth(),
      isSingleDay,
      isInRange: (ms: number): boolean => {
        if (range === 'all') return true;
        if (!ms) return false;
        if (startMs !== null && ms < startMs) return false;
        if (endMs !== null && ms > endMs) return false;
        return true;
      },
    };
  }, [range, customStart, customEnd]);

  const rangeTransaksi = useMemo(
    () => transaksi.filter((t) => periodBounds.isInRange(normalizeTimestamp(t.tanggal))),
    [transaksi, periodBounds]
  );

  // Filtered by Period AND Global Payment Method (drives KPIs, Chart, Products, Transactions)
  const filteredTransaksi = useMemo(() => {
    if (paymentFilter === 'ALL') return rangeTransaksi;
    return rangeTransaksi.filter(
      (t) => normalizePaymentMethodCategory(t.metode_bayar) === paymentFilter
    );
  }, [rangeTransaksi, paymentFilter]);

  const rangePengeluaran = useMemo(
    () => pengeluaranKas.filter((p) => periodBounds.isInRange(getExpenseTime(p))),
    [pengeluaranKas, periodBounds]
  );

  const rangeWaste = useMemo(
    () =>
      wasteLog.filter((w) =>
        periodBounds.isInRange(getSortableTimeMs(w.waktu ?? w.tanggal ?? w.created_at))
      ),
    [wasteLog, periodBounds]
  );

  const rangeShifts = useMemo(() => {
    const filtered = shiftKasir.filter(
      (s) =>
        periodBounds.isInRange(getSortableTimeMs(getShiftOpenTime(s))) ||
        (range !== 'custom' && range !== 'yesterday' && isShiftActive(s))
    );
    return filtered.sort((a, b) => {
      const aActive = isShiftActive(a) ? 1 : 0;
      const bActive = isShiftActive(b) ? 1 : 0;
      if (aActive !== bActive) return bActive - aActive;
      return (
        getSortableTimeMs(getShiftOpenTime(b)) - getSortableTimeMs(getShiftOpenTime(a))
      );
    });
  }, [shiftKasir, periodBounds, range]);

  const metrics = useMemo(() => {
    let subtotal = 0;
    let diskon = 0;
    let discountedCount = 0;
    let pajak = 0;
    let service = 0;
    let pembulatanRupiah = 0;
    let roundedCount = 0;
    let omzet = 0;
    let hpp = 0;
    let labaKotor = 0;
    let activeCount = 0;
    let voidCount = 0;

    for (const t of filteredTransaksi) {
      if (t.is_void) {
        voidCount += 1;
        continue;
      }
      const fin = computeTransaksiFinancials(t);
      activeCount += 1;
      subtotal += fin.subtotal;
      diskon += fin.diskon;
      if (fin.diskon > 0) discountedCount += 1;
      pajak += fin.pajak;
      service += fin.service;
      pembulatanRupiah += fin.pembulatanRupiah;
      if (fin.pembulatanRupiah !== 0) roundedCount += 1;
      omzet += fin.totalBayar;
      hpp += fin.totalHpp;
      labaKotor += fin.labaKotor;
    }

    let totalPengeluaran = 0;
    let totalPengeluaranCash = 0;
    let totalPengeluaranQris = 0;
    for (const p of rangePengeluaran) {
      const amt = getExpenseAmount(p);
      totalPengeluaran += amt;
      if (getExpensePaymentMethod(p) === 'QRIS') {
        totalPengeluaranQris += amt;
      } else {
        totalPengeluaranCash += amt;
      }
    }
    const totalWaste = rangeWaste.reduce((acc, w) => acc + getWasteLoss(w), 0);
    const labaBersih = labaKotor - totalPengeluaran;
    const aov = activeCount > 0 ? Math.round(omzet / activeCount) : 0;

    return {
      subtotal,
      diskon,
      discountedCount,
      pajak,
      service,
      pembulatanRupiah,
      roundedCount,
      omzet,
      hpp,
      labaKotor,
      totalPengeluaran,
      totalPengeluaranCash,
      totalPengeluaranQris,
      totalWaste,
      labaBersih,
      activeCount,
      voidCount,
      aov,
    };
  }, [filteredTransaksi, rangePengeluaran, rangeWaste]);

  // Payment method summary (Tunai, QRIS, Transfer, plus Lainnya if present)
  const paymentSummary = useMemo(() => {
    const map = new Map<PaymentCategory, { count: number; total: number }>();
    map.set('Tunai', { count: 0, total: 0 });
    map.set('QRIS', { count: 0, total: 0 });
    map.set('Transfer', { count: 0, total: 0 });

    let totalOmzet = 0;
    for (const t of filteredTransaksi) {
      if (t.is_void) continue;
      const cat = normalizePaymentMethodCategory(t.metode_bayar);
      const bayar = computeTransaksiFinancials(t).totalBayar;
      totalOmzet += bayar;
      const entry = map.get(cat) ?? { count: 0, total: 0 };
      entry.count += 1;
      entry.total += bayar;
      map.set(cat, entry);
    }

    return Array.from(map.entries()).map(([method, info]) => ({
      method,
      count: info.count,
      total: info.total,
      pct: totalOmzet > 0 ? (info.total / totalOmzet) * 100 : 0,
    }));
  }, [filteredTransaksi]);

  // Dynamic Chart Series (hourly when Today / Yesterday / 1-day Custom, daily when multi-day)
  const chartSeries = useMemo<DailySalesPoint[]>(() => {
    const activeTxs = filteredTransaksi.filter((t) => !t.is_void);
    if (activeTxs.length === 0) return [];

    if (periodBounds.isSingleDay) {
      const hourMap = new Map<number, { omzet: number; laba: number; count: number }>();
      let minHour = 23;
      let maxHour = 0;

      for (const t of activeTxs) {
        const ms = normalizeTimestamp(t.tanggal);
        if (!ms) continue;
        const h = new Date(ms).getHours();
        if (h < minHour) minHour = h;
        if (h > maxHour) maxHour = h;
        const fin = computeTransaksiFinancials(t);
        const existing = hourMap.get(h) ?? { omzet: 0, laba: 0, count: 0 };
        existing.omzet += fin.totalBayar;
        existing.laba += fin.labaKotor;
        existing.count += 1;
        hourMap.set(h, existing);
      }

      const startHour = Math.min(8, minHour);
      const endHour = Math.max(21, maxHour);
      const result: DailySalesPoint[] = [];
      for (let h = startHour; h <= endHour; h += 1) {
        const key = `${String(h).padStart(2, '0')}:00`;
        const val = hourMap.get(h) ?? { omzet: 0, laba: 0, count: 0 };
        result.push({
          dateKey: key,
          label: key,
          omzet: val.omzet,
          laba: val.laba,
          count: val.count,
        });
      }
      return result;
    }

    const dayMap = new Map<string, DailySalesPoint>();
    for (const t of activeTxs) {
      const key = formatDateKey(t.tanggal);
      if (!key) continue;
      const fin = computeTransaksiFinancials(t);
      const existing = dayMap.get(key) ?? {
        dateKey: key,
        label: formatShortDateLabel(key),
        omzet: 0,
        laba: 0,
        count: 0,
      };
      existing.omzet += fin.totalBayar;
      existing.laba += fin.labaKotor;
      existing.count += 1;
      dayMap.set(key, existing);
    }

    // Fill continuous date range when bounded <= 45 days so the trend line is continuous
    if (periodBounds.startMs && periodBounds.endMs) {
      const spanDays = Math.ceil(
        (periodBounds.endMs - periodBounds.startMs) / (24 * 60 * 60 * 1000)
      );
      if (spanDays >= 1 && spanDays <= 45) {
        const cursor = new Date(periodBounds.startMs);
        cursor.setHours(12, 0, 0, 0);
        const endCursor = new Date(periodBounds.endMs);
        endCursor.setHours(12, 0, 0, 0);

        while (cursor.getTime() <= endCursor.getTime()) {
          const key = toLocalDateInput(cursor);
          if (!dayMap.has(key)) {
            dayMap.set(key, {
              dateKey: key,
              label: formatShortDateLabel(key),
              omzet: 0,
              laba: 0,
              count: 0,
            });
          }
          cursor.setDate(cursor.getDate() + 1);
        }
      }
    }

    return Array.from(dayMap.values()).sort((a, b) => a.dateKey.localeCompare(b.dateKey));
  }, [filteredTransaksi, periodBounds]);

  // Tab 2: Product & Category Report
  const { productRows, categoryRows } = useMemo(() => {
    const allProducts = aggregateProductSales(filteredTransaksi, menus);
    const q = (productSearch || globalSearch).trim().toLowerCase();
    const filteredProducts = allProducts
      .filter(
        (p) =>
          !q ||
          p.nama.toLowerCase().includes(q) ||
          p.kategori.toLowerCase().includes(q)
      )
      .sort((a, b) => {
        if (productSortBy === 'qty') return b.qty - a.qty || b.omzet - a.omzet;
        if (productSortBy === 'qty_asc') return a.qty - b.qty || a.omzet - b.omzet;
        if (productSortBy === 'profit') return b.profit - a.profit || b.omzet - a.omzet;
        if (productSortBy === 'profit_asc') return a.profit - b.profit || a.omzet - b.omzet;
        return b.omzet - a.omzet || b.qty - a.qty;
      });

    const catMap = new Map<
      string,
      { kategori: string; qty: number; omzet: number; hpp: number; profit: number }
    >();
    let totalAllCatOmzet = 0;
    for (const p of allProducts) {
      totalAllCatOmzet += p.omzet;
      const existing = catMap.get(p.kategori) ?? {
        kategori: p.kategori,
        qty: 0,
        omzet: 0,
        hpp: 0,
        profit: 0,
      };
      existing.qty += p.qty;
      existing.omzet += p.omzet;
      existing.hpp += p.hpp;
      existing.profit += p.profit;
      catMap.set(p.kategori, existing);
    }

    const categoryRows = Array.from(catMap.values())
      .map((c) => ({
        ...c,
        pct: totalAllCatOmzet > 0 ? (c.omzet / totalAllCatOmzet) * 100 : 0,
      }))
      .sort((a, b) => b.omzet - a.omzet);

    return { productRows: filteredProducts, categoryRows };
  }, [filteredTransaksi, menus, productSearch, globalSearch, productSortBy]);

  // Tab 4: Filtered Transaction Rows (global search applied)
  const tableRows = useMemo(() => {
    const q = globalSearch.trim().toLowerCase();
    if (!q) return filteredTransaksi;
    return filteredTransaksi.filter((t) => {
      const orderCandidates = [
        resolveOrderNumber(t),
        t.no_order,
        t.nomor_order,
        t.order_number,
        t.kode_antrean,
        t.no_transaksi,
        t.nomor_struk,
        t.id,
      ];
      return (
        orderCandidates.some((val) => (val || '').toLowerCase().includes(q)) ||
        (t.nama_kasir || '').toLowerCase().includes(q) ||
        (t.nama_pelanggan || '').toLowerCase().includes(q) ||
        (t.nomor_meja || '').toLowerCase().includes(q) ||
        (t.meja || '').toLowerCase().includes(q) ||
        (t.metode_bayar || '').toLowerCase().includes(q)
      );
    });
  }, [filteredTransaksi, globalSearch]);

  const filteredPengeluaran = useMemo(() => {
    const q = globalSearch.trim().toLowerCase();
    const list = !q
      ? rangePengeluaran
      : rangePengeluaran.filter(
          (p) =>
            (p.keterangan || '').toLowerCase().includes(q) ||
            getExpenseCategory(p).toLowerCase().includes(q) ||
            getExpenseActor(p).toLowerCase().includes(q) ||
            getExpensePaymentMethod(p).toLowerCase().includes(q)
        );
    return [...list].sort((a, b) => getExpenseTime(b) - getExpenseTime(a));
  }, [rangePengeluaran, globalSearch]);

  const expenseCategorySummary = useMemo(() => {
    const map = new Map<string, { kategori: string; count: number; total: number }>();
    let grandTotal = 0;
    for (const p of filteredPengeluaran) {
      const cat = getExpenseCategory(p).toUpperCase() || 'OPERASIONAL';
      const amt = getExpenseAmount(p);
      grandTotal += amt;
      const existing = map.get(cat) ?? { kategori: cat, count: 0, total: 0 };
      existing.count += 1;
      existing.total += amt;
      map.set(cat, existing);
    }
    return Array.from(map.values())
      .map((item) => ({
        ...item,
        pct: grandTotal > 0 ? (item.total / grandTotal) * 100 : 0,
      }))
      .sort((a, b) => b.total - a.total || b.count - a.count);
  }, [filteredPengeluaran]);

  const categoryFilteredPengeluaran = useMemo(() => {
    const q = expenseSearch.trim().toLowerCase();
    return filteredPengeluaran.filter((p) => {
      if (expenseCategoryFilter !== 'ALL') {
        const cat = getExpenseCategory(p).toUpperCase();
        if (cat !== expenseCategoryFilter) return false;
      }
      if (!q) return true;
      return (
        (p.keterangan || '').toLowerCase().includes(q) ||
        getExpenseCategory(p).toLowerCase().includes(q) ||
        getExpenseActor(p).toLowerCase().includes(q) ||
        getExpensePaymentMethod(p).toLowerCase().includes(q)
      );
    });
  }, [filteredPengeluaran, expenseCategoryFilter, expenseSearch]);

  const expenseMethodSummary = useMemo(() => {
    let cashTotal = 0;
    let cashCount = 0;
    let qrisTotal = 0;
    let qrisCount = 0;
    for (const p of categoryFilteredPengeluaran) {
      const amt = getExpenseAmount(p);
      if (getExpensePaymentMethod(p) === 'QRIS') {
        qrisTotal += amt;
        qrisCount += 1;
      } else {
        cashTotal += amt;
        cashCount += 1;
      }
    }
    return {
      totalAll: cashTotal + qrisTotal,
      countAll: categoryFilteredPengeluaran.length,
      cashTotal,
      cashCount,
      qrisTotal,
      qrisCount,
    };
  }, [categoryFilteredPengeluaran]);

  const displayedPengeluaran = useMemo(() => {
    if (expenseMethodFilter === 'ALL') return categoryFilteredPengeluaran;
    return categoryFilteredPengeluaran.filter(
      (p) => getExpensePaymentMethod(p) === expenseMethodFilter
    );
  }, [categoryFilteredPengeluaran, expenseMethodFilter]);

  const displayedPengeluaranTotal = useMemo(
    () => displayedPengeluaran.reduce((acc, p) => acc + getExpenseAmount(p), 0),
    [displayedPengeluaran]
  );

  const shiftByIdMap = useMemo(() => {
    const map = new Map<string, ShiftKasir>();
    for (const s of shiftKasir) {
      if (s.id) map.set(s.id, s);
      if (s.cloud_id) map.set(s.cloud_id, s);
    }
    return map;
  }, [shiftKasir]);

  const filteredShifts = useMemo(() => {
    const q = globalSearch.trim().toLowerCase();
    if (!q) return rangeShifts;
    return rangeShifts.filter(
      (s) =>
        getShiftCashierName(s, karyawan).toLowerCase().includes(q) ||
        getShiftDeviceName(s).toLowerCase().includes(q) ||
        (s.catatan || '').toLowerCase().includes(q)
    );
  }, [rangeShifts, globalSearch, karyawan]);

  // Live Active Shift & Open Bill Monitoring
  const supersededShiftIds = useMemo(() => {
    const ids = new Set<string>();
    const meta = shiftKasir.map((s) => ({
      shift: s,
      openMs: getSortableTimeMs(getShiftOpenTime(s)),
      cashier: getShiftCashierName(s, karyawan).trim().toLowerCase(),
      device: getShiftDeviceName(s).trim().toLowerCase(),
    }));

    for (const item of meta) {
      if (!isShiftActive(item.shift) || !item.openMs) continue;
      const isSuperseded = meta.some((other) => {
        if (other.shift.id === item.shift.id || other.openMs <= item.openMs) return false;
        const sameDevice = Boolean(item.device) && other.device === item.device;
        const sameCashierSameOrUnknownDevice =
          item.cashier !== '' &&
          item.cashier !== 'kasir' &&
          other.cashier === item.cashier &&
          (!item.device || !other.device || item.device === other.device);
        return sameDevice || sameCashierSameOrUnknownDevice;
      });
      if (isSuperseded) {
        ids.add(item.shift.id);
      }
    }
    return ids;
  }, [shiftKasir, karyawan]);

  const activeShifts = useMemo(() => {
    return shiftKasir
      .filter(
        (s) =>
          isShiftActive(s) &&
          !isShiftCashierDisabled(s, karyawan) &&
          !supersededShiftIds.has(s.id)
      )
      .sort(
        (a, b) =>
          getSortableTimeMs(getShiftOpenTime(b)) - getSortableTimeMs(getShiftOpenTime(a))
      );
  }, [shiftKasir, karyawan, supersededShiftIds]);

  const coWorkingCashiers = useMemo(() => {
    if (activeShifts.length === 0) return [];
    const openTimes = activeShifts
      .map((s) => getSortableTimeMs(getShiftOpenTime(s)))
      .filter((ms) => ms > 0);
    if (openTimes.length === 0) return [];
    const earliestOpenMs = Math.max(
      Math.min(...openTimes),
      Date.now() - 24 * 60 * 60 * 1000
    );
    const activeShiftNames = new Set(
      activeShifts.map((s) => getShiftCashierName(s, karyawan).trim().toLowerCase())
    );
    const disabledEmployeeNames = new Set<string>();
    const activeEmployeeNames = new Set<string>();
    for (const k of karyawan) {
      const kName = k.nama.trim().toLowerCase();
      if (!kName) continue;
      if ((k.aktif ?? k.is_active ?? true) === false) {
        disabledEmployeeNames.add(kName);
      } else {
        activeEmployeeNames.add(kName);
      }
    }

    const closedShiftIds = new Set<string>();
    const closedShiftsByCashier = new Map<string, Array<{ openMs: number; closeMs: number }>>();
    for (const s of shiftKasir) {
      if (isShiftActive(s)) continue;
      if (s.id) closedShiftIds.add(s.id);
      if (s.cloud_id) closedShiftIds.add(s.cloud_id);
      const nameKey = getShiftCashierName(s, karyawan).trim().toLowerCase();
      if (!nameKey) continue;
      const openMs = getSortableTimeMs(getShiftOpenTime(s));
      const closeMs = getSortableTimeMs(getShiftCloseTime(s) ?? s.updated_at);
      const list = closedShiftsByCashier.get(nameKey) ?? [];
      list.push({ openMs, closeMs });
      closedShiftsByCashier.set(nameKey, list);
    }

    const map = new Map<
      string,
      { nama: string; count: number; omzet: number; lastAt: number }
    >();
    for (const t of transaksi) {
      if (t.is_void) continue;
      const txShiftId = (t as Transaksi & { shift_id?: string | null }).shift_id;
      if (txShiftId && closedShiftIds.has(txShiftId)) continue;
      const txMs = normalizeTimestamp(t.tanggal ?? t.waktu);
      if (!txMs || txMs < earliestOpenMs) continue;
      const cashier = (t.nama_kasir || '').trim();
      if (!cashier) continue;
      const lowered = cashier.toLowerCase();
      if (lowered === 'owner (backoffice)' || activeShiftNames.has(lowered)) continue;
      if (disabledEmployeeNames.has(lowered) && !activeEmployeeNames.has(lowered)) continue;

      const closedWindows = closedShiftsByCashier.get(lowered);
      if (
        closedWindows?.some(
          (w) =>
            (w.closeMs > 0 && txMs <= w.closeMs + 60_000) ||
            ((w.openMs === 0 || txMs >= w.openMs - 60_000) &&
              (w.closeMs === 0 || txMs <= w.closeMs + 60_000))
        )
      ) {
        continue;
      }

      const existing = map.get(lowered) ?? { nama: cashier, count: 0, omzet: 0, lastAt: 0 };
      existing.count += 1;
      existing.omzet += Number(t.total_bayar ?? t.total ?? 0);
      if (txMs > existing.lastAt) existing.lastAt = txMs;
      map.set(lowered, existing);
    }

    return Array.from(map.values()).sort((a, b) => b.lastAt - a.lastAt);
  }, [activeShifts, shiftKasir, transaksi, karyawan]);

  const totalActiveCashierCount = activeShifts.length + coWorkingCashiers.length;

  const recentOfflineShiftsToday = useMemo(() => {
    const now = new Date();
    const startOfTodayMs = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const activeNames = new Set([
      ...activeShifts.map((s) => getShiftCashierName(s, karyawan).trim().toLowerCase()),
      ...coWorkingCashiers.map((cw) => cw.nama.trim().toLowerCase()),
    ]);

    const seenOfflineCashiers = new Set<string>();
    const closedToday = shiftKasir
      .filter((s) => {
        if (isShiftActive(s)) return false;
        const closeMs = getSortableTimeMs(getShiftCloseTime(s) ?? s.updated_at);
        const openMs = getSortableTimeMs(getShiftOpenTime(s));
        return closeMs >= startOfTodayMs || openMs >= startOfTodayMs;
      })
      .sort((a, b) => {
        const aTime = getSortableTimeMs(getShiftCloseTime(a) ?? getShiftOpenTime(a));
        const bTime = getSortableTimeMs(getShiftCloseTime(b) ?? getShiftOpenTime(b));
        return bTime - aTime;
      });

    const result: ShiftKasir[] = [];
    for (const s of closedToday) {
      const nameKey = getShiftCashierName(s, karyawan).trim().toLowerCase();
      if (activeNames.has(nameKey) || seenOfflineCashiers.has(nameKey)) continue;
      seenOfflineCashiers.add(nameKey);
      result.push(s);
    }
    return result;
  }, [shiftKasir, activeShifts, coWorkingCashiers, karyawan]);

  const activeHoldOrders = useMemo(() => {
    return holdOrders.filter((h) => {
      const st = (h.status || '').toLowerCase();
      return st !== 'completed' && st !== 'cancelled' && st !== 'selesai' && st !== 'batal';
    });
  }, [holdOrders]);

  const negativeStockItems = useMemo(() => {
    const bahanNeg = bahanBaku
      .filter((item) => Number(item.stok ?? 0) < 0)
      .map((item) => ({
        key: `bahan-${item.id}`,
        nama: item.nama,
        stok: Number(item.stok ?? 0),
      }));
    const menuNeg = menus
      .filter((m) => m.is_produk_jadi && Number(m.stok_langsung ?? 0) < 0)
      .map((m) => ({
        key: `menu-${m.id}`,
        nama: m.nama,
        stok: Number(m.stok_langsung ?? 0),
      }));
    return [...bahanNeg, ...menuNeg];
  }, [bahanBaku, menus]);

  const rangeSlug =
    range === 'custom' ? `${customStart || 'awal'}-sd-${customEnd || 'akhir'}` : range;

  const handleExportTransaksiCsv = () => {
    if (tableRows.length === 0) {
      onNotify('info', 'Tidak ada data transaksi untuk diekspor pada filter ini.');
      return;
    }

    const headers = [
      'No. Order',
      'Waktu',
      'Pelanggan',
      'Meja',
      'Kasir',
      'Metode Bayar',
      'Subtotal',
      'Diskon',
      'Keterangan Diskon',
      'Pajak',
      'Service',
      'Pembulatan Tunai',
      'Total Bayar',
      'Total HPP',
      'Laba Kotor',
      'Status Void',
    ];

    const rows = tableRows.map((t) => {
      const fin = computeTransaksiFinancials(t);
      const statusVoid = t.is_void
        ? `VOID${t.alasan_void ? ` (${t.alasan_void})` : ''}`
        : 'SELESAI';

      return [
        resolveOrderNumber(t),
        formatDateTime(t.tanggal),
        t.nama_pelanggan || '-',
        t.nomor_meja || t.meja || '-',
        t.nama_kasir || '-',
        t.metode_bayar || '-',
        fin.subtotal,
        fin.diskon,
        fin.keteranganDiskon || '-',
        fin.pajak,
        fin.service,
        fin.pembulatanRupiah,
        fin.totalBayar,
        fin.totalHpp,
        fin.labaKotor,
        statusVoid,
      ];
    });

    const stamp = new Date().toISOString().slice(0, 10);
    downloadCsv(`laporan-transaksi-qilo-${rangeSlug}-${stamp}.csv`, headers, rows);
    onNotify('success', `Berhasil mengekspor ${tableRows.length} transaksi ke CSV.`);
  };

  const handleExportProdukCsv = () => {
    if (productRows.length === 0) {
      onNotify('info', 'Tidak ada data penjualan produk untuk diekspor pada filter ini.');
      return;
    }
    const headers = [
      'Peringkat',
      'Nama Menu',
      'Kategori',
      'Qty Terjual',
      'Total Omzet (Rp)',
      'Total HPP (Rp)',
      'Estimasi Profit (Rp)',
    ];
    const rows = productRows.map((p, idx) => [
      idx + 1,
      p.nama,
      p.kategori,
      p.qty,
      Math.round(p.omzet),
      Math.round(p.hpp),
      Math.round(p.profit),
    ]);
    const stamp = new Date().toISOString().slice(0, 10);
    downloadCsv(`laporan-produk-qilo-${rangeSlug}-${stamp}.csv`, headers, rows);
    onNotify('success', `Berhasil mengekspor ${productRows.length} menu ke CSV.`);
  };

  const handleExportPengeluaranCsv = () => {
    const exportRows = subTab === 'pengeluaran' ? displayedPengeluaran : filteredPengeluaran;
    if (exportRows.length === 0) {
      onNotify('info', 'Tidak ada pengeluaran kas untuk diekspor pada filter ini.');
      return;
    }
    const headers = [
      'Waktu',
      'Kategori',
      'Metode Pembayaran',
      'Keterangan',
      'Jumlah (Rp)',
      'Kasir / Oleh',
    ];
    const rows = exportRows.map((p) => [
      formatDateTime(getExpenseTime(p)),
      getExpenseCategory(p),
      getExpensePaymentMethod(p),
      p.keterangan || '-',
      getExpenseAmount(p),
      getExpenseActor(p),
    ]);
    const stamp = new Date().toISOString().slice(0, 10);
    downloadCsv(`pengeluaran-kas-qilo-${rangeSlug}-${stamp}.csv`, headers, rows);
    onNotify('success', `Berhasil mengekspor ${exportRows.length} histori pengeluaran kas ke CSV.`);
  };

  const handleExportShiftCsv = () => {
    if (filteredShifts.length === 0) {
      onNotify('info', 'Tidak ada data shift kasir untuk diekspor pada rentang ini.');
      return;
    }
    const headers = [
      'Tanggal',
      'Kasir',
      'Perangkat',
      'Status',
      'Waktu Buka',
      'Waktu Tutup',
      'Modal Awal (Rp)',
      'Penjualan Tunai (Rp)',
      'Kas Akhir Sistem (Rp)',
      'Kas Akhir Aktual (Rp)',
      'Selisih Kas (Rp)',
      'Catatan',
    ];
    const rows = filteredShifts.map((s) => {
      const cash = computeShiftCashSummary(s, pengeluaranKas, karyawan);
      const openTime = getShiftOpenTime(s);
      const closeTime = getShiftCloseTime(s);
      return [
        formatDateOnly(openTime),
        getShiftCashierName(s, karyawan),
        getShiftDeviceName(s) || '-',
        cash.active ? 'AKTIF' : 'SELESAI',
        formatTimeOnly(openTime),
        closeTime ? formatTimeOnly(closeTime) : '-',
        cash.modalAwal,
        cash.penjualanTunai,
        cash.kasAkhirSistem,
        cash.kasAkhirAktual !== null ? cash.kasAkhirAktual : '-',
        cash.selisihKas !== null ? cash.selisihKas : '-',
        s.catatan || '-',
      ];
    });
    const stamp = new Date().toISOString().slice(0, 10);
    downloadCsv(`shift-kasir-qilo-${rangeSlug}-${stamp}.csv`, headers, rows);
    onNotify('success', `Berhasil mengekspor ${filteredShifts.length} riwayat shift ke CSV.`);
  };

  const handleExportWasteCsv = () => {
    if (rangeWaste.length === 0) {
      onNotify('info', 'Tidak ada data waste log untuk diekspor pada rentang ini.');
      return;
    }
    const headers = ['Waktu', 'Item', 'Jumlah', 'Satuan', 'Estimasi Kerugian (Rp)', 'Keterangan'];
    const rows = rangeWaste.map((w) => [
      formatDateTime(getWasteTime(w)),
      w.nama_item || '-',
      getWasteQty(w),
      w.satuan || '-',
      getWasteLoss(w),
      getWasteNote(w),
    ]);
    const stamp = new Date().toISOString().slice(0, 10);
    downloadCsv(`waste-log-qilo-${rangeSlug}-${stamp}.csv`, headers, rows);
    onNotify('success', `Berhasil mengekspor ${rangeWaste.length} catatan waste ke CSV.`);
  };

  const handleHeaderExportCsv = () => {
    if (subTab === 'produk') {
      handleExportProdukCsv();
      return;
    }
    if (subTab === 'pengeluaran') {
      handleExportPengeluaranCsv();
      return;
    }
    if (subTab === 'operasional') {
      if (filteredShifts.length > 0) {
        handleExportShiftCsv();
      } else {
        handleExportWasteCsv();
      }
      return;
    }
    handleExportTransaksiCsv();
  };

  const handleExportPdf = () => {
    setExportingPdf(true);
    try {
      const periodProducts = aggregateProductSales(rangeTransaksi, menus);
      const filename = generateFinancialPdfReport({
        storeName,
        storeAddress,
        storePhone,
        periodLabel: periodBounds.pdfLabel,
        periodFileSlug: periodBounds.pdfSlug,
        monthlyYear: periodBounds.monthlyYear,
        monthlyMonth: periodBounds.monthlyMonth,
        transaksi: rangeTransaksi,
        pengeluaranKas: rangePengeluaran,
        allTransaksi: transaksi,
        allPengeluaranKas: pengeluaranKas,
        productRows: periodProducts,
      });
      onNotify('success', `Laporan PDF "${filename}" berhasil dibuat.`);
    } catch (err: unknown) {
      onNotify('error', getErrorMessage(err, 'Gagal mengekspor laporan ke PDF.'));
    } finally {
      setExportingPdf(false);
    }
  };

  const handlePrintReport = () => {
    if (typeof window !== 'undefined' && typeof window.print === 'function') {
      window.print();
    }
  };

  const openWasteModal = () => {
    setWasteSourceType(bahanBaku.length > 0 ? 'bahan' : 'manual');
    setWasteSourceId('');
    setWasteNamaItem('');
    setWasteSatuan('');
    setWasteJumlah('');
    setWasteKerugian('');
    setWasteKeterangan('');
    setWasteDeductStock(true);
    setWasteOpen(true);
  };

  const handleSaveWaste = async (e: FormEvent) => {
    e.preventDefault();
    if (!userId) return;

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

      if (onRefresh) await onRefresh();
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

      if (onRefresh) await onRefresh();
      onNotify('success', `Catatan waste "${deleteWasteTarget.nama_item || 'Waste'}" berhasil dihapus.`);
      setDeleteWasteTarget(null);
    } catch (err: unknown) {
      onNotify('error', getErrorMessage(err, 'Gagal menghapus catatan waste.'));
    } finally {
      setDeletingWaste(false);
    }
  };

  const openAddExpenseModal = () => {
    setEditingExpense(null);
    setExpenseKategori('');
    setExpenseMetodeBayar('Cash');
    setExpenseKeterangan('');
    setExpenseJumlah('');
    setExpenseOpen(true);
  };

  const openEditExpenseModal = (exp: PengeluaranKas) => {
    setEditingExpense(exp);
    setExpenseKategori(getExpenseCategory(exp).toUpperCase() || 'OPERASIONAL');
    setExpenseMetodeBayar(getExpensePaymentMethod(exp));
    setExpenseKeterangan(exp.keterangan || '');
    setExpenseJumlah(String(getExpenseAmount(exp)));
    setExpenseOpen(true);
  };

  const handleSaveExpense = async (e: FormEvent) => {
    e.preventDefault();
    if (!userId) return;

    const jumlah = Math.max(0, Math.round(Number(expenseJumlah) || 0));
    const ket = expenseKeterangan.trim();

    if (!expenseKategori.trim()) {
      onNotify('error', 'Pilih kategori pengeluaran terlebih dahulu.');
      return;
    }
    if (!ket) {
      onNotify('error', 'Keterangan pengeluaran tidak boleh kosong.');
      return;
    }
    if (jumlah <= 0) {
      onNotify('error', 'Nominal pengeluaran harus lebih dari 0.');
      return;
    }

    setSavingExpense(true);
    try {
      if (editingExpense) {
        await updateRecordExact(
          'pengeluaran_kas',
          {
            id: editingExpense.id,
            cloud_id: editingExpense.cloud_id ?? null,
            local_id: editingExpense.local_id ?? null,
          },
          userId,
          {
            kategori_pengeluaran: expenseKategori.trim() || 'OPERASIONAL',
            metode_bayar: expenseMetodeBayar,
            keterangan: ket,
            jumlah,
            updated_at: new Date().toISOString(),
          },
          {
            aliasOverrides: {
              kategori_pengeluaran: 'kategori_kas',
              metode_bayar: 'metode_pembayaran',
              metode_pembayaran: 'sumber_dana',
              sumber_dana: 'metode',
              jumlah: 'nominal',
            },
          }
        );

        if (onRefresh) await onRefresh();
        onNotify(
          'success',
          `Pengeluaran kas "${ket}" (${expenseMetodeBayar} · ${formatRupiah(jumlah)}) berhasil diperbarui.`
        );
      } else {
        await catatPengeluaranKas({
          userId,
          kategori: expenseKategori,
          keterangan: ket,
          jumlah,
          metodeBayar: expenseMetodeBayar,
          oleh: 'Owner (Backoffice)',
          waktu: Date.now(),
          cloudId: generateCloudId(),
          shiftId: activeShifts[0]?.id ?? null,
        });

        if (onRefresh) await onRefresh();
        onNotify(
          'success',
          `Pengeluaran kas "${ket}" (${expenseMetodeBayar} · ${formatRupiah(jumlah)}) berhasil dicatat.`
        );
      }
      setEditingExpense(null);
      setExpenseKeterangan('');
      setExpenseJumlah('');
      setExpenseMetodeBayar('Cash');
      setExpenseOpen(false);
    } catch (err: unknown) {
      onNotify('error', getErrorMessage(err, 'Gagal menyimpan pengeluaran kas.'));
    } finally {
      setSavingExpense(false);
    }
  };

  const handleConfirmDeleteExpense = async () => {
    if (!deleteExpenseTarget || !userId) return;
    setDeletingExpense(true);
    try {
      await deleteRecord('pengeluaran_kas', deleteExpenseTarget, userId);

      if (onRefresh) await onRefresh();
      onNotify('success', `Pengeluaran "${deleteExpenseTarget.keterangan}" berhasil dihapus.`);
      setDeleteExpenseTarget(null);
    } catch (err: unknown) {
      onNotify('error', getErrorMessage(err, 'Gagal menghapus pengeluaran kas.'));
    } finally {
      setDeletingExpense(false);
    }
  };

  const handleConfirmDeleteHold = async () => {
    if (!deleteHoldTarget || !userId) return;
    setDeletingHold(true);
    try {
      await deleteRecord('hold_orders', deleteHoldTarget, userId);

      if (onRefresh) await onRefresh();
      onNotify(
        'success',
        `Pesanan aktif "${deleteHoldTarget.nama_pelanggan || deleteHoldTarget.nomor_meja || deleteHoldTarget.meja || 'Hold Order'}" berhasil dibatalkan.`
      );
      if (selectedHoldOrder?.id === deleteHoldTarget.id) {
        setSelectedHoldOrder(null);
      }
      setDeleteHoldTarget(null);
    } catch (err: unknown) {
      onNotify('error', getErrorMessage(err, 'Gagal menghapus pesanan aktif.'));
    } finally {
      setDeletingHold(false);
    }
  };

  const handleConfirmCloseShift = async () => {
    if (!closeShiftTarget || !userId) return;
    setClosingShift(true);
    try {
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const summary = computeShiftCashSummary(closeShiftTarget, pengeluaranKas, karyawan);
      const rawOpen = getShiftOpenTime(closeShiftTarget);
      const prefersNumericTime =
        typeof rawOpen === 'number' ||
        (typeof rawOpen === 'string' && /^\d{10,16}$/.test(rawOpen.trim()));

      const basePayload = {
        status: 'CLOSED',
        status_shift: 'CLOSED',
        is_closed: true,
        closed: true,
        is_open: false,
        aktif: false,
        is_active: false,
        kas_akhir_sistem: summary.kasAkhirSistem,
        kas_akhir_aktual: summary.kasAkhirAktual ?? summary.kasAkhirSistem,
        selisih_kas: summary.selisihKas ?? 0,
        updated_at: nowIso,
      };

      try {
        await updateRecordExact('shift_kasir', closeShiftTarget, userId, {
          ...basePayload,
          waktu_tutup: prefersNumericTime ? nowMs : nowIso,
        });
      } catch (innerErr: unknown) {
        const msg = getErrorMessage(innerErr, '').toLowerCase();
        if (msg.includes('invalid input syntax') || msg.includes('22p02')) {
          await updateRecordExact('shift_kasir', closeShiftTarget, userId, {
            ...basePayload,
            waktu_tutup: prefersNumericTime ? nowIso : nowMs,
          });
        } else {
          throw innerErr;
        }
      }

      if (onRefresh) await onRefresh();
      onNotify(
        'success',
        `Shift kasir "${getShiftCashierName(closeShiftTarget, karyawan)}" berhasil ditutup dan ditandai selesai.`
      );
      setCloseShiftTarget(null);
      setSelectedShift(null);
    } catch (err: unknown) {
      onNotify('error', getErrorMessage(err, 'Gagal menutup shift kasir.'));
    } finally {
      setClosingShift(false);
    }
  };

  const activeHoldOrder = useMemo(() => {
    if (!selectedHoldOrder) return null;
    return holdOrders.find((h) => h.id === selectedHoldOrder.id) ?? selectedHoldOrder;
  }, [selectedHoldOrder, holdOrders]);

  const parsedHoldOrder = useMemo(() => {
    if (!activeHoldOrder) return null;
    return parseTransaksiItems(activeHoldOrder.items_json);
  }, [activeHoldOrder]);

  const activeShiftDetail = useMemo(() => {
    if (!selectedShift) return null;
    return shiftKasir.find((s) => s.id === selectedShift.id) ?? selectedShift;
  }, [selectedShift, shiftKasir]);

  const activeShiftCashSummary = useMemo(() => {
    if (!activeShiftDetail) return null;
    return computeShiftCashSummary(activeShiftDetail, pengeluaranKas, karyawan);
  }, [activeShiftDetail, pengeluaranKas, karyawan]);

  const activeReceipt = useMemo(() => {
    if (!selectedReceipt) return null;
    return transaksi.find((t) => t.id === selectedReceipt.id) ?? selectedReceipt;
  }, [selectedReceipt, transaksi]);

  const handleVoidTransaction = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeReceipt || !userId || activeReceipt.is_void) return;

    const reason = voidReason.trim();
    if (!reason) {
      onNotify('error', 'Alasan pembatalan (void) wajib diisi.');
      return;
    }

    setVoiding(true);
    try {
      const nowIso = new Date().toISOString();
      await adaptiveMutate(
        'update',
        'transaksi',
        {
          cloud_id: activeReceipt.cloud_id ?? activeReceipt.id,
          local_id: activeReceipt.local_id ?? generateLocalId(),
          is_void: true,
          alasan_void: reason,
          updated_at: nowIso,
        },
        { eq: { id: activeReceipt.id, user_id: userId } }
      );

      const { items } = parseTransaksiItems(activeReceipt.items_json);
      const strukLabel = resolveOrderNumber(activeReceipt);
      let restoredCount = 0;

      const bahanStockMap = new Map<string, number>();
      bahanBaku.forEach((b) => bahanStockMap.set(b.id, Number(b.stok ?? 0)));
      const menuStockMap = new Map<string, number>();
      menus.forEach((m) => menuStockMap.set(m.id, Number(m.stok_langsung ?? 0)));

      for (const item of items) {
        const matchedMenu = menus.find(
          (m) =>
            (item.menu_id && m.id === item.menu_id) ||
            (item.menu_local_id && m.local_id === item.menu_local_id) ||
            m.nama.trim().toLowerCase() === item.nama.trim().toLowerCase()
        );

        const isDirectProduct =
          item.pakai_resep === false ||
          matchedMenu?.pakai_resep === false ||
          (matchedMenu?.is_produk_jadi === true && matchedMenu?.pakai_resep !== true);

        if (isDirectProduct && matchedMenu) {
          const prevStock = menuStockMap.get(matchedMenu.id) ?? Number(matchedMenu.stok_langsung ?? 0);
          const nextStock = prevStock + item.qty;
          menuStockMap.set(matchedMenu.id, nextStock);

          await sesuaikanStokMenu({
            userId,
            menuId: matchedMenu.id,
            delta: item.qty,
            cloudId: generateCloudId(),
            keterangan: `Void transaksi ${strukLabel}: ${reason}`,
            jenisAktivitas: 'PENYESUAIAN',
            skipLog: true,
          });

          await insertLogStok({
            userId,
            menuId: matchedMenu.id,
            menuLocalId: matchedMenu.local_id ?? null,
            namaItem: matchedMenu.nama,
            satuan: 'pcs',
            jenisAktivitas: 'PENYESUAIAN',
            jumlahPerubahan: item.qty,
            stokSebelum: prevStock,
            stokSesudah: nextStock,
            oleh: 'Owner (Backoffice)',
            keterangan: `Pengembalian stok void ${strukLabel}: ${reason}`,
          });
          restoredCount += 1;
        } else {
          const matchingRecipes = resepMenu.filter(
            (r) =>
              (matchedMenu && r.menu_id && r.menu_id === matchedMenu.id) ||
              (matchedMenu?.local_id && r.menu_local_id === matchedMenu.local_id) ||
              (item.menu_local_id && r.menu_local_id === item.menu_local_id)
          );

          for (const recipe of matchingRecipes) {
            const takaran = Number(recipe.jumlah ?? recipe.jumlah_pakai ?? recipe.takaran ?? 0);
            if (takaran <= 0) continue;

            const bahan = bahanBaku.find(
              (b) =>
                (recipe.bahan_id && b.id === recipe.bahan_id) ||
                (recipe.bahan_baku_id && b.id === recipe.bahan_baku_id) ||
                (recipe.bahan_local_id && b.local_id === recipe.bahan_local_id) ||
                (recipe.bahan_baku_local_id && b.local_id === recipe.bahan_baku_local_id)
            );
            if (!bahan) continue;

            const restoreQty = takaran * item.qty;
            const prevStock = bahanStockMap.get(bahan.id) ?? Number(bahan.stok ?? 0);
            const nextStock = prevStock + restoreQty;
            bahanStockMap.set(bahan.id, nextStock);

            await sesuaikanStokBahan({
              userId,
              bahanId: bahan.id,
              delta: restoreQty,
              cloudId: generateCloudId(),
              keterangan: `Void transaksi ${strukLabel}: ${reason}`,
              jenisAktivitas: 'PENYESUAIAN',
              skipLog: true,
            });

            await insertLogStok({
              userId,
              bahanId: bahan.id,
              bahanLocalId: bahan.local_id ?? null,
              menuId: matchedMenu?.id ?? null,
              menuLocalId: matchedMenu?.local_id ?? null,
              namaItem: bahan.nama,
              satuan: bahan.satuan,
              jenisAktivitas: 'PENYESUAIAN',
              jumlahPerubahan: restoreQty,
              stokSebelum: prevStock,
              stokSesudah: nextStock,
              oleh: 'Owner (Backoffice)',
              keterangan: `Pengembalian resep void ${strukLabel} (${item.nama}): ${reason}`,
            });
            restoredCount += 1;
          }
        }

        if (item.add_ons && item.add_ons.length > 0) {
          for (const ao of item.add_ons) {
            const matchedAo = addOns.find(
              (a) =>
                (ao.add_on_id && a.id === ao.add_on_id) ||
                (ao.id && a.id === ao.id) ||
                (ao.add_on_local_id && a.local_id === ao.add_on_local_id) ||
                a.nama.trim().toLowerCase() === ao.nama.trim().toLowerCase()
            );
            const aoRecipes = resepAddOn.filter(
              (ra) =>
                (matchedAo && ra.add_on_id && ra.add_on_id === matchedAo.id) ||
                (matchedAo?.local_id && ra.add_on_local_id === matchedAo.local_id) ||
                (ao.add_on_local_id && ra.add_on_local_id === ao.add_on_local_id)
            );
            for (const ra of aoRecipes) {
              const takaran = Number(ra.jumlah ?? ra.jumlah_pakai ?? ra.takaran ?? 0);
              if (takaran <= 0) continue;
              const bahan = bahanBaku.find(
                (b) =>
                  (ra.bahan_id && b.id === ra.bahan_id) ||
                  (ra.bahan_baku_id && b.id === ra.bahan_baku_id) ||
                  (ra.bahan_local_id && b.local_id === ra.bahan_local_id) ||
                  (ra.bahan_baku_local_id && b.local_id === ra.bahan_baku_local_id)
              );
              if (!bahan) continue;
              const restoreQty = takaran * (ao.qty ?? 1) * item.qty;
              const prevStock = bahanStockMap.get(bahan.id) ?? Number(bahan.stok ?? 0);
              const nextStock = prevStock + restoreQty;
              bahanStockMap.set(bahan.id, nextStock);

              await sesuaikanStokBahan({
                userId,
                bahanId: bahan.id,
                delta: restoreQty,
                cloudId: generateCloudId(),
                keterangan: `Void add-on ${ao.nama} (${strukLabel})`,
                jenisAktivitas: 'PENYESUAIAN',
                skipLog: true,
              });

              await insertLogStok({
                userId,
                bahanId: bahan.id,
                bahanLocalId: bahan.local_id ?? null,
                namaItem: bahan.nama,
                satuan: bahan.satuan,
                jenisAktivitas: 'PENYESUAIAN',
                jumlahPerubahan: restoreQty,
                stokSebelum: prevStock,
                stokSesudah: nextStock,
                oleh: 'Owner (Backoffice)',
                keterangan: `Pengembalian add-on void ${strukLabel} (${ao.nama}): ${reason}`,
              });
              restoredCount += 1;
            }
          }
        }
      }

      if (onRefresh) await onRefresh();
      setSelectedReceipt((prev) =>
        prev ? { ...prev, is_void: true, alasan_void: reason, updated_at: nowIso } : null
      );
      setVoidMode(false);
      setVoidReason('');
      onNotify(
        'success',
        restoredCount > 0
          ? `Transaksi ${strukLabel} dibatalkan (Void) & ${restoredCount} komponen stok dikembalikan.`
          : `Transaksi ${strukLabel} berhasil dibatalkan (Void).`
      );
    } catch (err: unknown) {
      onNotify('error', getErrorMessage(err, 'Gagal membatalkan transaksi.'));
    } finally {
      setVoiding(false);
    }
  };

  const parsedReceipt = useMemo(() => {
    if (!activeReceipt) return null;
    return parseTransaksiItems(activeReceipt.items_json);
  }, [activeReceipt]);

  const activeReceiptFin = useMemo(() => {
    if (!activeReceipt) return null;
    return computeTransaksiFinancials(activeReceipt);
  }, [activeReceipt]);

  return (
    <div className="space-y-6">
      {/* Print-Only Report Header */}
      <div className="hidden print-only border-b border-slate-300 pb-3 mb-4">
        <h1 className="text-xl font-bold text-[#0F172A]">
          {storeName ? `${storeName} — ` : ''}Laporan Keuangan &amp; Operasional
        </h1>
        <p className="text-xs text-[#475569] mt-1">
          Periode: {periodBounds.label} · Metode Bayar:{' '}
          {paymentFilter === 'ALL' ? 'Semua' : paymentFilter} · Dicetak:{' '}
          {formatDateTime(Date.now())}
        </p>
      </div>

      {/* Page Header & Action Controls */}
      <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl sm:text-2xl font-bold text-[#0F172A] tracking-tight">
            Dashboard &amp; Laporan Keuangan
          </h1>
          <p className="text-xs sm:text-sm text-[#475569] mt-0.5">
            Ringkasan omzet, HPP, laba kotor, pengeluaran kas, performa menu, shift kasir, dan transaksi.
          </p>
        </div>

        <div className="flex flex-wrap items-start gap-1.5 self-start lg:self-auto shrink-0 no-print">
          {(onManualRefresh || onRefresh) && (
            <button
              type="button"
              onClick={() => (onManualRefresh ? onManualRefresh() : onRefresh?.())}
              disabled={syncing || loading}
              title="Refresh data"
              aria-label="Refresh data"
              className="w-8 h-8 inline-flex items-center justify-center text-[#0077AD] bg-white hover:bg-[#E8F7FE] border border-[#CBD9E6] rounded-lg transition-colors shrink-0 disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 text-[#00A2E8] ${syncing ? 'animate-spin' : ''}`} />
            </button>
          )}

          <button
            type="button"
            onClick={handleHeaderExportCsv}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[#0077AD] bg-white hover:bg-[#E8F7FE] border border-[#CBD9E6] rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5 text-[#00A2E8]" />
            Ekspor CSV
          </button>

          <button
            type="button"
            onClick={handleExportPdf}
            disabled={exportingPdf || loading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[#0F172A] bg-white hover:bg-[#F4F8FB] border border-[#CBD9E6] rounded-lg transition-colors whitespace-nowrap shrink-0 disabled:opacity-60"
          >
            {exportingPdf ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin text-[#00A2E8]" />
            ) : (
              <FileText className="w-3.5 h-3.5 text-[#00A2E8]" />
            )}
            Ekspor PDF
          </button>

          <div className="flex flex-col gap-1.5 items-stretch shrink-0">
            <button
              type="button"
              onClick={handlePrintReport}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-[#00A2E8] hover:bg-[#008AC7] rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <Printer className="w-3.5 h-3.5" />
              Cetak Laporan
            </button>

            {userId && (
              <button
                type="button"
                onClick={openAddExpenseModal}
                className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-red-600 hover:bg-red-700 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <PlusCircle className="w-3.5 h-3.5 text-white" />
                Catat Pengeluaran
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Global Period, Payment Method & Search Filter Bar */}
      <section className="bg-white border border-[#DCE7F0] rounded-2xl p-4 space-y-3 no-print">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#475569] mr-1">
            <Calendar className="w-3.5 h-3.5 text-[#00A2E8]" />
            Periode:
          </span>
          {TIME_RANGES.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setRange(item.id)}
              className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap ${
                range === item.id
                  ? 'bg-[#00A2E8] text-white'
                  : 'bg-[#F4F8FB] text-[#475569] hover:text-[#0F172A] border border-[#E6EEF5]'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        {range === 'custom' && (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <div className="flex items-center gap-1.5">
              <label htmlFor="filter-start-date" className="text-xs text-[#64748B] font-medium">
                Dari Tanggal
              </label>
              <input
                id="filter-start-date"
                type="date"
                value={customStart}
                max={customEnd || undefined}
                onChange={(e) => setCustomStart(e.target.value)}
                className="px-2.5 py-1.5 text-xs sm:text-sm bg-[#F4F8FB] border border-[#CBD9E6] rounded-lg text-[#0F172A] font-mono focus:outline-none focus:bg-white focus:border-[#00A2E8]"
              />
            </div>
            <span className="text-xs text-[#94A3B8]">–</span>
            <div className="flex items-center gap-1.5">
              <label htmlFor="filter-end-date" className="text-xs text-[#64748B] font-medium">
                Sampai Tanggal
              </label>
              <input
                id="filter-end-date"
                type="date"
                value={customEnd}
                min={customStart || undefined}
                onChange={(e) => setCustomEnd(e.target.value)}
                className="px-2.5 py-1.5 text-xs sm:text-sm bg-[#F4F8FB] border border-[#CBD9E6] rounded-lg text-[#0F172A] font-mono focus:outline-none focus:bg-white focus:border-[#00A2E8]"
              />
            </div>
          </div>
        )}

        <div className="pt-2 border-t border-[#E6EEF5] flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs font-semibold text-[#475569] mr-1">Metode Bayar:</span>
            {PAYMENT_FILTERS.map((pf) => (
              <button
                key={pf.id}
                type="button"
                onClick={() => setPaymentFilter(pf.id)}
                className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap ${
                  paymentFilter === pf.id
                    ? 'bg-[#0F172A] text-white'
                    : 'bg-[#F4F8FB] text-[#475569] hover:text-[#0F172A] border border-[#E6EEF5]'
                }`}
              >
                {pf.label}
              </button>
            ))}
          </div>

          <div className="relative w-full md:w-72">
            <Search className="w-4 h-4 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={globalSearch}
              onChange={(e) => setGlobalSearch(e.target.value)}
              placeholder="Cari no. order, kasir, menu, keterangan..."
              className="w-full pl-9 pr-8 py-1.5 text-xs sm:text-sm bg-[#F4F8FB] border border-[#CBD9E6] rounded-lg text-[#0F172A] placeholder:text-[#94A3B8] focus:outline-none focus:bg-white focus:border-[#00A2E8]"
            />
            {globalSearch && (
              <button
                type="button"
                onClick={() => setGlobalSearch('')}
                aria-label="Hapus pencarian"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#64748B] hover:text-[#0F172A]"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      </section>

      {/* Negative Stock Offline Warning Card */}
      {negativeStockItems.length > 0 && (
        <div
          role="alert"
          className="bg-red-50 border border-red-300 rounded-2xl p-4 sm:p-5 text-red-900 space-y-2 no-print"
        >
          <div className="flex items-center gap-2 text-sm font-bold text-red-800">
            <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
            <span>Peringatan Selisih Stok Offline</span>
          </div>
          <ul className="space-y-1.5 text-sm text-red-800">
            {negativeStockItems.map((item) => (
              <li key={item.key} className="leading-relaxed">
                Peringatan Selisih Offline: Stok <span className="font-semibold">{item.nama}</span> minus (
                <span className="font-mono font-bold">{formatNumber(item.stok)}</span>). Harap cek fisik barang atau sesuaikan stok.
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* 6 Financial KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        <div className="bg-white border border-[#DCE7F0] rounded-2xl p-5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-[#475569]">Total Omzet (Pendapatan Kotor)</span>
            <Wallet className="w-4 h-4 text-[#00A2E8]" />
          </div>
          {loading ? (
            <div className="h-8 w-36 bg-[#E4EDF5] rounded mt-3 animate-pulse" />
          ) : (
            <p className="mt-2.5 text-2xl font-bold text-[#0F172A] font-mono tabular-nums tracking-tight">
              {formatRupiah(metrics.omzet)}
            </p>
          )}
          <p className="mt-1.5 text-xs text-[#64748B]">
            {metrics.diskon > 0
              ? `Total Diskon Diberikan ${formatRupiah(metrics.diskon)} (${metrics.discountedCount} trx)`
              : 'Transaksi selesai'}
            {metrics.pajak + metrics.service > 0
              ? ` · Pajak & Service ${formatRupiah(metrics.pajak + metrics.service)}`
              : ''}
          </p>
        </div>

        <div className="bg-white border border-[#DCE7F0] rounded-2xl p-5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-[#475569]">Total HPP / Modal Bahan</span>
            <Layers className="w-4 h-4 text-[#64748B]" />
          </div>
          {loading ? (
            <div className="h-8 w-36 bg-[#E4EDF5] rounded mt-3 animate-pulse" />
          ) : (
            <p className="mt-2.5 text-2xl font-bold text-[#0F172A] font-mono tabular-nums tracking-tight">
              {formatRupiah(metrics.hpp)}
            </p>
          )}
          <p className="mt-1.5 text-xs text-[#64748B]">
            {metrics.omzet > 0
              ? `Rasio modal ${((metrics.hpp / metrics.omzet) * 100).toFixed(1)}% dari omzet`
              : 'Akumulasi modal bahan terjual'}
          </p>
        </div>

        <div className="bg-white border border-[#DCE7F0] rounded-2xl p-5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-[#475569]">Laba Kotor</span>
            <TrendingUp className="w-4 h-4 text-emerald-600" />
          </div>
          {loading ? (
            <div className="h-8 w-36 bg-[#E4EDF5] rounded mt-3 animate-pulse" />
          ) : (
            <p
              className={`mt-2.5 text-2xl font-bold font-mono tabular-nums tracking-tight ${
                metrics.labaKotor >= 0 ? 'text-emerald-700' : 'text-red-600'
              }`}
            >
              {formatRupiah(metrics.labaKotor)}
            </p>
          )}
          <p className="mt-1.5 text-xs text-[#64748B]">
            {metrics.subtotal - metrics.diskon > 0
              ? `Margin kotor ${((metrics.labaKotor / (metrics.subtotal - metrics.diskon)) * 100).toFixed(1)}%`
              : metrics.omzet > 0
                ? `Margin kotor ${((metrics.labaKotor / metrics.omzet) * 100).toFixed(1)}%`
                : '(Subtotal - Diskon) - Total HPP'}
          </p>
        </div>

        <div
          role="button"
          tabIndex={0}
          onClick={() => setSubTab('pengeluaran')}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              setSubTab('pengeluaran');
            }
          }}
          className="bg-white border border-[#DCE7F0] hover:border-[#00A2E8] rounded-2xl p-5 cursor-pointer transition-colors focus:outline-none focus:ring-2 focus:ring-[#00A2E8]/40"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-[#475569]">Total Pengeluaran Kas</span>
            <ReceiptText className="w-4 h-4 text-amber-600" />
          </div>
          {loading ? (
            <div className="h-8 w-36 bg-[#E4EDF5] rounded mt-3 animate-pulse" />
          ) : (
            <p className="mt-2.5 text-2xl font-bold text-[#0F172A] font-mono tabular-nums tracking-tight">
              {formatRupiah(metrics.totalPengeluaran)}
            </p>
          )}
          <div className="mt-1.5 flex items-center justify-between gap-2 text-xs text-[#64748B]">
            <span>
              {rangePengeluaran.length} catatan
              {metrics.totalPengeluaran > 0
                ? ` · Cash ${formatRupiah(metrics.totalPengeluaranCash)} · QRIS ${formatRupiah(
                    metrics.totalPengeluaranQris
                  )}`
                : metrics.totalWaste > 0
                  ? ` · Waste ${formatRupiah(metrics.totalWaste)}`
                  : ''}
            </span>
            <span className="font-semibold text-[#0077AD] whitespace-nowrap no-print">
              Lihat histori →
            </span>
          </div>
        </div>

        <div className="bg-white border border-[#DCE7F0] rounded-2xl p-5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-[#475569]">Laba Bersih</span>
            <Wallet className="w-4 h-4 text-[#0077AD]" />
          </div>
          {loading ? (
            <div className="h-8 w-36 bg-[#E4EDF5] rounded mt-3 animate-pulse" />
          ) : (
            <p
              className={`mt-2.5 text-2xl font-bold font-mono tabular-nums tracking-tight ${
                metrics.labaBersih >= 0 ? 'text-[#0077AD]' : 'text-red-600'
              }`}
            >
              {formatRupiah(metrics.labaBersih)}
            </p>
          )}
          <p className="mt-1.5 text-xs text-[#64748B]">
            {metrics.omzet > 0
              ? `Margin bersih ${((metrics.labaBersih / metrics.omzet) * 100).toFixed(1)}% (Laba Kotor - Pengeluaran)`
              : 'Laba Kotor - Pengeluaran Kas'}
          </p>
        </div>

        <div className="bg-white border border-[#DCE7F0] rounded-2xl p-5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-[#475569]">Total Transaksi &amp; Rata-rata Order</span>
            <ShoppingBag className="w-4 h-4 text-[#00A2E8]" />
          </div>
          {loading ? (
            <div className="h-8 w-36 bg-[#E4EDF5] rounded mt-3 animate-pulse" />
          ) : (
            <div className="mt-2.5 flex items-baseline justify-between gap-2 flex-wrap">
              <p className="text-2xl font-bold text-[#0F172A] font-mono tabular-nums tracking-tight">
                {formatNumber(metrics.activeCount)} <span className="text-sm font-sans font-semibold text-[#475569]">trx</span>
              </p>
              <span className="text-xs font-mono font-semibold text-[#0077AD]">
                AOV {formatRupiah(metrics.aov)}
              </span>
            </div>
          )}
          <p className="mt-1.5 text-xs text-[#64748B]">
            Rata-rata nilai per order: {formatRupiah(metrics.aov)}
            {metrics.voidCount > 0 ? ` · ${metrics.voidCount} void` : ''}
          </p>
        </div>
      </div>

      {/* Multi-Device Active Shifts & Detailed Hold Orders Monitoring */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 no-print">
        <div className="bg-white border border-[#DCE7F0] rounded-2xl p-5 flex flex-col">
          <div className="flex items-center justify-between gap-3 mb-3">
            <div className="flex items-center gap-2">
              <UserCheck className="w-4 h-4 text-[#00A2E8]" />
              <h2 className="text-sm font-semibold text-[#0F172A]">
                Shift Kasir Aktif ({totalActiveCashierCount})
              </h2>
            </div>
            {activeShifts.length > 0 && (
              <span className="text-xs font-mono font-semibold text-[#0077AD]">
                Modal:{' '}
                {formatRupiah(
                  activeShifts.reduce((acc, s) => acc + Number(s.modal_awal ?? 0), 0)
                )}
              </span>
            )}
          </div>

          {totalActiveCashierCount === 0 && recentOfflineShiftsToday.length === 0 ? (
            <div className="py-2 space-y-1.5">
              <div className="flex items-center gap-2">
                <span className="px-2 py-0.5 text-[10px] font-semibold bg-slate-100 text-slate-600 border border-slate-200 rounded">
                  OFFLINE
                </span>
                <p className="text-xs text-[#64748B]">
                  Semua kasir sedang offline saat ini.
                </p>
              </div>
              <p className="text-[11px] text-[#94A3B8]">
                {shiftKasir.length} riwayat shift tersinkron
              </p>
            </div>
          ) : (
            <div className="space-y-2.5 max-h-60 overflow-y-auto pr-1">
              {activeShifts.map((shift) => {
                const cashierName = getShiftCashierName(shift, karyawan);
                const deviceName = getShiftDeviceName(shift);
                const openTime = getShiftOpenTime(shift);
                const modalAwal = Number(shift.modal_awal ?? 0);
                const totalSales = Number(shift.total_penjualan ?? 0);
                return (
                  <div
                    key={shift.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => setSelectedShift(shift)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setSelectedShift(shift);
                      }
                    }}
                    className="p-3 rounded-xl bg-[#F4F8FB] border border-[#DCE7F0] hover:bg-white hover:border-[#00A2E8] transition-colors cursor-pointer space-y-1.5 text-left focus:outline-none focus:ring-2 focus:ring-[#00A2E8]/40"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-sm font-semibold text-[#0F172A] truncate">
                            {cashierName}
                          </span>
                          <span className="px-1.5 py-0.5 text-[10px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 rounded">
                            AKTIF
                          </span>
                        </div>
                        {deviceName && (
                          <span className="text-[11px] text-[#475569] block truncate">
                            {deviceName}
                          </span>
                        )}
                      </div>
                      <span className="text-[11px] font-medium text-[#0077AD] whitespace-nowrap shrink-0">
                        {formatElapsedDuration(openTime)}
                      </span>
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-[#E6EEF5] text-xs">
                      <span className="text-[11px] font-mono text-[#64748B] truncate">
                        Buka {formatDateTime(openTime)}
                      </span>
                      <div className="text-right font-mono tabular-nums shrink-0">
                        <span className="font-semibold text-[#0F172A]">
                          {formatRupiah(modalAwal)}
                        </span>
                        {totalSales > 0 && (
                          <span className="block text-[10px] text-[#0077AD]">
                            Omzet {formatRupiah(totalSales)}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}

              {coWorkingCashiers.map((cw) => (
                <div
                  key={`coworker-${cw.nama.toLowerCase()}`}
                  className="p-3 rounded-xl bg-[#F4F8FB] border border-[#DCE7F0] space-y-1.5 text-left"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-sm font-semibold text-[#0F172A] truncate">
                          {cw.nama}
                        </span>
                        <span className="px-1.5 py-0.5 text-[10px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 rounded">
                          AKTIF
                        </span>
                      </div>
                      <span className="text-[11px] text-[#64748B] block truncate">
                        Bertugas pada shift berjalan
                      </span>
                    </div>
                    <span className="text-[11px] font-medium text-[#0077AD] whitespace-nowrap shrink-0">
                      {cw.count} trx
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-[#E6EEF5] text-xs">
                    <span className="text-[11px] font-mono text-[#64748B] truncate">
                      Terakhir {formatDateTime(cw.lastAt)}
                    </span>
                    <span className="font-mono font-semibold text-[#0077AD] shrink-0">
                      {formatRupiah(cw.omzet)}
                    </span>
                  </div>
                </div>
              ))}

              {recentOfflineShiftsToday.map((shift) => {
                const cashierName = getShiftCashierName(shift, karyawan);
                const deviceName = getShiftDeviceName(shift);
                const closeTime = getShiftCloseTime(shift) ?? getShiftOpenTime(shift);
                const totalSales = Number(shift.total_penjualan ?? 0);
                return (
                  <div
                    key={shift.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => setSelectedShift(shift)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setSelectedShift(shift);
                      }
                    }}
                    className="p-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] hover:bg-white hover:border-[#94A3B8] transition-colors cursor-pointer space-y-1.5 text-left focus:outline-none focus:ring-2 focus:ring-[#00A2E8]/40"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-sm font-semibold text-[#334155] truncate">
                            {cashierName}
                          </span>
                          <span className="px-1.5 py-0.5 text-[10px] font-semibold bg-slate-100 text-slate-600 border border-slate-200 rounded">
                            OFFLINE
                          </span>
                        </div>
                        {deviceName && (
                          <span className="text-[11px] text-[#64748B] block truncate">
                            {deviceName}
                          </span>
                        )}
                      </div>
                      <span className="text-[11px] font-mono font-semibold text-[#475569] shrink-0">
                        {formatRupiah(totalSales)}
                      </span>
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-[#E2E8F0] text-[11px] font-mono text-[#64748B]">
                      <span className="truncate">Tutup {formatDateTime(closeTime)}</span>
                      <span className="shrink-0">
                        Modal {formatRupiah(shift.modal_awal ?? 0)}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Hold Orders Open Bill Widget */}
        <div className="lg:col-span-2 bg-white border border-[#DCE7F0] rounded-2xl p-5">
          <div className="flex items-center justify-between gap-3 mb-3">
            <div className="flex items-center gap-2">
              <Clock className="w-4 h-4 text-amber-600" />
              <h2 className="text-sm font-semibold text-[#0F172A]">
                Pesanan Aktif / Open Bill ({activeHoldOrders.length})
              </h2>
            </div>
            {activeHoldOrders.length > 0 && (
              <span className="text-xs font-mono font-semibold text-[#0077AD]">
                Total:{' '}
                {formatRupiah(
                  activeHoldOrders.reduce(
                    (acc, h) => acc + Number(h.total_estimasi ?? h.total ?? 0),
                    0
                  )
                )}
              </span>
            )}
          </div>

          {activeHoldOrders.length === 0 ? (
            <p className="text-xs text-[#64748B] py-2">
              Tidak ada pesanan menggantung (hold orders) di perangkat kasir saat ini.
            </p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 max-h-60 overflow-y-auto pr-1">
              {activeHoldOrders.map((hold) => {
                const { items: holdItems } = parseTransaksiItems(hold.items_json);
                const estTotal = Number(hold.total_estimasi ?? hold.total ?? 0);
                const meja = hold.nomor_meja || hold.meja;
                const duration = formatElapsedDuration(
                  hold.waktu_simpan ?? hold.updated_at ?? hold.created_at
                );
                return (
                  <div
                    key={hold.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => setSelectedHoldOrder(hold)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setSelectedHoldOrder(hold);
                      }
                    }}
                    className="p-3.5 rounded-xl bg-[#F4F8FB] border border-[#DCE7F0] hover:bg-white hover:border-[#00A2E8] transition-colors cursor-pointer flex flex-col justify-between gap-2 text-left focus:outline-none focus:ring-2 focus:ring-[#00A2E8]/40"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <span className="text-sm font-semibold text-[#0F172A] block truncate">
                          {hold.nama_pelanggan || 'Pelanggan'}
                          {meja ? ` · Meja ${meja}` : ''}
                        </span>
                        <span className="text-[11px] text-amber-700 font-medium">
                          <span className="font-mono font-semibold text-[#0077AD]">
                            {resolveHoldOrderCode(hold)}
                          </span>{' '}
                          · Menunggu {duration}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setDeleteHoldTarget(hold);
                        }}
                        title="Batalkan / hapus pesanan menggantung"
                        aria-label={`Hapus pesanan ${hold.nama_pelanggan || meja || hold.id}`}
                        className="p-1 text-[#64748B] hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    <div className="flex items-center justify-between pt-1.5 border-t border-[#E6EEF5] text-xs">
                      <span className="text-[#64748B]">{holdItems.length} item</span>
                      <span className="font-mono font-bold text-[#0F172A]">
                        {formatRupiah(estTotal)}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* 4 Structured Report Sub-Tabs */}
      <section className="bg-white border border-[#DCE7F0] rounded-2xl overflow-hidden">
        <div className="px-4 sm:px-5 pt-3 border-b border-[#E6EEF5] flex items-center gap-1 overflow-x-auto no-print">
          <button
            type="button"
            onClick={() => setSubTab('ringkasan')}
            className={`inline-flex items-center gap-2 px-4 py-2.5 text-xs sm:text-sm font-semibold border-b-2 transition-colors whitespace-nowrap ${
              subTab === 'ringkasan'
                ? 'border-[#00A2E8] text-[#0077AD]'
                : 'border-transparent text-[#64748B] hover:text-[#0F172A]'
            }`}
          >
            <TrendingUp className="w-4 h-4" />
            Ringkasan &amp; Grafik Tren
          </button>

          <button
            type="button"
            onClick={() => setSubTab('produk')}
            className={`inline-flex items-center gap-2 px-4 py-2.5 text-xs sm:text-sm font-semibold border-b-2 transition-colors whitespace-nowrap ${
              subTab === 'produk'
                ? 'border-[#00A2E8] text-[#0077AD]'
                : 'border-transparent text-[#64748B] hover:text-[#0F172A]'
            }`}
          >
            <Package className="w-4 h-4" />
            Produk &amp; Kategori ({productRows.length})
          </button>

          <button
            type="button"
            onClick={() => setSubTab('pengeluaran')}
            className={`inline-flex items-center gap-2 px-4 py-2.5 text-xs sm:text-sm font-semibold border-b-2 transition-colors whitespace-nowrap ${
              subTab === 'pengeluaran'
                ? 'border-[#00A2E8] text-[#0077AD]'
                : 'border-transparent text-[#64748B] hover:text-[#0F172A]'
            }`}
          >
            <ReceiptText className="w-4 h-4" />
            Histori Pengeluaran Kas ({filteredPengeluaran.length})
          </button>

          <button
            type="button"
            onClick={() => setSubTab('operasional')}
            className={`inline-flex items-center gap-2 px-4 py-2.5 text-xs sm:text-sm font-semibold border-b-2 transition-colors whitespace-nowrap ${
              subTab === 'operasional'
                ? 'border-[#00A2E8] text-[#0077AD]'
                : 'border-transparent text-[#64748B] hover:text-[#0F172A]'
            }`}
          >
            <UserCheck className="w-4 h-4" />
            Shift Kasir &amp; Waste ({filteredShifts.length})
          </button>

          <button
            type="button"
            onClick={() => setSubTab('transaksi')}
            className={`inline-flex items-center gap-2 px-4 py-2.5 text-xs sm:text-sm font-semibold border-b-2 transition-colors whitespace-nowrap ${
              subTab === 'transaksi'
                ? 'border-[#00A2E8] text-[#0077AD]'
                : 'border-transparent text-[#64748B] hover:text-[#0F172A]'
            }`}
          >
            <Receipt className="w-4 h-4" />
            Riwayat Transaksi Detail ({tableRows.length})
          </button>
        </div>

        {/* TAB 1: RINGKASAN & GRAFIK TREN */}
        {subTab === 'ringkasan' && (
          <div className="p-5 sm:p-6 space-y-6">
            <div>
              <div className="mb-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-semibold text-[#0F172A]">
                    Grafik Tren Omzet &amp; Laba Kotor
                  </h2>
                  <p className="text-xs text-[#475569] mt-0.5">
                    {periodBounds.isSingleDay
                      ? 'Pengelompokan per jam untuk periode satu hari'
                      : 'Pengelompokan per tanggal untuk periode multi-hari'}
                    {' · '}
                    {periodBounds.label}
                  </p>
                </div>
              </div>
              <SalesChart
                data={chartSeries}
                granularity={periodBounds.isSingleDay ? 'hour' : 'day'}
                loading={loading}
              />
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 pt-5 border-t border-[#E6EEF5]">
              {/* Payment Method Summary */}
              <div className="lg:col-span-7 bg-[#F4F8FB] border border-[#DCE7F0] rounded-2xl p-5 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-[#0F172A]">
                      Ringkasan Metode Pembayaran
                    </h3>
                    <p className="text-xs text-[#64748B] mt-0.5">
                      Distribusi transaksi selesai berdasarkan kanal pembayaran
                    </p>
                  </div>
                  <span className="text-xs font-mono font-semibold text-[#0077AD]">
                    {metrics.activeCount} trx
                  </span>
                </div>

                <div className="space-y-3.5">
                  {paymentSummary.map((row) => {
                    const icon =
                      row.method === 'Tunai' ? (
                        <Banknote className="w-4 h-4 text-emerald-600" />
                      ) : row.method === 'QRIS' ? (
                        <QrCode className="w-4 h-4 text-[#00A2E8]" />
                      ) : row.method === 'Transfer' ? (
                        <CreditCard className="w-4 h-4 text-indigo-600" />
                      ) : (
                        <Wallet className="w-4 h-4 text-[#64748B]" />
                      );
                    const barColor =
                      row.method === 'Tunai'
                        ? 'bg-emerald-500'
                        : row.method === 'QRIS'
                          ? 'bg-[#00A2E8]'
                          : row.method === 'Transfer'
                            ? 'bg-indigo-500'
                            : 'bg-slate-400';

                    return (
                      <div
                        key={row.method}
                        className="bg-white border border-[#E6EEF5] rounded-xl p-3.5 space-y-2"
                      >
                        <div className="flex items-center justify-between gap-3">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <div className="w-8 h-8 rounded-lg bg-[#F4F8FB] border border-[#E6EEF5] flex items-center justify-center shrink-0">
                              {icon}
                            </div>
                            <div className="min-w-0">
                              <span className="text-sm font-semibold text-[#0F172A] block">
                                {row.method}
                              </span>
                              <span className="text-xs text-[#64748B]">
                                {formatNumber(row.count)} transaksi
                              </span>
                            </div>
                          </div>

                          <div className="text-right shrink-0">
                            <span className="text-sm font-mono tabular-nums font-bold text-[#0F172A] block">
                              {formatRupiah(row.total)}
                            </span>
                            <span className="text-xs font-mono text-[#0077AD] font-semibold">
                              {row.pct.toFixed(1)}%
                            </span>
                          </div>
                        </div>

                        <div className="h-2 w-full bg-[#EDF4FA] rounded-full overflow-hidden">
                          <div
                            className={`h-full rounded-full transition-all duration-300 ${barColor}`}
                            style={{ width: `${Math.min(100, Math.max(row.pct > 0 ? 2 : 0, row.pct))}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Financial Statement Summary */}
              <div className="lg:col-span-5 bg-[#F4F8FB] border border-[#DCE7F0] rounded-2xl p-5 flex flex-col justify-between space-y-4">
                <div>
                  <h3 className="text-sm font-semibold text-[#0F172A]">
                    Rekap Laba Rugi Periode
                  </h3>
                  <p className="text-xs text-[#64748B] mt-0.5">
                    Perhitungan otomatis sesuai transaksi selesai &amp; pengeluaran kas
                  </p>
                </div>

                <div className="bg-white border border-[#E6EEF5] rounded-xl p-4 space-y-2.5 text-sm">
                  <div className="flex items-center justify-between text-[#475569]">
                    <span>Subtotal Penjualan</span>
                    <span className="font-mono tabular-nums font-medium text-[#0F172A]">
                      {formatRupiah(metrics.subtotal)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-[#475569]">
                    <span>
                      Total Diskon Diberikan
                      {metrics.discountedCount > 0 ? ` (${metrics.discountedCount} trx)` : ''}
                    </span>
                    <span className="font-mono tabular-nums text-red-600">
                      -{formatRupiah(metrics.diskon)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-[#475569]">
                    <span>Pajak &amp; Service Charge</span>
                    <span className="font-mono tabular-nums text-[#0F172A]">
                      +{formatRupiah(metrics.pajak + metrics.service)}
                    </span>
                  </div>
                  {(metrics.pembulatanRupiah !== 0 || metrics.roundedCount > 0) && (
                    <div className="flex items-center justify-between text-[#475569]">
                      <span>
                        Selisih Pembulatan Tunai
                        {metrics.roundedCount > 0 ? ` (${metrics.roundedCount} trx)` : ''}
                      </span>
                      <span
                        className={`font-mono tabular-nums ${
                          metrics.pembulatanRupiah > 0
                            ? 'text-emerald-700'
                            : metrics.pembulatanRupiah < 0
                              ? 'text-red-600'
                              : 'text-[#0F172A]'
                        }`}
                      >
                        {formatSignedRupiah(metrics.pembulatanRupiah)}
                      </span>
                    </div>
                  )}
                  <div className="pt-2 border-t border-[#E6EEF5] flex items-center justify-between font-semibold text-[#0F172A]">
                    <span>Total Omzet</span>
                    <span className="font-mono tabular-nums">
                      {formatRupiah(metrics.omzet)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-[#475569]">
                    <span>Total HPP / Modal</span>
                    <span className="font-mono tabular-nums text-red-600">
                      -{formatRupiah(metrics.hpp)}
                    </span>
                  </div>
                  <div className="pt-2 border-t border-[#E6EEF5] flex items-center justify-between font-semibold text-emerald-700">
                    <span>Laba Kotor</span>
                    <span className="font-mono tabular-nums">
                      {formatRupiah(metrics.labaKotor)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-[#475569]">
                    <span>Pengeluaran Kas</span>
                    <span className="font-mono tabular-nums text-red-600">
                      -{formatRupiah(metrics.totalPengeluaran)}
                    </span>
                  </div>
                  <div className="pt-2.5 border-t border-dashed border-[#CBD9E6] flex items-center justify-between text-base font-bold">
                    <span className="text-[#0F172A]">Laba Bersih</span>
                    <span
                      className={`font-mono tabular-nums ${
                        metrics.labaBersih >= 0 ? 'text-[#0077AD]' : 'text-red-600'
                      }`}
                    >
                      {formatRupiah(metrics.labaBersih)}
                    </span>
                  </div>
                  {metrics.totalWaste > 0 && (
                    <div className="pt-2 border-t border-[#E6EEF5] flex items-center justify-between text-xs text-amber-700">
                      <span>Catatan Waste / Barang Rusak</span>
                      <span className="font-mono tabular-nums font-semibold">
                        {formatRupiah(metrics.totalWaste)}
                      </span>
                    </div>
                  )}
                </div>
              </div>
            </div>

            <div className="pt-5 border-t border-[#E6EEF5]">
              <ProductPerformanceSummary
                transaksi={filteredTransaksi}
                menus={menus}
                resepMenu={resepMenu}
                bahanBaku={bahanBaku}
                periodLabel={periodBounds.label}
                loading={loading}
              />
            </div>
          </div>
        )}

        {/* TAB 2: LAPORAN PRODUK & KATEGORI */}
        {subTab === 'produk' && (
          <div className="p-5 sm:p-6 space-y-6">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-[#0F172A]">
                  Peringkat Menu Terlaris &amp; Performa Kategori
                </h2>
                <p className="text-xs text-[#475569] mt-0.5">
                  Analisis penjualan item dan kontribusi kategori pada periode {periodBounds.label}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 no-print">
                <div className="relative flex-1 sm:flex-initial min-w-[200px]">
                  <Search className="w-4 h-4 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={productSearch}
                    onChange={(e) => setProductSearch(e.target.value)}
                    placeholder="Cari nama menu atau kategori..."
                    className="w-full pl-9 pr-8 py-1.5 text-xs sm:text-sm bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-[#0F172A] placeholder:text-[#94A3B8] focus:outline-none focus:bg-white focus:border-[#00A2E8]"
                  />
                  {productSearch && (
                    <button
                      type="button"
                      onClick={() => setProductSearch('')}
                      aria-label="Hapus pencarian produk"
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#64748B] hover:text-[#0F172A]"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                <div className="inline-flex items-center gap-1.5 rounded-xl bg-[#F4F8FB] border border-[#CBD9E6] px-2.5 py-1">
                  <ArrowDownUp className="w-3.5 h-3.5 text-[#0077AD] shrink-0" />
                  <select
                    value={productSortBy}
                    onChange={(e) => setProductSortBy(e.target.value as ProductSortBy)}
                    aria-label="Urutkan tabel menu"
                    className="bg-transparent text-xs font-semibold text-[#0F172A] focus:outline-none py-0.5 pr-1 cursor-pointer"
                  >
                    <option value="qty">Terlaris → Paling Tidak Laris</option>
                    <option value="qty_asc">Paling Tidak Laris → Terlaris</option>
                    <option value="profit">Profit Terbanyak → Paling Sedikit</option>
                    <option value="profit_asc">Profit Paling Sedikit → Terbanyak</option>
                    <option value="omzet">Omzet Tertinggi</option>
                  </select>
                </div>

                <button
                  type="button"
                  onClick={handleExportProdukCsv}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs sm:text-sm font-medium text-[#0077AD] bg-[#F4F8FB] hover:bg-[#E8F7FE] border border-[#CBD9E6] rounded-xl transition-colors whitespace-nowrap"
                >
                  <Download className="w-4 h-4" />
                  Ekspor CSV
                </button>
              </div>
            </div>

            <ProductPerformanceSummary
              transaksi={filteredTransaksi}
              menus={menus}
              resepMenu={resepMenu}
              bahanBaku={bahanBaku}
              periodLabel={periodBounds.label}
              loading={loading}
            />

            {/* Category Summary */}
            <div className="bg-[#F4F8FB] border border-[#DCE7F0] rounded-2xl p-4 sm:p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <PieChart className="w-4 h-4 text-[#00A2E8]" />
                  <h3 className="text-sm font-semibold text-[#0F172A]">
                    Penjualan per Kategori ({categoryRows.length})
                  </h3>
                </div>
              </div>

              {categoryRows.length === 0 ? (
                <p className="text-xs text-[#64748B] py-2">
                  Belum ada penjualan kategori pada periode ini.
                </p>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                  {categoryRows.map((cat) => (
                    <div
                      key={cat.kategori}
                      className="bg-white border border-[#E6EEF5] rounded-xl p-3.5 space-y-2"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <span className="text-sm font-semibold text-[#0F172A] block truncate">
                            {cat.kategori}
                          </span>
                          <span className="text-xs text-[#64748B]">
                            {formatNumber(cat.qty)} porsi terjual
                          </span>
                        </div>
                        <span className="px-2 py-0.5 text-xs font-mono font-bold bg-[#E8F7FE] text-[#0077AD] rounded-md shrink-0">
                          {cat.pct.toFixed(1)}%
                        </span>
                      </div>

                      <div className="h-1.5 w-full bg-[#EDF4FA] rounded-full overflow-hidden">
                        <div
                          className="h-full bg-[#00A2E8] rounded-full"
                          style={{ width: `${Math.min(100, Math.max(cat.pct > 0 ? 3 : 0, cat.pct))}%` }}
                        />
                      </div>

                      <div className="flex items-center justify-between text-xs pt-0.5">
                        <span className="font-mono font-semibold text-[#0F172A]">
                          {formatRupiah(cat.omzet)}
                        </span>
                        <span className="font-mono text-emerald-700 font-medium">
                          Profit {formatRupiah(cat.profit)}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Best-Selling Menu Table */}
            <div className="border border-[#E6EEF5] rounded-2xl overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-[#E6EEF5] bg-[#F4F8FB]/80 text-xs font-semibold text-[#475569]">
                      <th className="py-3 px-4 w-16 text-center whitespace-nowrap">Peringkat</th>
                      <th className="py-3 px-4 whitespace-nowrap">Nama Menu</th>
                      <th className="py-3 px-4 whitespace-nowrap">Kategori</th>
                      <th className="py-3 px-4 text-right whitespace-nowrap">Qty Terjual</th>
                      <th className="py-3 px-4 text-right whitespace-nowrap">Total Omzet</th>
                      <th className="py-3 px-4 text-right whitespace-nowrap">Total HPP</th>
                      <th className="py-3 px-5 text-right whitespace-nowrap">Estimasi Profit</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EAF1F7] text-sm">
                    {loading ? (
                      Array.from({ length: 4 }).map((_, i) => (
                        <tr key={i} className="animate-pulse">
                          <td className="py-3.5 px-4"><div className="h-4 w-8 bg-[#E4EDF5] rounded mx-auto" /></td>
                          <td className="py-3.5 px-4"><div className="h-4 w-36 bg-[#E4EDF5] rounded" /></td>
                          <td className="py-3.5 px-4"><div className="h-4 w-20 bg-[#E4EDF5] rounded" /></td>
                          <td className="py-3.5 px-4"><div className="h-4 w-12 bg-[#E4EDF5] rounded ml-auto" /></td>
                          <td className="py-3.5 px-4"><div className="h-4 w-24 bg-[#E4EDF5] rounded ml-auto" /></td>
                          <td className="py-3.5 px-4"><div className="h-4 w-20 bg-[#E4EDF5] rounded ml-auto" /></td>
                          <td className="py-3.5 px-5"><div className="h-4 w-24 bg-[#E4EDF5] rounded ml-auto" /></td>
                        </tr>
                      ))
                    ) : productRows.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="py-12 px-6 text-center text-xs text-[#64748B]">
                          Belum ada item menu terjual pada filter periode ini.
                        </td>
                      </tr>
                    ) : (
                      productRows.map((p, idx) => (
                        <tr key={p.key} className="hover:bg-[#F4F8FB] transition-colors">
                          <td className="py-3 px-4 text-center whitespace-nowrap">
                            <span
                              className={`inline-flex items-center justify-center w-7 h-7 rounded-lg text-xs font-mono font-bold ${
                                idx === 0
                                  ? 'bg-amber-100 text-amber-800 border border-amber-300'
                                  : idx === 1
                                    ? 'bg-slate-200 text-slate-800 border border-slate-300'
                                    : idx === 2
                                      ? 'bg-orange-100 text-orange-800 border border-orange-200'
                                      : 'bg-[#F4F8FB] text-[#64748B]'
                              }`}
                            >
                              #{idx + 1}
                            </span>
                          </td>
                          <td className="py-3 px-4 font-semibold text-[#0F172A]">
                            {p.nama}
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap">
                            <span className="px-2 py-0.5 text-xs font-medium bg-[#F4F8FB] border border-[#DCE7F0] text-[#475569] rounded-md">
                              {p.kategori}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums font-bold text-[#0077AD] whitespace-nowrap">
                            {formatNumber(p.qty)}
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-[#0F172A] whitespace-nowrap">
                            {formatRupiah(p.omzet)}
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums text-[#475569] whitespace-nowrap">
                            {formatRupiah(p.hpp)}
                          </td>
                          <td
                            className={`py-3 px-5 text-right font-mono tabular-nums font-semibold whitespace-nowrap ${
                              p.profit >= 0 ? 'text-emerald-700' : 'text-red-600'
                            }`}
                          >
                            {formatRupiah(p.profit)}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* TAB 3: HISTORI PENGELUARAN KAS */}
        {subTab === 'pengeluaran' && (
          <div className="p-5 sm:p-6 space-y-6">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-[#0F172A]">
                  Histori Pengeluaran Kas ({displayedPengeluaran.length})
                </h2>
                <p className="text-xs text-[#475569] mt-0.5">
                  Catatan kas keluar dari kasir Android, kulakan bahan, dan backoffice · Periode{' '}
                  <span className="font-semibold text-[#0F172A]">{periodBounds.label}</span>
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 no-print">
                <div className="relative flex-1 sm:flex-initial min-w-[210px]">
                  <Search className="w-4 h-4 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={expenseSearch}
                    onChange={(e) => setExpenseSearch(e.target.value)}
                    placeholder="Cari keterangan atau petugas..."
                    className="w-full pl-9 pr-8 py-1.5 text-xs sm:text-sm bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-[#0F172A] placeholder:text-[#94A3B8] focus:outline-none focus:bg-white focus:border-[#00A2E8]"
                  />
                  {expenseSearch && (
                    <button
                      type="button"
                      onClick={() => setExpenseSearch('')}
                      aria-label="Hapus pencarian pengeluaran"
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#64748B] hover:text-[#0F172A]"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  onClick={handleExportPengeluaranCsv}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs sm:text-sm font-medium text-[#0077AD] bg-[#F4F8FB] hover:bg-[#E8F7FE] border border-[#CBD9E6] rounded-xl transition-colors whitespace-nowrap"
                >
                  <Download className="w-4 h-4" />
                  Ekspor CSV
                </button>

                {userId && (
                  <button
                    type="button"
                    onClick={openAddExpenseModal}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs sm:text-sm font-semibold text-white bg-[#00A2E8] hover:bg-[#008AC7] rounded-xl transition-colors whitespace-nowrap"
                  >
                    <PlusCircle className="w-4 h-4" />
                    Catat Pengeluaran
                  </button>
                )}
              </div>
            </div>

            {/* Summary & Category Breakdown */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
              <div className="lg:col-span-5 grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="bg-[#F4F8FB] border border-[#DCE7F0] rounded-xl p-4">
                  <span className="text-xs font-medium text-[#475569] block">
                    Total Pengeluaran Ditampilkan
                  </span>
                  <span className="mt-1.5 text-xl font-bold font-mono tabular-nums text-red-700 block">
                    {formatRupiah(displayedPengeluaranTotal)}
                  </span>
                  <span className="text-[11px] text-[#64748B] mt-1 block">
                    {displayedPengeluaran.length} dari {filteredPengeluaran.length} catatan pada periode
                  </span>
                </div>

                <div className="bg-[#F4F8FB] border border-[#DCE7F0] rounded-xl p-4">
                  <span className="text-xs font-medium text-[#475569] block">
                    Rata-rata per Pengeluaran
                  </span>
                  <span className="mt-1.5 text-xl font-bold font-mono tabular-nums text-[#0F172A] block">
                    {formatRupiah(
                      displayedPengeluaran.length > 0
                        ? Math.round(displayedPengeluaranTotal / displayedPengeluaran.length)
                        : 0
                    )}
                  </span>
                  <span className="text-[11px] text-[#64748B] mt-1 block">
                    {expenseCategoryFilter === 'ALL'
                      ? 'Seluruh kategori pengeluaran'
                      : `Khusus kategori ${expenseCategoryFilter}`}
                  </span>
                </div>

                <div className="bg-emerald-50/60 border border-emerald-200 rounded-xl p-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-emerald-800">
                      Total Pengeluaran Cash
                    </span>
                    <Banknote className="w-4 h-4 text-emerald-600 shrink-0" />
                  </div>
                  <span className="mt-1.5 text-lg font-bold font-mono tabular-nums text-emerald-900 block">
                    {formatRupiah(expenseMethodSummary.cashTotal)}
                  </span>
                  <span className="text-[11px] text-emerald-700 mt-1 block">
                    {formatNumber(expenseMethodSummary.cashCount)} catatan · memotong saldo kas tunai
                  </span>
                </div>

                <div className="bg-sky-50/70 border border-sky-200 rounded-xl p-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[#0077AD]">
                      Total Pengeluaran QRIS
                    </span>
                    <QrCode className="w-4 h-4 text-[#00A2E8] shrink-0" />
                  </div>
                  <span className="mt-1.5 text-lg font-bold font-mono tabular-nums text-[#0F172A] block">
                    {formatRupiah(expenseMethodSummary.qrisTotal)}
                  </span>
                  <span className="text-[11px] text-[#0077AD] mt-1 block">
                    {formatNumber(expenseMethodSummary.qrisCount)} catatan · memotong saldo QRIS
                  </span>
                </div>
              </div>

              <div className="lg:col-span-7 bg-[#F4F8FB] border border-[#DCE7F0] rounded-xl p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <PieChart className="w-4 h-4 text-[#00A2E8]" />
                    <h3 className="text-xs sm:text-sm font-semibold text-[#0F172A]">
                      Ringkasan &amp; Filter Kategori Kas Keluar
                    </h3>
                  </div>
                  <div className="flex flex-wrap items-center gap-1 p-0.5 bg-white border border-[#DCE7F0] rounded-lg no-print">
                    <button
                      type="button"
                      onClick={() => setExpenseMethodFilter('ALL')}
                      className={`px-2.5 py-1 text-[11px] font-semibold rounded-md transition-colors whitespace-nowrap ${
                        expenseMethodFilter === 'ALL'
                          ? 'bg-[#0F172A] text-white'
                          : 'text-[#475569] hover:text-[#0F172A]'
                      }`}
                    >
                      Semua ({expenseMethodSummary.countAll})
                    </button>
                    <button
                      type="button"
                      onClick={() => setExpenseMethodFilter('Cash')}
                      className={`px-2.5 py-1 text-[11px] font-semibold rounded-md transition-colors whitespace-nowrap ${
                        expenseMethodFilter === 'Cash'
                          ? 'bg-emerald-600 text-white'
                          : 'text-[#475569] hover:text-emerald-700'
                      }`}
                    >
                      Cash ({expenseMethodSummary.cashCount})
                    </button>
                    <button
                      type="button"
                      onClick={() => setExpenseMethodFilter('QRIS')}
                      className={`px-2.5 py-1 text-[11px] font-semibold rounded-md transition-colors whitespace-nowrap ${
                        expenseMethodFilter === 'QRIS'
                          ? 'bg-[#00A2E8] text-white'
                          : 'text-[#475569] hover:text-[#0077AD]'
                      }`}
                    >
                      QRIS ({expenseMethodSummary.qrisCount})
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 no-print">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setExpenseCategoryFilter('ALL')}
                      className={`px-3 py-1 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap ${
                        expenseCategoryFilter === 'ALL'
                          ? 'bg-[#0F172A] text-white'
                          : 'bg-white text-[#475569] hover:text-[#0F172A] border border-[#DCE7F0]'
                      }`}
                    >
                      Semua ({filteredPengeluaran.length})
                    </button>
                    {expenseCategorySummary.map((cat) => (
                      <button
                        key={cat.kategori}
                        type="button"
                        onClick={() =>
                          setExpenseCategoryFilter((prev) =>
                            prev === cat.kategori ? 'ALL' : cat.kategori
                          )
                        }
                        className={`px-3 py-1 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap ${
                          expenseCategoryFilter === cat.kategori
                            ? 'bg-[#00A2E8] text-white'
                            : 'bg-white text-[#475569] hover:text-[#0F172A] border border-[#DCE7F0]'
                        }`}
                      >
                        {cat.kategori} ({cat.count})
                      </button>
                    ))}
                  </div>
                  {(expenseCategoryFilter !== 'ALL' || expenseMethodFilter !== 'ALL') && (
                    <button
                      type="button"
                      onClick={() => {
                        setExpenseCategoryFilter('ALL');
                        setExpenseMethodFilter('ALL');
                      }}
                      className="text-xs font-semibold text-[#0077AD] hover:underline"
                    >
                      Reset Filter
                    </button>
                  )}
                </div>

                {expenseCategorySummary.length === 0 ? (
                  <p className="text-xs text-[#64748B] py-2">
                    Belum ada kategori pengeluaran kas pada periode ini.
                  </p>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {expenseCategorySummary.map((cat) => (
                      <div
                        key={cat.kategori}
                        className="bg-white border border-[#E6EEF5] rounded-xl p-3 space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span
                            className={`px-2 py-0.5 text-[11px] font-semibold border rounded-md ${getExpenseCategoryBadgeClass(
                              cat.kategori
                            )}`}
                          >
                            {cat.kategori}
                          </span>
                          <span className="font-mono font-bold text-[#0F172A] tabular-nums">
                            {formatRupiah(cat.total)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between text-[11px] text-[#64748B]">
                          <span>{formatNumber(cat.count)} catatan</span>
                          <span className="font-mono font-semibold text-[#0077AD]">
                            {cat.pct.toFixed(1)}%
                          </span>
                        </div>
                        <div className="h-1.5 w-full bg-[#EDF4FA] rounded-full overflow-hidden">
                          <div
                            className="h-full bg-[#00A2E8] rounded-full transition-all duration-300"
                            style={{ width: `${Math.min(100, Math.max(cat.pct > 0 ? 3 : 0, cat.pct))}%` }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Expense History Table */}
            <div className="border border-[#E6EEF5] rounded-2xl overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-[#E6EEF5] bg-[#F4F8FB]/70 text-xs font-semibold text-[#475569]">
                      <th className="py-3 px-5 whitespace-nowrap">Waktu</th>
                      <th className="py-3 px-4 whitespace-nowrap">Kategori</th>
                      <th className="py-3 px-4 whitespace-nowrap">Keterangan &amp; Sumber Dana</th>
                      <th className="py-3 px-4 whitespace-nowrap">Kasir / Petugas</th>
                      <th className="py-3 px-4 text-right whitespace-nowrap">Nominal</th>
                      <th className="py-3 px-5 text-right whitespace-nowrap no-print">Aksi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EAF1F7] text-sm">
                    {loading ? (
                      Array.from({ length: 4 }).map((_, i) => (
                        <tr key={i} className="animate-pulse">
                          <td className="py-3.5 px-5"><div className="h-4 w-32 bg-[#E4EDF5] rounded" /></td>
                          <td className="py-3.5 px-4"><div className="h-5 w-24 bg-[#E4EDF5] rounded" /></td>
                          <td className="py-3.5 px-4"><div className="h-4 w-48 bg-[#E4EDF5] rounded" /></td>
                          <td className="py-3.5 px-4"><div className="h-4 w-24 bg-[#E4EDF5] rounded" /></td>
                          <td className="py-3.5 px-4"><div className="h-4 w-24 bg-[#E4EDF5] rounded ml-auto" /></td>
                          <td className="py-3.5 px-5"><div className="h-6 w-14 bg-[#E4EDF5] rounded ml-auto" /></td>
                        </tr>
                      ))
                    ) : displayedPengeluaran.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="py-14 px-6 text-center">
                          <ReceiptText className="w-9 h-9 text-[#00A2E8]/60 mx-auto mb-2.5" />
                          <p className="text-sm font-semibold text-[#0F172A]">
                            Belum ada histori pengeluaran kas
                          </p>
                          <p className="text-xs text-[#64748B] mt-1 max-w-md mx-auto">
                            {expenseCategoryFilter !== 'ALL' ||
                            expenseMethodFilter !== 'ALL' ||
                            expenseSearch ||
                            globalSearch
                              ? 'Tidak ada catatan pengeluaran kas yang cocok dengan filter aktif.'
                              : 'Catat pengeluaran operasional, gaji, atau kulakan bahan baku agar laporan laba bersih tercatat akurat.'}
                          </p>
                          {userId && (
                            <button
                              type="button"
                              onClick={openAddExpenseModal}
                              className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-[#00A2E8] hover:bg-[#008AC7] rounded-xl transition-colors no-print"
                            >
                              <PlusCircle className="w-4 h-4" />
                              Catat Pengeluaran Baru
                            </button>
                          )}
                        </td>
                      </tr>
                    ) : (
                      displayedPengeluaran.map((exp) => {
                        const category = getExpenseCategory(exp);
                        const paymentMethod = getExpensePaymentMethod(exp);
                        const linkedShift = exp.shift_id ? shiftByIdMap.get(exp.shift_id) : undefined;
                        return (
                          <tr key={exp.id} className="hover:bg-[#F4F8FB] transition-colors">
                            <td className="py-3 px-5 text-xs font-mono tabular-nums text-[#475569] whitespace-nowrap">
                              {formatDateTime(getExpenseTime(exp))}
                            </td>
                            <td className="py-3 px-4 whitespace-nowrap">
                              <span
                                className={`px-2 py-0.5 text-xs font-semibold border rounded-md ${getExpenseCategoryBadgeClass(
                                  category
                                )}`}
                              >
                                {category}
                              </span>
                            </td>
                            <td className="py-3 px-4 text-[#0F172A] font-medium">
                              <div className="flex flex-wrap items-center gap-2">
                                <span>{exp.keterangan || '-'}</span>
                                <span
                                  className={`inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold border rounded-md whitespace-nowrap ${getExpensePaymentBadgeClass(
                                    paymentMethod
                                  )}`}
                                >
                                  {paymentMethod === 'QRIS' ? (
                                    <QrCode className="w-3 h-3" />
                                  ) : (
                                    <Banknote className="w-3 h-3" />
                                  )}
                                  {paymentMethod}
                                </span>
                              </div>
                              {linkedShift && (
                                <span className="block text-[11px] text-[#64748B] mt-0.5">
                                  Shift: {getShiftCashierName(linkedShift, karyawan)} (
                                  {formatDateOnly(getShiftOpenTime(linkedShift))})
                                </span>
                              )}
                            </td>
                            <td className="py-3 px-4 text-xs text-[#475569] whitespace-nowrap">
                              {getExpenseActor(exp)}
                            </td>
                            <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-red-700 whitespace-nowrap">
                              -{formatRupiah(getExpenseAmount(exp))}
                            </td>
                            <td className="py-3 px-5 text-right whitespace-nowrap no-print">
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => openEditExpenseModal(exp)}
                                  title="Edit pengeluaran"
                                  aria-label={`Edit pengeluaran ${exp.keterangan}`}
                                  className="p-1.5 text-[#475569] hover:text-[#0077AD] hover:bg-[#E8F7FE] rounded-lg transition-colors"
                                >
                                  <Edit3 className="w-4 h-4" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setDeleteExpenseTarget(exp)}
                                  title="Hapus pengeluaran"
                                  aria-label={`Hapus pengeluaran ${exp.keterangan}`}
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
                  {displayedPengeluaran.length > 0 && (
                    <tfoot>
                      <tr className="border-t border-[#DCE7F0] bg-[#F4F8FB] text-xs font-semibold text-[#0F172A]">
                        <td colSpan={4} className="py-3 px-5">
                          Total ({formatNumber(displayedPengeluaran.length)} catatan pengeluaran kas)
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-sm font-bold text-red-700 whitespace-nowrap">
                          -{formatRupiah(displayedPengeluaranTotal)}
                        </td>
                        <td className="py-3 px-5 no-print" />
                      </tr>
                    </tfoot>
                  )}
                </table>
              </div>
            </div>
          </div>
        )}

        {/* TAB 4: SHIFT KASIR & WASTE LOG */}
        {subTab === 'operasional' && (
          <div className="divide-y divide-[#E6EEF5]">
            {/* Section A: Riwayat Shift Kasir */}
            <div>
              <div className="p-5 sm:p-6 border-b border-[#E6EEF5] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2.5">
                  <h2 className="text-base font-semibold text-[#0F172A]">
                    Riwayat Shift Kasir ({filteredShifts.length})
                  </h2>
                  {totalActiveCashierCount > 0 && (
                    <span className="px-2 py-0.5 text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 rounded-md">
                      {totalActiveCashierCount} kasir sedang aktif
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={handleExportShiftCsv}
                  className="inline-flex items-center gap-2 px-3.5 py-2 text-xs sm:text-sm font-medium text-[#0077AD] bg-[#F4F8FB] hover:bg-[#E8F7FE] border border-[#CBD9E6] rounded-xl transition-colors whitespace-nowrap self-start sm:self-auto no-print"
                >
                  <Download className="w-4 h-4" />
                  Ekspor CSV Shift
                </button>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-[#E6EEF5] bg-[#F4F8FB]/70 text-xs font-semibold text-[#475569]">
                      <th className="py-3 px-5 whitespace-nowrap">Tanggal</th>
                      <th className="py-3 px-4 whitespace-nowrap">Kasir</th>
                      <th className="py-3 px-4 whitespace-nowrap">Waktu Buka – Tutup</th>
                      <th className="py-3 px-4 text-right whitespace-nowrap">Modal Awal</th>
                      <th className="py-3 px-4 text-right whitespace-nowrap">Penjualan Tunai</th>
                      <th className="py-3 px-4 text-right whitespace-nowrap">Kas Sistem vs Aktual</th>
                      <th className="py-3 px-5 text-right whitespace-nowrap">Selisih Kas</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EAF1F7] text-sm">
                    {filteredShifts.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="py-10 px-6 text-center text-xs text-[#64748B]">
                          Belum ada data shift kasir pada rentang waktu ini.
                        </td>
                      </tr>
                    ) : (
                      filteredShifts.map((s) => {
                        const cash = computeShiftCashSummary(s, pengeluaranKas, karyawan);
                        const openTime = getShiftOpenTime(s);
                        const closeTime = getShiftCloseTime(s);
                        const deviceName = getShiftDeviceName(s);
                        const selisihVal = cash.selisihKas;
                        const isMinus = selisihVal !== null && selisihVal < 0;
                        const isPositiveOrExact = selisihVal !== null && selisihVal >= 0;

                        return (
                          <tr
                            key={s.id}
                            onClick={() => setSelectedShift(s)}
                            className="hover:bg-[#F4F8FB] transition-colors cursor-pointer"
                          >
                            <td className="py-3 px-5 text-xs font-mono text-[#0F172A] whitespace-nowrap">
                              <span className="font-semibold block">{formatDateOnly(openTime)}</span>
                              <span
                                className={`inline-block mt-1 px-1.5 py-0.5 text-[10px] font-sans font-semibold rounded border ${
                                  cash.active
                                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                    : 'bg-slate-100 text-slate-600 border-slate-200'
                                }`}
                              >
                                {cash.active ? 'AKTIF' : 'SELESAI'}
                              </span>
                            </td>
                            <td className="py-3 px-4 whitespace-nowrap">
                              <span className="font-semibold text-[#0F172A] block">
                                {getShiftCashierName(s, karyawan)}
                              </span>
                              {deviceName && (
                                <span className="text-[11px] text-[#64748B] block">
                                  {deviceName}
                                </span>
                              )}
                            </td>
                            <td className="py-3 px-4 text-xs font-mono text-[#475569] whitespace-nowrap">
                              {formatTimeOnly(openTime)} – {closeTime ? formatTimeOnly(closeTime) : 'Sekarang'}
                            </td>
                            <td className="py-3 px-4 text-right font-mono tabular-nums text-[#0F172A] whitespace-nowrap">
                              {formatRupiah(cash.modalAwal)}
                            </td>
                            <td className="py-3 px-4 text-right font-mono tabular-nums text-[#0077AD] font-semibold whitespace-nowrap">
                              {formatRupiah(cash.penjualanTunai)}
                            </td>
                            <td className="py-3 px-4 text-right font-mono tabular-nums text-xs whitespace-nowrap">
                              <span className="text-[#475569] block">
                                Sistem: {formatRupiah(cash.kasAkhirSistem)}
                              </span>
                              <span className="font-semibold text-[#0F172A] block">
                                Aktual:{' '}
                                {cash.kasAkhirAktual !== null
                                  ? formatRupiah(cash.kasAkhirAktual)
                                  : 'Berjalan'}
                              </span>
                            </td>
                            <td className="py-3 px-5 text-right font-mono tabular-nums font-semibold whitespace-nowrap">
                              {selisihVal === null ? (
                                <span className="text-xs text-[#64748B]">-</span>
                              ) : (
                                <span
                                  className={`inline-flex items-center px-2 py-0.5 rounded-md text-xs border ${
                                    isMinus
                                      ? 'bg-red-50 text-red-700 border-red-200'
                                      : isPositiveOrExact
                                        ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                        : 'bg-slate-50 text-[#475569] border-slate-200'
                                  }`}
                                >
                                  {selisihVal === 0
                                    ? 'Rp 0 (Pas)'
                                    : `${selisihVal > 0 ? '+' : ''}${formatRupiah(selisihVal)}`}
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Section B: Waste Log */}
            <div>
              <div className="p-5 sm:p-6 border-b border-[#E6EEF5] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-semibold text-[#0F172A]">
                    Catatan Waste / Barang Rusak ({rangeWaste.length})
                  </h2>
                  <p className="text-xs text-[#475569] mt-0.5">
                    Total estimasi kerugian waste periode terpilih:{' '}
                    <span className="font-mono font-bold text-[#0F172A]">
                      {formatRupiah(metrics.totalWaste)}
                    </span>
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2 no-print">
                  <button
                    type="button"
                    onClick={handleExportWasteCsv}
                    className="inline-flex items-center gap-2 px-3.5 py-2 text-xs sm:text-sm font-medium text-[#0077AD] bg-[#F4F8FB] hover:bg-[#E8F7FE] border border-[#CBD9E6] rounded-xl transition-colors whitespace-nowrap"
                  >
                    <Download className="w-4 h-4" />
                    Ekspor CSV
                  </button>
                  {userId && (
                    <button
                      type="button"
                      onClick={openWasteModal}
                      className="inline-flex items-center gap-2 px-4 py-2 text-xs sm:text-sm font-semibold text-white bg-[#00A2E8] hover:bg-[#008AC7] rounded-xl transition-colors whitespace-nowrap"
                    >
                      <PlusCircle className="w-4 h-4" />
                      Catat Waste
                    </button>
                  )}
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-[#E6EEF5] bg-[#F4F8FB]/70 text-xs font-semibold text-[#475569]">
                      <th className="py-3 px-5 whitespace-nowrap">Waktu</th>
                      <th className="py-3 px-4 whitespace-nowrap">Item</th>
                      <th className="py-3 px-4 text-right whitespace-nowrap">Jumlah</th>
                      <th className="py-3 px-4 whitespace-nowrap">Keterangan</th>
                      <th className="py-3 px-4 text-right whitespace-nowrap">Kerugian</th>
                      <th className="py-3 px-5 text-right whitespace-nowrap no-print">Aksi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EAF1F7] text-sm">
                    {rangeWaste.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="py-10 px-6 text-center text-xs text-[#64748B]">
                          Belum ada catatan waste atau barang rusak pada rentang waktu ini.
                        </td>
                      </tr>
                    ) : (
                      rangeWaste.map((w) => (
                        <tr key={w.id} className="hover:bg-[#F4F8FB] transition-colors">
                          <td className="py-3 px-5 text-xs font-mono text-[#475569] whitespace-nowrap">
                            {formatDateTime(getWasteTime(w))}
                          </td>
                          <td className="py-3 px-4 font-semibold text-[#0F172A] whitespace-nowrap">
                            {w.nama_item || '-'}
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums text-[#0F172A] whitespace-nowrap">
                            {formatNumber(getWasteQty(w))} {w.satuan || ''}
                          </td>
                          <td className="py-3 px-4 text-xs text-[#475569]">
                            {getWasteNote(w)}
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-amber-700 whitespace-nowrap">
                            {formatRupiah(getWasteLoss(w))}
                          </td>
                          <td className="py-3 px-5 text-right whitespace-nowrap no-print">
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
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* TAB 4: RIWAYAT TRANSAKSI DETAIL */}
        {subTab === 'transaksi' && (
          <div>
            <div className="p-5 sm:p-6 border-b border-[#E6EEF5] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <p className="text-xs text-[#475569]">
                Menampilkan {tableRows.length} dari {filteredTransaksi.length} transaksi pada periode{' '}
                <span className="font-semibold text-[#0F172A]">{periodBounds.label}</span>
              </p>

              <button
                type="button"
                onClick={handleExportTransaksiCsv}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs sm:text-sm font-medium text-[#0077AD] bg-[#F4F8FB] hover:bg-[#E8F7FE] border border-[#CBD9E6] rounded-xl transition-colors whitespace-nowrap self-start sm:self-auto no-print"
              >
                <Download className="w-4 h-4" />
                Ekspor CSV Transaksi
              </button>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#E6EEF5] bg-[#F4F8FB]/70 text-xs font-semibold text-[#475569]">
                    <th className="py-3 px-5 whitespace-nowrap">No. Order</th>
                    <th className="py-3 px-4 whitespace-nowrap">Waktu</th>
                    <th className="py-3 px-4 whitespace-nowrap">Pelanggan / Meja</th>
                    <th className="py-3 px-4 whitespace-nowrap">Kasir</th>
                    <th className="py-3 px-4 whitespace-nowrap">Metode Bayar</th>
                    <th className="py-3 px-4 text-right whitespace-nowrap">Total</th>
                    <th className="py-3 px-4 text-right whitespace-nowrap">Profit</th>
                    <th className="py-3 px-5 text-right whitespace-nowrap no-print">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EAF1F7] text-sm">
                  {loading ? (
                    Array.from({ length: 4 }).map((_, i) => (
                      <tr key={i} className="animate-pulse">
                        <td className="py-3.5 px-5"><div className="h-4 w-24 bg-[#E4EDF5] rounded" /></td>
                        <td className="py-3.5 px-4"><div className="h-4 w-32 bg-[#E4EDF5] rounded" /></td>
                        <td className="py-3.5 px-4"><div className="h-4 w-24 bg-[#E4EDF5] rounded" /></td>
                        <td className="py-3.5 px-4"><div className="h-4 w-20 bg-[#E4EDF5] rounded" /></td>
                        <td className="py-3.5 px-4"><div className="h-4 w-16 bg-[#E4EDF5] rounded" /></td>
                        <td className="py-3.5 px-4"><div className="h-4 w-24 bg-[#E4EDF5] rounded ml-auto" /></td>
                        <td className="py-3.5 px-4"><div className="h-4 w-20 bg-[#E4EDF5] rounded ml-auto" /></td>
                        <td className="py-3.5 px-5"><div className="h-7 w-24 bg-[#E4EDF5] rounded ml-auto" /></td>
                      </tr>
                    ))
                  ) : tableRows.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-14 px-6 text-center">
                        <Receipt className="w-9 h-9 text-[#00A2E8]/60 mx-auto mb-2.5" />
                        <p className="text-sm font-semibold text-[#0F172A]">
                          Belum ada transaksi ditemukan
                        </p>
                        <p className="text-xs text-[#64748B] mt-1 max-w-md mx-auto">
                          Transaksi dari kasir Android Qilo POS akan muncul di sini setelah disinkronkan dari cloud.
                        </p>
                      </td>
                    </tr>
                  ) : (
                    tableRows.map((trx) => {
                      const fin = computeTransaksiFinancials(trx);
                      const tableLabel = trx.nomor_meja || trx.meja;

                      return (
                        <tr
                          key={trx.id}
                          className={`transition-colors ${
                            trx.is_void ? 'bg-red-50/40 hover:bg-red-50/70' : 'hover:bg-[#F4F8FB]'
                          }`}
                        >
                          <td className="py-3 px-5 font-mono text-xs font-semibold whitespace-nowrap">
                            <div className="flex items-center gap-2">
                              <span className={trx.is_void ? 'line-through text-red-700' : 'text-[#0077AD]'}>
                                {resolveOrderNumber(trx)}
                              </span>
                              {trx.is_void && (
                                <span className="px-1.5 py-0.5 text-[10px] font-bold bg-red-100 text-red-700 border border-red-200 rounded">
                                  VOID
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="py-3 px-4 text-xs text-[#475569] font-mono tabular-nums whitespace-nowrap">
                            {formatDateTime(trx.tanggal)}
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap">
                            <span className="text-[#0F172A] font-medium block">
                              {trx.nama_pelanggan?.trim() || 'Umum'}
                            </span>
                            {tableLabel && (
                              <span className="text-[11px] text-[#0077AD] font-medium block">
                                Meja {tableLabel}
                              </span>
                            )}
                          </td>
                          <td className="py-3 px-4 text-[#0F172A] whitespace-nowrap">
                            {trx.nama_kasir || '-'}
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap">
                            <span className="px-2 py-0.5 text-xs font-medium bg-[#F4F8FB] border border-[#DCE7F0] text-[#475569] rounded-md">
                              {trx.metode_bayar || '-'}
                            </span>
                          </td>
                          <td
                            className={`py-3 px-4 text-right font-mono tabular-nums font-semibold whitespace-nowrap ${
                              trx.is_void ? 'line-through text-[#94A3B8]' : 'text-[#0F172A]'
                            }`}
                          >
                            <span className="block">{formatRupiah(fin.totalBayar)}</span>
                            {fin.diskon > 0 && !trx.is_void && (
                              <span
                                title={fin.keteranganDiskon || undefined}
                                className="block text-[11px] font-medium text-red-600 mt-0.5"
                              >
                                Diskon -{formatRupiah(fin.diskon)}
                              </span>
                            )}
                            {fin.pembulatanRupiah !== 0 && !trx.is_void && (
                              <span className="block text-[11px] font-medium text-[#64748B] mt-0.5">
                                Pembulatan {formatSignedRupiah(fin.pembulatanRupiah)}
                              </span>
                            )}
                          </td>
                          <td
                            className={`py-3 px-4 text-right font-mono tabular-nums font-semibold whitespace-nowrap ${
                              trx.is_void
                                ? 'text-red-600'
                                : fin.labaKotor >= 0
                                  ? 'text-emerald-700'
                                  : 'text-red-600'
                            }`}
                          >
                            {trx.is_void ? 'Dibatalkan' : formatRupiah(fin.labaKotor)}
                          </td>
                          <td className="py-3 px-5 text-right whitespace-nowrap no-print">
                            <button
                              type="button"
                              onClick={() => {
                                setVoidMode(false);
                                setVoidReason('');
                                setSelectedReceipt(trx);
                              }}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[#0077AD] bg-[#F4F8FB] hover:bg-[#00A2E8] hover:text-white border border-[#CBD9E6] hover:border-[#00A2E8] rounded-lg transition-colors whitespace-nowrap"
                            >
                              <Receipt className="w-3.5 h-3.5" />
                              Detail Struk
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>

      {/* Cash Expense Modal */}
      {expenseOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0F172A]/45 backdrop-blur-[2px] no-print"
          role="dialog"
          aria-modal="true"
          aria-labelledby="expense-modal-title"
        >
          <div className="w-full max-w-md bg-white border border-[#DCE7F0] rounded-2xl shadow-xl overflow-hidden">
            <div className="flex items-center justify-between px-6 py-4 border-b border-[#E6EEF5]">
              <div>
                <h2 id="expense-modal-title" className="text-lg font-bold text-[#0F172A]">
                  {editingExpense ? 'Edit Pengeluaran Kas' : 'Catat Pengeluaran Kas'}
                </h2>
                <p className="text-xs text-[#64748B] mt-0.5">
                  Tersimpan otomatis ke laporan keuangan toko &amp; sinkron dengan Android POS
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setExpenseOpen(false);
                  setEditingExpense(null);
                }}
                disabled={savingExpense}
                aria-label="Tutup form pengeluaran"
                className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#F4F8FB] transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveExpense}>
              <div className="p-6 space-y-4">
                <div>
                  <span className="block text-sm font-medium text-[#0F172A] mb-1.5">
                    Metode Pembayaran / Sumber Dana
                  </span>
                  <div className="grid grid-cols-2 gap-1.5 p-1 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl">
                    <button
                      type="button"
                      onClick={() => setExpenseMetodeBayar('Cash')}
                      className={`inline-flex items-center justify-center gap-1.5 py-2 px-3 text-xs sm:text-sm font-semibold rounded-lg transition-colors ${
                        expenseMetodeBayar === 'Cash'
                          ? 'bg-white text-emerald-700 shadow-xs border border-emerald-200'
                          : 'text-[#475569] hover:text-[#0F172A]'
                      }`}
                    >
                      <Banknote className="w-4 h-4" />
                      <span>Cash</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setExpenseMetodeBayar('QRIS')}
                      className={`inline-flex items-center justify-center gap-1.5 py-2 px-3 text-xs sm:text-sm font-semibold rounded-lg transition-colors ${
                        expenseMetodeBayar === 'QRIS'
                          ? 'bg-white text-[#0077AD] shadow-xs border border-[#CBEAF9]'
                          : 'text-[#475569] hover:text-[#0F172A]'
                      }`}
                    >
                      <QrCode className="w-4 h-4" />
                      <span>QRIS</span>
                    </button>
                  </div>
                </div>

                <div>
                  <label htmlFor="exp-kategori" className="block text-sm font-medium text-[#0F172A] mb-1.5">
                    Kategori Pengeluaran
                  </label>
                  <SearchDropdown
                    id="exp-kategori"
                    value={expenseKategori}
                    onChange={setExpenseKategori}
                    options={expenseCategoryOptions}
                    searchable={false}
                    required
                    placeholder="Pilih kategori pengeluaran..."
                  />
                </div>

                <div>
                  <label htmlFor="exp-keterangan" className="block text-sm font-medium text-[#0F172A] mb-1.5">
                    Keterangan
                  </label>
                  <input
                    id="exp-keterangan"
                    type="text"
                    required
                    value={expenseKeterangan}
                    onChange={(e) => setExpenseKeterangan(e.target.value)}
                    placeholder="Contoh: Beli es batu kristal & cup 16oz"
                    className="w-full px-3.5 py-2.5 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm text-[#0F172A] focus:outline-none focus:bg-white focus:border-[#00A2E8]"
                  />
                </div>

                <div>
                  <label htmlFor="exp-jumlah" className="block text-sm font-medium text-[#0F172A] mb-1.5">
                    Nominal (Rp)
                  </label>
                  <input
                    id="exp-jumlah"
                    type="number"
                    min="100"
                    step="100"
                    required
                    value={expenseJumlah}
                    onChange={(e) => setExpenseJumlah(e.target.value)}
                    placeholder="50000"
                    className="w-full px-3.5 py-2.5 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm font-mono tabular-nums text-[#0F172A] focus:outline-none focus:bg-white focus:border-[#00A2E8]"
                  />
                </div>
              </div>

              <div className="px-6 py-4 bg-[#F4F8FB] border-t border-[#E6EEF5] flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    setExpenseOpen(false);
                    setEditingExpense(null);
                  }}
                  disabled={savingExpense}
                  className="px-4 py-2 text-sm font-medium text-[#0F172A] bg-white border border-[#CBD9E6] rounded-xl hover:bg-[#F4F8FB] transition-colors"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={savingExpense}
                  className="inline-flex items-center gap-2 px-5 py-2 text-sm font-semibold text-white bg-[#00A2E8] hover:bg-[#008AC7] rounded-xl transition-colors disabled:opacity-60"
                >
                  {savingExpense && <Loader2 className="w-4 h-4 animate-spin" />}
                  {editingExpense ? 'Simpan Perubahan' : 'Simpan Pengeluaran'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Waste Log Modal */}
      {wasteOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0F172A]/45 backdrop-blur-[2px] no-print"
          role="dialog"
          aria-modal="true"
          aria-labelledby="waste-modal-title"
        >
          <div className="w-full max-w-md bg-white border border-[#DCE7F0] rounded-2xl shadow-xl overflow-hidden">
            <div className="flex items-center justify-between px-6 py-4 border-b border-[#E6EEF5]">
              <div>
                <h2 id="waste-modal-title" className="text-lg font-bold text-[#0F172A]">
                  Catat Waste / Barang Rusak
                </h2>
                <p className="text-xs text-[#64748B] mt-0.5">
                  Tersinkron ke log waste &amp; inventori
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

            <form onSubmit={handleSaveWaste}>
              <div className="p-6 space-y-4">
                <div>
                  <label htmlFor="waste-source-type" className="block text-sm font-medium text-[#0F172A] mb-1.5">
                    Sumber Item
                  </label>
                  <SearchDropdown
                    id="waste-source-type"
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
                    <label htmlFor="waste-bahan-select" className="block text-sm font-medium text-[#0F172A] mb-1.5">
                      Pilih Bahan Baku
                    </label>
                    <SearchDropdown
                      id="waste-bahan-select"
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
                      options={wasteBahanOptions}
                      searchable
                      placeholder="Cari & pilih bahan baku..."
                      searchPlaceholder="Cari nama bahan baku..."
                    />
                  </div>
                )}

                {wasteSourceType === 'menu' && (
                  <div>
                    <label htmlFor="waste-menu-select" className="block text-sm font-medium text-[#0F172A] mb-1.5">
                      Pilih Produk Jadi
                    </label>
                    <SearchDropdown
                      id="waste-menu-select"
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
                      options={wasteMenuOptions}
                      searchable
                      placeholder="Cari & pilih produk jadi..."
                      searchPlaceholder="Cari nama produk..."
                    />
                  </div>
                )}

                <div>
                  <label htmlFor="waste-nama" className="block text-sm font-medium text-[#0F172A] mb-1.5">
                    Nama Item
                  </label>
                  <input
                    id="waste-nama"
                    type="text"
                    required
                    value={wasteNamaItem}
                    onChange={(e) => setWasteNamaItem(e.target.value)}
                    placeholder="Contoh: Susu Segar Basi / Croissant Rusak"
                    className="w-full px-3.5 py-2.5 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm text-[#0F172A]"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="waste-qty" className="block text-sm font-medium text-[#0F172A] mb-1.5">
                      Jumlah
                    </label>
                    <input
                      id="waste-qty"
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
                    <label htmlFor="waste-satuan" className="block text-sm font-medium text-[#0F172A] mb-1.5">
                      Satuan
                    </label>
                    <input
                      id="waste-satuan"
                      type="text"
                      required
                      value={wasteSatuan}
                      onChange={(e) => setWasteSatuan(e.target.value)}
                      className="w-full px-3.5 py-2.5 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm text-[#0F172A]"
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="waste-kerugian" className="block text-sm font-medium text-[#0F172A] mb-1.5">
                    Estimasi Kerugian (Rp)
                  </label>
                  <input
                    id="waste-kerugian"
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
                  <label htmlFor="waste-keterangan" className="block text-sm font-medium text-[#0F172A] mb-1.5">
                    Keterangan / Penyebab
                  </label>
                  <input
                    id="waste-keterangan"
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

              <div className="px-6 py-4 bg-[#F4F8FB] border-t border-[#E6EEF5] flex items-center justify-end gap-2.5">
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
                  className="inline-flex items-center gap-2 px-5 py-2 text-sm font-semibold text-white bg-[#00A2E8] hover:bg-[#008AC7] rounded-xl transition-colors disabled:opacity-60"
                >
                  {savingWaste && <Loader2 className="w-4 h-4 animate-spin" />}
                  Simpan Waste Log
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Receipt Detail & Void Transaction Modal */}
      {activeReceipt && activeReceiptFin && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0F172A]/45 backdrop-blur-[2px] no-print"
          role="dialog"
          aria-modal="true"
          aria-labelledby="receipt-modal-title"
        >
          <div className="w-full max-w-lg bg-white border border-[#DCE7F0] rounded-2xl shadow-xl overflow-hidden flex flex-col max-h-[90vh]">
            <div className="flex items-start justify-between gap-4 px-6 py-5 border-b border-[#E6EEF5]">
              <div>
                <div className="flex items-center gap-2">
                  <h3 id="receipt-modal-title" className="text-lg font-bold text-[#0F172A]">
                    Detail Struk Transaksi
                  </h3>
                  {activeReceipt.is_void && (
                    <span className="px-2 py-0.5 text-xs font-bold bg-red-100 text-red-700 border border-red-200 rounded-md">
                      VOID
                    </span>
                  )}
                </div>
                <p className="text-xs text-[#475569] mt-1 font-mono">
                  {resolveOrderNumber(activeReceipt)} ·{' '}
                  {formatDateTime(activeReceipt.tanggal)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedReceipt(null)}
                disabled={voiding}
                aria-label="Tutup detail struk"
                className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#F4F8FB] transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto space-y-5">
              {activeReceipt.is_void && (
                <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-xs text-red-800 space-y-1">
                  <span className="font-bold block">Transaksi Telah Dibatalkan (Void)</span>
                  <span>Alasan: {activeReceipt.alasan_void || '-'}</span>
                </div>
              )}

              {/* Metadata Summary */}
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-4 text-sm pb-4 border-b border-[#E6EEF5]">
                <div>
                  <span className="text-xs text-[#64748B] block">Kasir</span>
                  <span className="font-semibold text-[#0F172A]">
                    {activeReceipt.nama_kasir || '-'}
                  </span>
                </div>
                <div>
                  <span className="text-xs text-[#64748B] block">Metode Pembayaran</span>
                  <span className="font-semibold text-[#0F172A]">
                    {activeReceipt.metode_bayar || '-'}
                  </span>
                </div>
                {(activeReceipt.nama_pelanggan || activeReceipt.nomor_meja || activeReceipt.meja) && (
                  <div>
                    <span className="text-xs text-[#64748B] block">Pelanggan / Meja</span>
                    <span className="font-semibold text-[#0F172A]">
                      {activeReceipt.nama_pelanggan || 'Umum'}
                      {activeReceipt.nomor_meja || activeReceipt.meja
                        ? ` (Meja ${activeReceipt.nomor_meja || activeReceipt.meja})`
                        : ''}
                    </span>
                  </div>
                )}
              </div>

              {/* Parsed Items List */}
              <div>
                <h4 className="text-xs font-semibold text-[#475569] mb-2.5">Daftar Item Dibeli</h4>
                {parsedReceipt && !parsedReceipt.parseError && parsedReceipt.items.length > 0 ? (
                  <div className="border border-[#E6EEF5] rounded-xl overflow-hidden">
                    <table className="w-full text-sm">
                      <thead className="bg-[#F4F8FB] text-xs text-[#475569] border-b border-[#E6EEF5]">
                        <tr>
                          <th className="py-2.5 px-3.5 text-left font-semibold">Item</th>
                          <th className="py-2.5 px-2.5 text-center font-semibold">Qty</th>
                          <th className="py-2.5 px-3.5 text-right font-semibold">Subtotal</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#EAF1F7]">
                        {parsedReceipt.items.map((item, idx) => (
                          <tr key={idx}>
                            <td className="py-2.5 px-3.5">
                              <span className="font-medium text-[#0F172A] block">{item.nama}</span>
                              <span className="text-xs text-[#64748B] font-mono tabular-nums">
                                {formatRupiah(item.harga)} / pcs
                              </span>
                              {item.add_ons && item.add_ons.length > 0 && (
                                <span className="block text-xs text-[#475569] mt-0.5">
                                  Add-on: {item.add_ons.map((a) => a.nama).join(', ')}
                                </span>
                              )}
                              {item.catatan && (
                                <span className="block text-xs text-[#0077AD] mt-0.5">
                                  Catatan: {item.catatan}
                                </span>
                              )}
                            </td>
                            <td className="py-2.5 px-2.5 text-center font-mono tabular-nums text-[#0F172A]">
                              {item.qty}
                            </td>
                            <td className="py-2.5 px-3.5 text-right font-mono tabular-nums font-semibold text-[#0F172A]">
                              {formatRupiah(item.subtotal)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="p-4 rounded-xl bg-[#F4F8FB] border border-[#E6EEF5] text-xs text-[#475569]">
                    <p className="font-medium text-[#0F172A] mb-1">
                      {parsedReceipt?.parseError
                        ? 'Format JSON item tidak standar'
                        : 'Tidak ada rincian item pada transaksi ini'}
                    </p>
                    {activeReceipt.items_json && (
                      <pre className="mt-2 p-2.5 bg-white border border-[#DCE7F0] rounded-lg font-mono text-[11px] overflow-x-auto text-[#0F172A]">
                        {activeReceipt.items_json}
                      </pre>
                    )}
                  </div>
                )}
              </div>

              {/* Totals Summary */}
              <div className="pt-4 border-t border-[#E6EEF5] space-y-2 text-sm">
                <div className="flex items-center justify-between text-[#475569]">
                  <span>Subtotal</span>
                  <span className="font-mono tabular-nums">
                    {formatRupiah(activeReceiptFin.subtotal)}
                  </span>
                </div>
                {activeReceiptFin.diskon > 0 && (
                  <div className="flex items-center justify-between gap-3 text-red-600">
                    <span className="min-w-0">
                      Diskon
                      {activeReceiptFin.keteranganDiskon ? (
                        <span className="ml-1.5 text-xs text-red-500 font-normal">
                          ({activeReceiptFin.keteranganDiskon})
                        </span>
                      ) : null}
                    </span>
                    <span className="font-mono tabular-nums shrink-0">
                      -{formatRupiah(activeReceiptFin.diskon)}
                    </span>
                  </div>
                )}
                {activeReceiptFin.service > 0 && (
                  <div className="flex items-center justify-between text-[#475569]">
                    <span>Service Charge</span>
                    <span className="font-mono tabular-nums">
                      +{formatRupiah(activeReceiptFin.service)}
                    </span>
                  </div>
                )}
                {activeReceiptFin.pajak > 0 && (
                  <div className="flex items-center justify-between text-[#475569]">
                    <span>Pajak</span>
                    <span className="font-mono tabular-nums">
                      +{formatRupiah(activeReceiptFin.pajak)}
                    </span>
                  </div>
                )}
                <div className="flex items-center justify-between text-[#475569]">
                  <span>Total Modal (HPP)</span>
                  <span className="font-mono tabular-nums">
                    {formatRupiah(activeReceiptFin.totalHpp)}
                  </span>
                </div>
                <div className="flex items-center justify-between text-emerald-700 font-medium">
                  <span>Estimasi Laba Kotor</span>
                  <span className="font-mono tabular-nums">
                    {formatRupiah(activeReceiptFin.labaKotor)}
                  </span>
                </div>
                {activeReceiptFin.pembulatanRupiah !== 0 && (
                  <div className="flex items-center justify-between text-[#475569]">
                    <span>Pembulatan Tunai</span>
                    <span
                      className={`font-mono tabular-nums font-medium ${
                        activeReceiptFin.pembulatanRupiah > 0
                          ? 'text-emerald-700'
                          : 'text-red-600'
                      }`}
                    >
                      {formatSignedRupiah(activeReceiptFin.pembulatanRupiah)}
                    </span>
                  </div>
                )}
                <div className="flex items-center justify-between pt-2 border-t border-dashed border-[#CBD9E6] text-base font-bold text-[#0F172A]">
                  <span>Total Bayar</span>
                  <span className="font-mono tabular-nums text-[#0077AD]">
                    {formatRupiah(activeReceiptFin.totalBayar)}
                  </span>
                </div>
              </div>

              {/* Void Confirmation Form */}
              {!activeReceipt.is_void && voidMode && userId && (
                <form
                  onSubmit={handleVoidTransaction}
                  className="p-4 rounded-xl bg-red-50 border border-red-200 space-y-3"
                >
                  <div>
                    <label
                      htmlFor="void-reason-input"
                      className="block text-xs font-bold text-red-900 mb-1"
                    >
                      Alasan Pembatalan (Void)
                    </label>
                    <input
                      id="void-reason-input"
                      type="text"
                      required
                      value={voidReason}
                      onChange={(e) => setVoidReason(e.target.value)}
                      placeholder="Contoh: Salah input metode bayar / pesanan dibatalkan"
                      className="w-full px-3 py-2 bg-white border border-red-300 rounded-lg text-sm text-[#0F172A] focus:outline-none focus:border-red-500"
                    />
                    <p className="text-[11px] text-red-800 mt-1.5">
                      Stok menu produk jadi dan bahan baku resep/add-on akan dikembalikan otomatis ke inventori dan dicatat ke log stok.
                    </p>
                  </div>
                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setVoidMode(false);
                        setVoidReason('');
                      }}
                      disabled={voiding}
                      className="px-3 py-1.5 text-xs font-medium text-[#0F172A] bg-white border border-[#CBD9E6] rounded-lg"
                    >
                      Batal
                    </button>
                    <button
                      type="submit"
                      disabled={voiding}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-red-600 hover:bg-red-700 rounded-lg disabled:opacity-60"
                    >
                      {voiding && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      Konfirmasi Void &amp; Kembalikan Stok
                    </button>
                  </div>
                </form>
              )}
            </div>

            <div className="px-6 py-4 bg-[#F4F8FB] border-t border-[#E6EEF5] flex items-center justify-between gap-3">
              <div>
                {!activeReceipt.is_void && !voidMode && userId && (
                  <button
                    type="button"
                    onClick={() => setVoidMode(true)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-red-700 bg-white hover:bg-red-50 border border-red-200 rounded-xl transition-colors"
                  >
                    <Ban className="w-3.5 h-3.5" />
                    Batalkan Transaksi (Void)
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={() => setSelectedReceipt(null)}
                disabled={voiding}
                className="px-5 py-2 text-sm font-semibold text-white bg-[#00A2E8] hover:bg-[#008AC7] rounded-xl transition-colors"
              >
                Tutup
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Hold Order / Open Bill Detail Modal */}
      {activeHoldOrder && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0F172A]/45 backdrop-blur-[2px] no-print"
          role="dialog"
          aria-modal="true"
          aria-labelledby="hold-order-modal-title"
          onClick={() => setSelectedHoldOrder(null)}
        >
          <div
            className="w-full max-w-lg bg-white border border-[#DCE7F0] rounded-2xl shadow-xl overflow-hidden flex flex-col max-h-[90vh]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4 px-6 py-5 border-b border-[#E6EEF5]">
              <div>
                <div className="flex items-center gap-2">
                  <h3 id="hold-order-modal-title" className="text-lg font-bold text-[#0F172A]">
                    Detail Pesanan Aktif
                  </h3>
                  <span className="px-2 py-0.5 text-xs font-semibold bg-amber-50 text-amber-800 border border-amber-200 rounded-md">
                    Open Bill
                  </span>
                </div>
                <p className="text-xs text-[#475569] mt-1 font-mono">
                  {resolveHoldOrderCode(activeHoldOrder)} ·{' '}
                  {formatDateTime(
                    activeHoldOrder.waktu_simpan ??
                      activeHoldOrder.updated_at ??
                      activeHoldOrder.created_at
                  )}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedHoldOrder(null)}
                aria-label="Tutup detail pesanan aktif"
                className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#F4F8FB] transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto space-y-5">
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-4 text-sm pb-4 border-b border-[#E6EEF5]">
                <div>
                  <span className="text-xs text-[#64748B] block">Pemesan</span>
                  <span className="font-semibold text-[#0F172A]">
                    {activeHoldOrder.nama_pelanggan || 'Pelanggan'}
                  </span>
                </div>
                <div>
                  <span className="text-xs text-[#64748B] block">Meja / Tipe</span>
                  <span className="font-semibold text-[#0F172A]">
                    {activeHoldOrder.nomor_meja || activeHoldOrder.meja || '-'}
                  </span>
                </div>
                <div>
                  <span className="text-xs text-[#64748B] block">Menunggu</span>
                  <span className="font-semibold text-amber-700">
                    {formatElapsedDuration(
                      activeHoldOrder.waktu_simpan ??
                        activeHoldOrder.updated_at ??
                        activeHoldOrder.created_at
                    )}
                  </span>
                </div>
              </div>

              {(() => {
                const cleanedNote = stripOrderCodeFromNote(
                  activeHoldOrder.catatan ?? activeHoldOrder.keterangan
                );
                if (!cleanedNote || cleanedNote === 'Pesanan Online Customer') return null;
                return (
                  <div className="p-3.5 rounded-xl bg-[#F4F8FB] border border-[#DCE7F0] text-xs text-[#0F172A]">
                    <span className="font-semibold text-[#475569] block mb-0.5">
                      Catatan Pesanan
                    </span>
                    <span>{cleanedNote}</span>
                  </div>
                );
              })()}

              <div>
                <h4 className="text-xs font-semibold text-[#475569] mb-2.5">
                  Daftar Item Pesanan
                </h4>
                {parsedHoldOrder && !parsedHoldOrder.parseError && parsedHoldOrder.items.length > 0 ? (
                  <div className="border border-[#E6EEF5] rounded-xl overflow-hidden">
                    <table className="w-full text-sm">
                      <thead className="bg-[#F4F8FB] text-xs text-[#475569] border-b border-[#E6EEF5]">
                        <tr>
                          <th className="py-2.5 px-3.5 text-left font-semibold">Item</th>
                          <th className="py-2.5 px-2.5 text-center font-semibold">Qty</th>
                          <th className="py-2.5 px-3.5 text-right font-semibold">Subtotal</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#EAF1F7]">
                        {parsedHoldOrder.items.map((item, idx) => (
                          <tr key={idx}>
                            <td className="py-2.5 px-3.5">
                              <span className="font-medium text-[#0F172A] block">{item.nama}</span>
                              <span className="text-xs text-[#64748B] font-mono tabular-nums">
                                {formatRupiah(item.harga)} / pcs
                              </span>
                              {item.add_ons && item.add_ons.length > 0 && (
                                <span className="block text-xs text-[#475569] mt-0.5">
                                  Add-on: {item.add_ons.map((a) => a.nama).join(', ')}
                                </span>
                              )}
                              {item.catatan && (
                                <span className="block text-xs text-[#0077AD] mt-0.5">
                                  Catatan: {item.catatan}
                                </span>
                              )}
                            </td>
                            <td className="py-2.5 px-2.5 text-center font-mono tabular-nums text-[#0F172A]">
                              {item.qty}
                            </td>
                            <td className="py-2.5 px-3.5 text-right font-mono tabular-nums font-semibold text-[#0F172A]">
                              {formatRupiah(item.subtotal)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="p-4 rounded-xl bg-[#F4F8FB] border border-[#E6EEF5] text-xs text-[#475569]">
                    <p className="font-medium text-[#0F172A] mb-1">
                      {parsedHoldOrder?.parseError
                        ? 'Format JSON item tidak standar'
                        : 'Tidak ada rincian item pada pesanan ini'}
                    </p>
                    {activeHoldOrder.items_json && (
                      <pre className="mt-2 p-2.5 bg-white border border-[#DCE7F0] rounded-lg font-mono text-[11px] overflow-x-auto text-[#0F172A]">
                        {activeHoldOrder.items_json}
                      </pre>
                    )}
                  </div>
                )}
              </div>

              <div className="pt-4 border-t border-[#E6EEF5] space-y-2 text-sm">
                <div className="flex items-center justify-between text-[#475569]">
                  <span>Total Porsi</span>
                  <span className="font-mono tabular-nums">
                    {formatNumber(
                      parsedHoldOrder?.items.reduce((sum, item) => sum + item.qty, 0) ?? 0
                    )}{' '}
                    item
                  </span>
                </div>
                <div className="flex items-center justify-between pt-2 border-t border-dashed border-[#CBD9E6] text-base font-bold text-[#0F172A]">
                  <span>Total Estimasi</span>
                  <span className="font-mono tabular-nums text-[#0077AD]">
                    {formatRupiah(
                      Number(activeHoldOrder.total_estimasi ?? activeHoldOrder.total ?? 0)
                    )}
                  </span>
                </div>
              </div>
            </div>

            <div className="px-6 py-4 bg-[#F4F8FB] border-t border-[#E6EEF5] flex items-center justify-between gap-3">
              <div>
                {userId && (
                  <button
                    type="button"
                    onClick={() => setDeleteHoldTarget(activeHoldOrder)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-red-700 bg-white hover:bg-red-50 border border-red-200 rounded-xl transition-colors"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Batalkan Pesanan
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={() => setSelectedHoldOrder(null)}
                className="px-5 py-2 text-sm font-semibold text-white bg-[#00A2E8] hover:bg-[#008AC7] rounded-xl transition-colors"
              >
                Tutup
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Shift Kasir Detail Modal */}
      {activeShiftDetail && activeShiftCashSummary && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0F172A]/45 backdrop-blur-[2px] no-print"
          role="dialog"
          aria-modal="true"
          aria-labelledby="shift-detail-modal-title"
          onClick={() => setSelectedShift(null)}
        >
          <div
            className="w-full max-w-md bg-white border border-[#DCE7F0] rounded-2xl shadow-xl overflow-hidden flex flex-col max-h-[90vh]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4 px-6 py-5 border-b border-[#E6EEF5]">
              <div>
                <div className="flex items-center gap-2">
                  <h3 id="shift-detail-modal-title" className="text-lg font-bold text-[#0F172A]">
                    Detail Shift Kasir
                  </h3>
                  <span
                    className={`px-2 py-0.5 text-xs font-semibold rounded-md border ${
                      activeShiftCashSummary.active
                        ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                        : 'bg-slate-100 text-slate-600 border-slate-200'
                    }`}
                  >
                    {activeShiftCashSummary.active ? 'AKTIF' : 'SELESAI'}
                  </span>
                </div>
                <p className="text-xs text-[#475569] mt-1">
                  {getShiftCashierName(activeShiftDetail, karyawan)}
                  {getShiftDeviceName(activeShiftDetail)
                    ? ` · ${getShiftDeviceName(activeShiftDetail)}`
                    : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedShift(null)}
                aria-label="Tutup detail shift kasir"
                className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#F4F8FB] transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto space-y-4">
              <div className="grid grid-cols-2 gap-4 text-sm pb-4 border-b border-[#E6EEF5]">
                <div>
                  <span className="text-xs text-[#64748B] block">Waktu Buka</span>
                  <span className="font-mono text-xs font-semibold text-[#0F172A]">
                    {formatDateTime(getShiftOpenTime(activeShiftDetail))}
                  </span>
                </div>
                <div>
                  <span className="text-xs text-[#64748B] block">
                    {getShiftCloseTime(activeShiftDetail) ? 'Waktu Tutup' : 'Durasi Berjalan'}
                  </span>
                  <span className="font-mono text-xs font-semibold text-[#0F172A]">
                    {getShiftCloseTime(activeShiftDetail)
                      ? formatDateTime(getShiftCloseTime(activeShiftDetail))
                      : formatElapsedDuration(getShiftOpenTime(activeShiftDetail))}
                  </span>
                </div>
              </div>

              <div className="space-y-2.5 text-sm">
                <div className="flex items-center justify-between text-[#475569]">
                  <span>Modal Awal</span>
                  <span className="font-mono tabular-nums font-semibold text-[#0F172A]">
                    {formatRupiah(activeShiftCashSummary.modalAwal)}
                  </span>
                </div>
                <div className="flex items-center justify-between text-[#475569]">
                  <span>Penjualan Tunai</span>
                  <span className="font-mono tabular-nums">
                    {formatRupiah(activeShiftCashSummary.penjualanTunai)}
                  </span>
                </div>
                <div className="flex items-center justify-between text-[#475569]">
                  <span>Penjualan Non-Tunai</span>
                  <span className="font-mono tabular-nums">
                    {formatRupiah(activeShiftCashSummary.penjualanNonTunai)}
                  </span>
                </div>
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[#475569]">
                    <span>Pengeluaran Kas Shift</span>
                    <span className="font-mono tabular-nums text-red-600">
                      -{formatRupiah(activeShiftCashSummary.pengeluaranShift)}
                    </span>
                  </div>
                  {activeShiftCashSummary.pengeluaranQrisShift > 0 && (
                    <div className="flex items-center justify-between text-[11px] text-[#64748B] pl-2">
                      <span>
                        Cash: {formatRupiah(activeShiftCashSummary.pengeluaranCashShift)} · QRIS:{' '}
                        {formatRupiah(activeShiftCashSummary.pengeluaranQrisShift)}
                      </span>
                      <span>(QRIS tidak potong laci tunai)</span>
                    </div>
                  )}
                </div>
                <div className="flex items-center justify-between pt-2 border-t border-[#E6EEF5] font-semibold text-[#0F172A]">
                  <span>Kas Akhir Sistem</span>
                  <span className="font-mono tabular-nums">
                    {formatRupiah(activeShiftCashSummary.kasAkhirSistem)}
                  </span>
                </div>
                <div className="flex items-center justify-between text-[#475569]">
                  <span>Kas Akhir Aktual</span>
                  <span className="font-mono tabular-nums font-semibold text-[#0F172A]">
                    {activeShiftCashSummary.kasAkhirAktual !== null
                      ? formatRupiah(activeShiftCashSummary.kasAkhirAktual)
                      : 'Berjalan'}
                  </span>
                </div>
                <div className="flex items-center justify-between pt-2 border-t border-dashed border-[#CBD9E6] font-semibold text-[#0F172A]">
                  <span>Total Penjualan Shift</span>
                  <span className="font-mono tabular-nums text-[#0077AD]">
                    {formatRupiah(activeShiftCashSummary.totalPenjualan)}
                  </span>
                </div>
                <div className="flex items-center justify-between pt-1 text-[#475569]">
                  <span>Selisih Kas</span>
                  <span
                    className={`font-mono tabular-nums font-semibold ${
                      activeShiftCashSummary.selisihKas === null
                        ? 'text-[#64748B]'
                        : activeShiftCashSummary.selisihKas < 0
                          ? 'text-red-600'
                          : 'text-emerald-700'
                    }`}
                  >
                    {activeShiftCashSummary.selisihKas === null
                      ? '-'
                      : activeShiftCashSummary.selisihKas === 0
                        ? 'Rp 0 (Pas)'
                        : `${activeShiftCashSummary.selisihKas > 0 ? '+' : ''}${formatRupiah(
                            activeShiftCashSummary.selisihKas
                          )}`}
                  </span>
                </div>
              </div>

              {activeShiftDetail.catatan && (
                <div className="p-3.5 rounded-xl bg-[#F4F8FB] border border-[#DCE7F0] text-xs text-[#0F172A]">
                  <span className="font-semibold text-[#475569] block mb-0.5">Catatan Shift</span>
                  <span>{activeShiftDetail.catatan}</span>
                </div>
              )}
            </div>

            <div className="px-6 py-4 bg-[#F4F8FB] border-t border-[#E6EEF5] flex items-center justify-between gap-3">
              {activeShiftCashSummary.active && userId ? (
                <button
                  type="button"
                  onClick={() => setCloseShiftTarget(activeShiftDetail)}
                  className="px-4 py-2 text-sm font-semibold text-white bg-red-600 hover:bg-red-700 rounded-xl transition-colors"
                >
                  Tutup Shift
                </button>
              ) : (
                <span />
              )}
              <button
                type="button"
                onClick={() => setSelectedShift(null)}
                className="px-5 py-2 text-sm font-semibold text-white bg-[#00A2E8] hover:bg-[#008AC7] rounded-xl transition-colors"
              >
                Tutup
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Cash Expense Confirmation */}
      <ConfirmModal
        open={Boolean(deleteExpenseTarget)}
        title="Hapus Pengeluaran Kas?"
        description={`Pengeluaran "${deleteExpenseTarget?.keterangan ?? ''}" senilai ${formatRupiah(
          deleteExpenseTarget ? getExpenseAmount(deleteExpenseTarget) : 0
        )} akan dihapus dari laporan.`}
        confirmLabel="Ya, Hapus"
        loading={deletingExpense}
        onConfirm={handleConfirmDeleteExpense}
        onCancel={() => setDeleteExpenseTarget(null)}
      />

      {/* Delete Waste Log Confirmation */}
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

      {/* Delete Hold Order Confirmation */}
      <ConfirmModal
        open={Boolean(deleteHoldTarget)}
        title="Batalkan Pesanan Aktif?"
        description={`Pesanan tertahan atas nama "${
          deleteHoldTarget?.nama_pelanggan ||
          deleteHoldTarget?.nomor_meja ||
          deleteHoldTarget?.meja ||
          'Pelanggan'
        }" akan dihapus dari antrian open bill.`}
        confirmLabel="Ya, Batalkan Pesanan"
        loading={deletingHold}
        onConfirm={handleConfirmDeleteHold}
        onCancel={() => setDeleteHoldTarget(null)}
      />

      {/* Force Close Stuck Active Shift Confirmation */}
      <ConfirmModal
        open={Boolean(closeShiftTarget)}
        title="Tutup Shift Kasir Ini?"
        description={`Shift atas nama "${
          closeShiftTarget ? getShiftCashierName(closeShiftTarget, karyawan) : 'Kasir'
        }" akan ditandai selesai sekarang di cloud sehingga tidak lagi berstatus AKTIF.`}
        confirmLabel="Ya, Tutup Shift"
        loading={closingShift}
        onConfirm={handleConfirmCloseShift}
        onCancel={() => setCloseShiftTarget(null)}
      />
    </div>
  );
}
