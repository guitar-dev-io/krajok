import { terminal } from './termview.js';
import { setLang, tr } from './lang.js';

// The terminal in a window of its own (termview.js), from the home page or from the pane under a phone.

const host = window.host, $ = id => document.getElementById(id);
if (await host.inset()) document.documentElement.classList.add('inset');
const { serial = '', name = '' } = (await host.launch())?.term || {};
$('to').textContent = serial ? `คำสั่ง adb ไปที่ ${name || serial}` : 'เทอร์มินัลของคอมพิวเตอร์เครื่องนี้';
setLang(await host.lang());
host.phone(null, `${tr('เทอร์มินัล')}${name ? ' · ' + name : ''}`); // the title of the window; it has no phone open

const t = terminal($('term'), { serial, close: () => host.close() });
$('phone').hidden = !serial;
$('phone').onclick = () => t.type('adb shell\r');
$('more').onclick = () => host.openTerm(serial, name);
addEventListener('focus', () => t.focus());
window.kajokTerm = t.term; // for the tests
t.focus();
