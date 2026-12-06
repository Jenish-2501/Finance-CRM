import React, { useEffect, useRef, useState } from 'react';
import { Modal } from './Modal';
import { Button, Label, Textarea } from '../ui';
import { useT } from '../../i18n';

interface ReasonPromptModalProps {
  isOpen: boolean;
  title: string;
  subtitle?: string;
  prompt: string;
  confirmLabel: string;
  onClose: () => void;
  onConfirm: (reason: string) => void;
}

/**
 * In-app replacement for `window.prompt`.
 *
 * Electron does not implement `prompt()`, so it returns null without showing
 * anything — clicking Cancel looked like a no-op in the desktop app. This
 * dialog collects the audit reason (required) and hands it back to the caller.
 */
export const ReasonPromptModal: React.FC<ReasonPromptModalProps> = ({
  isOpen,
  title,
  subtitle,
  prompt,
  confirmLabel,
  onClose,
  onConfirm
}) => {
  const { t } = useT();
  const [reason, setReason] = useState('');
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    setReason('');
    // Modal focuses its close button first; move focus into the reason field.
    const id = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => window.clearTimeout(id);
  }, [isOpen]);

  const trimmed = reason.trim();

  const submit = () => {
    if (!trimmed) return;
    onConfirm(trimmed);
    onClose();
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={title}
      subtitle={subtitle}
      maxWidth="md"
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button variant="destructive" size="sm" onClick={submit} disabled={!trimmed}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        className="space-y-2"
      >
        <Label htmlFor="reason-prompt-field">{prompt}</Label>
        <Textarea
          id="reason-prompt-field"
          ref={inputRef}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          rows={3}
        />
      </form>
    </Modal>
  );
};
