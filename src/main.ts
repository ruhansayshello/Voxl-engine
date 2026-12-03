import './index.css';
import * as VOXL from './engine';
import { mountUsagePage } from './docs/usagePage';

// Expose the pure VOXL engine namespace for direct browser console experimentation
(window as unknown as { VOXL: typeof VOXL }).VOXL = VOXL;

const root = document.getElementById('root');
if (root) {
  mountUsagePage(root);
  document.body.dataset.state = 'ready';
}
