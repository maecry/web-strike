import './styles.css';
import { startModelViewer } from './debug/modelViewer';

const app = document.querySelector<HTMLDivElement>('#app');
if (!app) throw new Error('#app root element missing');

const debugModel = new URLSearchParams(window.location.search).get('debugModel');
if (debugModel) {
  void startModelViewer(debugModel, app);
} else {
  app.textContent = 'WEB-STRIKE booting';
}
