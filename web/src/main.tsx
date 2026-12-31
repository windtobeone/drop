import React from 'react';
import ReactDOM from 'react-dom/client';
import '../tokens/hig-tokens.css';
import '../tokens/hig-base.css';
import '../tokens/hig-components.css';
import './index.css';
import App from './App';
import { ErrorBoundary } from './components/ErrorBoundary';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>
);
