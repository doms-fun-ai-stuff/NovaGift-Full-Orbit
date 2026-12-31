import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import jsQR from 'jsqr';
import QRCode from 'qrcode';

type DecodeResult = {
  text: string;
  source: 'camera' | 'image';
  timestamp: string;
};

type CameraConstraints = {
  facingMode?: 'environment' | 'user';
};

// Minimal QR generator + scanner for diagnostics pages
export default function QrTester() {
  const [inputText, setInputText] = useState<string>('Hello NovaGift');
  const [qrUrl, setQrUrl] = useState<string>('');
  const [isGenerating, setIsGenerating] = useState<boolean>(false);
  const [cameraEnabled, setCameraEnabled] = useState<boolean>(false);
  const [cameraError, setCameraError] = useState<string>('');
  const [constraints, setConstraints] = useState<CameraConstraints>({ facingMode: 'environment' });
  const [decodes, setDecodes] = useState<DecodeResult[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Lazy import to keep bundle light until needed
  const QrScanner = useMemo(
    () =>
      React.lazy(() => import('@yudiel/react-qr-scanner').then((m) => ({ default: m.Scanner }))),
    []
  );

  const addDecode = useCallback((text: string, source: DecodeResult['source']) => {
    setDecodes((prev) =>
      [{ text, source, timestamp: new Date().toISOString() }, ...prev].slice(0, 50)
    );
    toast.success('QR decoded');
  }, []);

  const generateQr = useCallback(async () => {
    try {
      setIsGenerating(true);
      const url = await QRCode.toDataURL(inputText || '', {
        margin: 1,
        width: 240,
        errorCorrectionLevel: 'M',
      });
      setQrUrl(url);
      toast.success('QR generated');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to generate QR';
      toast.error(message);
    } finally {
      setIsGenerating(false);
    }
  }, [inputText]);

  const handleUploadClick = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const handleFileSelected = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file) return;

      try {
        const imgUrl = URL.createObjectURL(file);
        const img = new Image();
        await new Promise<void>((resolve, reject) => {
          img.onload = () => resolve();
          img.onerror = () => reject(new Error('Image load failed'));
          img.src = imgUrl;
        });

        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth || img.width;
        canvas.height = img.naturalHeight || img.height;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Canvas context unavailable');
        ctx.drawImage(img, 0, 0);
        const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const result = jsQR(imageData.data, imageData.width, imageData.height);
        if (result?.data) {
          addDecode(result.data, 'image');
        } else {
          toast.error('No QR code found in image');
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Failed to decode image';
        toast.error(message);
      }
    },
    [addDecode]
  );

  useEffect(() => {
    if (!qrUrl) {
      generateQr();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="text-sm text-gray-800">
      <div className="grid md:grid-cols-2 gap-4">
        {/* Generator */}
        <div className="p-3 border rounded bg-white">
          <h3 className="text-sm font-semibold mb-2">Generate</h3>
          <div className="space-y-2">
            <textarea
              className="w-full h-20 border rounded p-2"
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              placeholder="Text to encode"
            />
            <div className="flex items-center gap-2">
              <button
                className="px-3 py-2 bg-blue-600 text-white rounded disabled:opacity-50"
                onClick={generateQr}
                disabled={isGenerating}
              >
                {isGenerating ? 'Generating…' : 'Generate QR'}
              </button>
              {qrUrl && (
                <button
                  className="px-3 py-2 bg-gray-700 text-white rounded"
                  onClick={() => {
                    navigator.clipboard
                      .writeText(inputText)
                      .then(() => toast.success('Text copied'));
                  }}
                >
                  Copy Text
                </button>
              )}
            </div>
            {qrUrl && (
              <div className="mt-2">
                <img src={qrUrl} alt="Generated QR" className="w-48 h-48 border rounded bg-white" />
              </div>
            )}
          </div>
        </div>

        {/* Scanner */}
        <div className="p-3 border rounded bg-white">
          <h3 className="text-sm font-semibold mb-2">Scan</h3>
          <div className="flex items-center gap-2 mb-2">
            <label className="text-xs">Camera</label>
            <button
              className={`px-3 py-2 rounded text-white ${cameraEnabled ? 'bg-red-600' : 'bg-emerald-600'}`}
              onClick={() => {
                setCameraError('');
                setCameraEnabled(!cameraEnabled);
              }}
            >
              {cameraEnabled ? 'Stop' : 'Start'}
            </button>
            <select
              className="px-2 py-1 border rounded text-xs"
              value={constraints.facingMode}
              onChange={(e) =>
                setConstraints({ facingMode: e.target.value as CameraConstraints['facingMode'] })
              }
            >
              <option value="environment">Rear</option>
              <option value="user">Front</option>
            </select>
            <button
              className="px-3 py-2 bg-indigo-600 text-white rounded"
              onClick={handleUploadClick}
            >
              Upload Image
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={handleFileSelected}
            />
          </div>
          {cameraError && <div className="text-xs text-red-700 mb-2">{cameraError}</div>}
          <div className="relative w-full aspect-square max-w-xs">
            {cameraEnabled ? (
              <React.Suspense
                fallback={<div className="w-full h-full bg-gray-100 rounded animate-pulse" />}
              >
                <QrScanner
                  onScan={(detectedCodes) => {
                    if (detectedCodes && detectedCodes.length > 0) {
                      const value = detectedCodes[0].rawValue;
                      if (value) {
                        addDecode(value, 'camera');
                      }
                    }
                  }}
                  onError={(err: unknown) =>
                    setCameraError(err instanceof Error ? err.message : 'Camera error')
                  }
                  constraints={{ facingMode: constraints.facingMode || 'environment' }}
                  classNames={{ container: 'w-full h-full rounded overflow-hidden' }}
                />
              </React.Suspense>
            ) : (
              <div className="w-full h-full bg-gray-50 border rounded grid place-items-center text-xs text-gray-500">
                Camera off
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Results */}
      <div className="mt-4 p-3 border rounded bg-white">
        <h3 className="text-sm font-semibold mb-2">Results</h3>
        {decodes.length === 0 ? (
          <div className="text-xs text-gray-500">No results yet</div>
        ) : (
          <div className="space-y-2">
            {decodes.map((d, i) => (
              <div key={`${d.timestamp}-${i}`} className="text-xs border rounded p-2 bg-gray-50">
                <div className="flex items-center justify-between">
                  <span className="font-mono">
                    [{new Date(d.timestamp).toLocaleTimeString()}] ({d.source})
                  </span>
                  <button
                    className="text-blue-600 underline"
                    onClick={() =>
                      navigator.clipboard.writeText(d.text).then(() => toast.success('Copied'))
                    }
                  >
                    Copy
                  </button>
                </div>
                <div className="mt-1 break-words">{d.text}</div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
