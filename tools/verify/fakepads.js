// Injected into gamepad test pages: navigator.getGamepads() returns pads the
// test controls (window.__pads), so no real controller is ever read. They have
// the shape Chromium gives a real pad (an Xbox pad through XInput on Windows by
// default): mapping 'standard', 4 axes, 17 buttons with pressed/touched/value
// (analog triggers), and a fresh snapshot from every getGamepads() call.
//   __padConnect(i, id?)       plug pad i in (fires gamepadconnected); id: its Gamepad.id,
//                              e.g. 'Pro Controller (STANDARD GAMEPAD Vendor: 057e Product: 2009)'
//   __padUnplug(i)             pull it out (fires gamepaddisconnected)
//   __padSet(i, {axes, buttons: {index: true | value}})   set its state
(() => {
  const pads = [null, null, null, null];
  const make = (i, id) => ({
    index: i, id: id || 'Xbox 360 Controller (XInput STANDARD GAMEPAD)', connected: true, mapping: 'standard',
    timestamp: performance.now(), axes: [0, 0, 0, 0],
    buttons: Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 })),
    vibrationActuator: { type: 'dual-rumble', playEffect: () => Promise.resolve('complete'), reset: () => Promise.resolve('complete') },
  });
  const snap = (p) => p && Object.freeze({ ...p, axes: Object.freeze(p.axes.slice()),
    buttons: Object.freeze(p.buttons.map((b) => Object.freeze({ ...b }))) });
  const fire = (type, pad) => {
    const e = new Event(type);
    Object.defineProperty(e, 'gamepad', { value: snap(pad) });
    window.dispatchEvent(e);
  };
  navigator.getGamepads = () => pads.map(snap);
  window.__pads = pads;
  window.__padConnect = (i, id) => { pads[i] = make(i, id); fire('gamepadconnected', pads[i]); };
  window.__padUnplug = (i) => { const p = pads[i]; pads[i] = null; if (p) { p.connected = false; fire('gamepaddisconnected', p); } };
  window.__padSet = (i, { axes, buttons } = {}) => {
    const p = pads[i];
    if (!p) return;
    p.axes = axes ? axes.slice() : [0, 0, 0, 0];
    // (a trigger is analog: pressed past Chromium's threshold, about 0.12)
    p.buttons.forEach((b, k) => { const v = buttons && buttons[k]; const val = v === true ? 1 : +v || 0; b.value = val; b.pressed = val > 0.12; b.touched = val > 0; });
    p.timestamp = performance.now();
  };
})();
