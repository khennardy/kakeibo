// カテゴリのアイコンと色（データには保存せず、名前から決めます）

const ICONS = {
  food: ['M3 11h18', 'M5 11a7 7 0 0 0 14 0', 'M9 3c-1 1.3 1 2.2 0 3.5', 'M14 3c-1 1.3 1 2.2 0 3.5'],
  basket: ['M4 9h16l-1.6 10.2a1 1 0 0 1-1 .8H6.6a1 1 0 0 1-1-.8Z', 'M8.5 9l3-5', 'M15.5 9l-3-5', 'M9.5 13v3', 'M14.5 13v3'],
  train: ['M7 3h10a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3Z', 'M4 10h16', 'M8 21l2-4', 'M16 21l-2-4', 'M8 13.5h.5', 'M15.5 13.5h.5'],
  house: ['M3 11l9-7 9 7', 'M5 9.5V20h14V9.5', 'M10 20v-5.5h4V20'],
  bolt: ['M13 2 4.5 13.5h6.5L10 22l9-12h-6.5Z'],
  phone: ['M8 2.5h8a2 2 0 0 1 2 2v15a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2v-15a2 2 0 0 1 2-2Z', 'M10.5 18.5h3'],
  glass: ['M7 3h10l-.8 6.5a4.2 4.2 0 0 1-8.4 0Z', 'M12 14v7', 'M8.5 21h7'],
  star: ['M12 3.2l2.7 5.5 6 .9-4.3 4.2 1 6-5.4-2.8-5.4 2.8 1-6-4.3-4.2 6-.9Z'],
  shirt: ['M8.5 3.5 3.5 6.5l2 4 2.5-1.2V20h8V9.3l2.5 1.2 2-4-5-3a3.5 3.5 0 0 1-7 0Z'],
  medical: ['M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18Z', 'M12 7.5v9', 'M7.5 12h9'],
  book: ['M5 4.5A1.5 1.5 0 0 1 6.5 3H19v15H6.5A1.5 1.5 0 0 0 5 19.5Z', 'M5 19.5A1.5 1.5 0 0 0 6.5 21H19v-3'],
  grid: ['M4 4h6.5v6.5H4Z', 'M13.5 4H20v6.5h-6.5Z', 'M4 13.5h6.5V20H4Z', 'M13.5 13.5H20V20h-6.5Z'],
  wallet: ['M4 6.5A1.5 1.5 0 0 1 5.5 5H17v3', 'M4 6.5V18a2 2 0 0 0 2 2h14V8H5.5A1.5 1.5 0 0 1 4 6.5Z', 'M16 14h1'],
  laptop: ['M5 5h14v10H5Z', 'M2.5 19h19'],
  gift: ['M4 11h16v9H4Z', 'M3 7.5h18V11H3Z', 'M12 7.5V20', 'M12 7.5C10.5 3.5 6.5 4 7.5 7.5', 'M12 7.5c1.5-4 5.5-3.5 4.5 0'],
  coin: ['M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18Z', 'M9 7.5l3 4 3-4', 'M12 11.5V17', 'M9.5 12.5h5', 'M9.5 15h5'],
};

const KNOWN = {
  expense: {
    食費: ['food', '#ff7a45'],
    日用品: ['basket', '#e0a800'],
    交通費: ['train', '#3a86ff'],
    住居: ['house', '#8f5cff'],
    水道光熱費: ['bolt', '#00a6c8'],
    通信費: ['phone', '#4c5fd5'],
    交際費: ['glass', '#ff4d8d'],
    '趣味・娯楽': ['star', '#c147e9'],
    '衣服・美容': ['shirt', '#e76f51'],
    医療: ['medical', '#ef233c'],
    教育: ['book', '#2a9d8f'],
    その他: ['grid', '#7d8b99'],
  },
  income: {
    給料: ['wallet', '#12a874'],
    副業: ['laptop', '#0ea5e9'],
    賞与: ['gift', '#f59e0b'],
    その他: ['coin', '#7d8b99'],
  },
};

const EXTRA_COLORS = ['#ff7a45', '#3a86ff', '#8f5cff', '#00a6c8', '#ff4d8d', '#2a9d8f', '#e0a800', '#c147e9', '#e76f51', '#4c5fd5', '#12a874'];

function hash(s) {
  let h = 0;
  for (const ch of s) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return h;
}

// { color, icon（アイコン名、なければnull）, letter（アイコンがないときの1文字） }
export function categoryStyle(name, type) {
  const known = (KNOWN[type] || {})[name];
  if (known) return { icon: known[0], color: known[1], letter: '' };
  return { icon: null, color: EXTRA_COLORS[hash(name) % EXTRA_COLORS.length], letter: [...name][0] || '?' };
}

const SVG = 'http://www.w3.org/2000/svg';

export function iconSvg(key) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'ico');
  for (const d of ICONS[key] || []) {
    const p = document.createElementNS(SVG, 'path');
    p.setAttribute('d', d);
    svg.append(p);
  }
  return svg;
}

// 色つきの丸にアイコン（またはカテゴリ名の1文字）
export function categoryBadge(name, type, size = '') {
  const s = categoryStyle(name, type);
  const span = document.createElement('span');
  span.className = `badge ${size}`.trim();
  span.style.setProperty('--c', s.color);
  if (s.icon) span.append(iconSvg(s.icon));
  else span.append(Object.assign(document.createElement('span'), { className: 'badge-letter', textContent: s.letter }));
  return span;
}
