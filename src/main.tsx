import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import './styles/showroom.css';
import './styles/gift.css';
import App from './App.tsx';
import { watchWalletScope } from './lib/walletScope';

const rootElement = document.getElementById('root');
if (!rootElement) {
  console.error('NovaGift: Root element not found!');
} else {
  // Another wallet taking over this tab drops everything loaded for the previous one (see lib/walletScope).
  watchWalletScope();
  createRoot(rootElement).render(
    <StrictMode>
      <App />
    </StrictMode>
  );
}
