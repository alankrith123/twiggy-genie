import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { VegType } from '../../shared/domain';

/** Small shared pieces. */

export function Logo() {
  return (
    <span className="logo">
      <svg viewBox="0 0 32 32" aria-hidden="true">
        <rect width="32" height="32" rx="9" />
        <path d="M8 22c8 1 14-4 16-13-9 0-15 4-15 11 3-4 6-6 9-7-4 2-8 5-10 9z" />
      </svg>
      <span>
        Twiggy <b>Genie</b>
      </span>
    </span>
  );
}

const MARKS: Record<VegType, string> = { veg: 'Vegetarian', egg: 'Contains egg', nonveg: 'Non-vegetarian' };

/** The mark every packaged food in India carries: green dot for veg, brown triangle for non-veg. */
export function VegMark({ type }: { type: VegType }) {
  return (
    <svg className={`mark mark-${type}`} viewBox="0 0 16 16" role="img" aria-label={MARKS[type]}>
      <title>{MARKS[type]}</title>
      <rect x="1" y="1" width="14" height="14" rx="2" />
      {type === 'veg' ? <circle cx="8" cy="8" r="3.6" /> : <path d="M8 3.8 12.2 11.6H3.8z" />}
    </svg>
  );
}

const ICONS = {
  check: 'M4 12.5 9.5 18 20 6.5',
  shield: 'M12 3 5 6v5c0 4.6 3 8.3 7 10 4-1.7 7-5.4 7-10V6zM9 12l2.2 2.2L15.5 10',
  lock: 'M7 11V8a5 5 0 0 1 10 0v3M5 11h14v9H5z',
  close: 'M6 6l12 12M18 6 6 18',
  send: 'M12 19V5M6 11l6-6 6 6',
  stop: 'M7 7h10v10H7z',
  mic: 'M12 15a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3zM6 11.5a6 6 0 0 0 12 0M12 17.5V21',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  bag: 'M6 8h12l1 12H5zM9 8a3 3 0 0 1 6 0',
  copy: 'M9 9h10v11H9zM5 15V4h10',
} as const;
export type IconName = keyof typeof ICONS;

export function Icon({ name }: { name: IconName }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d={ICONS[name]} />
    </svg>
  );
}

export function Copyable({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="copyable">
      <pre>{text}</pre>
      <button
        className="icon-button"
        aria-label={copied ? 'Copied' : 'Copy'}
        onClick={async () => {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }}
      >
        <Icon name={copied ? 'check' : 'copy'} />
      </button>
    </div>
  );
}

interface StepperProps {
  name: string;
  quantity: number;
  disabled: boolean;
  onChange(quantity: number): void;
}

export function Stepper({ name, quantity, disabled, onChange }: StepperProps) {
  return (
    <span className="stepper">
      <button
        aria-label={quantity > 1 ? `One less ${name}` : `Remove ${name}`}
        disabled={disabled || quantity === 0}
        onClick={() => onChange(quantity - 1)}
      >
        <Icon name="minus" />
      </button>
      <output aria-label="Quantity">{quantity}</output>
      <button aria-label={`One more ${name}`} disabled={disabled} onClick={() => onChange(quantity + 1)}>
        <Icon name="plus" />
      </button>
    </span>
  );
}

/** The browser's own dialog: it traps focus, closes on Escape and is announced properly. */
export function Dialog({ title, onClose, children }: { title: string; onClose(): void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className="dialog"
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === ref.current) onClose();
      }}
    >
      <div className="dialog-body">
        <header>
          <h2>{title}</h2>
          <button className="icon-button" aria-label="Close" onClick={onClose}>
            <Icon name="close" />
          </button>
        </header>
        {children}
      </div>
    </dialog>
  );
}
