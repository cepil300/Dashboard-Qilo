import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  Banknote,
  Building2,
  Check,
  CheckCircle2,
  Copy,
  CreditCard,
  DatabaseBackup,
  Download,
  Edit3,
  ExternalLink,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Loader2,
  Percent,
  Printer,
  QrCode,
  RefreshCw,
  Save,
  Search,
  ShieldCheck,
  Smartphone,
  Store,
  Trash2,
  User,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import {
  adaptiveMutate,
  deleteRecord,
  fetchPengaturanToko,
  generateCloudId,
  generateLocalId,
  getErrorMessage,
  savePengaturanToko,
  updateRecordExact,
  type AddOn,
  type BahanBaku,
  type HoldOrder,
  type Karyawan,
  type Kategori,
  type LogStok,
  type MenuAddOnCrossRef,
  type MenuItem,
  type PengeluaranKas,
  type Profile,
  type ResepAddOn,
  type ResepMenu,
  type ShiftKasir,
  type Transaksi,
  type WasteLog,
} from '../lib/supabase';
import { downloadJsonBackup, formatRupiah } from '../utils/format';
import { ConfirmModal } from './ConfirmModal';

interface SettingsPageProps {
  userId: string;
  userEmail: string;
  profile: Profile | null;
  karyawan?: Karyawan[];
  kategoriList?: Kategori[];
  menus: MenuItem[];
  bahanBaku: BahanBaku[];
  resepMenu?: ResepMenu[];
  addOns?: AddOn[];
  resepAddOn?: ResepAddOn[];
  menuAddOns?: MenuAddOnCrossRef[];
  transaksi: Transaksi[];
  pengeluaranKas?: PengeluaranKas[];
  wasteLog?: WasteLog[];
  shiftKasir?: ShiftKasir[];
  logStok?: LogStok[];
  holdOrders?: HoldOrder[];
  onProfileUpdated: () => Promise<void>;
  onNotify: (type: 'success' | 'error' | 'info', message: string) => void;
}

type SettingsTab = 'toko' | 'pembayaran' | 'karyawan' | 'online_sync';
type KaryawanRole = 'KASIR' | 'ADMIN' | 'OWNER';

interface KaryawanFormState {
  id: string | null;
  cloud_id: string | null;
  local_id: number | null;
  nama: string;
  peran: KaryawanRole;
  pin: string;
  aktif: boolean;
}

interface ExtendedSettingsCache {
  pajak_inklusif?: boolean;
  service_inklusif?: boolean;
  metode_tunai_aktif?: boolean;
  metode_qris_aktif?: boolean;
  metode_transfer_aktif?: boolean;
  qris_payload?: string;
  bank_nama?: string;
  bank_no_rekening?: string;
  bank_atas_nama?: string;
  online_menu_aktif?: boolean;
  online_catatan_aktif?: boolean;
  online_meja_wajib?: boolean;
  online_catatan_aturan?: string;
}

const EMPTY_KARYAWAN: KaryawanFormState = {
  id: null,
  cloud_id: null,
  local_id: null,
  nama: '',
  peran: 'KASIR',
  pin: '',
  aktif: true,
};

const BANK_SUGGESTIONS = [
  'BCA',
  'Bank Mandiri',
  'BRI',
  'BNI',
  'BSI',
  'CIMB Niaga',
  'SeaBank',
  'Bank Jago',
  'Permata Bank',
];

function getExtCacheKey(userId: string): string {
  return `qilo_store_settings_ext:${userId}`;
}

function readExtCache(userId: string): ExtendedSettingsCache {
  if (typeof window === 'undefined' || !userId) return {};
  try {
    const raw = window.localStorage.getItem(getExtCacheKey(userId));
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as ExtendedSettingsCache) : {};
  } catch {
    return {};
  }
}

function writeExtCache(userId: string, cache: ExtendedSettingsCache): void {
  if (typeof window === 'undefined' || !userId) return;
  try {
    window.localStorage.setItem(getExtCacheKey(userId), JSON.stringify(cache));
  } catch {
    // Abaikan jika storage penuh / mode privat
  }
}

function normalizeRole(rawRole: string | null | undefined): KaryawanRole {
  const upper = (rawRole ?? 'KASIR').trim().toUpperCase();
  if (upper === 'OWNER' || upper === 'PEMILIK') return 'OWNER';
  if (upper === 'ADMIN' || upper === 'MANAGER' || upper === 'SUPERVISOR') return 'ADMIN';
  return 'KASIR';
}

function pickFirstString(...values: Array<string | null | undefined>): string {
  for (const v of values) {
    if (typeof v === 'string') return v;
  }
  return '';
}

function pickFirstBoolean(defaultValue: boolean, ...values: Array<boolean | null | undefined>): boolean {
  for (const v of values) {
    if (typeof v === 'boolean') return v;
  }
  return defaultValue;
}

function parseTaxModeInklusif(
  boolVal: boolean | null | undefined,
  modeStr: string | null | undefined,
  fallback: boolean
): boolean {
  if (typeof boolVal === 'boolean') return boolVal;
  if (typeof modeStr === 'string' && modeStr.trim()) {
    return modeStr.trim().toUpperCase().includes('INKLUSIF');
  }
  return fallback;
}

interface QrisParseResult {
  hasContent: boolean;
  isValidPrefix: boolean;
  hasCrcTag: boolean;
  merchantName: string | null;
  merchantCity: string | null;
  isDynamicFlag: boolean;
}

function parseQrisEmvPreview(rawPayload: string): QrisParseResult {
  const payload = rawPayload.trim();
  if (!payload) {
    return {
      hasContent: false,
      isValidPrefix: false,
      hasCrcTag: false,
      merchantName: null,
      merchantCity: null,
      isDynamicFlag: false,
    };
  }

  const isValidPrefix = payload.startsWith('000201');
  let merchantName: string | null = null;
  let merchantCity: string | null = null;
  let hasCrcTag = false;
  let isDynamicFlag = false;

  let idx = 0;
  let safety = 0;
  while (idx + 4 <= payload.length && safety < 80) {
    safety += 1;
    const tag = payload.slice(idx, idx + 2);
    const lenStr = payload.slice(idx + 2, idx + 4);
    if (!/^\d{2}$/.test(lenStr)) break;
    const len = Number(lenStr);
    const valStart = idx + 4;
    const valEnd = valStart + len;
    if (valEnd > payload.length) break;
    const value = payload.slice(valStart, valEnd);

    if (tag === '01' && value === '12') isDynamicFlag = true;
    if (tag === '59' && value.trim()) merchantName = value.trim();
    if (tag === '60' && value.trim()) merchantCity = value.trim();
    if (tag === '63' && len === 4) hasCrcTag = true;

    idx = valEnd;
  }

  return {
    hasContent: true,
    isValidPrefix,
    hasCrcTag,
    merchantName,
    merchantCity,
    isDynamicFlag,
  };
}

function ToggleRow({
  label,
  description,
  checked,
  onChange,
}: {
  label: string;
  description?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl bg-[#F4F8FB] border border-[#E6EEF5]">
      <div className="min-w-0">
        <span className="text-xs sm:text-sm font-medium text-[#0F172A] block">{label}</span>
        {description && <span className="text-[11px] text-[#64748B] block mt-0.5">{description}</span>}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={`relative inline-flex h-5 w-10 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors ${
          checked ? 'bg-[#00A2E8]' : 'bg-[#CBD5E1]'
        }`}
      >
        <span
          className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow-sm transition-transform ${
            checked ? 'translate-x-5' : 'translate-x-0'
          }`}
        />
      </button>
    </div>
  );
}

export function SettingsPage({
  userId,
  userEmail,
  profile,
  karyawan = [],
  kategoriList = [],
  menus,
  bahanBaku,
  resepMenu = [],
  addOns = [],
  resepAddOn = [],
  menuAddOns = [],
  transaksi,
  pengeluaranKas = [],
  wasteLog = [],
  shiftKasir = [],
  logStok = [],
  holdOrders = [],
  onProfileUpdated,
  onNotify,
}: SettingsPageProps) {
  const [activeTab, setActiveTab] = useState<SettingsTab>('toko');
  const [remoteTokoRow, setRemoteTokoRow] = useState<Partial<Profile> | null>(null);

  // Tab 1: Profil Toko & Tampilan Struk
  const [namaPemilik, setNamaPemilik] = useState('');
  const [namaToko, setNamaToko] = useState('');
  const [taglineToko, setTaglineToko] = useState('');
  const [alamatToko, setAlamatToko] = useState('');
  const [teleponToko, setTeleponToko] = useState('');
  const [footerStruk, setFooterStruk] = useState('');
  const [lebarKertas, setLebarKertas] = useState<'58mm' | '80mm'>('58mm');

  const [tampilkanTagline, setTampilkanTagline] = useState(true);
  const [tampilkanAlamat, setTampilkanAlamat] = useState(true);
  const [tampilkanTelepon, setTampilkanTelepon] = useState(true);
  const [tampilkanKasir, setTampilkanKasir] = useState(true);
  const [tampilkanFooter, setTampilkanFooter] = useState(true);

  // Tab 2: Pajak, Service Charge & Metode Pembayaran
  const [pajakAktif, setPajakAktif] = useState(false);
  const [pajakPersen, setPajakPersen] = useState('10');
  const [pajakInklusif, setPajakInklusif] = useState(false);

  const [serviceAktif, setServiceAktif] = useState(false);
  const [servicePersen, setServicePersen] = useState('5');
  const [serviceInklusif, setServiceInklusif] = useState(false);

  const [metodeTunaiAktif, setMetodeTunaiAktif] = useState(true);
  const [metodeQrisAktif, setMetodeQrisAktif] = useState(true);
  const [metodeTransferAktif, setMetodeTransferAktif] = useState(true);
  const [qrisPayload, setQrisPayload] = useState('');
  const [bankNama, setBankNama] = useState('');
  const [bankNoRekening, setBankNoRekening] = useState('');
  const [bankAtasNama, setBankAtasNama] = useState('');

  // Tab 3: Keamanan Owner & Manajemen Karyawan
  const [pinOwner, setPinOwner] = useState('123456');
  const [pertanyaanKeamanan, setPertanyaanKeamanan] = useState('');
  const [jawabanKeamanan, setJawabanKeamanan] = useState('');
  const [showOwnerPin, setShowOwnerPin] = useState(false);

  const [empSearch, setEmpSearch] = useState('');
  const [revealedEmpPins, setRevealedEmpPins] = useState<Record<string, boolean>>({});
  const [empModalOpen, setEmpModalOpen] = useState(false);
  const [empForm, setEmpForm] = useState<KaryawanFormState>(EMPTY_KARYAWAN);
  const [showEmpModalPin, setShowEmpModalPin] = useState(false);
  const [savingEmp, setSavingEmp] = useState(false);
  const [togglingEmpId, setTogglingEmpId] = useState<string | null>(null);
  const [deleteEmpTarget, setDeleteEmpTarget] = useState<Karyawan | null>(null);
  const [deletingEmp, setDeletingEmp] = useState(false);

  // Tab 4: Online QR Menu & Sinkronisasi
  const [onlineMenuAktif, setOnlineMenuAktif] = useState(true);
  const [onlineCatatanAktif, setOnlineCatatanAktif] = useState(true);
  const [onlineMejaWajib, setOnlineMejaWajib] = useState(false);
  const [onlineCatatanAturan, setOnlineCatatanAturan] = useState('');
  const [copiedStoreId, setCopiedStoreId] = useState(false);
  const [copiedMenuLink, setCopiedMenuLink] = useState(false);

  const [saving, setSaving] = useState(false);

  // Tarik pengaturan_toko bila tersedia di Supabase
  useEffect(() => {
    let active = true;
    if (!userId) return;
    fetchPengaturanToko(userId)
      .then((row) => {
        if (active) setRemoteTokoRow(row);
      })
      .catch(() => {
        if (active) setRemoteTokoRow(null);
      });
    return () => {
      active = false;
    };
  }, [userId, profile?.updated_at]);

  // Hydrate semua field pengaturan dari remoteTokoRow + profile + cache lokal
  useEffect(() => {
    const ext = readExtCache(userId);
    const merged: Partial<Profile> = {
      ...(profile ?? {}),
      ...(remoteTokoRow ?? {}),
    };

    setNamaPemilik(merged.nama_pemilik || '');
    setNamaToko(merged.nama_toko || '');
    setTaglineToko(pickFirstString(merged.header_struk, merged.tagline_toko));
    setAlamatToko(merged.alamat_toko || '');
    setTeleponToko(merged.telepon_toko || '');
    setFooterStruk(merged.footer_struk || '');
    setLebarKertas(String(merged.lebar_kertas_struk ?? '').includes('80') ? '80mm' : '58mm');

    setTampilkanTagline(merged.tampilkan_tagline ?? true);
    setTampilkanAlamat(merged.tampilkan_alamat ?? true);
    setTampilkanTelepon(merged.tampilkan_telepon ?? true);
    setTampilkanKasir(merged.tampilkan_kasir ?? true);
    setTampilkanFooter(merged.tampilkan_footer ?? true);

    setPajakAktif(Boolean(merged.pajak_aktif));
    setPajakPersen(String(merged.pajak_persen ?? 10));
    setPajakInklusif(
      parseTaxModeInklusif(merged.pajak_inklusif, merged.mode_pajak, ext.pajak_inklusif ?? false)
    );

    setServiceAktif(Boolean(merged.service_aktif));
    setServicePersen(String(merged.service_persen ?? 5));
    setServiceInklusif(
      parseTaxModeInklusif(
        merged.service_inklusif,
        merged.mode_service,
        ext.service_inklusif ?? false
      )
    );

    setMetodeTunaiAktif(
      pickFirstBoolean(
        ext.metode_tunai_aktif ?? true,
        merged.metode_tunai_aktif,
        merged.tunai_aktif
      )
    );
    setMetodeQrisAktif(
      pickFirstBoolean(ext.metode_qris_aktif ?? true, merged.metode_qris_aktif, merged.qris_aktif)
    );
    setMetodeTransferAktif(
      pickFirstBoolean(
        ext.metode_transfer_aktif ?? true,
        merged.metode_transfer_aktif,
        merged.transfer_aktif
      )
    );

    setQrisPayload(
      pickFirstString(
        merged.qris_payload,
        merged.payload_qris,
        merged.qris_merchant_payload,
        merged.qris_static,
        ext.qris_payload
      )
    );
    setBankNama(pickFirstString(merged.bank_nama, merged.nama_bank, ext.bank_nama));
    setBankNoRekening(
      pickFirstString(merged.bank_no_rekening, merged.no_rekening, ext.bank_no_rekening)
    );
    setBankAtasNama(
      pickFirstString(merged.bank_atas_nama, merged.atas_nama_rekening, ext.bank_atas_nama)
    );

    setPinOwner(merged.pin_owner || merged.owner_pin || '123456');
    setPertanyaanKeamanan(merged.pertanyaan_keamanan || '');
    setJawabanKeamanan(merged.jawaban_keamanan || '');

    setOnlineMenuAktif(
      pickFirstBoolean(
        ext.online_menu_aktif ?? true,
        merged.online_menu_aktif,
        merged.online_order_aktif
      )
    );
    setOnlineCatatanAktif(
      pickFirstBoolean(ext.online_catatan_aktif ?? true, merged.online_catatan_aktif)
    );
    setOnlineMejaWajib(
      pickFirstBoolean(ext.online_meja_wajib ?? false, merged.online_meja_wajib)
    );
    setOnlineCatatanAturan(
      pickFirstString(
        merged.online_catatan_aturan,
        merged.online_catatan_placeholder,
        ext.online_catatan_aturan
      )
    );
  }, [userId, profile, remoteTokoRow]);

  const storeIdDisplay = (profile?.store_id || userId || '').trim();

  const digitalMenuUrl = useMemo(() => {
    const origin =
      typeof window !== 'undefined' && window.location.origin
        ? window.location.origin
        : 'https://dashboard.qilopos.web.id';
    const url = new URL(origin);
    url.searchParams.set('menu', userId);
    return url.toString();
  }, [userId]);

  const qrisPreview = useMemo(() => parseQrisEmvPreview(qrisPayload), [qrisPayload]);

  const taxPreview = useMemo(() => {
    const base = 50000;
    const pPct = pajakAktif ? Math.max(0, Math.min(100, Number(pajakPersen) || 0)) : 0;
    const sPct = serviceAktif ? Math.max(0, Math.min(100, Number(servicePersen) || 0)) : 0;

    let extraService = 0;
    let includedService = 0;
    if (sPct > 0) {
      if (serviceInklusif) {
        includedService = Math.round(base - base / (1 + sPct / 100));
      } else {
        extraService = Math.round((base * sPct) / 100);
      }
    }

    let extraPajak = 0;
    let includedPajak = 0;
    const taxBase = base + extraService;
    if (pPct > 0) {
      if (pajakInklusif) {
        includedPajak = Math.round(base - base / (1 + pPct / 100));
      } else {
        extraPajak = Math.round((taxBase * pPct) / 100);
      }
    }

    return {
      base,
      pPct,
      sPct,
      extraService,
      includedService,
      extraPajak,
      includedPajak,
      total: base + extraService + extraPajak,
    };
  }, [pajakAktif, pajakPersen, pajakInklusif, serviceAktif, servicePersen, serviceInklusif]);

  const filteredKaryawan = useMemo(() => {
    const q = empSearch.trim().toLowerCase();
    return karyawan.filter((emp) => {
      if (!q) return true;
      const role = normalizeRole(emp.peran ?? emp.role ?? emp.jabatan);
      return (emp.nama || '').toLowerCase().includes(q) || role.toLowerCase().includes(q);
    });
  }, [karyawan, empSearch]);

  const karyawanStats = useMemo(() => {
    let activeCount = 0;
    let kasirCount = 0;
    let adminOwnerCount = 0;
    for (const emp of karyawan) {
      const isAct = emp.aktif ?? emp.is_active ?? true;
      if (isAct) activeCount += 1;
      const role = normalizeRole(emp.peran ?? emp.role ?? emp.jabatan);
      if (role === 'KASIR') kasirCount += 1;
      else adminOwnerCount += 1;
    }
    return { total: karyawan.length, activeCount, kasirCount, adminOwnerCount };
  }, [karyawan]);

  const duplicatePinOwnerOrStaff = useMemo(() => {
    const pin = empForm.pin.trim();
    if (!/^\d{4,6}$/.test(pin)) return null;
    const clash = karyawan.find(
      (k) => k.id !== empForm.id && (k.aktif ?? k.is_active ?? true) && (k.pin || '').trim() === pin
    );
    return clash ? clash.nama : null;
  }, [empForm.id, empForm.pin, karyawan]);

  const persistAllSettings = useCallback(async () => {
    const trimmedStore = namaToko.trim();
    const trimmedPin = (pinOwner.trim() || '123456').trim();

    if (!trimmedStore) {
      setActiveTab('toko');
      onNotify('error', 'Nama toko tidak boleh kosong.');
      return;
    }

    if (!/^\d{6}$/.test(trimmedPin)) {
      setActiveTab('karyawan');
      onNotify('error', 'PIN Owner harus terdiri dari tepat 6 digit angka.');
      return;
    }

    if (!metodeTunaiAktif && !metodeQrisAktif && !metodeTransferAktif) {
      setActiveTab('pembayaran');
      onNotify('error', 'Aktifkan minimal satu metode pembayaran (Tunai, QRIS, atau Transfer).');
      return;
    }

    if (metodeTransferAktif && bankNoRekening.trim() && !bankNama.trim()) {
      setActiveTab('pembayaran');
      onNotify('error', 'Isi Nama Bank jika Nomor Rekening Transfer diisi.');
      return;
    }

    const pajakVal = Math.max(0, Math.min(100, Number(pajakPersen) || 0));
    const serviceVal = Math.max(0, Math.min(100, Number(servicePersen) || 0));
    const lebarKertasValue =
      typeof profile?.lebar_kertas_struk === 'number'
        ? lebarKertas === '80mm'
          ? 80
          : 58
        : lebarKertas;

    const cleanQris = qrisPayload.trim() || null;
    const cleanBankNama = bankNama.trim() || null;
    const cleanBankRek = bankNoRekening.trim() || null;
    const cleanBankAn = bankAtasNama.trim() || null;
    const cleanHeaderStruk = taglineToko.trim() || null;
    const cleanOnlineAturan = onlineCatatanAturan.trim() || null;

    const fields: Record<string, unknown> = {
      ...(userEmail ? { email: userEmail } : {}),
      nama_pemilik: namaPemilik.trim() || null,
      nama_toko: trimmedStore,
      tagline_toko: cleanHeaderStruk,
      header_struk: cleanHeaderStruk,
      alamat_toko: alamatToko.trim() || null,
      telepon_toko: teleponToko.trim() || null,
      footer_struk: footerStruk.trim() || null,
      lebar_kertas_struk: lebarKertasValue,
      tampilkan_tagline: tampilkanTagline,
      tampilkan_alamat: tampilkanAlamat,
      tampilkan_telepon: tampilkanTelepon,
      tampilkan_kasir: tampilkanKasir,
      tampilkan_footer: tampilkanFooter,
      pajak_aktif: pajakAktif,
      pajak_persen: pajakVal,
      pajak_inklusif: pajakInklusif,
      mode_pajak: pajakInklusif ? 'INKLUSIF' : 'EKSKLUSIF',
      service_aktif: serviceAktif,
      service_persen: serviceVal,
      service_inklusif: serviceInklusif,
      mode_service: serviceInklusif ? 'INKLUSIF' : 'EKSKLUSIF',
      metode_tunai_aktif: metodeTunaiAktif,
      metode_qris_aktif: metodeQrisAktif,
      metode_transfer_aktif: metodeTransferAktif,
      qris_payload: cleanQris,
      bank_nama: cleanBankNama,
      bank_no_rekening: cleanBankRek,
      bank_atas_nama: cleanBankAn,
      online_menu_aktif: onlineMenuAktif,
      online_catatan_aktif: onlineCatatanAktif,
      online_meja_wajib: onlineMejaWajib,
      online_catatan_aturan: cleanOnlineAturan,
      pin_owner: trimmedPin,
      owner_pin: trimmedPin,
      pertanyaan_keamanan: pertanyaanKeamanan.trim() || null,
      jawaban_keamanan: jawabanKeamanan.trim() || null,
      updated_at: new Date().toISOString(),
    };

    writeExtCache(userId, {
      pajak_inklusif: pajakInklusif,
      service_inklusif: serviceInklusif,
      metode_tunai_aktif: metodeTunaiAktif,
      metode_qris_aktif: metodeQrisAktif,
      metode_transfer_aktif: metodeTransferAktif,
      qris_payload: qrisPayload.trim(),
      bank_nama: bankNama.trim(),
      bank_no_rekening: bankNoRekening.trim(),
      bank_atas_nama: bankAtasNama.trim(),
      online_menu_aktif: onlineMenuAktif,
      online_catatan_aktif: onlineCatatanAktif,
      online_meja_wajib: onlineMejaWajib,
      online_catatan_aturan: onlineCatatanAturan.trim(),
    });

    setSaving(true);
    try {
      const { savedToPengaturanToko } = await savePengaturanToko(userId, fields);
      const freshTokoRow = await fetchPengaturanToko(userId);
      setRemoteTokoRow(freshTokoRow);
      await onProfileUpdated();
      onNotify(
        'success',
        savedToPengaturanToko
          ? 'Semua pengaturan toko & struk berhasil disimpan dan disinkronkan ke cloud.'
          : 'Semua pengaturan toko berhasil disimpan ke Supabase.'
      );
    } catch (err: unknown) {
      onNotify('error', getErrorMessage(err, 'Gagal menyimpan pengaturan toko.'));
    } finally {
      setSaving(false);
    }
  }, [
    userId,
    userEmail,
    profile?.lebar_kertas_struk,
    namaPemilik,
    namaToko,
    taglineToko,
    alamatToko,
    teleponToko,
    footerStruk,
    lebarKertas,
    tampilkanTagline,
    tampilkanAlamat,
    tampilkanTelepon,
    tampilkanKasir,
    tampilkanFooter,
    pajakAktif,
    pajakPersen,
    pajakInklusif,
    serviceAktif,
    servicePersen,
    serviceInklusif,
    metodeTunaiAktif,
    metodeQrisAktif,
    metodeTransferAktif,
    qrisPayload,
    bankNama,
    bankNoRekening,
    bankAtasNama,
    onlineMenuAktif,
    onlineCatatanAktif,
    onlineMejaWajib,
    onlineCatatanAturan,
    pinOwner,
    pertanyaanKeamanan,
    jawabanKeamanan,
    onProfileUpdated,
    onNotify,
  ]);

  const handleSubmitForm = async (e: FormEvent) => {
    e.preventDefault();
    await persistAllSettings();
  };

  // Karyawan CRUD handlers
  const openAddEmployee = () => {
    setEmpForm(EMPTY_KARYAWAN);
    setShowEmpModalPin(true);
    setEmpModalOpen(true);
  };

  const openEditEmployee = (emp: Karyawan) => {
    setEmpForm({
      id: emp.id,
      cloud_id: emp.cloud_id ?? null,
      local_id: emp.local_id ?? null,
      nama: emp.nama || '',
      peran: normalizeRole(emp.peran ?? emp.role ?? emp.jabatan),
      pin: emp.pin || '',
      aktif: emp.aktif ?? emp.is_active ?? true,
    });
    setShowEmpModalPin(false);
    setEmpModalOpen(true);
  };

  const handleSaveEmployee = async (e: FormEvent) => {
    e.preventDefault();
    const nama = empForm.nama.trim();
    const pin = empForm.pin.trim();
    if (!nama) {
      onNotify('error', 'Nama kasir / karyawan tidak boleh kosong.');
      return;
    }
    if (!/^\d{4,6}$/.test(pin)) {
      onNotify('error', 'PIN akses kasir harus terdiri dari 4 hingga 6 digit angka.');
      return;
    }

    setSavingEmp(true);
    try {
      const nowIso = new Date().toISOString();
      const cloudId = empForm.cloud_id || empForm.id || generateCloudId();
      const localId = empForm.local_id ?? generateLocalId();
      const targetId = empForm.id ?? cloudId;

      if (empForm.id) {
        await updateRecordExact(
          'karyawan',
          { id: empForm.id, cloud_id: empForm.cloud_id, local_id: empForm.local_id },
          userId,
          {
            cloud_id: cloudId,
            local_id: localId,
            nama,
            peran: empForm.peran,
            pin,
            aktif: empForm.aktif,
            is_active: empForm.aktif,
            updated_at: nowIso,
          }
        );
      } else {
        await adaptiveMutate('insert', 'karyawan', {
          id: targetId,
          cloud_id: cloudId,
          local_id: localId,
          user_id: userId,
          nama,
          peran: empForm.peran,
          pin,
          aktif: empForm.aktif,
          is_active: empForm.aktif,
          updated_at: nowIso,
        });
      }

      await onProfileUpdated();
      setEmpModalOpen(false);
      onNotify(
        'success',
        empForm.id
          ? `Data kasir "${nama}" berhasil diperbarui.`
          : `Kasir baru "${nama}" berhasil ditambahkan.`
      );
    } catch (err: unknown) {
      onNotify('error', getErrorMessage(err, 'Gagal menyimpan data karyawan.'));
    } finally {
      setSavingEmp(false);
    }
  };

  const handleToggleEmployeeActive = async (emp: Karyawan) => {
    const currentActive = emp.aktif ?? emp.is_active ?? true;
    const nextActive = !currentActive;
    setTogglingEmpId(emp.id);
    try {
      await updateRecordExact(
        'karyawan',
        { id: emp.id, cloud_id: emp.cloud_id, local_id: emp.local_id },
        userId,
        {
          cloud_id: emp.cloud_id ?? emp.id,
          local_id: emp.local_id ?? generateLocalId(),
          aktif: nextActive,
          is_active: nextActive,
          updated_at: new Date().toISOString(),
        }
      );
      await onProfileUpdated();
      onNotify(
        'success',
        `Akses kasir "${emp.nama}" ${nextActive ? 'diaktifkan' : 'dinonaktifkan'}.`
      );
    } catch (err: unknown) {
      onNotify('error', getErrorMessage(err, 'Gagal mengubah status karyawan.'));
    } finally {
      setTogglingEmpId(null);
    }
  };

  const handleConfirmDeleteEmployee = async () => {
    if (!deleteEmpTarget) return;
    setDeletingEmp(true);
    try {
      await deleteRecord('karyawan', deleteEmpTarget, userId);
      await onProfileUpdated();
      onNotify('success', `Karyawan "${deleteEmpTarget.nama}" berhasil dihapus.`);
      setDeleteEmpTarget(null);
    } catch (err: unknown) {
      onNotify('error', getErrorMessage(err, 'Gagal menghapus karyawan.'));
    } finally {
      setDeletingEmp(false);
    }
  };

  const handleCopyText = async (
    value: string,
    successMsg: string,
    setFlag: (val: boolean) => void
  ) => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setFlag(true);
      onNotify('success', successMsg);
      setTimeout(() => setFlag(false), 2000);
    } catch {
      onNotify('error', 'Gagal menyalin ke clipboard.');
    }
  };

  const handleBackupJson = () => {
    downloadJsonBackup({
      exported_at: new Date().toISOString(),
      user_email: userEmail,
      profile: profile
        ? { ...profile, ...(remoteTokoRow ?? {}), store_id: storeIdDisplay }
        : null,
      karyawan,
      kategori: kategoriList,
      menus,
      bahan_baku: bahanBaku,
      resep_menu: resepMenu,
      add_ons: addOns,
      resep_add_on: resepAddOn,
      menu_add_on_cross_ref: menuAddOns,
      transaksi,
      pengeluaran_kas: pengeluaranKas,
      waste_log: wasteLog,
      shift_kasir: shiftKasir,
      log_stok: logStok,
      hold_orders: holdOrders,
    });
    onNotify('success', 'File backup database JSON lengkap berhasil diunduh.');
  };

  const footerLines = footerStruk
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

  return (
    <div className="space-y-6 max-w-6xl">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-[#0F172A] tracking-tight">Pengaturan Toko</h1>
          <p className="text-sm text-[#475569] mt-1">
            Atur profil &amp; struk, pajak &amp; pembayaran QRIS teks, manajemen kasir/PIN, serta kontrol Online QR Menu.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void persistAllSettings()}
          disabled={saving}
          className="inline-flex items-center justify-center gap-2 px-5 py-2.5 bg-[#00A2E8] hover:bg-[#008AC7] text-white text-sm font-semibold rounded-xl transition-colors whitespace-nowrap shrink-0 self-start sm:self-auto disabled:opacity-60"
        >
          {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
          Simpan Pengaturan
        </button>
      </div>

      {/* Sub-Tabs Navigation */}
      <div className="bg-white border border-[#DCE7F0] rounded-2xl p-1.5 flex flex-wrap items-center gap-1">
        {(
          [
            {
              id: 'toko',
              label: 'Profil Toko & Struk',
              icon: Store,
            },
            {
              id: 'pembayaran',
              label: 'Pajak & Pembayaran',
              icon: CreditCard,
            },
            {
              id: 'karyawan',
              label: 'Kasir & PIN Staf',
              icon: Users,
              badge: karyawan.length,
            },
            {
              id: 'online_sync',
              label: 'QR Menu & Sinkronisasi',
              icon: Globe,
            },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex items-center gap-2 px-3.5 py-2 text-xs sm:text-sm font-semibold rounded-xl transition-colors ${
                active
                  ? 'bg-[#00A2E8] text-white'
                  : 'text-[#475569] hover:text-[#0F172A] hover:bg-[#F4F8FB]'
              }`}
            >
              <Icon className="w-4 h-4 shrink-0" />
              <span>{tab.label}</span>
              {'badge' in tab && (
                <span
                  className={`px-1.5 py-0.5 text-[11px] font-mono rounded-md ${
                    active ? 'bg-white/20 text-white' : 'bg-[#F4F8FB] text-[#0077AD]'
                  }`}
                >
                  {tab.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* TAB 1: PROFIL TOKO & TAMPILAN STRUK */}
      {activeTab === 'toko' && (
        <form onSubmit={handleSubmitForm} className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          <div className="xl:col-span-7 space-y-6">
            {/* Identitas Toko */}
            <section className="bg-white border border-[#DCE7F0] rounded-2xl p-6 space-y-5">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-[#E8F7FE] border border-[#CBEAF9] flex items-center justify-center shrink-0 text-[#00A2E8]">
                  <Store className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-base font-semibold text-[#0F172A]">Identitas Toko</h2>
                  <p className="text-xs text-[#475569] mt-0.5">
                    Data utama kedai yang tampil pada aplikasi kasir Android, struk cetak, dan katalog online.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label
                    htmlFor="settings-nama-toko"
                    className="block text-sm font-medium text-[#0F172A] mb-1.5"
                  >
                    Nama Toko / Kedai
                  </label>
                  <div className="relative">
                    <Store className="w-4 h-4 text-[#64748B] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="settings-nama-toko"
                      type="text"
                      required
                      value={namaToko}
                      onChange={(e) => setNamaToko(e.target.value)}
                      placeholder="Nama kedai kopi Anda"
                      className="w-full pl-10 pr-4 py-2.5 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm text-[#0F172A] focus:outline-none focus:bg-white focus:border-[#00A2E8]"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="settings-nama-pemilik"
                    className="block text-sm font-medium text-[#0F172A] mb-1.5"
                  >
                    Nama Pemilik Toko
                  </label>
                  <div className="relative">
                    <User className="w-4 h-4 text-[#64748B] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="settings-nama-pemilik"
                      type="text"
                      value={namaPemilik}
                      onChange={(e) => setNamaPemilik(e.target.value)}
                      placeholder="Contoh: Budi Santoso"
                      className="w-full pl-10 pr-4 py-2.5 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm text-[#0F172A] focus:outline-none focus:bg-white focus:border-[#00A2E8]"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="settings-telepon"
                    className="block text-sm font-medium text-[#0F172A] mb-1.5"
                  >
                    Nomor Telepon / WhatsApp
                  </label>
                  <input
                    id="settings-telepon"
                    type="text"
                    value={teleponToko}
                    onChange={(e) => setTeleponToko(e.target.value)}
                    placeholder="Contoh: 0812-3456-7890"
                    className="w-full px-3.5 py-2.5 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm text-[#0F172A] focus:outline-none focus:bg-white focus:border-[#00A2E8]"
                  />
                </div>

                <div>
                  <label
                    htmlFor="settings-email"
                    className="block text-sm font-medium text-[#0F172A] mb-1.5"
                  >
                    Email Akun Toko
                  </label>
                  <input
                    id="settings-email"
                    type="email"
                    disabled
                    value={userEmail}
                    className="w-full px-3.5 py-2.5 bg-[#F4F8FB] border border-[#DCE7F0] rounded-xl text-sm text-[#64748B] cursor-not-allowed"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label
                    htmlFor="settings-alamat"
                    className="block text-sm font-medium text-[#0F172A] mb-1.5"
                  >
                    Alamat Toko
                  </label>
                  <textarea
                    id="settings-alamat"
                    rows={2}
                    value={alamatToko}
                    onChange={(e) => setAlamatToko(e.target.value)}
                    placeholder="Jl. Merdeka No. 12, Kecamatan Sumur Bandung, Kota Bandung"
                    className="w-full px-3.5 py-2.5 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm text-[#0F172A] focus:outline-none focus:bg-white focus:border-[#00A2E8]"
                  />
                </div>
              </div>
            </section>

            {/* Header & Footer Struk */}
            <section className="bg-white border border-[#DCE7F0] rounded-2xl p-6 space-y-5">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-[#E8F7FE] border border-[#CBEAF9] flex items-center justify-center shrink-0 text-[#00A2E8]">
                  <Printer className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-base font-semibold text-[#0F172A]">
                    Header &amp; Footer Struk Thermal
                  </h2>
                  <p className="text-xs text-[#475569] mt-0.5">
                    Atur teks header/tagline dan catatan kaki struk (ucapan terima kasih, info Wi-Fi, atau akun media sosial) tanpa logo gambar.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label
                    htmlFor="settings-tagline"
                    className="block text-sm font-medium text-[#0F172A] mb-1.5"
                  >
                    Header Struk / Tagline Toko
                  </label>
                  <input
                    id="settings-tagline"
                    type="text"
                    value={taglineToko}
                    onChange={(e) => setTaglineToko(e.target.value)}
                    placeholder="Contoh: Specialty Coffee & Eatery"
                    className="w-full px-3.5 py-2.5 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm text-[#0F172A] focus:outline-none focus:bg-white focus:border-[#00A2E8]"
                  />
                </div>

                <div>
                  <label
                    htmlFor="settings-kertas"
                    className="block text-sm font-medium text-[#0F172A] mb-1.5"
                  >
                    Lebar Kertas Printer Thermal
                  </label>
                  <select
                    id="settings-kertas"
                    value={lebarKertas}
                    onChange={(e) => setLebarKertas(e.target.value === '80mm' ? '80mm' : '58mm')}
                    className="w-full px-3.5 py-2.5 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm text-[#0F172A] focus:outline-none focus:bg-white focus:border-[#00A2E8]"
                  >
                    <option value="58mm">58mm (Standar Bluetooth Thermal)</option>
                    <option value="80mm">80mm (Lebar Kasir Meja)</option>
                  </select>
                </div>

                <div className="sm:col-span-2">
                  <label
                    htmlFor="settings-footer"
                    className="block text-sm font-medium text-[#0F172A] mb-1.5"
                  >
                    Catatan Footer Struk
                  </label>
                  <textarea
                    id="settings-footer"
                    rows={3}
                    value={footerStruk}
                    onChange={(e) => setFooterStruk(e.target.value)}
                    placeholder={'Terima kasih telah berkunjung!\nWi-Fi: QiloGuest / Pass: kopi1234\nIG: @kedaiqilo'}
                    className="w-full px-3.5 py-2.5 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm text-[#0F172A] focus:outline-none focus:bg-white focus:border-[#00A2E8]"
                  />
                  <span className="text-[11px] text-[#64748B] block mt-1">
                    Anda dapat menulis beberapa baris (misalnya ucapan, password Wi-Fi, dan media sosial).
                  </span>
                </div>
              </div>

              <div>
                <span className="text-xs font-semibold text-[#475569] block mb-2.5">
                  Elemen Teks yang Ditampilkan di Struk Cetak
                </span>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <ToggleRow
                    label="Tampilkan Header / Tagline"
                    checked={tampilkanTagline}
                    onChange={setTampilkanTagline}
                  />
                  <ToggleRow
                    label="Tampilkan Alamat Toko"
                    checked={tampilkanAlamat}
                    onChange={setTampilkanAlamat}
                  />
                  <ToggleRow
                    label="Tampilkan Telepon / WA"
                    checked={tampilkanTelepon}
                    onChange={setTampilkanTelepon}
                  />
                  <ToggleRow
                    label="Tampilkan Nama Kasir"
                    checked={tampilkanKasir}
                    onChange={setTampilkanKasir}
                  />
                  <ToggleRow
                    label="Tampilkan Footer Struk"
                    checked={tampilkanFooter}
                    onChange={setTampilkanFooter}
                  />
                </div>
              </div>

              <div className="pt-2 flex justify-end">
                <button
                  type="submit"
                  disabled={saving}
                  className="inline-flex items-center gap-2 px-5 py-2.5 bg-[#00A2E8] hover:bg-[#008AC7] text-white text-sm font-semibold rounded-xl transition-colors disabled:opacity-60"
                >
                  {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                  Simpan Pengaturan
                </button>
              </div>
            </section>
          </div>

          {/* Live Thermal Receipt Preview */}
          <aside className="xl:col-span-5 bg-white border border-[#DCE7F0] rounded-2xl p-6 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-[#0F172A]">
                  Pratinjau Struk Thermal ({lebarKertas})
                </h3>
                <p className="text-xs text-[#64748B]">
                  Simulasi tampilan struk teks yang dicetak di kasir Android
                </p>
              </div>
              <span className="px-2 py-0.5 text-[11px] font-mono font-semibold bg-[#F4F8FB] border border-[#DCE7F0] rounded-md text-[#0077AD]">
                {lebarKertas}
              </span>
            </div>

            <div className="bg-[#F4F8FB] border border-[#DCE7F0] rounded-xl p-4 flex justify-center">
              <div
                className={`w-full bg-white border border-dashed border-[#CBD9E6] rounded-lg p-4 font-mono text-[11px] leading-relaxed text-[#0F172A] shadow-xs ${
                  lebarKertas === '58mm' ? 'max-w-[270px]' : 'max-w-[340px]'
                }`}
              >
                <div className="text-center space-y-0.5 pb-2 border-b border-dashed border-[#CBD5E1]">
                  <div className="text-sm font-bold uppercase tracking-wide">
                    {namaToko.trim() || 'NAMA TOKO ANDA'}
                  </div>
                  {tampilkanTagline && taglineToko.trim() && (
                    <div className="text-[10px] text-[#475569]">{taglineToko.trim()}</div>
                  )}
                  {tampilkanAlamat && alamatToko.trim() && (
                    <div className="text-[10px] text-[#475569]">{alamatToko.trim()}</div>
                  )}
                  {tampilkanTelepon && teleponToko.trim() && (
                    <div className="text-[10px] text-[#475569]">Telp/WA: {teleponToko.trim()}</div>
                  )}
                </div>

                <div className="py-2 border-b border-dashed border-[#CBD5E1] text-[10px] text-[#475569] space-y-0.5">
                  <div className="flex justify-between">
                    <span>No: QL-2601</span>
                    <span>14:25</span>
                  </div>
                  {tampilkanKasir && (
                    <div className="flex justify-between">
                      <span>Kasir: {karyawan[0]?.nama || 'Kasir 1'}</span>
                      <span>Meja 03</span>
                    </div>
                  )}
                </div>

                <div className="py-2 border-b border-dashed border-[#CBD5E1] space-y-1 text-[11px]">
                  <div>
                    <div className="font-semibold">Kopi Susu Gula Aren</div>
                    <div className="flex justify-between text-[#475569]">
                      <span>2 x 18.000</span>
                      <span>36.000</span>
                    </div>
                  </div>
                  <div>
                    <div className="font-semibold">Croissant Butter</div>
                    <div className="flex justify-between text-[#475569]">
                      <span>1 x 14.000</span>
                      <span>14.000</span>
                    </div>
                  </div>
                </div>

                <div className="py-2 border-b border-dashed border-[#CBD5E1] space-y-0.5 text-[10px]">
                  <div className="flex justify-between">
                    <span>Subtotal</span>
                    <span>50.000</span>
                  </div>
                  {serviceAktif && taxPreview.sPct > 0 && (
                    <div className="flex justify-between text-[#475569]">
                      <span>
                        Service ({taxPreview.sPct}%{serviceInklusif ? ' inkl.' : ''})
                      </span>
                      <span>
                        {serviceInklusif
                          ? `(${taxPreview.includedService.toLocaleString('id-ID')})`
                          : taxPreview.extraService.toLocaleString('id-ID')}
                      </span>
                    </div>
                  )}
                  {pajakAktif && taxPreview.pPct > 0 && (
                    <div className="flex justify-between text-[#475569]">
                      <span>
                        Pajak ({taxPreview.pPct}%{pajakInklusif ? ' inkl.' : ''})
                      </span>
                      <span>
                        {pajakInklusif
                          ? `(${taxPreview.includedPajak.toLocaleString('id-ID')})`
                          : taxPreview.extraPajak.toLocaleString('id-ID')}
                      </span>
                    </div>
                  )}
                  <div className="flex justify-between font-bold text-xs pt-1">
                    <span>TOTAL</span>
                    <span>Rp {taxPreview.total.toLocaleString('id-ID')}</span>
                  </div>
                </div>

                {tampilkanFooter && (
                  <div className="pt-2 text-center text-[10px] text-[#475569] space-y-0.5">
                    {footerLines.length > 0 ? (
                      footerLines.map((line, i) => <div key={i}>{line}</div>)
                    ) : (
                      <div>Terima kasih telah berkunjung!</div>
                    )}
                  </div>
                )}
              </div>
            </div>
          </aside>
        </form>
      )}

      {/* TAB 2: PAJAK, BIAYA LAYANAN & METODE PEMBAYARAN (QRIS TEKS) */}
      {activeTab === 'pembayaran' && (
        <form onSubmit={handleSubmitForm} className="space-y-6">
          {/* Pajak & Service Charge */}
          <section className="bg-white border border-[#DCE7F0] rounded-2xl p-6 space-y-5">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-[#E8F7FE] border border-[#CBEAF9] flex items-center justify-center shrink-0 text-[#00A2E8]">
                <Percent className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-base font-semibold text-[#0F172A]">
                  Pajak (PB1 / PPN) &amp; Service Charge
                </h2>
                <p className="text-xs text-[#475569] mt-0.5">
                  Atur persentase serta mode perhitungan (eksklusif ditambahkan atau inklusif sudah termasuk di harga menu).
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {/* Pajak Card */}
              <div className="p-4 rounded-xl bg-[#F4F8FB] border border-[#DCE7F0] space-y-3.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-[#0F172A]">
                    Aktifkan Pajak (PB1 / PPN)
                  </span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={pajakAktif}
                    onClick={() => setPajakAktif((v) => !v)}
                    className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors ${
                      pajakAktif ? 'bg-[#00A2E8]' : 'bg-[#CBD5E1]'
                    }`}
                  >
                    <span
                      className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-sm transition-transform ${
                        pajakAktif ? 'translate-x-5' : 'translate-x-0'
                      }`}
                    />
                  </button>
                </div>

                <div>
                  <label
                    htmlFor="settings-pajak-persen"
                    className="block text-xs font-medium text-[#475569] mb-1"
                  >
                    Persentase Pajak (%)
                  </label>
                  <input
                    id="settings-pajak-persen"
                    type="number"
                    min="0"
                    max="100"
                    step="0.1"
                    disabled={!pajakAktif}
                    value={pajakPersen}
                    onChange={(e) => setPajakPersen(e.target.value)}
                    className="w-full px-3 py-2 bg-white border border-[#CBD9E6] rounded-lg text-sm font-mono tabular-nums disabled:opacity-50"
                  />
                </div>

                <div>
                  <span className="block text-xs font-medium text-[#475569] mb-1.5">
                    Mode Perhitungan Pajak
                  </span>
                  <div className="grid grid-cols-2 gap-1.5 p-1 bg-white border border-[#CBD9E6] rounded-xl">
                    <button
                      type="button"
                      disabled={!pajakAktif}
                      onClick={() => setPajakInklusif(false)}
                      className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors disabled:opacity-50 ${
                        !pajakInklusif
                          ? 'bg-[#00A2E8] text-white'
                          : 'text-[#475569] hover:text-[#0F172A]'
                      }`}
                    >
                      Eksklusif (+ Total)
                    </button>
                    <button
                      type="button"
                      disabled={!pajakAktif}
                      onClick={() => setPajakInklusif(true)}
                      className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors disabled:opacity-50 ${
                        pajakInklusif
                          ? 'bg-[#00A2E8] text-white'
                          : 'text-[#475569] hover:text-[#0F172A]'
                      }`}
                    >
                      Inklusif (Termasuk)
                    </button>
                  </div>
                </div>
              </div>

              {/* Service Charge Card */}
              <div className="p-4 rounded-xl bg-[#F4F8FB] border border-[#DCE7F0] space-y-3.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-[#0F172A]">
                    Aktifkan Service Charge
                  </span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={serviceAktif}
                    onClick={() => setServiceAktif((v) => !v)}
                    className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors ${
                      serviceAktif ? 'bg-[#00A2E8]' : 'bg-[#CBD5E1]'
                    }`}
                  >
                    <span
                      className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-sm transition-transform ${
                        serviceAktif ? 'translate-x-5' : 'translate-x-0'
                      }`}
                    />
                  </button>
                </div>

                <div>
                  <label
                    htmlFor="settings-service-persen"
                    className="block text-xs font-medium text-[#475569] mb-1"
                  >
                    Persentase Service Charge (%)
                  </label>
                  <input
                    id="settings-service-persen"
                    type="number"
                    min="0"
                    max="100"
                    step="0.1"
                    disabled={!serviceAktif}
                    value={servicePersen}
                    onChange={(e) => setServicePersen(e.target.value)}
                    className="w-full px-3 py-2 bg-white border border-[#CBD9E6] rounded-lg text-sm font-mono tabular-nums disabled:opacity-50"
                  />
                </div>

                <div>
                  <span className="block text-xs font-medium text-[#475569] mb-1.5">
                    Mode Perhitungan Service
                  </span>
                  <div className="grid grid-cols-2 gap-1.5 p-1 bg-white border border-[#CBD9E6] rounded-xl">
                    <button
                      type="button"
                      disabled={!serviceAktif}
                      onClick={() => setServiceInklusif(false)}
                      className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors disabled:opacity-50 ${
                        !serviceInklusif
                          ? 'bg-[#00A2E8] text-white'
                          : 'text-[#475569] hover:text-[#0F172A]'
                      }`}
                    >
                      Eksklusif (+ Total)
                    </button>
                    <button
                      type="button"
                      disabled={!serviceAktif}
                      onClick={() => setServiceInklusif(true)}
                      className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors disabled:opacity-50 ${
                        serviceInklusif
                          ? 'bg-[#00A2E8] text-white'
                          : 'text-[#475569] hover:text-[#0F172A]'
                      }`}
                    >
                      Inklusif (Termasuk)
                    </button>
                  </div>
                </div>
              </div>
            </div>

            {/* Simulasi Perhitungan */}
            <div className="p-4 rounded-xl bg-[#E8F7FE]/70 border border-[#CBEAF9] flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
              <div className="text-[#475569]">
                <span className="font-semibold text-[#0F172A] block">
                  Simulasi Order Subtotal {formatRupiah(taxPreview.base)}
                </span>
                <span>
                  {pajakAktif ? `Pajak ${taxPreview.pPct}% (${pajakInklusif ? 'Inklusif' : 'Eksklusif'})` : 'Pajak nonaktif'} ·{' '}
                  {serviceAktif
                    ? `Service ${taxPreview.sPct}% (${serviceInklusif ? 'Inklusif' : 'Eksklusif'})`
                    : 'Service nonaktif'}
                </span>
              </div>
              <div className="font-mono tabular-nums text-sm font-bold text-[#0077AD]">
                Total Tagihan: {formatRupiah(taxPreview.total)}
              </div>
            </div>
          </section>

          {/* Metode Pembayaran Aktif */}
          <section className="bg-white border border-[#DCE7F0] rounded-2xl p-6 space-y-5">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-[#E8F7FE] border border-[#CBEAF9] flex items-center justify-center shrink-0 text-[#00A2E8]">
                <Banknote className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-base font-semibold text-[#0F172A]">
                  Metode Pembayaran Kasir
                </h2>
                <p className="text-xs text-[#475569] mt-0.5">
                  Aktifkan atau nonaktifkan pilihan metode pembayaran yang tersedia di layar checkout Qilo POS Kasir.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <ToggleRow
                label="Tunai (Cash)"
                description="Pembayaran uang tunai di kasir"
                checked={metodeTunaiAktif}
                onChange={setMetodeTunaiAktif}
              />
              <ToggleRow
                label="QRIS"
                description="Scan QRIS statis / dinamis"
                checked={metodeQrisAktif}
                onChange={setMetodeQrisAktif}
              />
              <ToggleRow
                label="Transfer Bank"
                description="Transfer ke rekening toko"
                checked={metodeTransferAktif}
                onChange={setMetodeTransferAktif}
              />
            </div>

            {/* Payload QRIS Merchant (Teks Mentah) */}
            <div className="p-4 sm:p-5 rounded-xl bg-[#F4F8FB] border border-[#DCE7F0] space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <QrCode className="w-4 h-4 text-[#00A2E8]" />
                  <label htmlFor="settings-qris-payload" className="text-sm font-semibold text-[#0F172A]">
                    Payload QRIS Merchant (String Teks Mentah)
                  </label>
                </div>
                {qrisPayload.trim() && (
                  <button
                    type="button"
                    onClick={() => setQrisPayload('')}
                    className="text-xs font-semibold text-red-600 hover:underline self-start sm:self-auto"
                  >
                    Hapus Payload
                  </button>
                )}
              </div>

              <textarea
                id="settings-qris-payload"
                rows={3}
                value={qrisPayload}
                onChange={(e) => setQrisPayload(e.target.value)}
                placeholder="Tempel string teks QRIS statis merchant (dimulai dengan 000201010211...), contoh: 00020101021126610014ID.CO.QRIS..."
                className="w-full px-3.5 py-2.5 bg-white border border-[#CBD9E6] rounded-xl text-xs font-mono text-[#0F172A] focus:outline-none focus:border-[#00A2E8] break-all"
              />

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="text-[#475569]">
                  Kasir Android akan membaca teks payload statis ini untuk otomatis men-generate nominal QRIS dinamis saat checkout.
                </span>

                {qrisPreview.hasContent && (
                  <span
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border font-semibold ${
                      qrisPreview.isValidPrefix
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                        : 'bg-amber-50 border-amber-200 text-amber-800'
                    }`}
                  >
                    {qrisPreview.isValidPrefix ? (
                      <>
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>
                          Format QRIS Valid
                          {qrisPreview.merchantName ? ` · ${qrisPreview.merchantName}` : ''}
                          {qrisPreview.merchantCity ? ` (${qrisPreview.merchantCity})` : ''}
                        </span>
                      </>
                    ) : (
                      <>
                        <AlertCircle className="w-3.5 h-3.5" />
                        <span>Pastikan payload diawali kode EMVCo 000201...</span>
                      </>
                    )}
                  </span>
                )}
              </div>
            </div>

            {/* Rekening Transfer Bank */}
            <div className="p-4 sm:p-5 rounded-xl bg-[#F4F8FB] border border-[#DCE7F0] space-y-4">
              <div className="flex items-center gap-2">
                <Building2 className="w-4 h-4 text-[#00A2E8]" />
                <h3 className="text-sm font-semibold text-[#0F172A]">
                  Detail Rekening Transfer Bank
                </h3>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label
                    htmlFor="settings-bank-nama"
                    className="block text-xs font-medium text-[#475569] mb-1"
                  >
                    Nama Bank
                  </label>
                  <input
                    id="settings-bank-nama"
                    type="text"
                    list="bank-suggestions"
                    value={bankNama}
                    onChange={(e) => setBankNama(e.target.value)}
                    placeholder="Contoh: BCA / Mandiri"
                    className="w-full px-3.5 py-2.5 bg-white border border-[#CBD9E6] rounded-xl text-sm text-[#0F172A] focus:outline-none focus:border-[#00A2E8]"
                  />
                  <datalist id="bank-suggestions">
                    {BANK_SUGGESTIONS.map((b) => (
                      <option key={b} value={b} />
                    ))}
                  </datalist>
                </div>

                <div>
                  <label
                    htmlFor="settings-bank-rek"
                    className="block text-xs font-medium text-[#475569] mb-1"
                  >
                    Nomor Rekening
                  </label>
                  <input
                    id="settings-bank-rek"
                    type="text"
                    value={bankNoRekening}
                    onChange={(e) => setBankNoRekening(e.target.value)}
                    placeholder="Contoh: 1234567890"
                    className="w-full px-3.5 py-2.5 bg-white border border-[#CBD9E6] rounded-xl text-sm font-mono tabular-nums text-[#0F172A] focus:outline-none focus:border-[#00A2E8]"
                  />
                </div>

                <div>
                  <label
                    htmlFor="settings-bank-an"
                    className="block text-xs font-medium text-[#475569] mb-1"
                  >
                    Atas Nama Pemilik Rekening
                  </label>
                  <input
                    id="settings-bank-an"
                    type="text"
                    value={bankAtasNama}
                    onChange={(e) => setBankAtasNama(e.target.value)}
                    placeholder="Contoh: PT Kopi Qilo Nusantara"
                    className="w-full px-3.5 py-2.5 bg-white border border-[#CBD9E6] rounded-xl text-sm text-[#0F172A] focus:outline-none focus:border-[#00A2E8]"
                  />
                </div>
              </div>
            </div>

            <div className="pt-2 flex justify-end">
              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-2 px-5 py-2.5 bg-[#00A2E8] hover:bg-[#008AC7] text-white text-sm font-semibold rounded-xl transition-colors disabled:opacity-60"
              >
                {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                Simpan Pengaturan
              </button>
            </div>
          </section>
        </form>
      )}

      {/* TAB 3: MANAJEMEN KASIR & PIN STAF + KEAMANAN OWNER */}
      {activeTab === 'karyawan' && (
        <div className="space-y-6">
          {/* Karyawan & Kasir List */}
          <section className="bg-white border border-[#DCE7F0] rounded-2xl overflow-hidden">
            <div className="p-6 border-b border-[#E6EEF5] flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-[#E8F7FE] border border-[#CBEAF9] flex items-center justify-center shrink-0 text-[#00A2E8]">
                  <Users className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-base font-semibold text-[#0F172A]">
                    Manajemen Kasir &amp; PIN Staf ({karyawanStats.total})
                  </h2>
                  <p className="text-xs text-[#475569] mt-0.5">
                    {karyawanStats.activeCount} aktif · {karyawanStats.kasirCount} Kasir ·{' '}
                    {karyawanStats.adminOwnerCount} Owner/Admin · Tersinkron ke login PIN kasir Android.
                  </p>
                </div>
              </div>

              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
                <div className="relative">
                  <Search className="w-4 h-4 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={empSearch}
                    onChange={(e) => setEmpSearch(e.target.value)}
                    placeholder="Cari nama atau peran..."
                    className="w-full sm:w-56 pl-9 pr-3.5 py-2 text-xs sm:text-sm bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-[#0F172A] focus:outline-none focus:bg-white focus:border-[#00A2E8]"
                  />
                </div>
                <button
                  type="button"
                  onClick={openAddEmployee}
                  className="inline-flex items-center justify-center gap-2 px-4 py-2 bg-[#00A2E8] hover:bg-[#008AC7] text-white text-xs sm:text-sm font-semibold rounded-xl transition-colors whitespace-nowrap"
                >
                  <UserPlus className="w-4 h-4" />
                  Tambah Kasir Baru
                </button>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#E6EEF5] bg-[#F4F8FB]/70 text-xs font-semibold text-[#475569]">
                    <th className="py-3 px-5 whitespace-nowrap">Nama Karyawan / Kasir</th>
                    <th className="py-3 px-4 whitespace-nowrap">Peran / Jabatan</th>
                    <th className="py-3 px-4 whitespace-nowrap">PIN Akses</th>
                    <th className="py-3 px-4 whitespace-nowrap">Status</th>
                    <th className="py-3 px-5 text-right whitespace-nowrap">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EAF1F7] text-sm">
                  {filteredKaryawan.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-10 px-6 text-center text-xs text-[#64748B]">
                        {karyawan.length === 0
                          ? 'Belum ada karyawan terdaftar pada toko ini. Tambahkan kasir atau admin agar dapat login dengan PIN masing-masing.'
                          : 'Tidak ada karyawan yang cocok dengan kata kunci pencarian.'}
                      </td>
                    </tr>
                  ) : (
                    filteredKaryawan.map((emp) => {
                      const isActive = emp.aktif ?? emp.is_active ?? true;
                      const role = normalizeRole(emp.peran ?? emp.role ?? emp.jabatan);
                      const pinShown = Boolean(revealedEmpPins[emp.id]);
                      return (
                        <tr key={emp.id} className="hover:bg-[#F4F8FB] transition-colors">
                          <td className="py-3.5 px-5 font-semibold text-[#0F172A] whitespace-nowrap">
                            {emp.nama}
                          </td>
                          <td className="py-3.5 px-4 whitespace-nowrap">
                            <span
                              className={`px-2.5 py-0.5 text-xs font-semibold rounded-md border ${
                                role === 'OWNER'
                                  ? 'bg-indigo-50 text-indigo-700 border-indigo-200'
                                  : role === 'ADMIN'
                                    ? 'bg-[#E8F7FE] text-[#0077AD] border-[#CBEAF9]'
                                    : 'bg-[#F4F8FB] text-[#475569] border-[#DCE7F0]'
                              }`}
                            >
                              {role === 'OWNER'
                                ? 'Owner'
                                : role === 'ADMIN'
                                  ? 'Admin'
                                  : 'Kasir'}
                            </span>
                          </td>
                          <td className="py-3.5 px-4 whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5 font-mono text-xs text-[#475569]">
                              <span>
                                {pinShown
                                  ? emp.pin || '-'
                                  : `${'•'.repeat(Math.max(2, (emp.pin || '').length - 2))}${
                                      emp.pin ? emp.pin.slice(-2) : ''
                                    }`}
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  setRevealedEmpPins((prev) => ({
                                    ...prev,
                                    [emp.id]: !prev[emp.id],
                                  }))
                                }
                                aria-label={pinShown ? `Sembunyikan PIN ${emp.nama}` : `Lihat PIN ${emp.nama}`}
                                className="p-1 text-[#64748B] hover:text-[#0077AD] rounded"
                              >
                                {pinShown ? (
                                  <EyeOff className="w-3.5 h-3.5" />
                                ) : (
                                  <Eye className="w-3.5 h-3.5" />
                                )}
                              </button>
                            </div>
                          </td>
                          <td className="py-3.5 px-4 whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => handleToggleEmployeeActive(emp)}
                              disabled={togglingEmpId === emp.id}
                              className={`px-2.5 py-1 text-xs font-semibold rounded-lg border transition-colors ${
                                isActive
                                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100'
                                  : 'bg-red-50 text-red-700 border-red-200 hover:bg-red-100'
                              }`}
                            >
                              {togglingEmpId === emp.id
                                ? 'Menyimpan...'
                                : isActive
                                  ? 'Aktif'
                                  : 'Nonaktif'}
                            </button>
                          </td>
                          <td className="py-3.5 px-5 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => openEditEmployee(emp)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-[#0077AD] bg-[#F4F8FB] hover:bg-[#E8F7FE] border border-[#CBD9E6] rounded-lg"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                                Edit &amp; PIN
                              </button>
                              <button
                                type="button"
                                onClick={() => setDeleteEmpTarget(emp)}
                                aria-label={`Hapus karyawan ${emp.nama}`}
                                className="p-1.5 text-[#64748B] hover:text-red-600 hover:bg-red-50 rounded-lg"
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
          </section>

          {/* Keamanan Owner & Pemulihan PIN */}
          <form
            onSubmit={handleSubmitForm}
            className="bg-white border border-[#DCE7F0] rounded-2xl p-6 space-y-4"
          >
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-[#E8F7FE] border border-[#CBEAF9] flex items-center justify-center shrink-0 text-[#00A2E8]">
                <ShieldCheck className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-base font-semibold text-[#0F172A]">
                  PIN Owner &amp; Pemulihan Keamanan
                </h2>
                <p className="text-xs text-[#475569] mt-0.5">
                  Digunakan untuk otorisasi void transaksi, edit pengaturan sensitif, tutup shift, dan pemulihan akses owner di kasir Android.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="sm:col-span-2">
                <label
                  htmlFor="settings-pin"
                  className="block text-sm font-medium text-[#0F172A] mb-1.5"
                >
                  PIN Owner (6 Digit Angka)
                </label>
                <div className="relative max-w-sm">
                  <KeyRound className="w-4 h-4 text-[#64748B] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="settings-pin"
                    type={showOwnerPin ? 'text' : 'password'}
                    inputMode="numeric"
                    maxLength={6}
                    required
                    value={pinOwner}
                    onChange={(e) => {
                      const digitsOnly = e.target.value.replace(/\D/g, '').slice(0, 6);
                      setPinOwner(digitsOnly);
                    }}
                    placeholder="Contoh: 123456"
                    className="w-full pl-10 pr-11 py-2.5 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm font-mono tracking-widest text-[#0F172A] focus:outline-none focus:bg-white focus:border-[#00A2E8]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowOwnerPin((prev) => !prev)}
                    aria-label={showOwnerPin ? 'Sembunyikan PIN' : 'Tampilkan PIN'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-[#64748B] hover:text-[#0077AD] rounded-lg transition-colors"
                  >
                    {showOwnerPin ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div>
                <label
                  htmlFor="settings-sec-q"
                  className="block text-sm font-medium text-[#0F172A] mb-1.5"
                >
                  Pertanyaan Keamanan
                </label>
                <input
                  id="settings-sec-q"
                  type="text"
                  value={pertanyaanKeamanan}
                  onChange={(e) => setPertanyaanKeamanan(e.target.value)}
                  placeholder="Contoh: Nama kota cabang pertama?"
                  className="w-full px-3.5 py-2.5 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm text-[#0F172A] focus:outline-none focus:bg-white focus:border-[#00A2E8]"
                />
              </div>

              <div>
                <label
                  htmlFor="settings-sec-a"
                  className="block text-sm font-medium text-[#0F172A] mb-1.5"
                >
                  Jawaban Keamanan
                </label>
                <input
                  id="settings-sec-a"
                  type="text"
                  value={jawabanKeamanan}
                  onChange={(e) => setJawabanKeamanan(e.target.value)}
                  placeholder="Jawaban pemulihan PIN"
                  className="w-full px-3.5 py-2.5 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm text-[#0F172A] focus:outline-none focus:bg-white focus:border-[#00A2E8]"
                />
              </div>
            </div>

            <div className="pt-2 flex justify-end">
              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-2 px-5 py-2.5 bg-[#00A2E8] hover:bg-[#008AC7] text-white text-sm font-semibold rounded-xl transition-colors disabled:opacity-60"
              >
                {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                Simpan Pengaturan
              </button>
            </div>
          </form>
        </div>
      )}

      {/* TAB 4: PENGATURAN ONLINE QR MENU & SINKRONISASI */}
      {activeTab === 'online_sync' && (
        <div className="space-y-6">
          {/* Online QR Menu Settings */}
          <form
            onSubmit={handleSubmitForm}
            className="bg-white border border-[#DCE7F0] rounded-2xl p-6 space-y-5"
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-[#E8F7FE] border border-[#CBEAF9] flex items-center justify-center shrink-0 text-[#00A2E8]">
                  <QrCode className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-base font-semibold text-[#0F172A]">
                    Pengaturan Online QR Menu &amp; Meja
                  </h2>
                  <p className="text-xs text-[#475569] mt-0.5">
                    Kontrol ketersediaan pemesanan mandiri pelanggan melalui QR meja serta aturan catatan pesanan.
                  </p>
                </div>
              </div>

              <span
                className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg border text-xs font-semibold self-start sm:self-center ${
                  onlineMenuAktif
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                    : 'bg-amber-50 border-amber-200 text-amber-800'
                }`}
              >
                {onlineMenuAktif ? 'Status: Buka untuk Pelanggan' : 'Status: Tutup Sementara'}
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <ToggleRow
                label="Buka Pemesanan Online QR"
                description="Izinkan pelanggan mengirim order dari HP"
                checked={onlineMenuAktif}
                onChange={setOnlineMenuAktif}
              />
              <ToggleRow
                label="Izinkan Catatan Pesanan"
                description="Pelanggan dapat menulis request khusus"
                checked={onlineCatatanAktif}
                onChange={setOnlineCatatanAktif}
              />
              <ToggleRow
                label="Wajibkan Nomor Meja"
                description="Harus isi nomor meja saat Dine-In"
                checked={onlineMejaWajib}
                onChange={setOnlineMejaWajib}
              />
            </div>

            <div>
              <label
                htmlFor="settings-online-note-rule"
                className="block text-sm font-medium text-[#0F172A] mb-1.5"
              >
                Aturan / Instruksi Catatan Pesanan Online
              </label>
              <textarea
                id="settings-online-note-rule"
                rows={2}
                value={onlineCatatanAturan}
                onChange={(e) => setOnlineCatatanAturan(e.target.value)}
                placeholder="Contoh: Tulis level gula / es di catatan pesanan. Pembayaran dilakukan langsung di kasir setelah memesan."
                className="w-full px-3.5 py-2.5 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm text-[#0F172A] focus:outline-none focus:bg-white focus:border-[#00A2E8]"
              />
            </div>

            {/* Digital Menu Link */}
            <div className="p-4 rounded-xl bg-[#F4F8FB] border border-[#DCE7F0] space-y-2">
              <span className="text-xs font-semibold text-[#0F172A] block">
                Tautan Menu Digital Toko
              </span>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  readOnly
                  value={digitalMenuUrl}
                  aria-label="Tautan Menu Digital Toko"
                  className="flex-1 px-3.5 py-2 bg-white border border-[#CBD9E6] rounded-xl text-xs font-mono text-[#475569] select-all"
                />
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() =>
                      void handleCopyText(
                        digitalMenuUrl,
                        'Tautan Menu Digital berhasil disalin.',
                        setCopiedMenuLink
                      )
                    }
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-white hover:bg-[#E8F7FE] text-[#0077AD] border border-[#CBD9E6] text-xs font-semibold rounded-xl transition-colors"
                  >
                    {copiedMenuLink ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-600" />
                        Tersalin
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        Salin Link
                      </>
                    )}
                  </button>
                  <a
                    href={digitalMenuUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-white hover:bg-[#F4F8FB] text-[#0F172A] border border-[#CBD9E6] text-xs font-semibold rounded-xl transition-colors"
                  >
                    <ExternalLink className="w-3.5 h-3.5 text-[#00A2E8]" />
                    Buka Menu
                  </a>
                </div>
              </div>
            </div>

            <div className="pt-1 flex justify-end">
              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-2 px-5 py-2.5 bg-[#00A2E8] hover:bg-[#008AC7] text-white text-sm font-semibold rounded-xl transition-colors disabled:opacity-60"
              >
                {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                Simpan Pengaturan
              </button>
            </div>
          </form>

          {/* Store ID & Android Device Sync */}
          <section className="bg-white border border-[#DCE7F0] rounded-2xl p-6 space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-[#E8F7FE] border border-[#CBEAF9] flex items-center justify-center shrink-0 text-[#00A2E8]">
                <Smartphone className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-base font-semibold text-[#0F172A]">
                  ID Toko (<code className="font-mono text-xs">store_id</code>) &amp; Sinkronisasi Android
                </h2>
                <p className="text-xs text-[#475569] mt-0.5">
                  Gunakan akun email dan ID Toko ini saat menghubungkan perangkat kasir Android Qilo POS baru agar stok, menu, karyawan, dan transaksi selalu sinkron.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
              <div className="lg:col-span-7 p-4 rounded-xl bg-[#F4F8FB] border border-[#DCE7F0] space-y-2">
                <span className="text-xs font-semibold text-[#475569] block">
                  ID Toko Aktif (store_id)
                </span>
                <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                  <code className="flex-1 px-3 py-2 bg-white border border-[#CBD9E6] rounded-lg text-xs font-mono text-[#0F172A] break-all select-all">
                    {storeIdDisplay}
                  </code>
                  <button
                    type="button"
                    onClick={() =>
                      void handleCopyText(
                        storeIdDisplay,
                        'ID Toko (store_id) berhasil disalin.',
                        setCopiedStoreId
                      )
                    }
                    className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 bg-[#00A2E8] hover:bg-[#008AC7] text-white text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0"
                  >
                    {copiedStoreId ? (
                      <>
                        <Check className="w-3.5 h-3.5" />
                        ID Tersalin
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        Salin ID Toko
                      </>
                    )}
                  </button>
                </div>
              </div>

              <div className="lg:col-span-5 p-4 rounded-xl bg-[#F4F8FB] border border-[#DCE7F0] space-y-2">
                <span className="text-xs font-semibold text-[#475569] block">
                  Akun &amp; Ringkasan Cloud
                </span>
                <div className="text-xs text-[#0F172A] font-semibold truncate">{userEmail}</div>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[#475569]">
                  <span>{menus.length} menu</span>
                  <span>{bahanBaku.length} bahan</span>
                  <span>{karyawan.length} staf</span>
                  <span>{transaksi.length} transaksi</span>
                </div>
                <button
                  type="button"
                  onClick={() => void onProfileUpdated()}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0077AD] hover:underline pt-0.5"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Tarik Ulang Data Cloud
                </button>
              </div>
            </div>
          </section>

          {/* JSON Database Backup */}
          <section className="bg-white border border-[#DCE7F0] rounded-2xl p-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-start gap-3.5">
                <div className="w-10 h-10 rounded-xl bg-[#E8F7FE] border border-[#CBEAF9] flex items-center justify-center shrink-0 text-[#00A2E8]">
                  <DatabaseBackup className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-base font-semibold text-[#0F172A]">
                    Backup Database ke JSON
                  </h2>
                  <p className="text-xs text-[#475569] mt-1 leading-relaxed">
                    Unduh salinan lengkap seluruh data toko ({karyawan.length} karyawan,{' '}
                    {menus.length} menu, {bahanBaku.length} bahan baku, {transaksi.length} transaksi,
                    pengeluaran &amp; log stok) dalam satu file JSON terstruktur.
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={handleBackupJson}
                className="inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-[#F4F8FB] hover:bg-[#E8F7FE] text-[#0077AD] border border-[#CBD9E6] text-sm font-semibold rounded-xl transition-colors whitespace-nowrap shrink-0 self-start sm:self-center"
              >
                <Download className="w-4 h-4" />
                Unduh Backup JSON
              </button>
            </div>
          </section>
        </div>
      )}

      {/* Add / Edit Karyawan Modal */}
      {empModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0F172A]/45 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="emp-modal-title"
        >
          <div className="w-full max-w-md bg-white border border-[#DCE7F0] rounded-2xl shadow-xl overflow-hidden">
            <div className="flex items-center justify-between px-6 py-4 border-b border-[#E6EEF5]">
              <h2 id="emp-modal-title" className="text-lg font-bold text-[#0F172A]">
                {empForm.id ? 'Edit Kasir & PIN Staf' : 'Tambah Kasir Baru'}
              </h2>
              <button
                type="button"
                onClick={() => setEmpModalOpen(false)}
                disabled={savingEmp}
                aria-label="Tutup form karyawan"
                className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#F4F8FB]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveEmployee}>
              <div className="p-6 space-y-4">
                <div>
                  <label htmlFor="emp-nama" className="block text-sm font-medium text-[#0F172A] mb-1.5">
                    Nama Kasir / Karyawan
                  </label>
                  <input
                    id="emp-nama"
                    type="text"
                    required
                    value={empForm.nama}
                    onChange={(e) => setEmpForm((f) => ({ ...f, nama: e.target.value }))}
                    placeholder="Contoh: Budi (Kasir Shift Pagi)"
                    className="w-full px-3.5 py-2.5 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm text-[#0F172A] focus:outline-none focus:bg-white focus:border-[#00A2E8]"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label
                      htmlFor="emp-peran"
                      className="block text-sm font-medium text-[#0F172A] mb-1.5"
                    >
                      Peran / Jabatan
                    </label>
                    <select
                      id="emp-peran"
                      value={empForm.peran}
                      onChange={(e) =>
                        setEmpForm((f) => ({
                          ...f,
                          peran: normalizeRole(e.target.value),
                        }))
                      }
                      className="w-full px-3.5 py-2.5 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm text-[#0F172A] focus:outline-none focus:bg-white focus:border-[#00A2E8]"
                    >
                      <option value="KASIR">Kasir (KASIR)</option>
                      <option value="ADMIN">Admin (ADMIN)</option>
                      <option value="OWNER">Owner (OWNER)</option>
                    </select>
                  </div>

                  <div>
                    <label htmlFor="emp-pin" className="block text-sm font-medium text-[#0F172A] mb-1.5">
                      PIN Akses (4–6 Digit)
                    </label>
                    <div className="relative">
                      <input
                        id="emp-pin"
                        type={showEmpModalPin ? 'text' : 'password'}
                        inputMode="numeric"
                        maxLength={6}
                        required
                        value={empForm.pin}
                        onChange={(e) => {
                          const digits = e.target.value.replace(/\D/g, '').slice(0, 6);
                          setEmpForm((f) => ({ ...f, pin: digits }));
                        }}
                        placeholder="1234"
                        className="w-full px-3.5 pr-10 py-2.5 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm font-mono tracking-widest text-[#0F172A] focus:outline-none focus:bg-white focus:border-[#00A2E8]"
                      />
                      <button
                        type="button"
                        onClick={() => setShowEmpModalPin((prev) => !prev)}
                        aria-label={showEmpModalPin ? 'Sembunyikan PIN' : 'Tampilkan PIN'}
                        className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 text-[#64748B] hover:text-[#0077AD]"
                      >
                        {showEmpModalPin ? (
                          <EyeOff className="w-4 h-4" />
                        ) : (
                          <Eye className="w-4 h-4" />
                        )}
                      </button>
                    </div>
                  </div>
                </div>

                {duplicatePinOwnerOrStaff && (
                  <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800 flex items-start gap-2">
                    <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                    <span>
                      PIN ini sudah digunakan oleh <strong>{duplicatePinOwnerOrStaff}</strong>. Sebaiknya gunakan PIN unik untuk tiap kasir.
                    </span>
                  </div>
                )}

                <ToggleRow
                  label="Status Karyawan Aktif"
                  description="Karyawan nonaktif tidak muncul di layar login kasir Android"
                  checked={empForm.aktif}
                  onChange={(next) => setEmpForm((f) => ({ ...f, aktif: next }))}
                />
              </div>

              <div className="px-6 py-4 bg-[#F4F8FB] border-t border-[#E6EEF5] flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => setEmpModalOpen(false)}
                  disabled={savingEmp}
                  className="px-4 py-2 text-sm font-medium text-[#0F172A] bg-white border border-[#CBD9E6] rounded-xl"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={savingEmp}
                  className="inline-flex items-center gap-2 px-5 py-2 text-sm font-semibold text-white bg-[#00A2E8] hover:bg-[#008AC7] rounded-xl disabled:opacity-60"
                >
                  {savingEmp && <Loader2 className="w-4 h-4 animate-spin" />}
                  {empForm.id ? 'Simpan Perubahan' : 'Simpan Kasir'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Employee Confirmation */}
      <ConfirmModal
        open={Boolean(deleteEmpTarget)}
        title="Hapus Karyawan / Kasir?"
        description={`Karyawan "${deleteEmpTarget?.nama ?? ''}" tidak akan bisa lagi mengakses aplikasi kasir Android.`}
        confirmLabel="Ya, Hapus Karyawan"
        loading={deletingEmp}
        onConfirm={handleConfirmDeleteEmployee}
        onCancel={() => setDeleteEmpTarget(null)}
      />
    </div>
  );
}
