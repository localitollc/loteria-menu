'use strict';
// In-process event bus: sync → analytics → display push.
const { EventEmitter } = require('events');
const bus = new EventEmitter();
bus.setMaxListeners(100);

// Debounced emit so a burst of webhook events causes one refresh.
const timers = new Map();
function emitSoon(event, delayMs = 1500, payload) {
  clearTimeout(timers.get(event));
  timers.set(event, setTimeout(() => { timers.delete(event); bus.emit(event, payload); }, delayMs));
}

module.exports = { bus, emitSoon };
