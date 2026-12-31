// Mobile signing dialog component (stub for TestEnvelope)

interface MobileSignDialogProps {
  xdr: string;
  networkPassphrase: string;
  publicKey: string;
  onClose: () => void;
  onSuccess: (result: { signedTxXdr: string; signerAddress: string }) => void;
}

export function MobileSignDialog({
  xdr: _xdr,
  networkPassphrase: _networkPassphrase,
  publicKey: _publicKey,
  onClose,
  onSuccess: _onSuccess,
}: MobileSignDialogProps) {
  // Stub component for mobile signing
  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
      <div className="bg-white rounded-lg p-6 max-w-md">
        <h3 className="text-lg font-semibold mb-4">Mobile Signing</h3>
        <p className="text-sm text-gray-600 mb-4">
          Mobile signing is not available in this environment
        </p>
        <button
          onClick={onClose}
          className="w-full py-2 bg-gray-200 text-gray-700 rounded hover:bg-gray-300"
        >
          Close
        </button>
      </div>
    </div>
  );
}
