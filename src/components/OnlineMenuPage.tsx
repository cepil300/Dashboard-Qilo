import { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  Eye,
  Palette,
  QrCode,
  RefreshCw,
  ShoppingBag,
  Trash2,
  X,
} from 'lucide-react';
import {
  deleteRecord,
  getErrorMessage,
  isMenuAvailable,
  type AddOn,
  type BahanBaku,
  type HoldOrder,
  type Kategori,
  type MenuAddOnCrossRef,
  type MenuItem,
  type OnlineMenuTheme,
  type Profile,
  type ResepMenu,
} from '../lib/supabase';
import {
  formatDateTime,
  formatNumber,
  formatRupiah,
  parseTransaksiItems,
} from '../utils/format';
import {
  computeMenuAvailability,
  encodeCatalogSnapshot,
  normalizeWhatsappPhone,
  resolveHoldOrderCode,
  stripOrderCodeFromNote,
} from '../utils/menuAvailability';
import { ConfirmModal } from './ConfirmModal';

interface OnlineMenuPageProps {
  userId: string;
  profile: Profile | null;
  kategoriList: Kategori[];
  menus: MenuItem[];
  bahanBaku: BahanBaku[];
  resepMenu: ResepMenu[];
  addOns: AddOn[];
  menuAddOns: MenuAddOnCrossRef[];
  holdOrders: HoldOrder[];
  selectedTheme: OnlineMenuTheme;
  savingTheme?: boolean;
  syncing?: boolean;
  onThemeChange: (theme: OnlineMenuTheme) => Promise<void> | void;
  onRefresh: () => Promise<void>;
  onOpenPreview: (tableParam: string) => void;
  onNotify: (type: 'success' | 'error' | 'info', message: string) => void;
}

export function OnlineMenuPage({
  userId,
  profile,
  kategoriList,
  menus,
  bahanBaku,
  resepMenu,
  addOns,
  menuAddOns,
  holdOrders,
  selectedTheme,
  savingTheme = false,
  syncing = false,
  onThemeChange,
  onRefresh,
  onOpenPreview,
  onNotify,
}: OnlineMenuPageProps) {
  const [tableInput, setTableInput] = useState('');
  const [snapshotHash, setSnapshotHash] = useState('');
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [deleteHoldTarget, setDeleteHoldTarget] = useState<HoldOrder | null>(null);
  const [deletingHold, setDeletingHold] = useState(false);
  const [themeModalOpen, setThemeModalOpen] = useState(false);

  const storeName = profile?.nama_toko?.trim() || 'Kedai Qilo POS';
  const cleanTable = tableInput.trim();
  const activeThemeLabel =
    selectedTheme === 'neobrutalism'
      ? 'Neobrutalism'
      : selectedTheme === 'botanical'
        ? 'Forest Botanical'
        : 'Clean Modern';

  useEffect(() => {
    if (!themeModalOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setThemeModalOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [themeModalOpen]);

  useEffect(() => {
    let active = true;
    encodeCatalogSnapshot({
      profile,
      includeTheme: false,
      kategoriList,
      menus,
      addOns,
      menuAddOns,
      resepMenu,
      bahanBaku,
    })
      .then((encoded) => {
        if (active) setSnapshotHash(encoded);
      })
      .catch(() => {
        if (active) setSnapshotHash('');
      });
    return () => {
      active = false;
    };
  }, [
    profile?.nama_toko,
    profile?.tagline_toko,
    profile?.alamat_toko,
    profile?.telepon_toko,
    profile?.pajak_aktif,
    profile?.pajak_persen,
    profile?.service_aktif,
    profile?.service_persen,
    kategoriList,
    menus,
    addOns,
    menuAddOns,
    resepMenu,
    bahanBaku,
  ]);

  const onlineMenuUrl = useMemo(() => {
    const origin =
      typeof window !== 'undefined' && window.location.origin
        ? window.location.origin
        : 'https://dashboard.qilopos.web.id';
    const url = new URL(origin);
    url.searchParams.set('menu', userId);
    if (cleanTable) {
      url.searchParams.set('meja', cleanTable);
    }
    if (snapshotHash && snapshotHash.length <= 2400) {
      url.hash = `c=${snapshotHash}`;
    }
    return url.toString();
  }, [userId, cleanTable, snapshotHash]);

  useEffect(() => {
    let active = true;
    QRCode.toDataURL(onlineMenuUrl, {
      width: 480,
      margin: 2,
      color: {
        dark: '#0F172A',
        light: '#FFFFFF',
      },
    })
      .then((dataUrl) => {
        if (active) setQrDataUrl(dataUrl);
      })
      .catch(() => {
        if (active) setQrDataUrl('');
      });
    return () => {
      active = false;
    };
  }, [onlineMenuUrl]);

  const catalogStats = useMemo(() => {
    const activeMenus = menus.filter((m) => isMenuAvailable(m));
    let availableCount = 0;
    let outOfStockCount = 0;
    for (const m of activeMenus) {
      const avail = computeMenuAvailability(m, resepMenu, bahanBaku);
      if (avail.isAvailableOnline) availableCount += 1;
      else outOfStockCount += 1;
    }
    return {
      totalMenus: activeMenus.length,
      availableCount,
      outOfStockCount,
      totalCategories: kategoriList.length,
      hasWhatsapp: Boolean(normalizeWhatsappPhone(profile?.telepon_toko)),
    };
  }, [menus, resepMenu, bahanBaku, kategoriList.length, profile?.telepon_toko]);

  const handleCopyUrl = async () => {
    try {
      await navigator.clipboard.writeText(onlineMenuUrl);
      setCopiedUrl(true);
      onNotify('success', 'Tautan Online Menu berhasil disalin.');
      setTimeout(() => setCopiedUrl(false), 2000);
    } catch {
      onNotify('error', 'Gagal menyalin tautan ke clipboard.');
    }
  };

  const handleDownloadQrPoster = () => {
    if (!qrDataUrl) {
      onNotify('error', 'QR Code sedang disiapkan, coba sesaat lagi.');
      return;
    }
    const img = new Image();
    img.onload = () => {
      const width = 720;
      const height = 920;
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, width, height);

      ctx.fillStyle = '#00A2E8';
      ctx.fillRect(0, 0, width, 18);

      ctx.fillStyle = '#0F172A';
      ctx.font = 'bold 40px "Plus Jakarta Sans", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(storeName.slice(0, 28), width / 2, 108);

      ctx.fillStyle = '#0077AD';
      ctx.font = '600 24px "Plus Jakarta Sans", sans-serif';
      ctx.fillText(
        cleanTable ? `ONLINE MENU · MEJA ${cleanTable.toUpperCase()}` : 'ONLINE MENU PELANGGAN',
        width / 2,
        156
      );

      const qrSize = 460;
      const qrX = (width - qrSize) / 2;
      const qrY = 205;
      ctx.strokeStyle = '#DCE7F0';
      ctx.lineWidth = 3;
      ctx.strokeRect(qrX - 18, qrY - 18, qrSize + 36, qrSize + 36);
      ctx.drawImage(img, qrX, qrY, qrSize, qrSize);

      ctx.fillStyle = '#0F172A';
      ctx.font = '600 24px "Plus Jakarta Sans", sans-serif';
      ctx.fillText('Scan QR untuk pesan · Bayar di kasir', width / 2, 750);

      ctx.fillStyle = '#64748B';
      ctx.font = '400 18px "Plus Jakarta Sans", sans-serif';
      ctx.fillText('Terhubung dengan Qilo Point of Sale', width / 2, 795);

      const link = document.createElement('a');
      const slug = storeName.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      const tableSuffix = cleanTable
        ? `-meja-${cleanTable.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`
        : '';
      link.download = `qr-online-menu-${slug}${tableSuffix}.png`;
      link.href = canvas.toDataURL('image/png');
      link.click();
      onNotify('success', 'Poster QR Code Online Menu berhasil diunduh.');
    };
    img.src = qrDataUrl;
  };

  const handleConfirmDeleteHold = async () => {
    if (!deleteHoldTarget) return;
    setDeletingHold(true);
    try {
      await deleteRecord('hold_orders', deleteHoldTarget, userId);
      await onRefresh();
      onNotify(
        'success',
        `Antrean pesanan "${deleteHoldTarget.nama_pelanggan || 'Pelanggan'}" telah dihapus.`
      );
      setDeleteHoldTarget(null);
    } catch (err: unknown) {
      onNotify('error', getErrorMessage(err, 'Gagal menghapus antrean pesanan.'));
    } finally {
      setDeletingHold(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-[#0F172A] tracking-tight">
            Menu Digital Pelanggan
          </h1>
          <p className="text-sm text-[#475569] mt-1">
            Bagikan tautan atau QR Code meja agar pelanggan dapat melihat menu, mengirim pesanan ke kasir, dan membayar di kasir.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 self-start sm:self-auto">
          <button
            type="button"
            onClick={() => setThemeModalOpen(true)}
            title={`Atur Tema Tampilan (${activeThemeLabel})`}
            aria-label={`Atur Tema Tampilan Menu Online (${activeThemeLabel})`}
            aria-haspopup="dialog"
            aria-expanded={themeModalOpen}
            className="relative inline-flex items-center justify-center w-10 h-10 bg-white hover:bg-[#F4F8FB] text-[#0F172A] border border-[#CBD9E6] hover:border-[#00A2E8] rounded-xl transition-colors shrink-0"
          >
            <Palette className="w-4 h-4 text-[#0077AD]" />
            <span
              aria-hidden="true"
              className={`absolute -top-1 -right-1 w-3 h-3 rounded-full border-2 border-white ${
                selectedTheme === 'neobrutalism'
                  ? 'bg-[#FFD60A] ring-1 ring-[#111827]'
                  : selectedTheme === 'botanical'
                    ? 'bg-[#164427]'
                    : 'bg-[#00A2E8]'
              }`}
            />
          </button>

          <button
            type="button"
            onClick={() => onOpenPreview(cleanTable)}
            className="inline-flex items-center gap-2 px-4 py-2.5 bg-[#00A2E8] hover:bg-[#008AC7] text-white text-xs sm:text-sm font-semibold rounded-xl transition-colors whitespace-nowrap"
          >
            <Eye className="w-4 h-4" />
            Pratinjau Tampilan Customer
          </button>
        </div>
      </div>

      {/* Shareable Link + QR Code Card */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        <section className="lg:col-span-7 bg-white border border-[#DCE7F0] rounded-2xl p-6 flex flex-col justify-between space-y-5">
          <div className="space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-[#E8F7FE] border border-[#CBEAF9] flex items-center justify-center shrink-0 text-[#00A2E8]">
                <QrCode className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-base font-semibold text-[#0F172A]">
                  Tautan &amp; QR Code Meja
                </h2>
                <p className="text-xs text-[#475569] mt-0.5">
                  Katalog menu tersemat langsung di tautan sehingga tetap tampil meski database Supabase memakai mode RLS Private-Only.
                </p>
              </div>
            </div>

            <div>
              <label
                htmlFor="online-menu-table"
                className="block text-xs font-semibold text-[#0F172A] mb-1.5"
              >
                Nomor Meja (Opsional — untuk QR khusus meja)
              </label>
              <input
                id="online-menu-table"
                type="text"
                value={tableInput}
                onChange={(e) => setTableInput(e.target.value)}
                placeholder="Kosongkan untuk QR umum, atau isi misal: 01, VIP-2"
                className="w-full px-3.5 py-2.5 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm text-[#0F172A] focus:outline-none focus:bg-white focus:border-[#00A2E8]"
              />
            </div>

            <div>
              <span className="block text-xs font-semibold text-[#0F172A] mb-1.5">
                Link Online Menu Toko
              </span>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  readOnly
                  value={onlineMenuUrl}
                  aria-label="URL Online Menu"
                  className="flex-1 px-3.5 py-2.5 bg-[#F4F8FB] border border-[#DCE7F0] rounded-xl text-xs font-mono text-[#475569] select-all"
                />
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={handleCopyUrl}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2.5 bg-[#F4F8FB] hover:bg-[#E8F7FE] text-[#0077AD] border border-[#CBD9E6] text-xs font-semibold rounded-xl transition-colors whitespace-nowrap"
                  >
                    {copiedUrl ? (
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
                    href={onlineMenuUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-3.5 py-2.5 bg-white hover:bg-[#F4F8FB] text-[#0F172A] border border-[#CBD9E6] text-xs font-semibold rounded-xl transition-colors whitespace-nowrap"
                  >
                    <ExternalLink className="w-3.5 h-3.5 text-[#00A2E8]" />
                    Buka Tab Baru
                  </a>
                </div>
              </div>
            </div>
          </div>

          {/* Katalog summary strip */}
          <div className="pt-4 border-t border-[#E6EEF5] grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <div className="p-3 rounded-xl bg-[#F4F8FB] border border-[#E6EEF5]">
              <span className="text-[#64748B] block">Menu Tersedia</span>
              <span className="text-base font-mono tabular-nums font-bold text-[#0F172A] mt-0.5 block">
                {formatNumber(catalogStats.availableCount)} / {formatNumber(catalogStats.totalMenus)}
              </span>
            </div>
            <div className="p-3 rounded-xl bg-[#F4F8FB] border border-[#E6EEF5]">
              <span className="text-[#64748B] block">Habis / Pesan di Kasir</span>
              <span className="text-base font-mono tabular-nums font-bold text-[#0F172A] mt-0.5 block">
                {formatNumber(catalogStats.outOfStockCount)}
              </span>
            </div>
            <div className="p-3 rounded-xl bg-[#F4F8FB] border border-[#E6EEF5]">
              <span className="text-[#64748B] block">Kategori</span>
              <span className="text-base font-mono tabular-nums font-bold text-[#0F172A] mt-0.5 block">
                {formatNumber(catalogStats.totalCategories)}
              </span>
            </div>
            <div className="p-3 rounded-xl bg-[#F4F8FB] border border-[#E6EEF5]">
              <span className="text-[#64748B] block">Order WhatsApp</span>
              <span
                className={`text-xs font-semibold mt-1 block ${
                  catalogStats.hasWhatsapp ? 'text-emerald-700' : 'text-amber-700'
                }`}
              >
                {catalogStats.hasWhatsapp ? 'Aktif (No. Toko)' : 'Atur di Pengaturan'}
              </span>
            </div>
          </div>
        </section>

        {/* QR Code Preview Card */}
        <section className="lg:col-span-5 bg-white border border-[#DCE7F0] rounded-2xl p-6 flex flex-col items-center justify-between text-center space-y-4">
          <div className="space-y-1">
            <span className="text-sm font-bold text-[#0F172A] block">{storeName}</span>
            <span className="text-xs text-[#64748B] block">
              {cleanTable ? `QR Online Menu · Meja ${cleanTable}` : 'QR Online Menu Umum'}
            </span>
          </div>

          <div className="p-3 rounded-2xl border border-[#DCE7F0] bg-white">
            {qrDataUrl ? (
              <img
                src={qrDataUrl}
                alt={`QR Code Online Menu ${storeName}`}
                className="w-44 h-44 object-contain"
              />
            ) : (
              <div className="w-44 h-44 flex items-center justify-center text-xs text-[#64748B]">
                Menyiapkan QR...
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={handleDownloadQrPoster}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-[#00A2E8] hover:bg-[#008AC7] text-white text-xs sm:text-sm font-semibold rounded-xl transition-colors"
          >
            <Download className="w-4 h-4" />
            Unduh Poster QR (PNG)
          </button>
        </section>
      </div>

      {/* Theme Selector Modal (triggered by Palette icon button) */}
      {themeModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="online-menu-theme-modal-title"
          onClick={() => setThemeModalOpen(false)}
          className="fixed inset-0 z-50 bg-[#0F172A]/45 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-4xl max-h-[90vh] overflow-y-auto bg-white border border-[#DCE7F0] rounded-2xl shadow-2xl p-5 sm:p-6 space-y-5"
          >
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-[#E8F7FE] border border-[#CBEAF9] flex items-center justify-center shrink-0 text-[#00A2E8]">
                  <Palette className="w-5 h-5" />
                </div>
                <div>
                  <h2
                    id="online-menu-theme-modal-title"
                    className="text-base sm:text-lg font-bold text-[#0F172A]"
                  >
                    Tema Tampilan Menu Online
                  </h2>
                  <p className="text-xs text-[#475569] mt-0.5">
                    Pilih gaya visual halaman menu digital pelanggan. Tema otomatis diterapkan pada tampilan customer tanpa mengubah QR Code atau tautan meja.
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {savingTheme && (
                  <span className="text-xs font-medium text-[#0077AD]">
                    Menyimpan...
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => setThemeModalOpen(false)}
                  aria-label="Tutup pengaturan tema"
                  className="p-2 rounded-xl text-[#64748B] hover:text-[#0F172A] hover:bg-[#F4F8FB] transition-colors"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {/* Theme 1: Clean Modern (Default) */}
              <button
                type="button"
                disabled={savingTheme}
                onClick={() => onThemeChange('clean')}
                aria-pressed={selectedTheme === 'clean'}
                className={`text-left rounded-2xl border p-4 transition-all flex flex-col gap-3 ${
                  selectedTheme === 'clean'
                    ? 'border-[#00A2E8] bg-[#F4FAFE] ring-2 ring-[#00A2E8]/20'
                    : 'border-[#DCE7F0] bg-white hover:border-[#94D4F4]'
                }`}
              >
                {/* Mini Visual Swatch: Clean */}
                <div className="theme-swatch-keep-light w-full rounded-xl bg-[#F4F8FB] border border-[#DCE7F0] p-3 space-y-2.5">
                  <div className="flex items-center justify-between bg-white border border-[#DCE7F0] rounded-lg px-2.5 py-1.5">
                    <span className="text-[11px] font-bold text-[#0F172A] truncate">
                      {storeName}
                    </span>
                    <span className="px-2 py-0.5 rounded-md bg-[#00A2E8] text-white text-[10px] font-semibold">
                      Keranjang (2)
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div className="bg-white border border-[#DCE7F0] rounded-lg p-2 flex items-center justify-between gap-1.5">
                      <div className="min-w-0">
                        <div className="h-2 w-12 bg-[#0F172A]/80 rounded mb-1" />
                        <div className="h-1.5 w-8 bg-[#64748B]/50 rounded" />
                      </div>
                      <span className="px-1.5 py-0.5 rounded bg-[#00A2E8] text-white text-[9px] font-semibold shrink-0">
                        + Tambah
                      </span>
                    </div>
                    <div className="bg-white border border-[#DCE7F0] rounded-lg p-2 flex items-center justify-between gap-1.5">
                      <div className="min-w-0">
                        <div className="h-2 w-10 bg-[#0F172A]/80 rounded mb-1" />
                        <div className="h-1.5 w-8 bg-[#64748B]/50 rounded" />
                      </div>
                      <span className="px-1.5 py-0.5 rounded bg-[#00A2E8] text-white text-[9px] font-semibold shrink-0">
                        + Tambah
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex items-start justify-between gap-3">
                  <div>
                    <span className="text-sm font-bold text-[#0F172A] block">
                      Clean Modern (Default)
                    </span>
                    <span className="text-xs text-[#475569] block mt-0.5">
                      Tampilan bersih bernuansa biru langit yang rapi, ringan, dan familiar.
                    </span>
                  </div>
                  <span
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold shrink-0 whitespace-nowrap ${
                      selectedTheme === 'clean'
                        ? 'bg-[#00A2E8] text-white'
                        : 'bg-[#F4F8FB] text-[#64748B] border border-[#DCE7F0]'
                    }`}
                  >
                    {selectedTheme === 'clean' ? 'Aktif' : 'Pilih'}
                  </span>
                </div>
              </button>

              {/* Theme 2: Neobrutalism */}
              <button
                type="button"
                disabled={savingTheme}
                onClick={() => onThemeChange('neobrutalism')}
                aria-pressed={selectedTheme === 'neobrutalism'}
                className={`text-left rounded-2xl border p-4 transition-all flex flex-col gap-3 ${
                  selectedTheme === 'neobrutalism'
                    ? 'border-[#111827] bg-[#FFFDF4] ring-2 ring-[#111827]/15'
                    : 'border-[#DCE7F0] bg-white hover:border-[#94A3B8]'
                }`}
              >
                {/* Mini Visual Swatch: Neobrutalism */}
                <div className="theme-swatch-keep-light w-full rounded-xl bg-[#FFFDF4] border-2 border-[#111827] p-3 space-y-2.5">
                  <div className="flex items-center justify-between bg-white border-2 border-[#111827] rounded-md px-2.5 py-1.5 shadow-[2px_2px_0px_#111827]">
                    <span className="text-[11px] font-extrabold text-[#111827] truncate uppercase tracking-tight">
                      {storeName}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-[#FFD60A] border-2 border-[#111827] text-[#111827] text-[10px] font-extrabold">
                      Keranjang (2)
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div className="bg-white border-2 border-[#111827] rounded-md p-2 shadow-[2px_2px_0px_#111827] flex items-center justify-between gap-1.5">
                      <div className="min-w-0">
                        <div className="h-2 w-12 bg-[#111827] rounded-xs mb-1" />
                        <div className="h-1.5 w-8 bg-[#111827]/45 rounded-xs" />
                      </div>
                      <span className="px-1.5 py-0.5 rounded bg-[#FFD60A] border border-[#111827] text-[#111827] text-[9px] font-extrabold shrink-0">
                        + Tambah
                      </span>
                    </div>
                    <div className="bg-white border-2 border-[#111827] rounded-md p-2 shadow-[2px_2px_0px_#111827] flex items-center justify-between gap-1.5">
                      <div className="min-w-0">
                        <div className="h-2 w-10 bg-[#111827] rounded-xs mb-1" />
                        <div className="h-1.5 w-8 bg-[#111827]/45 rounded-xs" />
                      </div>
                      <span className="px-1.5 py-0.5 rounded bg-[#38BDF8] border border-[#111827] text-[#111827] text-[9px] font-extrabold shrink-0">
                        + Opsi
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex items-start justify-between gap-3">
                  <div>
                    <span className="text-sm font-bold text-[#0F172A] block">
                      Neobrutalism
                    </span>
                    <span className="text-xs text-[#475569] block mt-0.5">
                      Garis tepi hitam tegas, bayangan offset solid, dan aksen kuning kontras tinggi.
                    </span>
                  </div>
                  <span
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold shrink-0 whitespace-nowrap ${
                      selectedTheme === 'neobrutalism'
                        ? 'bg-[#FFD60A] text-[#111827] border-2 border-[#111827]'
                        : 'bg-[#F4F8FB] text-[#64748B] border border-[#DCE7F0]'
                    }`}
                  >
                    {selectedTheme === 'neobrutalism' ? 'Aktif' : 'Pilih'}
                  </span>
                </div>
              </button>

              {/* Theme 3: Forest Botanical */}
              <button
                type="button"
                disabled={savingTheme}
                onClick={() => onThemeChange('botanical')}
                aria-pressed={selectedTheme === 'botanical'}
                className={`text-left rounded-2xl border p-4 transition-all flex flex-col gap-3 ${
                  selectedTheme === 'botanical'
                    ? 'border-[#164427] bg-[#F6F7F2] ring-2 ring-[#164427]/20'
                    : 'border-[#DCE7F0] bg-white hover:border-[#8AB096]'
                }`}
              >
                {/* Mini Visual Swatch: Forest Botanical */}
                <div className="theme-swatch-keep-light w-full rounded-xl bg-[#F6F7F2] border border-[#D4E0D7] p-3 space-y-2.5">
                  <div className="flex items-center justify-between bg-white border border-[#D4E0D7] rounded-lg px-2.5 py-1.5">
                    <span className="text-[11px] font-bold text-[#142419] truncate">
                      {storeName}
                    </span>
                    <span className="px-2 py-0.5 rounded-md bg-[#164427] text-[#F6F7F2] text-[10px] font-semibold">
                      Keranjang (2)
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div className="bg-white border border-[#D4E0D7] rounded-lg p-2 flex items-center justify-between gap-1.5">
                      <div className="min-w-0">
                        <div className="h-2 w-12 bg-[#142419]/85 rounded mb-1" />
                        <div className="h-1.5 w-8 bg-[#5A7262]/55 rounded" />
                      </div>
                      <span className="px-1.5 py-0.5 rounded bg-[#164427] text-[#F6F7F2] text-[9px] font-semibold shrink-0">
                        + Tambah
                      </span>
                    </div>
                    <div className="bg-white border border-[#D4E0D7] rounded-lg p-2 flex items-center justify-between gap-1.5">
                      <div className="min-w-0">
                        <div className="h-2 w-10 bg-[#142419]/85 rounded mb-1" />
                        <div className="h-1.5 w-8 bg-[#5A7262]/55 rounded" />
                      </div>
                      <span className="px-1.5 py-0.5 rounded bg-[#164427] text-[#F6F7F2] text-[9px] font-semibold shrink-0">
                        + Tambah
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex items-start justify-between gap-3">
                  <div>
                    <span className="text-sm font-bold text-[#0F172A] block">
                      Forest Botanical
                    </span>
                    <span className="text-xs text-[#475569] block mt-0.5">
                      Putih gading hangat dengan aksen hijau hutan yang tenang dan natural.
                    </span>
                  </div>
                  <span
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold shrink-0 whitespace-nowrap ${
                      selectedTheme === 'botanical'
                        ? 'bg-[#164427] text-[#F6F7F2]'
                        : 'bg-[#F4F8FB] text-[#64748B] border border-[#DCE7F0]'
                    }`}
                  >
                    {selectedTheme === 'botanical' ? 'Aktif' : 'Pilih'}
                  </span>
                </div>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Incoming Hold / Online Orders */}
      <section className="bg-white border border-[#DCE7F0] rounded-2xl overflow-hidden">
        <div className="p-5 sm:p-6 border-b border-[#E6EEF5] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#E8F7FE] border border-[#CBEAF9] flex items-center justify-center shrink-0 text-[#00A2E8]">
              <ShoppingBag className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-[#0F172A]">
                Antrean Pesanan Kasir &amp; Online ({holdOrders.length})
              </h2>
              <p className="text-xs text-[#475569] mt-0.5">
                Daftar pesanan dari tabel <code className="font-mono">hold_orders</code> yang siap diproses di kasir.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => onRefresh()}
            disabled={syncing}
            className="inline-flex items-center gap-2 px-3.5 py-2 bg-[#F4F8FB] hover:bg-[#E8F7FE] text-[#0077AD] border border-[#CBD9E6] text-xs font-semibold rounded-xl transition-colors self-start sm:self-center disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
            Muat Ulang Antrean
          </button>
        </div>

        {holdOrders.length === 0 ? (
          <div className="p-10 text-center text-xs text-[#64748B]">
            Belum ada pesanan di antrean saat ini.
          </div>
        ) : (
          <div className="divide-y divide-[#EAF1F7]">
            {holdOrders.map((order) => {
              const { items } = parseTransaksiItems(order.items_json);
              const tableLabel = order.nomor_meja ?? order.meja ?? '-';
              const total = Number(order.total_estimasi ?? order.total ?? 0);
              const orderCode = resolveHoldOrderCode(order);
              const cleanedNote = stripOrderCodeFromNote(order.catatan ?? order.keterangan);

              return (
                <div
                  key={order.id}
                  className="p-5 flex flex-col md:flex-row md:items-center justify-between gap-4 hover:bg-[#F4F8FB] transition-colors"
                >
                  <div className="space-y-1.5 min-w-0">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="px-2 py-0.5 rounded-md bg-[#E8F7FE] border border-[#CBEAF9] text-[#0077AD] font-mono font-bold text-[11px]">
                        {orderCode}
                      </span>
                      <span className="text-sm font-bold text-[#0F172A]">
                        {order.nama_pelanggan || 'Pelanggan'}
                      </span>
                      <span className="text-[#64748B]" aria-hidden="true">
                        ·
                      </span>
                      <span className="font-semibold text-[#0077AD]">{tableLabel}</span>
                      <span className="text-[#64748B]" aria-hidden="true">
                        ·
                      </span>
                      <span className="text-[#64748B]">
                        {formatDateTime(order.waktu_simpan ?? order.updated_at ?? order.created_at)}
                      </span>
                    </div>

                    <p className="text-xs text-[#475569] leading-relaxed">
                      {items.length > 0
                        ? items
                            .map(
                              (it) =>
                                `${it.qty}x ${it.nama}${
                                  it.add_ons && it.add_ons.length > 0
                                    ? ` (+${it.add_ons.map((a) => a.nama).join(', ')})`
                                    : ''
                                }`
                            )
                            .join(' · ')
                        : 'Detail item tidak tersedia'}
                    </p>
                    {cleanedNote && cleanedNote !== 'Pesanan Online Customer' && (
                      <p className="text-[11px] text-[#64748B]">
                        Catatan: {cleanedNote}
                      </p>
                    )}
                  </div>

                  <div className="flex items-center justify-between md:justify-end gap-4 shrink-0">
                    <span className="text-sm font-mono tabular-nums font-bold text-[#0F172A]">
                      {formatRupiah(total)}
                    </span>
                    <button
                      type="button"
                      onClick={() => setDeleteHoldTarget(order)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-red-700 bg-white hover:bg-red-50 border border-[#DCE7F0] hover:border-red-200 rounded-lg transition-colors"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Hapus
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <ConfirmModal
        open={Boolean(deleteHoldTarget)}
        title="Hapus Pesanan dari Antrean?"
        description={`Pesanan ${deleteHoldTarget ? `${resolveHoldOrderCode(deleteHoldTarget)} ` : ''}atas nama "${deleteHoldTarget?.nama_pelanggan ?? 'Pelanggan'}" akan dihapus dari daftar antrean.`}
        confirmLabel="Ya, Hapus"
        loading={deletingHold}
        onConfirm={handleConfirmDeleteHold}
        onCancel={() => setDeleteHoldTarget(null)}
      />
    </div>
  );
}
