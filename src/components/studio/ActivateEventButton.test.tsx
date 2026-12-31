import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { makeFunding, mockApi } from '@/test/apiMocks';
import { ActivateEventButton } from './ActivateEventButton';

const ACTIVATE = 'POST /api/qr/projects/proj_1/activate';

describe('ActivateEventButton', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is disabled and says why until the event is fully funded', () => {
    render(<ActivateEventButton projectId="proj_1" status="DRAFT" funding={makeFunding({ funded: 3 })} onActivated={vi.fn()} />);
    expect(screen.getByTestId('activate-project')).toBeDisabled();
    expect(screen.getByText(/Fund this event first/)).toHaveTextContent('Still due: 3 XLM.');
  });

  it('an ended event has no step left: the sentence stays, the number of the step goes', () => {
    const { rerender } = render(<ActivateEventButton projectId="proj_1" status="ENDED" funding={makeFunding({ funded: 6 })} onActivated={vi.fn()} />);
    expect(screen.getByRole('status')).toHaveTextContent('Event ended: new claims are closed. Saved spots keep their own times.');
    expect(screen.queryByText(/STEP/)).toBeNull();
    rerender(<ActivateEventButton projectId="proj_1" status="ACTIVE" funding={makeFunding({ funded: 6 })} onActivated={vi.fn()} />);
    expect(screen.getByText('STEP 2 OF 2 · ACTIVATE')).toBeInTheDocument();
  });

  it('activates a funded event', async () => {
    mockApi({ [ACTIVATE]: { body: { project: {} } } });
    const onActivated = vi.fn();
    render(<ActivateEventButton projectId="proj_1" status="DRAFT" funding={makeFunding({ funded: 6 })} onActivated={onActivated} />);
    await userEvent.click(screen.getByTestId('activate-project'));
    await waitFor(() => expect(onActivated).toHaveBeenCalled());
  });

  it("shows the API's funding_required refusal when funding was unknown", async () => {
    mockApi({ [ACTIVATE]: { status: 409, body: { error: 'funding_required', message: 'Not funded' } } });
    const onActivated = vi.fn();
    render(<ActivateEventButton projectId="proj_1" status="DRAFT" funding={null} onActivated={onActivated} />);
    await userEvent.click(screen.getByTestId('activate-project'));
    expect(await screen.findByRole('alert')).toHaveTextContent(/Fund this event first/);
    expect(onActivated).toHaveBeenCalled();
  });

  it('says the event ended instead of offering activation again', () => {
    render(<ActivateEventButton projectId="proj_1" status="ENDED" funding={makeFunding({ funded: 6 })} onActivated={vi.fn()} />);
    expect(screen.queryByTestId('activate-project')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Event ended: new claims are closed.');
  });

  it('explains project_ended', async () => {
    mockApi({ [ACTIVATE]: { status: 409, body: { error: 'project_ended' } } });
    render(<ActivateEventButton projectId="proj_1" status="DRAFT" funding={makeFunding({ funded: 6 })} onActivated={vi.fn()} />);
    await userEvent.click(screen.getByTestId('activate-project'));
    expect(await screen.findByRole('alert')).toHaveTextContent('This event has ended, so it cannot be activated again and no more tickets can be generated or emailed.');
  });

  it('is replaced by a status line once active', () => {
    render(<ActivateEventButton projectId="proj_1" status="ACTIVE" funding={makeFunding({ funded: 6 })} onActivated={vi.fn()} />);
    expect(screen.queryByTestId('activate-project')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Event active');
  });
});
