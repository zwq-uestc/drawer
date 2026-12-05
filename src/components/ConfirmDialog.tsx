import React from 'react';
import { AlertTriangle, X } from 'lucide-react';

interface Props {
  open: boolean;
  title: string;
  description: string;
  detail?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export const ConfirmDialog: React.FC<Props> = ({
  open,
  title,
  description,
  detail,
  confirmLabel = '确认执行',
  cancelLabel = '取消',
  danger = true,
  onConfirm,
  onCancel,
}) => {
  if (!open) return null;

  return (
    <div
      className="scrim z-50 flex items-center justify-center p-4"
      onClick={onCancel}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="modal w-full max-w-md overflow-hidden"
      >
        <div className="space-y-3 p-5">
          <div className="flex items-start gap-3">
            <div
              className={`flex h-9 w-9 flex-none items-center justify-center rounded-ctl ${
                danger ? 'bg-danger-soft text-danger' : 'bg-warn-soft text-warn'
              }`}
            >
              <AlertTriangle className="h-5 w-5" />
            </div>
            <div className="min-w-0 flex-1">
              <h3 className="text-[14px] font-semibold text-ink-1">{title}</h3>
              <p className="mt-1 text-[12.5px] leading-relaxed text-ink-3">{description}</p>
            </div>
            <button
              type="button"
              onClick={onCancel}
              className="btn btn-icon btn-xs btn-ghost"
              aria-label="关闭"
            >
              <X />
            </button>
          </div>

          {detail && <pre className="code-block max-h-36 p-3">{detail}</pre>}
        </div>

        <div className="hairline-t flex items-center justify-end gap-2 bg-surface-2 px-5 py-3">
          <button
            type="button"
            onClick={onCancel}
            className="btn btn-sm btn-secondary"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className={`btn btn-sm ${danger ? 'btn-danger' : 'btn-primary'}`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
};
