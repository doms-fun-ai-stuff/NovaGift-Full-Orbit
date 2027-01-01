import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { ArrowRight, Ticket } from 'lucide-react';
import { ticketEventsEnabled } from '@/api/tickets';
import { ProjectKind, QrEventType } from '@/api/projects.api';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { useToast } from '@/hooks/useToast.helpers';
import { authenticatedFetch } from '@/lib/api/projects';
import { errorCode, errorFromResponse, errorText } from '@/api/http';
import { readPendingDeposit } from '@/components/studio/pendingDeposit';
import { paymentInProgress } from '@/components/studio/paymentLock';
import { defaultSchedule, deviceTimeZone, scheduleProblem, toInstant, type LocalDateTime } from '@/lib/eventTime';
import { stroopsToXlm, xlmToStroops } from '@/lib/stellarAmount';
import type { WizardPreset } from '@/lib/demoPreset';
import { skinName } from '@/store/skins';
import { useAura } from '@/hooks/useAura';
import { skinLockedDetails } from '@/api/aura.api';
import { skinLockedMessage } from '@/utils/rewards';
import { forgetUnfinishedDraft, rememberUnfinishedDraft, type ProjectDraft } from '@/lib/projectDraft';
import { projectDeleted } from '@/lib/projectLists';
import { walletScopeNow } from '@/lib/walletScope';
import { belowNewWalletMinimum, useNewWalletMinimum } from '@/lib/newWalletMinimum';
import { deleteDraftProject, deleteRefusal, updateDraftProject } from '@/api/drafts.api';
import { newIdempotencyKey } from '@/lib/idempotency';
import { useAppSettings } from '@/hooks/useAppSettings';
import { useDialogFocus } from '@/components/ui/useDialogFocus';
import './new-project.css';
import type { WizardSuggestion } from '@/lib/runAgain';
import { holdDesign } from '@/lib/heldDesign';
import { DesignPick } from './DesignPick';
import { useDesignPick } from './useDesignPick';

interface NewProjectModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** Opens straight on the review step with these values (the guided demo). */
  preset?: WizardPreset | null;
  /** Finishes a draft an earlier attempt left behind: its event is set up on that project, never a new one. */
  resume?: ProjectDraft | null;
  /** Starts the event step from these values instead of the usual ones: a draft made by Run it again. */
  suggested?: WizardSuggestion | null;
}

/** The first press made the project and its answer was lost; the name or the budget was changed before the next one. */
const KEY_REUSED = 'idempotency_key_reused';
const CREATE_MESSAGES = {
  [KEY_REUSED]: 'An earlier try may have made this project already, with the name and budget entered then. Look for it under Projects first. To make another project with what is entered now, press Create again.',
};

type WizardStep = 'kind' | 'qr-event-details' | 'qr-code-generation' | 'standard-recipients';

type RedemptionMode = 'AFTER_EVENT' | 'DURING_EVENT_AND_AFTER';

interface QrEventData {
  eventType: QrEventType;
  poolSize: number;
  perClaimAmount: string;
  // Phase 1: Event window fields
  graceMinutes: number; // Grace period after endDate for in-flight claims (0-120)
  redemptionDays: number; // Days after endDate for ClaimPass redemption (1-30)
  redemptionMode: RedemptionMode; // When ClaimPass redemption is allowed
}

type Schedule = { start: LocalDateTime; end: LocalDateTime };

const INITIAL_EVENT: QrEventData = {
  eventType: 'POOL',
  poolSize: 10,
  perClaimAmount: '3', // what a brand-new wallet can be opened with
  graceMinutes: 15, // Default: 15 minutes grace period
  redemptionDays: 5, // Default: 5 days for ClaimPass redemption
  redemptionMode: 'AFTER_EVENT', // Default: redemption only after event ends
};

const XLM_AMOUNT = /^\d+(\.\d{1,7})?$/;
// The API's smallest gift (1 XLM) until GET /api/qr/settings reports its own value.
const MIN_GIFT_STROOPS = 10_000_000n;
const MINUTE_MS = 60_000;
const stroopsOf = (xlm: string) => (XLM_AMOUNT.test(xlm.trim()) ? xlmToStroops(xlm) : null);

/** What the gifts cost, as a budget; empty while the count or the amount cannot be read. */
function costOf(poolSize: number, perClaimAmount: string): string {
  const perGift = stroopsOf(perClaimAmount);
  return perGift ? stroopsToXlm(perGift * BigInt(poolSize)) : '';
}

/** How many gifts the wizard offers: the usual number, or as many as a typed budget pays for (at least one). */
function giftsWithin(budget: string, perClaimAmount: string): number {
  const total = stroopsOf(budget);
  const perGift = stroopsOf(perClaimAmount);
  if (!total || !perGift) return INITIAL_EVENT.poolSize;
  return Math.max(1, Math.min(INITIAL_EVENT.poolSize, Number(total / perGift)));
}

/** Why the gift count and amount cannot work with the budget, or null when they fit. */
function budgetProblem(budget: string, poolSize: number, perClaimAmount: string, minGift: bigint = MIN_GIFT_STROOPS): string | null {
  const perGift = stroopsOf(perClaimAmount);
  const total = stroopsOf(budget);
  if (!perGift || perGift === 0n) return 'Enter the amount each guest receives, such as 5 or 2.5, with up to 7 decimals.';
  if (perGift < minGift) return `Each gift must be at least ${stroopsToXlm(minGift)} XLM, the smallest gift NovaGift sends.`;
  if (poolSize < 1) return 'Enter how many gifts this event gives.';
  const needed = perGift * BigInt(poolSize);
  if (total !== null && needed > total) {
    return `${poolSize} gifts of ${stroopsToXlm(perGift)} XLM need ${stroopsToXlm(needed)} XLM, more than the ${stroopsToXlm(total)} XLM budget.`;
  }
  return null;
}

const inputClass =
  'w-full px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-purple-500';

/** The layer around the wizard. `onEscape`: the only way to close it besides its buttons (see onInteractOutside below). */
function WizardLayer({ onEscape, children }: { onEscape: () => void; children: ReactNode }) {
  return (
    <Dialog.Root open onOpenChange={(open) => !open && onEscape()}>
      <Dialog.Portal>
        <Dialog.Overlay className="np-overlay fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm">{children}</Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/**
 * One card of a two-card choice. It is a real radio button, so that Tab reaches it, Space and the arrows choose it and
 * a screen reader says which one is chosen; the browser's own circle lies unseen over the one the card draws.
 * `chosen` is the value of the whole choice (null: none yet): Tab stops once, at the chosen card.
 */
function ChoiceCard<T extends string>({ group, value, chosen, onChoose, disabled = false, testId, title, children }: {
  group: string;
  value: T;
  chosen: T | null;
  onChoose: (value: T) => void;
  disabled?: boolean;
  testId?: string;
  title: string;
  children: ReactNode;
}) {
  const id = useId();
  const on = chosen === value;
  return (
    <label className={`np-card ${on ? 'np-card-on' : ''}`} aria-disabled={disabled ? true : undefined} data-testid={testId}>
      <input
        type="radio"
        name={group}
        value={value}
        checked={on}
        disabled={disabled}
        tabIndex={on || chosen === null ? undefined : -1}
        onChange={() => onChoose(value)}
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-text`}
      />
      <div className="flex items-start gap-3">
        <div className={`np-dot ${on ? 'np-dot-on' : ''}`} />
        <div>
          <h3 id={`${id}-title`} className="font-medium text-slate-900 dark:text-slate-100">{title}</h3>
          <p id={`${id}-text`} className="text-sm text-slate-600 dark:text-slate-400 mt-1">{children}</p>
        </div>
      </div>
    </label>
  );
}

export function NewProjectModal({ isOpen, onClose, preset, resume, suggested }: NewProjectModalProps) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { addToast } = useToast();

  // Step management
  const [currentStep, setCurrentStep] = useState<WizardStep>(
    resume ? 'qr-event-details' : preset ? 'qr-code-generation' : 'kind',
  );

  // Base project data
  const [selectedKind, setSelectedKind] = useState<ProjectKind | null>(preset || resume ? 'QR_EVENT' : null);
  const [projectName, setProjectName] = useState(resume?.name ?? preset?.name ?? '');
  // XLM-only mode enforced (product decision)
  const [assetCode] = useState<'XLM'>('XLM');
  const [typedBudget, setBudget] = useState(resume?.budget ?? preset?.budget ?? '');

  // QR Event specific data
  const [qrEventData, setQrEventData] = useState<QrEventData>(() =>
    preset
      ? { ...INITIAL_EVENT, poolSize: preset.poolSize, perClaimAmount: preset.perClaimAmount, graceMinutes: preset.graceMinutes }
      : suggested
        ? { ...INITIAL_EVENT, poolSize: suggested.poolSize, perClaimAmount: suggested.perClaimAmount }
        : { ...INITIAL_EVENT, poolSize: giftsWithin(resume?.budget ?? '', INITIAL_EVENT.perClaimAmount) },
  );
  const [giftsTyped, setGiftsTyped] = useState(!!(preset || suggested));
  // An event's budget is what its gifts cost, until the host types one.
  const budgetFollows = selectedKind === 'QR_EVENT' && typedBudget.trim() === '';
  const budget = budgetFollows ? costOf(qrEventData.poolSize, qrEventData.perClaimAmount) : typedBudget;
  // Times are entered in this device's timezone; the API stores both the local values and the instants.
  const [timeZone] = useState(deviceTimeZone);
  // Set when the schedule step opens, so "now" means when the host gets there.
  const [schedule, setSchedule] = useState<Schedule | null>(() =>
    preset
      ? defaultSchedule(new Date(), timeZone, preset.durationMinutes * MINUTE_MS)
      : resume
        ? defaultSchedule(new Date(), timeZone)
        : null,
  );
  // null: generate one code per gift (follows the pool size until the host picks a number).
  const [chosenCodeCount, setChosenCodeCount] = useState<number | null>(preset?.codeCount ?? null);
  const codeCount = chosenCodeCount ?? qrEventData.poolSize;
  const aura = useAura();
  // The smallest gift a brand-new Stellar wallet can be opened with, as the API reports it.
  const newWalletMin = useNewWalletMinimum();
  const { minGiftAtomic } = useAppSettings();
  const look = useDesignPick(aura, selectedKind, suggested);

  // Standard project data
  const [addRecipients, setAddRecipients] = useState(false);

  // UI state
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // One creation at a time, even on a double click.
  const creating = useRef(false);

  // The project this session already created. A failed event step leaves it behind; a retry reuses it
  // (renaming it or changing its budget if the host did), and closing the wizard deletes it.
  // One idempotency key until the server refuses it: a lost response can never create a second project unannounced.
  const [idempotencyKey, setIdempotencyKey] = useState(() => newIdempotencyKey('wizard'));
  const [draft, setDraftState] = useState<ProjectDraft | null>(resume ?? null);
  const draftRef = useRef<ProjectDraft | null>(resume ?? null);
  const setDraft = (next: ProjectDraft | null) => {
    draftRef.current = next;
    setDraftState(next);
  };

  const resetForm = () => {
    setCurrentStep('kind');
    setSelectedKind(null);
    setProjectName('');
    // assetCode is always 'XLM' (no reset needed)
    setBudget('');
    setQrEventData(INITIAL_EVENT);
    setGiftsTyped(false);
    setSchedule(null);
    setChosenCodeCount(null);
    setAddRecipients(false);
    setIsLoading(false);
    setError(null);
  };

  /**
   * The host gave up after a failed creation: delete the half-made project. If the
   * server refuses or cannot be reached, it stays as one labelled draft to finish later.
   */
  const discardDraft = async (left: ProjectDraft) => {
    const kept = (why: string) => {
      rememberUnfinishedDraft(left);
      addToast(`"${left.name}" was kept as an unfinished draft${why}. Open it from Projects to finish setting it up.`, 'info', 6000);
    };
    const closedBy = walletScopeNow();
    if (readPendingDeposit(left.id)) return kept(' because a payment for it is being confirmed');
    const paying = await paymentInProgress(left.id);
    // The browser took a moment to answer. Another wallet may have taken over the tab meanwhile: the project is
    // not deleted with that wallet's session. It stays a labelled draft for its owner, and the new wallet is told
    // nothing about it (review R4F B2).
    if (walletScopeNow() !== closedBy) return rememberUnfinishedDraft(left);
    if (paying) return kept(' because your wallet is being asked to approve a payment for it');
    try {
      await deleteDraftProject(left.id);
      forgetUnfinishedDraft(left.id);
      projectDeleted(queryClient, left.id);
      addToast(`The unfinished project "${left.name}" was removed.`, 'info', 5000);
    } catch (error) {
      // The server scans Stellar for a payment with the draft's memo before deleting, and refuses when it cannot.
      rememberUnfinishedDraft(left);
      addToast(`"${left.name}" was not removed. ${deleteRefusal(error).message} Open it from Projects to finish setting it up.`, 'info', 8000);
      void queryClient.invalidateQueries({ queryKey: ['studio', 'projects'] });
    }
  };

  const handleClose = () => {
    const left = draftRef.current;
    // Opened from the draft's own page (resume), closing just means "not now": the draft stays.
    if (left && !resume) void discardDraft(left);
    setDraft(null);
    resetForm();
    onClose();
  };

  /** The draft's id when this session already created the project, else a new project's id. */
  const ensureProject = async (): Promise<string> => {
    const existing = draftRef.current;
    if (existing) {
      // Same project; bring its name and budget up to date with what the host entered since.
      const changes = {
        ...(projectName !== existing.name ? { name: projectName } : {}),
        ...(budget !== existing.budget ? { budget } : {}),
      };
      if (Object.keys(changes).length) {
        await updateDraftProject(existing.id, changes);
        setDraft({ ...existing, name: projectName, budget });
      }
      return existing.id;
    }
    const projectRes = await authenticatedFetch('/api/qr/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify({
        name: projectName,
        // The kind is fixed at creation, so a QR event whose event step fails is still a QR draft everywhere.
        kind: selectedKind,
        assetCode,
        budget,
      }),
    });
    if (!projectRes.ok) {
      const refusal = await errorFromResponse(projectRes, CREATE_MESSAGES);
      if (errorCode(refusal) === KEY_REUSED) {
        // The host reads that a project may exist (the list behind this window then shows it); the next press is a new try.
        setIdempotencyKey(newIdempotencyKey('wizard'));
        void queryClient.invalidateQueries({ queryKey: ['studio', 'projects'] });
      }
      throw refusal;
    }
    const { project } = (await projectRes.json()) as { project: { id: string } };
    setDraft({ id: project.id, name: projectName, budget });
    return project.id;
  };

  /** The project is complete: it is no longer a draft to reuse or to remind the host about. */
  const finished = async (projectId: string) => {
    forgetUnfinishedDraft(projectId);
    setDraft(null);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['projects'] }),
      queryClient.invalidateQueries({ queryKey: ['studio', 'projects'] }),
      // Read anew, not only looked at again: what the page remembers of the draft would offer to set it up a second time.
      queryClient.resetQueries({ queryKey: ['project', projectId] }),
    ]);
  };

  const handleNext = () => {
    if (currentStep === 'kind' && selectedKind) {
      if (selectedKind === 'QR_EVENT') {
        setSchedule((current) => current ?? defaultSchedule(new Date(), timeZone));
        if (!giftsTyped) setQrEventData((current) => ({ ...current, poolSize: giftsWithin(typedBudget, current.perClaimAmount) }));
        setCurrentStep('qr-event-details');
      } else {
        setCurrentStep('standard-recipients');
      }
    } else if (currentStep === 'qr-event-details') {
      setCurrentStep('qr-code-generation');
    }
  };

  const handleBack = () => {
    if (currentStep === 'qr-event-details' || currentStep === 'standard-recipients') {
      setCurrentStep('kind');
    } else if (currentStep === 'qr-code-generation') {
      setCurrentStep('qr-event-details');
    }
  };

  const handleFinish = async () => {
    if (!selectedKind || !projectName || !budget) return;
    const startAt = schedule && toInstant(schedule.start, timeZone);
    const endAt = schedule && toInstant(schedule.end, timeZone);
    if (selectedKind === 'QR_EVENT' && (!schedule || !startAt || !endAt)) return;
    if (creating.current) return;
    creating.current = true;

    setIsLoading(true);
    setError(null);

    try {
      if (selectedKind === 'QR_EVENT') {
        // QR Event: Multi-step creation
        // Step 1: Create base project (or reuse the one an earlier attempt created)
        const project = { id: await ensureProject() };

        // Step 2: Create QR event
        const eventRes = await authenticatedFetch('/api/qr/events', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            projectId: project.id,
            // The API recomputes the instants from the local values and timezone; both are sent so they agree.
            startAt: startAt?.toISOString(),
            endAt: endAt?.toISOString(),
            startDateLocal: schedule?.start.date,
            startTimeLocal: schedule?.start.time,
            endDateLocal: schedule?.end.date,
            endTimeLocal: schedule?.end.time,
            timeZone,
            presentation: look.design,
            eventType: qrEventData.eventType,
            poolSize: qrEventData.poolSize,
            amount: qrEventData.perClaimAmount,
            // Phase 1: Event window fields
            graceMinutes: qrEventData.graceMinutes,
            redemptionDays: qrEventData.redemptionDays,
            redemptionMode: qrEventData.redemptionMode,
          }),
        });

        if (!eventRes.ok) throw await errorFromResponse(eventRes);

        // Step 3: Generate QR codes. The event exists from here on: whatever happens to its codes, it is no draft to make
        // again or to delete, and the host goes on to its page.
        const UNSURE = 'The event was created. Whether its codes were too could not be confirmed. Look at the tickets on its page before you generate more.';
        let warning: string | null = null;
        try {
          const { event } = await eventRes.json();
          const codesRes = await authenticatedFetch(`/api/qr/events/${event.id}/codes`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              count: codeCount,
            }),
          });
          if (codesRes.ok) {
            const { created } = await codesRes.json();
            addToast(`QR Event created with ${created} codes!`, 'success');
          } else if (codesRes.status === 408 || codesRes.status >= 500) {
            warning = UNSURE; // whoever answered cannot say that nothing was made
          } else {
            warning = 'Event created, but code generation failed. Please retry from the project page.';
          }
        } catch {
          // No answer, or one that cannot be read: the codes may have been made.
          warning = UNSURE;
        }
        if (warning) {
          addToast(warning, 'warning', 5000);
          // Brief delay to ensure toast is visible before navigation
          await new Promise((resolve) => setTimeout(resolve, 500));
        }

        await finished(project.id);

        // Land on the event page with the funding step in view: funding is what the host does next.
        navigate(`/studio/projects/${project.id}#funding`);
        handleClose();
      } else {
        // Standard: Create project directly (all creation logic inside wizard)
        const project = { id: await ensureProject() };
        if (!look.unchosen) holdDesign(project.id, look.design);
        await finished(project.id);

        // Show success toast
        addToast('Standard project created successfully!', 'success');

        // "Add now" opens the Add recipients dialog on the project page.
        navigate(`/studio/projects/${project.id}${addRecipients ? '?addRecipients=1' : ''}`);
        handleClose();
      }
    } catch (err) {
      // The server is the authority on unlocks: name the points it asked for and reload the picker.
      const locked = skinLockedDetails(err);
      if (locked) void aura.refresh();
      setError(
        locked ? skinLockedMessage(skinName(locked.skinId), locked.minAuraPoints, locked.auraPoints) : errorText(err),
      );
      setIsLoading(false);
    } finally {
      creating.current = false;
    }
  };

  const scheduleError = schedule ? scheduleProblem(schedule.start, schedule.end, timeZone) : null;
  const budgetError = budgetProblem(
    budget,
    qrEventData.poolSize,
    qrEventData.perClaimAmount,
    minGiftAtomic ? BigInt(minGiftAtomic) : MIN_GIFT_STROOPS,
  );
  const setScheduleField = (edge: keyof Schedule, field: keyof LocalDateTime, value: string) =>
    setSchedule((current) => current && { ...current, [edge]: { ...current[edge], [field]: value } });

  const isStepValid = () => {
    switch (currentStep) {
      case 'kind':
        // A budget that follows the gifts is judged where they are entered: an amount cleared there must not close the way back to it.
        return selectedKind && projectName && (budgetFollows || stroopsOf(budget));
      case 'qr-event-details':
        return !scheduleError && !budgetError;
      case 'qr-code-generation':
        return codeCount > 0 && codeCount <= qrEventData.poolSize;
      case 'standard-recipients':
        return true; // Optional step
      default:
        return false;
    }
  };

  // Each step starts at its title. Left on Next, the keyboard would be on the button that takes its place, and a second
  // Enter would create the project before the step was read.
  const { heading, onOpenAutoFocus, onCloseAutoFocus } = useDialogFocus();
  const stepShown = useRef(currentStep);
  useEffect(() => {
    if (stepShown.current === currentStep) return;
    stepShown.current = currentStep;
    heading.current?.focus();
  }, [currentStep, heading]);

  if (!isOpen) return null;

  const budgetFormatError =
    typedBudget.trim() === ''
      ? null
      : stroopsOf(typedBudget) === null
        ? 'Enter the budget as a number of XLM, for example 100 or 12.5 (up to 7 decimals).'
        : stroopsOf(typedBudget) === 0n
          ? 'The budget must be more than 0 XLM.'
          : null;
  const underNewWalletMin = selectedKind === 'QR_EVENT' && belowNewWalletMinimum(qrEventData.perClaimAmount, newWalletMin);

  return (
    // Escape closes the wizard like Cancel does (not while a creation is running).
    <WizardLayer onEscape={() => !creating.current && handleClose()}>
      <Dialog.Content
        aria-label="Create new project"
        aria-labelledby={undefined}
        aria-describedby={undefined}
        data-testid="new-project-modal"
        className="np-modal np-wizard bg-white dark:bg-slate-900 rounded-2xl p-6 max-w-2xl w-full mx-4 shadow-xl max-h-[90vh] overflow-y-auto"
        onOpenAutoFocus={onOpenAutoFocus}
        onCloseAutoFocus={onCloseAutoFocus}
        // A press beside the wizard closes nothing: what was typed would be gone.
        onInteractOutside={(event) => event.preventDefault()}
      >
        <Dialog.Title ref={heading} tabIndex={-1} className="text-xl font-semibold text-slate-900 dark:text-slate-100 mb-4">
          {currentStep === 'kind' && 'Create New Project'}
          {currentStep === 'qr-event-details' && 'QR Event Details'}
          {currentStep === 'qr-code-generation' && 'Code Generation'}
          {currentStep === 'standard-recipients' && 'Add Recipients'}
        </Dialog.Title>

        {/* Progress indicator */}
        {selectedKind && (
          <div className="np-progress mb-6 flex items-center gap-2">
            <div
              className={`h-2 flex-1 rounded-full ${currentStep === 'kind' ? 'np-bar-now' : 'np-bar-done'}`}
            />
            {selectedKind === 'QR_EVENT' && (
              <>
                <div
                  className={`h-2 flex-1 rounded-full ${currentStep === 'qr-event-details' ? 'np-bar-now' : currentStep === 'qr-code-generation' ? 'np-bar-done' : ''}`}
                />
                <div
                  className={`h-2 flex-1 rounded-full ${currentStep === 'qr-code-generation' ? 'np-bar-now' : ''}`}
                />
              </>
            )}
            {selectedKind === 'STANDARD' && (
              <div
                className={`h-2 flex-1 rounded-full ${currentStep === 'standard-recipients' ? 'np-bar-now' : ''}`}
              />
            )}
          </div>
        )}

        {error && (
          <div role="alert" className="mb-4 p-3 rounded-lg bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 text-red-800 dark:text-red-200 text-sm">
            {error}
          </div>
        )}

        {draft && (
          <p
            data-testid="wizard-draft-note"
            className="mb-4 p-3 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 text-sm"
          >
            Saved as a draft: &ldquo;{draft.name}&rdquo; with a {draft.budget} XLM budget. Finishing here completes that
            draft instead of creating another project (a new name or budget is applied to it).
            {resume ? ' Cancel keeps it for later.' : ' Cancel removes it.'}
          </p>
        )}

        {/* Step: Choose Kind */}
        {currentStep === 'kind' && (
          <div className="space-y-4">
            <p id="wizard-kind-question" className="text-slate-600 dark:text-slate-400 mb-6">
              Choose the type of project you want to create
            </p>

            <div role="radiogroup" aria-labelledby="wizard-kind-question" className="np-choice mb-6">
              <ChoiceCard group="wizard-kind" value="STANDARD" chosen={selectedKind} onChoose={setSelectedKind} disabled={!!draft} testId="wizard-kind-standard" title="Standard Gift">
                Traditional gifting with email. Perfect for targeted recipients, each with their own
                amount and all with the same message.
              </ChoiceCard>

              <ChoiceCard group="wizard-kind" value="QR_EVENT" chosen={selectedKind} onChoose={setSelectedKind} disabled={!!draft} testId="wizard-kind-qr" title="QR Event">
                QR code-based gifting for events, stores, or public distributions. Generate
                codes, posters, and track claims in real-time.
              </ChoiceCard>

              {ticketEventsEnabled() && !draft && !preset && (
                <button
                  type="button"
                  onClick={() => { onClose(); navigate('/studio/events?new=1'); }}
                  data-testid="wizard-kind-ticket-only"
                  className="flex w-full items-center gap-3 rounded-xl border-2 border-slate-200 p-4 text-left transition-colors hover:border-indigo-400 focus-visible:ring-2 focus-visible:ring-indigo-500 dark:border-slate-700"
                >
                  <Ticket className="h-5 w-5 shrink-0 text-indigo-600 dark:text-indigo-300" aria-hidden="true" />
                  <span className="min-w-0">
                    <span className="block font-medium text-slate-900 dark:text-white">Event · Ticket only</span>
                    <span className="mt-1 block text-sm text-slate-600 dark:text-slate-400">
                      Invite guests, issue personal QR tickets and check people in at the door.
                    </span>
                  </span>
                  <ArrowRight className="ml-auto h-5 w-5 shrink-0" aria-hidden="true" />
                </button>
              )}
            </div>

            {selectedKind && (
              <div className="space-y-4">
                <div>
                  <label
                    htmlFor="projectName"
                    className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1"
                  >
                    Project Name
                  </label>
                  <input
                    id="projectName"
                    data-testid="wizard-name"
                    type="text"
                    value={projectName}
                    onChange={(e) => setProjectName(e.target.value)}
                    placeholder="Enter project name"
                    className="w-full px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
                    required
                  />
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <div className="np-label block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Asset
                    </div>
                    <div className="np-asset">
                      <span className="text-slate-600 dark:text-slate-400 text-sm">
                        Paying with
                      </span>
                      <span className="np-asset-chip">
                        XLM
                      </span>
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="budget"
                      className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1"
                    >
                      Total Budget (XLM)
                    </label>
                    <input
                      id="budget"
                      data-testid="wizard-budget"
                      type="text"
                      inputMode="decimal"
                      value={typedBudget}
                      onChange={(e) => setBudget(e.target.value)}
                      placeholder={budgetFollows ? budget : 'e.g., 1000'}
                      aria-invalid={budgetFormatError ? true : undefined}
                      aria-describedby={budgetFormatError ? 'budget-format' : budgetFollows ? 'budget-follows' : undefined}
                      className="w-full px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
                      required={selectedKind === 'STANDARD'}
                    />
                    {budgetFollows && (
                      <p id="budget-follows" className="mt-1 text-xs text-slate-500">
                        Leave it empty and it follows the number of gifts and their amount.
                      </p>
                    )}
                    {budgetFormatError && (
                      <p id="budget-format" role="alert" data-testid="wizard-budget-format" className="mt-1 text-sm text-red-700 dark:text-red-300">
                        {budgetFormatError}
                      </p>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Step: QR Event Details */}
        {currentStep === 'qr-event-details' && (
          <div className="space-y-4">
            <p className="text-slate-600 dark:text-slate-400 mb-4">
              Configure your QR event schedule and distribution settings
            </p>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label htmlFor="wizard-start-date" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Start Date
                </label>
                <input
                  id="wizard-start-date"
                  data-testid="wizard-start-date"
                  type="date"
                  value={schedule?.start.date ?? ''}
                  onChange={(e) => setScheduleField('start', 'date', e.target.value)}
                  className={inputClass}
                />
              </div>
              <div>
                <label htmlFor="wizard-start-time" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Start Time
                </label>
                <input
                  id="wizard-start-time"
                  data-testid="wizard-start-time"
                  type="time"
                  value={schedule?.start.time ?? ''}
                  onChange={(e) => setScheduleField('start', 'time', e.target.value)}
                  className={inputClass}
                />
              </div>
              <div>
                <label htmlFor="wizard-end-date" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                  End Date
                </label>
                <input
                  id="wizard-end-date"
                  data-testid="wizard-end-date"
                  type="date"
                  value={schedule?.end.date ?? ''}
                  onChange={(e) => setScheduleField('end', 'date', e.target.value)}
                  className={inputClass}
                />
              </div>
              <div>
                <label htmlFor="wizard-end-time" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                  End Time
                </label>
                <input
                  id="wizard-end-time"
                  data-testid="wizard-end-time"
                  type="time"
                  value={schedule?.end.time ?? ''}
                  onChange={(e) => setScheduleField('end', 'time', e.target.value)}
                  className={inputClass}
                />
              </div>
            </div>
            <p className="text-xs text-slate-500">
              Times are in <span data-testid="wizard-timezone">{timeZone}</span>, this device&apos;s timezone.
            </p>
            {scheduleError && (
              <p data-testid="wizard-schedule-error" role="alert" className="text-sm text-red-700 dark:text-red-300">
                {scheduleError}
              </p>
            )}

            <div>
              <label htmlFor="wizard-event-type" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                Event Type
              </label>
              <select
                id="wizard-event-type"
                value={qrEventData.eventType}
                onChange={(e) =>
                  setQrEventData({ ...qrEventData, eventType: e.target.value as QrEventType })
                }
                className="w-full px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-purple-500"
              >
                <option value="POOL">Pool (First-come, first-served)</option>
                {/* No "Assigned" choice: the wizard has no way to bind a ticket to a guest, so it acted as a pool. */}
                <option value="CHECKIN">Check-in (Event registration)</option>
              </select>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label htmlFor="wizard-pool-size" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Pool Size
                </label>
                <input
                  id="wizard-pool-size"
                  type="number"
                  data-testid="wizard-pool-size"
                  value={qrEventData.poolSize}
                  onChange={(e) => {
                    const newPoolSize = parseInt(e.target.value) || 0;
                    setQrEventData({ ...qrEventData, poolSize: newPoolSize });
                    setGiftsTyped(true);
                    setChosenCodeCount((chosen) => (chosen === null ? null : Math.min(chosen, newPoolSize)));
                  }}
                  min="1"
                  max="5000"
                  placeholder="Max claims"
                  className="w-full px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-purple-500"
                />
              </div>

              <div>
                <label htmlFor="wizard-amount" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Amount per Claim
                </label>
                <input
                  id="wizard-amount"
                  type="text"
                  inputMode="decimal"
                  data-testid="wizard-amount"
                  value={qrEventData.perClaimAmount}
                  onChange={(e) =>
                    setQrEventData({ ...qrEventData, perClaimAmount: e.target.value })
                  }
                  placeholder={`${assetCode} per claim`}
                  className="w-full px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-purple-500"
                />
              </div>
            </div>

            {budgetFollows && !budgetError && (
              <p data-testid="wizard-budget-follows" className="text-xs text-slate-500">
                Budget: {budget} XLM, what these gifts cost. To set another, go back one step.
              </p>
            )}
            {budgetError && (
              <p data-testid="wizard-budget-error" role="alert" className="text-sm text-red-700 dark:text-red-300">
                {budgetError}
              </p>
            )}
            {!budgetError && underNewWalletMin && newWalletMin && (
              <p data-testid="wizard-new-wallet-warning" className="np-warning text-sm">
                Guests with a brand-new wallet will not be able to collect gifts under {stroopsToXlm(newWalletMin)} XLM: a new
                Stellar wallet needs that much to open. Guests whose wallet already exists can.
              </p>
            )}

            {/* Advanced: Event Window Settings */}
            <div className="pt-4 border-t border-slate-200 dark:border-slate-700">
              <h4 className="text-sm font-medium text-slate-700 dark:text-slate-300 mb-3">
                Event Window Settings
              </h4>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label htmlFor="wizard-grace" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Grace Period (minutes)
                  </label>
                  <input
                    id="wizard-grace"
                    aria-describedby="wizard-grace-hint"
                    type="number"
                    data-testid="wizard-grace"
                    value={qrEventData.graceMinutes}
                    onChange={(e) =>
                      setQrEventData({
                        ...qrEventData,
                        graceMinutes: Math.min(120, Math.max(0, parseInt(e.target.value) || 0)),
                      })
                    }
                    min="0"
                    max="120"
                    className="w-full px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-purple-500"
                  />
                  <p id="wizard-grace-hint" className="text-xs text-slate-500 mt-1">
                    Extra time to claim after the end, up to 120 minutes
                  </p>
                </div>

                <div>
                  <label htmlFor="wizard-redemption-days" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Redemption Window (days)
                  </label>
                  <input
                    id="wizard-redemption-days"
                    aria-describedby="wizard-redemption-days-hint"
                    type="number"
                    value={qrEventData.redemptionDays}
                    onChange={(e) =>
                      setQrEventData({
                        ...qrEventData,
                        redemptionDays: Math.min(30, Math.max(1, parseInt(e.target.value) || 5)),
                      })
                    }
                    min="1"
                    max="30"
                    className="w-full px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-purple-500"
                  />
                  <p id="wizard-redemption-days-hint" className="text-xs text-slate-500 mt-1">
                    Days to redeem "Save My Spot" passes, up to 30
                  </p>
                </div>
              </div>

              {/* redemptionMode: when a saved spot's Claim Pass can be used. Tickets never depend on it. */}
              <div className="mt-4">
                <div id="wizard-saved-spots" className="np-label block text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">
                  Saved spots can be collected
                </div>
                <div role="radiogroup" aria-labelledby="wizard-saved-spots" aria-describedby="wizard-saved-spots-hint" className="flex gap-4">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="radio"
                      name="redemptionMode"
                      value="AFTER_EVENT"
                      checked={qrEventData.redemptionMode === 'AFTER_EVENT'}
                      onChange={(e) =>
                        setQrEventData({
                          ...qrEventData,
                          redemptionMode: e.target.value as RedemptionMode,
                        })
                      }
                      className="w-4 h-4 text-purple-600 focus:ring-purple-500"
                    />
                    <span className="text-sm text-slate-700 dark:text-slate-300">
                      After the event only
                    </span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="radio"
                      name="redemptionMode"
                      value="DURING_EVENT_AND_AFTER"
                      checked={qrEventData.redemptionMode === 'DURING_EVENT_AND_AFTER'}
                      onChange={(e) =>
                        setQrEventData({
                          ...qrEventData,
                          redemptionMode: e.target.value as RedemptionMode,
                        })
                      }
                      className="w-4 h-4 text-purple-600 focus:ring-purple-500"
                    />
                    <span className="text-sm text-slate-700 dark:text-slate-300">
                      During the event and after
                    </span>
                  </label>
                </div>
                <p id="wizard-saved-spots-hint" className="text-xs text-slate-500 mt-1">
                  When guests who chose "Save My Spot" can use their Claim Pass. Tickets claimed directly are not
                  affected.
                </p>
              </div>
            </div>
          </div>
        )}

        {/* Step: Code Generation */}
        {currentStep === 'qr-code-generation' && (
          <div className="space-y-4">
            <p className="text-slate-600 dark:text-slate-400 mb-4">
              Generate QR codes for your event
            </p>

            <div>
              <label htmlFor="wizard-code-count" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                Number of Codes to Generate Now
              </label>
              <input
                id="wizard-code-count"
                aria-describedby="wizard-code-count-hint"
                type="number"
                data-testid="wizard-code-count"
                value={codeCount}
                disabled={isLoading}
                onChange={(e) => setChosenCodeCount(parseInt(e.target.value) || 0)}
                min="1"
                max={qrEventData.poolSize}
                placeholder={`Max: ${qrEventData.poolSize}`}
                className="w-full px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-purple-500"
              />
              <p id="wizard-code-count-hint" className="text-xs text-slate-500 mt-1">
                Recommended: {qrEventData.poolSize} (matches pool size). You can add more on the event&apos;s page until it
                ends. Guests can claim gifts or hold them by saving a spot, first come, first served. Holds can expire or be released.
              </p>
              {(codeCount < 1 || codeCount > qrEventData.poolSize) && (
                <p role="alert" data-testid="wizard-code-count-problem" className="mt-1 text-sm text-red-700 dark:text-red-300">
                  {codeCount < 1
                    ? 'Enter at least 1.'
                    : `Enter ${qrEventData.poolSize} or fewer: this event has ${qrEventData.poolSize} ${qrEventData.poolSize === 1 ? 'gift' : 'gifts'}. To invite more people, create the event first, then add codes on its page.`}
                </p>
              )}
            </div>

            <DesignPick look={look} disabled={isLoading} title="Ticket design" hint="Guests see this finish when they open their ticket." />

            <div className="np-review">
              <h4 className="font-medium text-slate-900 dark:text-slate-100 mb-2">Summary</h4>
              <ul className="text-sm text-slate-700 dark:text-slate-300 space-y-1">
                <li>- Event: {projectName}</li>
                <li>
                  - Budget: {budget} {assetCode}
                </li>
                <li>
                  - When: {`${schedule?.start.date} ${schedule?.start.time} to ${schedule?.end.date} ${schedule?.end.time} (${timeZone})`}
                </li>
                <li>- Pool Size: {qrEventData.poolSize} claims</li>
                <li>
                  - Per Claim: {qrEventData.perClaimAmount} {assetCode}
                </li>
                <li>- Codes to Generate: {codeCount}</li>
                <li>- Grace Period: {qrEventData.graceMinutes} minutes</li>
                <li>- Redemption Window: {qrEventData.redemptionDays} days</li>
                <li>
                  - Saved spots can be collected:{' '}
                  {qrEventData.redemptionMode === 'AFTER_EVENT'
                    ? 'After the event only'
                    : 'During the event and after'}
                </li>
              </ul>
            </div>
          </div>
        )}

        {/* Step: Standard Recipients */}
        {currentStep === 'standard-recipients' && (
          <div className="space-y-4">
            <p id="wizard-recipients-question" className="text-slate-600 dark:text-slate-400 mb-4">
              Would you like to add recipients now or later?
            </p>

            <div role="radiogroup" aria-labelledby="wizard-recipients-question" className="np-choice">
              <ChoiceCard group="wizard-recipients" value="later" chosen={addRecipients ? 'now' : 'later'} onChoose={() => setAddRecipients(false)} title="Add Later">
                Create the project now and add recipients from the project detail page.
              </ChoiceCard>

              <ChoiceCard group="wizard-recipients" value="now" chosen={addRecipients ? 'now' : 'later'} onChoose={() => setAddRecipients(true)} title="Add Now">
                Open the Add recipients dialog right away: paste a CSV, type them in, or pick from your contacts.
              </ChoiceCard>
            </div>

            <DesignPick look={look} disabled={isLoading} title="Gift design" hint="Everyone sees this design when they open their gift." />
          </div>
        )}

        {/* Action Buttons */}
        <div className="np-footer">
          {currentStep !== 'kind' && (
            <button
              onClick={handleBack}
              disabled={isLoading}
              className="np-back"
            >
              Back
            </button>
          )}

          <button
            onClick={handleClose}
            disabled={isLoading}
            className="np-cancel"
          >
            Cancel
          </button>

          {currentStep === 'qr-code-generation' || currentStep === 'standard-recipients' ? (
            <button
              onClick={handleFinish}
              data-testid="wizard-submit"
              disabled={!isStepValid() || isLoading}
              className="st-btn st-primary"
            >
              {isLoading
                ? 'Creating...'
                : `Create ${selectedKind === 'QR_EVENT' ? 'Event' : 'Project'}`}
            </button>
          ) : (
            <button
              onClick={handleNext}
              data-testid="wizard-next"
              disabled={!isStepValid()}
              className="st-btn st-primary"
            >
              Next
            </button>
          )}
        </div>
      </Dialog.Content>
    </WizardLayer>
  );
}
