import { vi, beforeAll } from 'vitest';

// DOM mocks apply only when a test file runs in a DOM environment
// (files marked `// @vitest-environment node` have no HTMLCanvasElement).
beforeAll(() => {
  if (typeof HTMLCanvasElement === 'undefined') return;
  // Mock HTMLCanvasElement
  HTMLCanvasElement.prototype.getContext = vi.fn().mockImplementation((type: string) => {
    if (type === '2d') {
      return {
        fillStyle: '',
        fillRect: vi.fn(),
        clearRect: vi.fn(),
        getImageData: vi.fn((sx: number, sy: number, sw: number, sh: number) => ({
          width: sw || 100,
          height: sh || 100,
          data: new Uint8ClampedArray((sw || 100) * (sh || 100) * 4),
          colorSpace: 'srgb' as PredefinedColorSpace,
        })),
        putImageData: vi.fn(),
        createImageData: vi.fn((width?: number | ImageData, height?: number) => {
          let w = 100,
            h = 100;
          if (typeof width === 'number') {
            w = width;
            h = height || width;
          } else if (width && typeof width === 'object' && 'width' in width) {
            w = width.width;
            h = width.height;
          }
          return {
            width: w,
            height: h,
            data: new Uint8ClampedArray(w * h * 4),
            colorSpace: 'srgb' as PredefinedColorSpace,
          };
        }),
        setTransform: vi.fn(),
        resetTransform: vi.fn(),
        drawImage: vi.fn(),
        save: vi.fn(),
        restore: vi.fn(),
        scale: vi.fn(),
        rotate: vi.fn(),
        translate: vi.fn(),
        transform: vi.fn(),
        createLinearGradient: vi.fn(() => ({
          addColorStop: vi.fn(),
        })),
        createRadialGradient: vi.fn(() => ({
          addColorStop: vi.fn(),
        })),
        createPattern: vi.fn(() => null),
        beginPath: vi.fn(),
        closePath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        bezierCurveTo: vi.fn(),
        quadraticCurveTo: vi.fn(),
        arc: vi.fn(),
        arcTo: vi.fn(),
        ellipse: vi.fn(),
        rect: vi.fn(),
        fill: vi.fn(),
        stroke: vi.fn(),
        clip: vi.fn(),
        isPointInPath: vi.fn(() => false),
        isPointInStroke: vi.fn(() => false),
        strokeStyle: '',
        lineWidth: 1,
        lineCap: 'butt' as CanvasLineCap,
        lineJoin: 'miter' as CanvasLineJoin,
        miterLimit: 10,
        setLineDash: vi.fn(),
        getLineDash: vi.fn(() => []),
        lineDashOffset: 0,
        font: '10px sans-serif',
        textAlign: 'start' as CanvasTextAlign,
        textBaseline: 'alphabetic' as CanvasTextBaseline,
        direction: 'ltr' as CanvasDirection,
        fillText: vi.fn(),
        strokeText: vi.fn(),
        measureText: vi.fn((text: string) => ({
          width: text.length * 10,
          actualBoundingBoxAscent: 10,
          actualBoundingBoxDescent: 10,
          actualBoundingBoxLeft: 0,
          actualBoundingBoxRight: text.length * 10,
          fontBoundingBoxAscent: 10,
          fontBoundingBoxDescent: 10,
        })),
        globalAlpha: 1,
        globalCompositeOperation: 'source-over' as GlobalCompositeOperation,
        shadowBlur: 0,
        shadowColor: 'rgba(0, 0, 0, 0)',
        shadowOffsetX: 0,
        shadowOffsetY: 0,
        filter: 'none',
        canvas: { width: 100, height: 100 },
      };
    }
    if (type === 'webgl' || type === 'webgl2') {
      return {
        canvas: { width: 100, height: 100 },
        drawingBufferWidth: 100,
        drawingBufferHeight: 100,
        getContextAttributes: vi.fn(() => ({})),
        isContextLost: vi.fn(() => false),
        scissor: vi.fn(),
        viewport: vi.fn(),
        activeTexture: vi.fn(),
        attachShader: vi.fn(),
        bindAttribLocation: vi.fn(),
        bindBuffer: vi.fn(),
        bindFramebuffer: vi.fn(),
        bindRenderbuffer: vi.fn(),
        bindTexture: vi.fn(),
        blendColor: vi.fn(),
        blendEquation: vi.fn(),
        blendEquationSeparate: vi.fn(),
        blendFunc: vi.fn(),
        blendFuncSeparate: vi.fn(),
        bufferData: vi.fn(),
        bufferSubData: vi.fn(),
        checkFramebufferStatus: vi.fn(),
        clear: vi.fn(),
        clearColor: vi.fn(),
        clearDepth: vi.fn(),
        clearStencil: vi.fn(),
        colorMask: vi.fn(),
        compileShader: vi.fn(),
        compressedTexImage2D: vi.fn(),
        compressedTexSubImage2D: vi.fn(),
        copyTexImage2D: vi.fn(),
        copyTexSubImage2D: vi.fn(),
        createBuffer: vi.fn(),
        createFramebuffer: vi.fn(),
        createProgram: vi.fn(),
        createRenderbuffer: vi.fn(),
        createShader: vi.fn(),
        createTexture: vi.fn(),
        cullFace: vi.fn(),
        deleteBuffer: vi.fn(),
        deleteFramebuffer: vi.fn(),
        deleteProgram: vi.fn(),
        deleteRenderbuffer: vi.fn(),
        deleteShader: vi.fn(),
        deleteTexture: vi.fn(),
        depthFunc: vi.fn(),
        depthMask: vi.fn(),
        depthRange: vi.fn(),
        detachShader: vi.fn(),
        disable: vi.fn(),
        disableVertexAttribArray: vi.fn(),
        drawArrays: vi.fn(),
        drawElements: vi.fn(),
        enable: vi.fn(),
        enableVertexAttribArray: vi.fn(),
        finish: vi.fn(),
        flush: vi.fn(),
        framebufferRenderbuffer: vi.fn(),
        framebufferTexture2D: vi.fn(),
        frontFace: vi.fn(),
        generateMipmap: vi.fn(),
        getActiveAttrib: vi.fn(),
        getActiveUniform: vi.fn(),
        getAttachedShaders: vi.fn(),
        getAttribLocation: vi.fn(),
        getBufferParameter: vi.fn(),
        getParameter: vi.fn(),
        getError: vi.fn(),
        getExtension: vi.fn(),
        getFramebufferAttachmentParameter: vi.fn(),
        getProgramParameter: vi.fn(),
        getProgramInfoLog: vi.fn(),
        getRenderbufferParameter: vi.fn(),
        getShaderParameter: vi.fn(),
        getShaderPrecisionFormat: vi.fn(),
        getShaderSource: vi.fn(),
        getShaderInfoLog: vi.fn(),
        getSupportedExtensions: vi.fn(),
        getTexParameter: vi.fn(),
        getUniform: vi.fn(),
        getUniformLocation: vi.fn(),
        getVertexAttrib: vi.fn(),
        getVertexAttribOffset: vi.fn(),
        hint: vi.fn(),
        isBuffer: vi.fn(),
        isEnabled: vi.fn(),
        isFramebuffer: vi.fn(),
        isProgram: vi.fn(),
        isRenderbuffer: vi.fn(),
        isShader: vi.fn(),
        isTexture: vi.fn(),
        lineWidth: vi.fn(),
        linkProgram: vi.fn(),
        pixelStorei: vi.fn(),
        polygonOffset: vi.fn(),
        readPixels: vi.fn(),
        renderbufferStorage: vi.fn(),
        sampleCoverage: vi.fn(),
        shaderSource: vi.fn(),
        stencilFunc: vi.fn(),
        stencilFuncSeparate: vi.fn(),
        stencilMask: vi.fn(),
        stencilMaskSeparate: vi.fn(),
        stencilOp: vi.fn(),
        stencilOpSeparate: vi.fn(),
        texImage2D: vi.fn(),
        texParameterf: vi.fn(),
        texParameteri: vi.fn(),
        texSubImage2D: vi.fn(),
        uniform1f: vi.fn(),
        uniform1fv: vi.fn(),
        uniform1i: vi.fn(),
        uniform1iv: vi.fn(),
        uniform2f: vi.fn(),
        uniform2fv: vi.fn(),
        uniform2i: vi.fn(),
        uniform2iv: vi.fn(),
        uniform3f: vi.fn(),
        uniform3fv: vi.fn(),
        uniform3i: vi.fn(),
        uniform3iv: vi.fn(),
        uniform4f: vi.fn(),
        uniform4fv: vi.fn(),
        uniform4i: vi.fn(),
        uniform4iv: vi.fn(),
        uniformMatrix2fv: vi.fn(),
        uniformMatrix3fv: vi.fn(),
        uniformMatrix4fv: vi.fn(),
        useProgram: vi.fn(),
        validateProgram: vi.fn(),
        vertexAttrib1f: vi.fn(),
        vertexAttrib1fv: vi.fn(),
        vertexAttrib2f: vi.fn(),
        vertexAttrib2fv: vi.fn(),
        vertexAttrib3f: vi.fn(),
        vertexAttrib3fv: vi.fn(),
        vertexAttrib4f: vi.fn(),
        vertexAttrib4fv: vi.fn(),
        vertexAttribPointer: vi.fn(),
      };
    }
    return null;
  });

  HTMLCanvasElement.prototype.toDataURL = vi.fn(() => 'data:image/png;base64,mock');
  HTMLCanvasElement.prototype.toBlob = vi.fn((callback: BlobCallback) => {
    callback(new Blob(['mock'], { type: 'image/png' }));
  });

  // Mock navigator.mediaDevices
  if (!navigator.mediaDevices) {
    Object.defineProperty(navigator, 'mediaDevices', {
      writable: true,
      value: {
        getUserMedia: vi.fn().mockImplementation(() =>
          Promise.resolve({
            getTracks: () => [],
            getVideoTracks: () => [],
            getAudioTracks: () => [],
            addTrack: vi.fn(),
            removeTrack: vi.fn(),
            active: true,
            id: 'mock-stream-id',
            onaddtrack: null,
            onremovetrack: null,
            clone: vi.fn(),
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
            dispatchEvent: vi.fn(),
          })
        ),
        enumerateDevices: vi.fn(() =>
          Promise.resolve([
            {
              deviceId: 'default',
              kind: 'videoinput' as MediaDeviceKind,
              label: 'Default Camera',
              groupId: 'default-group',
              toJSON: () => ({}),
            },
          ])
        ),
        getSupportedConstraints: vi.fn(() => ({
          width: true,
          height: true,
          aspectRatio: true,
          frameRate: true,
          facingMode: true,
          resizeMode: true,
        })),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      },
    });
  }

  // Mock URL.createObjectURL
  if (!URL.createObjectURL) {
    URL.createObjectURL = vi.fn((_obj: Blob | MediaSource) => {
      return `blob:http://localhost:5173/${Math.random().toString(36).substring(7)}`;
    });
  }

  if (!URL.revokeObjectURL) {
    URL.revokeObjectURL = vi.fn();
  }

  // Mock Image constructor
  class MockImage {
    width = 100;
    height = 100;
    src = '';
    alt = '';
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;

    constructor() {
      setTimeout(() => {
        if (this.onload) {
          this.onload();
        }
      }, 0);
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Mocking global Image constructor for tests
  (globalThis as any).Image = MockImage;

  // Mock Freighter API
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Mocking global Freighter wallet API for tests
  (globalThis as any).freighter = {
    isConnected: vi.fn(() => Promise.resolve(true)),
    getPublicKey: vi.fn(() => Promise.resolve('GBTEST123')),
    signTransaction: vi.fn((xdr: string) => Promise.resolve({ signedTxXdr: `${xdr}_signed` })),
    signAuthEntry: vi.fn((authEntry: string) =>
      Promise.resolve({ signedAuthEntry: `${authEntry}_signed` })
    ),
    getNetwork: vi.fn(() =>
      Promise.resolve({
        network: 'TESTNET',
        networkPassphrase: 'Test SDF Network ; September 2015',
      })
    ),
    getNetworkDetails: vi.fn(() =>
      Promise.resolve({
        network: 'TESTNET',
        networkUrl: 'https://horizon-testnet.stellar.org',
        networkPassphrase: 'Test SDF Network ; September 2015',
      })
    ),
    isAllowed: vi.fn(() => Promise.resolve(true)),
    setAllowed: vi.fn(() => Promise.resolve(true)),
    requestAccess: vi.fn(() => Promise.resolve('GBTEST123')),
    signBlob: vi.fn((blob: string) => Promise.resolve({ blob: `${blob}_signed` })),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Generic params object for mock transaction creation
    createTransaction: vi.fn((_params: any) => Promise.resolve({ transactionXdr: 'mock_xdr' })),
    submitTransaction: vi.fn((_xdr: string) =>
      Promise.resolve({ hash: 'mock_hash_123', status: 'success' })
    ),
  };

  // Additional mocks commonly needed
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Mocking global ResizeObserver for tests
  (globalThis as any).ResizeObserver = vi.fn().mockImplementation(() => ({
    observe: vi.fn(),
    unobserve: vi.fn(),
    disconnect: vi.fn(),
  }));

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Mocking global IntersectionObserver for tests
  (globalThis as any).IntersectionObserver = vi.fn().mockImplementation(() => ({
    observe: vi.fn(),
    unobserve: vi.fn(),
    disconnect: vi.fn(),
    takeRecords: vi.fn(),
  }));

  // Mock matchMedia if not already mocked
  if (!window.matchMedia) {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: vi.fn().mockImplementation((query) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
  }

  // Mock crypto.getRandomValues if needed
  if (!globalThis.crypto) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Mocking global crypto API for tests
    (globalThis as any).crypto = {
      getRandomValues: (array: Uint8Array) => {
        for (let i = 0; i < array.length; i++) {
          array[i] = Math.floor(Math.random() * 256);
        }
        return array;
      },
      randomUUID: () => {
        return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
          const r = (Math.random() * 16) | 0;
          const v = c === 'x' ? r : (r & 0x3) | 0x8;
          return v.toString(16);
        });
      },
    };
  }
});

// Suppress specific console errors/warnings in tests
const originalConsoleError = console.error;
const originalConsoleWarn = console.warn;

beforeAll(() => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Console methods accept any arguments
  console.error = (...args: any[]) => {
    // Suppress canvas-related errors
    if (args[0]?.toString?.().includes('HTMLCanvasElement')) return;
    if (args[0]?.toString?.().includes('getContext')) return;
    originalConsoleError(...args);
  };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Console methods accept any arguments
  console.warn = (...args: any[]) => {
    // Suppress canvas-related warnings
    if (args[0]?.toString?.().includes('HTMLCanvasElement')) return;
    if (args[0]?.toString?.().includes('getContext')) return;
    originalConsoleWarn(...args);
  };
});
