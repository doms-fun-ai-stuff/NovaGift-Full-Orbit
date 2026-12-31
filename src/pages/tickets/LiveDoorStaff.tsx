import { formatInZone } from './ticketPresentation';
/**
 * Door staff access on the live dashboard: one expiring grant per phone, a
 * short-lived pairing QR (/door#<setup>) with a copy action, and revoke or
 * replace for a lost or wrong device. The setup token lives in this
 * component's memory only and is dropped once used, expired or dismissed.
 */
import { useCallback, useEffect, useId, useMemo, useState, type FormEvent } from 'react';
import QRCode from 'qrcode';
import { Copy, QrCode, RefreshCcw, ShieldOff, UserPlus } from 'lucide-react';
import {
  SETUP_LIFETIME_MS,
  createDoorDevice,
  doorSetupUrl,
  revokeDoorDevice,
  type DoorDevice,
  type DoorDeviceState,
  type DoorEntry,
} from '@/api/ticketHost';
import { errorText } from '@/api/http';
import { Field, Notice, Spinner, Surface, TButton, TicketDialog, inputClass } from './ticketUi';
import { shortDuration, useNow } from './liveStatus';

export const DEFAULT_GATE = 'Main entrance';

type Pairing = { deviceId: string; setup: string; operator: string; gate: string; createdAt: number };

const STATE: Record<DoorDeviceState, { label: string; tone: string }> = {
  ACTIVE: { label: 'Paired', tone: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-400/15 dark:text-emerald-200' },
  PENDING: { label: 'Waiting to pair', tone: 'bg-amber-100 text-amber-900 dark:bg-amber-400/15 dark:text-amber-200' },
  REVOKED: { label: 'Revoked', tone: 'bg-red-100 text-red-800 dark:bg-red-400/15 dark:text-red-200' },
  EXPIRED: { label: 'Expired', tone: 'bg-slate-100 text-slate-700 dark:bg-white/10 dark:text-slate-300' },
};

const isCurrent = (d: DoorDevice) => d.state === 'ACTIVE' || d.state === 'PENDING';

function PairingPanel({ pairing, device, timeZone, onDone }: {
  pairing: Pairing;
  device: DoorDevice | undefined;
  timeZone: string;
  onDone: () => void;
}) {
  const now = useNow(1_000);
  const [qr, setQr] = useState<string | null>(null);
  const [qrFailed, setQrFailed] = useState(false);
  const [copy, setCopy] = useState<'idle' | 'copied' | 'manual'>('idle');
  const url = doorSetupUrl(pairing.setup);
  const left = pairing.createdAt + SETUP_LIFETIME_MS - now;
  const paired = device?.state === 'ACTIVE';
  const ended = device?.state === 'REVOKED' || device?.state === 'EXPIRED';
  const usable = !paired && !ended && left > 0;

  useEffect(() => {
    let live = true;
    QRCode.toDataURL(url, { errorCorrectionLevel: 'M', margin: 2, width: 520, color: { dark: '#0b1020', light: '#ffffff' } })
      .then((src) => live && setQr(src))
      .catch(() => live && setQrFailed(true));
    return () => {
      live = false;
    };
  }, [url]);

  // Once the phone has paired (or the link has lapsed) the token is no use to anyone: drop it.
  useEffect(() => {
    if (paired || ended) {
      const t = window.setTimeout(onDone, paired ? 4_000 : 0);
      return () => window.clearTimeout(t);
    }
  }, [paired, ended, onDone]);

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(url);
      setCopy('copied');
    } catch {
      setCopy('manual');
    }
  }

  return (
    <div className="rounded-3xl bg-[#f5f2fb] p-4 ring-1 ring-violet-200/70 dark:bg-white/5 dark:ring-white/10" data-testid="live-pairing" aria-live="polite">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[12px] font-semibold uppercase tracking-[0.16em] text-[#3b2a8f] dark:text-[#cdd3ff]">Pair a door phone</p>
          <p className="mt-1 truncate text-[16px] font-semibold text-slate-950 dark:text-white">
            {pairing.operator} · {pairing.gate}
          </p>
        </div>
        <TButton variant="quiet" className="min-h-10! px-3! text-[14px]!" onClick={onDone} data-testid="live-pairing-done">
          {paired ? 'Close' : 'Hide'}
        </TButton>
      </div>

      {paired ? (
        <div className="mt-3">
          <Notice tone="success" testId="live-pairing-paired">
            Paired. {pairing.operator} can scan at {pairing.gate} until {device ? formatInZone(device.expiresAt, timeZone, 'h:mm a') : 'the end of the shift'}.
          </Notice>
        </div>
      ) : !usable ? (
        <div className="mt-3">
          <Notice tone="warning" testId="live-pairing-expired">
            This pairing link has expired. Use Replace on {pairing.operator}'s row for a fresh one.
          </Notice>
        </div>
      ) : (
        <>
          {qrFailed ? (
            <div className="mt-4">
              <Notice tone="error" testId="live-pair-qr-failed">
                The pairing code could not be drawn. Copy the pairing link below and send it to {pairing.operator} instead.
              </Notice>
            </div>
          ) : (
            <div className="mx-auto mt-4 w-full max-w-[240px] rounded-2xl bg-white p-2 ring-1 ring-slate-200">
              {qr ? (
                <img src={qr} alt={`Pairing QR code for ${pairing.operator} at ${pairing.gate}`} className="aspect-square w-full [image-rendering:pixelated]" data-testid="live-pair-qr" onError={() => setQrFailed(true)} />
              ) : (
                <div role="status" className="flex aspect-square w-full items-center justify-center text-slate-500">
                  <Spinner className="h-6 w-6" />
                  <span className="sr-only">Drawing the pairing code…</span>
                </div>
              )}
            </div>
          )}
          <p className="mt-3 text-center text-[14px] text-slate-700 dark:text-slate-300">
            {qrFailed ? `${pairing.operator} opens the link on their phone.` : `${pairing.operator} scans this with their phone camera.`} Works once, for <span className="font-semibold tabular-nums">{shortDuration(left)}</span> more.
          </p>
          <div className="mt-3 flex justify-center">
            <TButton variant="secondary" onClick={copyLink} data-testid="live-pair-copy">
              <Copy aria-hidden="true" className="h-4 w-4" />
              {copy === 'copied' ? 'Link copied' : 'Copy pairing link'}
            </TButton>
          </div>
          {copy === 'manual' && (
            <div className="mt-3">
              <label htmlFor="live-pair-link" className="text-[13px] font-medium text-slate-600 dark:text-slate-400">
                Copying is blocked here. Select the link and copy it yourself:
              </label>
              <input id="live-pair-link" readOnly className={`${inputClass} mt-1 text-[13px]!`} value={url} onFocus={(e) => e.currentTarget.select()} />
            </div>
          )}
          <p className="mt-3 text-[13px] leading-snug text-slate-600 dark:text-slate-400">
            Anyone holding this link can pair as door staff for this event until it is used. Send it only to {pairing.operator}, directly.
          </p>
        </>
      )}
    </div>
  );
}

function DeviceRow({ device, timeZone, entryCount, busy, onRevoke, onReplace, onReview }: {
  device: DoorDevice;
  timeZone: string;
  entryCount: number;
  busy: boolean;
  onRevoke: () => void;
  onReplace: () => void;
  onReview: () => void;
}) {
  const s = STATE[device.state];
  return (
    <li className="py-3.5" data-testid="live-device-row" data-device-state={device.state}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate text-[15px] font-semibold text-slate-950 dark:text-white">{device.operator}</p>
          <p className="truncate text-[13px] text-slate-500 dark:text-slate-400">
            {device.gate}
            {isCurrent(device) && <> · until {formatInZone(device.expiresAt, timeZone, 'h:mm a')}</>}
            {entryCount > 0 && <> · {entryCount} {entryCount === 1 ? 'entry' : 'entries'}</>}
          </p>
        </div>
        <span className={`shrink-0 rounded-full px-2.5 py-1 text-[12px] font-semibold leading-none ${s.tone}`}>{s.label}</span>
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        {isCurrent(device) && (
          <>
            <TButton variant="secondary" className="min-h-10! px-4! text-[14px]!" disabled={busy} onClick={onReplace} aria-label={`Replace ${device.operator}'s phone`} data-testid="live-device-replace">
              <RefreshCcw aria-hidden="true" className="h-4 w-4" />
              Replace
            </TButton>
            <TButton variant="danger" className="min-h-10! px-4! text-[14px]!" disabled={busy} onClick={onRevoke} aria-label={`Revoke ${device.operator}'s access`} data-testid="live-device-revoke">
              <ShieldOff aria-hidden="true" className="h-4 w-4" />
              Revoke
            </TButton>
          </>
        )}
        {entryCount > 0 && (
          <TButton variant="quiet" className="min-h-10! px-3! text-[14px]!" onClick={onReview} data-testid="live-device-review">
            Review its entries
          </TButton>
        )}
      </div>
    </li>
  );
}

export function LiveDoorStaff({ eventId, timeZone, devices, entries, canAdd, hostDeviceId, onChanged, onReviewDevice }: {
  eventId: string;
  timeZone: string;
  devices: DoorDevice[];
  entries: DoorEntry[];
  canAdd: boolean;
  hostDeviceId: string | null;
  onChanged: () => void;
  onReviewDevice: (device: DoorDevice) => void;
}) {
  const formId = useId();
  const [operator, setOperator] = useState('');
  const [gate, setGate] = useState(DEFAULT_GATE);
  const [formError, setFormError] = useState<string | null>(null);
  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ device: DoorDevice; replace: boolean } | null>(null);
  const [showEnded, setShowEnded] = useState(false);
  // Stable, so the panel's auto-dismiss timer is not restarted by every poll.
  const closePairing = useCallback(() => setPairing(null), []);

  const counts = useMemo(() => {
    const m = new Map<string, number>();
    entries.forEach((e) => m.set(e.deviceId, (m.get(e.deviceId) ?? 0) + 1));
    return m;
  }, [entries]);
  const gates = useMemo(() => Array.from(new Set([DEFAULT_GATE, ...devices.map((d) => d.gate)])), [devices]);
  const current = devices.filter(isCurrent);
  const ended = devices.filter((d) => !isCurrent(d));

  async function pair(op: string, gt: string) {
    const { device, setup } = await createDoorDevice(eventId, { operator: op, gate: gt });
    setPairing({ deviceId: device.id, setup, operator: device.operator, gate: device.gate, createdAt: Date.now() });
  }

  async function add(e: FormEvent) {
    e.preventDefault();
    const op = operator.trim();
    const gt = gate.trim();
    if (!op || !gt) {
      setFormError('Enter who is scanning and at which gate.');
      return;
    }
    setFormError(null);
    setError(null);
    setBusy(true);
    try {
      await pair(op, gt);
      setOperator('');
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
      onChanged();
    }
  }

  async function confirmRevoke() {
    if (!confirm) return;
    const { device, replace } = confirm;
    // The question can stand here while another tab answers it. Taking access away twice changes nothing, but a
    // second replacement would give one person two phones.
    if (!current.some((d) => d.id === device.id)) {
      setConfirm(null);
      setError(`${device.operator}'s access had already ended, perhaps from another tab. Nothing was changed here.`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await revokeDoorDevice(eventId, device.id);
      if (pairing?.deviceId === device.id) setPairing(null);
      setConfirm(null);
      if (replace) {
        try {
          await pair(device.operator, device.gate);
        } catch (err) {
          setError(`The old phone's access was revoked, but a new pairing could not be made: ${errorText(err)} Add ${device.operator} again below.`);
        }
      }
    } catch (err) {
      setError(errorText(err));
      setConfirm(null);
    } finally {
      setBusy(false);
      onChanged();
    }
  }

  return (
    <Surface aria-labelledby="live-staff-heading" data-testid="live-staff">
      <h2 id="live-staff-heading" className="text-[22px] leading-tight tracking-tight text-slate-950 dark:text-white">
        Door staff
      </h2>
      <p className="mt-1 text-[14px] leading-relaxed text-slate-600 dark:text-slate-400">
        Each phone gets its own access for this event, for one shift. Revoke a lost phone at once; Replace pairs a new one for the same person.
      </p>

      {error && (
        <div className="mt-4">
          <Notice tone="error" testId="live-staff-error">
            {error}
          </Notice>
        </div>
      )}

      {pairing && (
        <div className="mt-4">
          <PairingPanel
            key={pairing.deviceId}
            pairing={pairing}
            device={devices.find((d) => d.id === pairing.deviceId)}
            timeZone={timeZone}
            onDone={closePairing}
          />
        </div>
      )}

      {current.length > 0 ? (
        <ul className="mt-3 divide-y divide-slate-100 dark:divide-white/5" aria-label="Door phones with access">
          {current.map((d) => (
            <DeviceRow
              key={d.id}
              device={d.id === hostDeviceId ? { ...d, operator: `${d.operator} (this browser)` } : d}
              timeZone={timeZone}
              entryCount={counts.get(d.id) ?? 0}
              busy={busy}
              onRevoke={() => setConfirm({ device: d, replace: false })}
              onReplace={() => setConfirm({ device: d, replace: true })}
              onReview={() => onReviewDevice(d)}
            />
          ))}
        </ul>
      ) : (
        <p className="mt-4 text-[14px] text-slate-500 dark:text-slate-400" data-testid="live-staff-empty">
          No door phones have access right now.
        </p>
      )}

      {ended.length > 0 && (
        <div className="mt-2">
          <TButton variant="quiet" className="min-h-10! px-2! text-[14px]!" aria-expanded={showEnded} onClick={() => setShowEnded((v) => !v)}>
            {showEnded ? 'Hide' : 'Show'} ended access ({ended.length})
          </TButton>
          {showEnded && (
            <ul className="divide-y divide-slate-100 dark:divide-white/5" aria-label="Ended door access">
              {ended.map((d) => (
                <DeviceRow
                  key={d.id}
                  device={d}
                  timeZone={timeZone}
                  entryCount={counts.get(d.id) ?? 0}
                  busy={busy}
                  onRevoke={() => undefined}
                  onReplace={() => undefined}
                  onReview={() => onReviewDevice(d)}
                />
              ))}
            </ul>
          )}
        </div>
      )}

      {canAdd && (
        <form onSubmit={add} noValidate className="mt-5 space-y-3 border-t border-slate-100 pt-5 dark:border-white/5" aria-label="Add door staff">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Who is scanning" htmlFor={`${formId}-op`} error={formError}>
              <input
                id={`${formId}-op`}
                className={inputClass}
                value={operator}
                maxLength={60}
                autoComplete="off"
                placeholder="e.g. Sam"
                aria-invalid={!!formError}
                onChange={(e) => setOperator(e.target.value)}
                data-testid="live-staff-operator"
              />
            </Field>
            <Field label="Gate" htmlFor={`${formId}-gate`} hint="Guests see this name on their ticket after check-in.">
              <input
                id={`${formId}-gate`}
                className={inputClass}
                value={gate}
                maxLength={60}
                list={`${formId}-gates`}
                autoComplete="off"
                onChange={(e) => setGate(e.target.value)}
                data-testid="live-staff-gate"
              />
              <datalist id={`${formId}-gates`}>
                {gates.map((g) => (
                  <option key={g} value={g} />
                ))}
              </datalist>
            </Field>
          </div>
          <TButton type="submit" variant="secondary" busy={busy} data-testid="live-staff-add">
            {!busy && <UserPlus aria-hidden="true" className="h-4 w-4" />}
            Create pairing QR
          </TButton>
        </form>
      )}

      <TicketDialog
        open={!!confirm}
        title={confirm?.replace ? 'Replace this phone?' : 'Revoke this access?'}
        onClose={() => !busy && setConfirm(null)}
        testId="live-revoke-dialog"
        footer={
          <>
            <TButton variant="secondary" onClick={() => setConfirm(null)} disabled={busy}>
              Keep access
            </TButton>
            <TButton variant={confirm?.replace ? 'primary' : 'danger'} onClick={confirmRevoke} busy={busy} data-testid="live-revoke-confirm">
              {confirm?.replace ? (
                <>
                  {!busy && <QrCode aria-hidden="true" className="h-4 w-4" />}
                  Revoke and pair new phone
                </>
              ) : (
                'Revoke access'
              )}
            </TButton>
          </>
        }
      >
        {confirm && (
          <p>
            <strong className="font-semibold text-slate-900 dark:text-white">{confirm.device.operator}</strong> at {confirm.device.gate} stops admitting straight away, even mid-scan. Entries already recorded stay.
            {confirm.replace && ' A fresh pairing QR appears here for the new phone.'}
          </p>
        )}
      </TicketDialog>
    </Surface>
  );
}
