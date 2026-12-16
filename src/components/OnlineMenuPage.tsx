import { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  Eye,
  QrCode,
  RefreshCw,
  ShoppingBag,
  Trash2,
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
  syncing?: boolean;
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
  syncing = false,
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

  const storeName = profile?.nama_toko?.trim() || 'Kedai Qilo POS';
  const cleanTable = tableInput.trim();

  useEffect(() => {
    let active = true;
    encodeCatalogSnapshot({
      profile,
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
  }, [profile, kategoriList, menus, addOns, menuAddOns, resepMenu, bahanBaku]);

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
