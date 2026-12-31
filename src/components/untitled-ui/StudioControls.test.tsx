import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { Toggle } from './StudioControls';

describe('Toggle (the shared switch, a plain button with role "switch")', () => {
  it('says whether it is on and asks for the opposite when pressed', () => {
    const onChange = vi.fn();
    const { rerender } = render(<Toggle label="Reduce motion" isSelected={false} onChange={onChange} />);
    const toggle = screen.getByRole('switch', { name: 'Reduce motion' });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(toggle);
    expect(onChange).toHaveBeenLastCalledWith(true);

    rerender(<Toggle label="Reduce motion" isSelected onChange={onChange} />);
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(toggle);
    expect(onChange).toHaveBeenLastCalledWith(false);
  });

  it('keeps its name when the label is hidden, and does nothing while disabled', () => {
    const onChange = vi.fn();
    render(<Toggle label="Guide tips" hideLabel disabled isSelected={false} onChange={onChange} />);
    const toggle = screen.getByRole('switch', { name: 'Guide tips' });
    expect(toggle).not.toHaveTextContent('Guide tips');
    expect(toggle).toBeDisabled();
    fireEvent.click(toggle);
    expect(onChange).not.toHaveBeenCalled();
  });
});
