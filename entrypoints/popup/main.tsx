import { createRoot } from 'react-dom/client';
import '../../src/style.css';
import './popup.css';
import { PopupApp } from './App';

createRoot(document.getElementById('root')!).render(<PopupApp />);

