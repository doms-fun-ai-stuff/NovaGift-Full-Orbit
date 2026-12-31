// XLM-only mode enforced (product decision)
// PaymentToggle converted to read-only display

export const PaymentToggle = () => {
  return (
    <div
      className="flex items-center gap-2 px-3 py-2 bg-brand-surface/30 rounded-lg"
      role="status"
      aria-label="Payment method"
    >
      <span className="text-sm text-brand-text/60">Paying with</span>
      <span className="px-3 py-1 bg-gradient-to-r from-brand-primary to-brand-secondary text-white font-semibold rounded-lg">
        XLM
      </span>
    </div>
  );
};
