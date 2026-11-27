import { useMemo } from 'react';
import { Download, Printer, Share2, X } from 'lucide-react';
import {
  PdfPageOrientation,
  canSharePdfFiles,
  downloadPdfBlob,
  sharePdfBlob,
} from '../lib/pdfPrintExport';

interface PdfPreviewModalProps {
  open: boolean;
  title: string;
  subtitle: string;
  generating: boolean;
  pageDataUrls: string[];
  pdfBlob: Blob | null;
  orientation: PdfPageOrientation;
  onChangeOrientation: (next: PdfPageOrientation) => void;
  hasActiveFilter?: boolean;
  scope: 'all' | 'filtered';
  totalCount: number;
  filteredCount: number;
  onChangeScope: (next: 'all' | 'filtered') => void;
  baseFilename: string;
  onError: (msg: string) => void;
  onClose: () => void;
}

export function PdfPreviewModal({
  open,
  title,
  subtitle,
  generating,
  pageDataUrls,
  pdfBlob,
  orientation,
  onChangeOrientation,
  hasActiveFilter = false,
  scope,
  totalCount,
  filteredCount,
  onChangeScope,
  baseFilename,
  onError,
  onClose,
}: PdfPreviewModalProps) {
  const canShare = useMemo(() => canSharePdfFiles(), []);

  if (!open) return null;

  const handleDownload = async () => {
    if (!pdfBlob) return;
    const res = await downloadPdfBlob(pdfBlob, baseFilename);
    if (!res.ok && res.error) onError(res.error);
  };

  const handleShare = async () => {
    if (!pdfBlob) return;
    const res = await sharePdfBlob(pdfBlob, baseFilename, title);
    if (!res.ok && !res.cancelled && res.error) onError(res.error);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-3 sm:p-4 backdrop-blur-[2px]">
      <div className="flex max-h-[92vh] w-full max-w-6xl flex-col overflow-hidden rounded-xl border border-slate-200/90 bg-white shadow-xl">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/80 px-4 py-3 sm:px-5 sm:py-3.5">
          <div>
            <div className="flex items-center gap-2">
              <Printer className="h-4 w-4 text-sky-700" />
              <h3 className="text-base font-semibold tracking-tight text-slate-900">
                {title}
              </h3>
              {!generating && pageDataUrls.length > 0 && (
                <span className="rounded bg-slate-100 px-2 py-0.5 font-mono text-xs font-semibold text-slate-700">
                  {pageDataUrls.length} trang A4
                </span>
              )}
            </div>
            <p className="mt-0.5 text-xs text-slate-500">{subtitle}</p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {hasActiveFilter && (
              <div className="inline-flex rounded-lg border border-slate-200/80 bg-slate-100/90 p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => onChangeScope('all')}
                  className={`rounded-md px-2.5 py-1 font-medium transition-all whitespace-nowrap shrink-0 ${
                    scope === 'all'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Toàn bộ ({totalCount})
                </button>
                <button
                  type="button"
                  onClick={() => onChangeScope('filtered')}
                  className={`rounded-md px-2.5 py-1 font-medium transition-all whitespace-nowrap shrink-0 ${
                    scope === 'filtered'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Đang lọc ({filteredCount})
                </button>
              </div>
            )}

            <div className="inline-flex rounded-lg border border-slate-200/80 bg-slate-100/90 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => onChangeOrientation('landscape')}
                className={`rounded-md px-2.5 py-1 font-medium transition-all whitespace-nowrap shrink-0 ${
                  orientation === 'landscape'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Khổ A4 Ngang
              </button>
              <button
                type="button"
                onClick={() => onChangeOrientation('portrait')}
                className={`rounded-md px-2.5 py-1 font-medium transition-all whitespace-nowrap shrink-0 ${
                  orientation === 'portrait'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Khổ A4 Dọc
              </button>
            </div>

            {canShare && (
              <button
                type="button"
                disabled={generating || !pdfBlob}
                onClick={() => void handleShare()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-xs font-semibold text-sky-800 transition-colors hover:bg-sky-100 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <Share2 className="h-3.5 w-3.5" />
                <span>Lưu / In PDF</span>
              </button>
            )}

            <button
              type="button"
              disabled={generating || !pdfBlob}
              onClick={() => void handleDownload()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-sky-700 px-3.5 py-2 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-sky-800 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Tải file PDF</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-200 p-1.5 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-800"
              aria-label="Đóng xem trước PDF"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-auto bg-slate-200/75 p-4 sm:p-6">
          {generating ? (
            <div className="flex h-72 items-center justify-center text-sm text-slate-600">
              Đang dàn trang A4 và tạo file PDF để in ấn...
            </div>
          ) : pageDataUrls.length > 0 ? (
            <div className="mx-auto space-y-5">
              {pageDataUrls.map((url, idx) => (
                <div key={idx} className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs font-medium text-slate-600">
                    <span>
                      Trang {idx + 1} / {pageDataUrls.length} (
                      {orientation === 'landscape' ? 'A4 Ngang' : 'A4 Dọc'})
                    </span>
                  </div>
                  <img
                    src={url}
                    alt={`Bản in trang ${idx + 1}`}
                    className={`mx-auto rounded border border-slate-300 bg-white shadow-md ${
                      orientation === 'portrait' ? 'w-full max-w-3xl' : 'w-full'
                    }`}
                  />
                </div>
              ))}
            </div>
          ) : (
            <div className="flex h-72 items-center justify-center text-sm text-slate-500">
              Không thể tạo bản xem trước PDF.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
