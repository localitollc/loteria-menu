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

const DESCRIPTIONS_ES = {
  'taco': 'Tacos callejeros en doble tortilla de maíz con tu carne favorita, cebolla y cilantro. Cebolla asada, nopal y limón al lado.',
  'mulita': 'Dos tortillas doradas con queso derretido, tu carne, cebolla, cilantro y guacamole. Con cebolla asada, nopal y chile serrano.',
  'quesabirria': 'Tacos dorados de maíz con queso derretido y birria o pollo. La orden de cuatro incluye consomé para remojar.',
  'acp': 'Pollo sazonado sobre arroz mexicano con queso derretido. Incluye tres tortillas de harina.',
  'torta': 'Telera tostada con tu carne, frijoles, queso asadero, lechuga, tomate, cebolla, aguacate, jalapeños, mayonesa y crema.',
  'torta cubana': 'Telera tostada con jamón, salchicha y chorizo, frijoles, queso asadero, verduras, aguacate, jalapeños, mayonesa y crema.',
  'bottle mexican soda': 'Refresco mexicano en botella de vidrio. Elige tu sabor.',
  'tamal': 'Tamal de pollo con masa de maíz suave, en salsa roja o salsa verde.',
  'esquite': 'Elote desgranado con mayonesa y queso cotija. Sencillo con chile en polvo o Takiesquite con Takis.',
  'quesadilla': 'Quesadilla de harina de 10 pulgadas con queso asadero y tu carne. Con ensalada o arroz y frijoles.',
  'birria raman': 'Ramen Tapatío en consomé de birria con birria jugosa y dos quesabirrias para remojar.',
  'birria ramen': 'Ramen Tapatío en consomé de birria con birria jugosa y dos quesabirrias para remojar.',
  'agua fresca': 'Agua fresca de la casa: Jamaica, Horchata, Piña o Limonada.',
  'side': 'Arroz, frijoles, salsas, consomé, guacamole o queso.',
  'burrito': 'Burrito grande de 14 pulgadas con tu carne, arroz, frijoles, queso, lechuga, tomate, cebolla, cilantro, guacamole y crema.',
  'burrito bowl': 'Todo lo del burrito, servido en bowl.',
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
function shortEn(text) { return SHORT_EN[key(text)] || text; }

module.exports = { es, descEs, shortEn, UI, NAMES };
