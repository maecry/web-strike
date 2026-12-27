import './styles.css';

const app = document.querySelector<HTMLDivElement>('#app');
if (!app) throw new Error('#app root element missing');
app.textContent = 'WEB-STRIKE booting';
