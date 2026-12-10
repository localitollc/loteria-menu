'use strict';
// Built-in Spanish translations for Lotería's current menu. Anything here can be overridden per item
// in the dashboard (Menu → item → Spanish name / description). Unknown text falls back to English.
const { stripAccents } = require('./analytics/normalize');

const NAMES = {
  // categories
  'street tacos': 'Tacos Callejeros', 'house specialties': 'Especialidades de la Casa', 'burritos and bowls': 'Burritos y Bowls',
  'aguas frescas': 'Aguas Frescas', 'tortas': 'Tortas', 'sides and extras': 'Acompañantes y Extras', 'tamales': 'Tamales',
  'quesadillas': 'Quesadillas', 'bottled drinks': 'Bebidas Embotelladas', 'quesabirria': 'Quesabirria', 'street corn': 'Elote en Vaso',
  'mulitas': 'Mulitas', 'drinks': 'Bebidas', 'combos': 'Combos',
  // items
  'tacos': 'Tacos', 'acp': 'Arroz con Pollo', 'torta': 'Torta', 'bottle mexican soda': 'Refresco Mexicano', 'esquite': 'Esquite',
  'quesadilla': 'Quesadilla', 'quesabirrias': 'Quesabirrias', 'birria ramen': 'Ramen de Birria', 'agua fresca': 'Agua Fresca',
  'sides': 'Acompañantes', 'burrito': 'Burrito', 'torta cubana': 'Torta Cubana', 'burrito bowl': 'Bowl de Burrito', 'bottle water': 'Agua Embotellada',
  'mulita': 'Mulita',
  // variations
  'green salsa, chicken tamal': 'Pollo en Salsa Verde', 'red salsa, chicken tamal': 'Pollo en Salsa Roja', 'green salsa chicken': 'Pollo en Salsa Verde', 'red salsa chicken': 'Pollo en Salsa Roja', 'con todo (onion, cilantro, tomato inside)': 'Con Todo (cebolla, cilantro y tomate)',
  'rice (12oz)': 'Arroz (12oz)', 'refried beans (6oz)': 'Frijoles Refritos (6oz)', 'rice and beans': 'Arroz y Frijoles',
  'salsa roja': 'Salsa Roja', 'salsa verde': 'Salsa Verde', 'consome 6oz': 'Consomé 6oz', 'guacamole 1.5oz': 'Guacamole 1.5oz',
  'guacamole 6oz': 'Guacamole 6oz', 'queso 6oz': 'Queso 6oz', 'quesadilla regular': 'Sencilla',
  'quesadilla con todo (onion, cilantro, tomato inside)': 'Con Todo (cebolla, cilantro y tomate)', 'regular': 'Sencillo',
  'takiesquite': 'Takiesquite', 'guava jarrito': 'Jarrito de Guayaba', 'mandarin jarrito': 'Jarrito de Mandarina', 'mango jarrito': 'Jarrito de Mango',
  'pina': 'Piña', 'coca 1/2 lt': 'Coca 1/2 Lt', 'jamaica': 'Jamaica', 'horchata': 'Horchata', 'limonada': 'Limonada',
};

// Lotería's own short menu-board descriptions (from the current TV menu). Used instead of Square's longer text;
// can still be overridden per item in the dashboard.
const DESCRIPTIONS_EN = {
  'taco': 'Double soft corn tortillas, meat, onion, cilantro, grilled onions, cactus and lime. Add cheese $1.',
  'quesabirria': 'Crispy cheesy birria tacos with consomé.',
  'mulita': 'Crispy tortillas, cheese, meat, onion, cilantro, guacamole.',
  'birria ramen': 'Birria, consomé & noodles plus 2 quesabirria tacos.',
  'torta': 'Telera bread, meat, beans, cheese, lettuce, tomato, onion, avocado, jalapeños, mayo and crema.',
  'torta cubana': 'Torta with ham, sausage and chorizo.',
  'burrito': 'Rice, beans, meat, lettuce, tomato, onion, cilantro, guacamole, sour cream, cheese.',
  'burrito bowl': 'Rice, beans, meat, lettuce, tomato, onion, cilantro, guacamole, sour cream, cheese.',
  'quesadilla': 'Flour tortilla, cheese, meat, salad or rice & beans.',
  'tamal': 'Slow-cooked chicken in green OR red salsa encased in steamed corn masa.',
  'esquite': 'Sweet corn, mayo, cotija, chili powder; add Takis powder $1.',
  'acp': 'Garlic chicken, rice, melted queso; grilled onion.',
};

const DESCRIPTIONS_ES = {
  'taco': 'Doble tortilla de maíz, carne, cebolla, cilantro, cebolla asada, nopal y limón. Queso extra $1.',
  'mulita': 'Tortillas doradas, queso, carne, cebolla, cilantro, guacamole.',
  'quesabirria': 'Tacos de birria dorados con queso y consomé.',
  'acp': 'Pollo al ajo, arroz, queso derretido; cebolla asada.',
  'torta': 'Pan telera, carne, frijoles, queso, lechuga, tomate, cebolla, aguacate, jalapeños, mayonesa y crema.',
  'torta cubana': 'Torta con jamón, salchicha y chorizo.',
  'bottle mexican soda': 'Refresco mexicano en botella de vidrio. Elige tu sabor.',
  'tamal': 'Pollo cocido a fuego lento en salsa verde O roja, envuelto en masa de maíz al vapor.',
  'esquite': 'Elote, mayonesa, cotija, chile en polvo; polvo de Takis $1.',
  'quesadilla': 'Tortilla de harina, queso, carne, ensalada o arroz y frijoles.',
  'birria raman': 'Birria, consomé y fideos más 2 tacos de quesabirria.',
  'birria ramen': 'Birria, consomé y fideos más 2 tacos de quesabirria.',
  'agua fresca': 'Agua fresca de la casa: Jamaica, Horchata, Piña o Limonada.',
  'side': 'Arroz, frijoles, salsas, consomé, guacamole o queso.',
  'burrito': 'Arroz, frijoles, carne, lechuga, tomate, cebolla, cilantro, guacamole, crema, queso.',
  'burrito bowl': 'Arroz, frijoles, carne, lechuga, tomate, cebolla, cilantro, guacamole, crema, queso.',
  'bottle water': 'Agua embotellada.',
};

// Shorter English display names for long Square variation names (Square itself is not changed).
const SHORT_EN = {
  'green salsa, chicken tamal': 'Green Salsa Chicken', 'red salsa, chicken tamal': 'Red Salsa Chicken',
  'quesadilla con todo (onion, cilantro, tomato inside)': 'Con Todo (onion, cilantro & tomato)',
};

const UI = {
  soldOut: { en: 'Sold Out', es: 'Agotado' },
  chooseMeat: { en: 'Choose your meat', es: 'Elige tu carne' },
  combo: { en: 'Combo', es: 'Combo' },
  save: { en: 'Save', es: 'Ahorra' },
  pairsWith: { en: 'Pairs great with', es: 'Va perfecto con' },
  favorites: { en: 'Customer Favorites', es: 'Favoritos de Nuestros Clientes' },
  combos: { en: 'Combos & Pairings', es: 'Combos y Combinaciones' },
  each: { en: 'each', es: 'c/u' },
  addA: { en: 'Add a', es: 'Agrega un' },
  orderAtCounter: { en: 'Order at the counter', es: 'Ordena en el mostrador' },
  lunch: { en: 'Lunch', es: 'Almuerzo' },
  dinner: { en: 'Dinner', es: 'Cena' },
  any: { en: 'any', es: 'cualquier' },
  or: { en: 'or', es: 'o' },
};

const key = (s) => stripAccents(String(s || '')).toLowerCase().trim();
function es(text) { return NAMES[key(text)] || null; }
function descEs(family) { return DESCRIPTIONS_ES[family] || null; }
function descEn(family) { return DESCRIPTIONS_EN[family] || null; }
function shortEn(text) { return SHORT_EN[key(text)] || text; }

module.exports = { es, descEs, descEn, shortEn, UI, NAMES };
